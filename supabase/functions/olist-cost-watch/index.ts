// Leitura periódica do custo na Olist (30/12/2026). A Olist não tem webhook de
// custo. Nasce desligada: com cost_read_enabled false sai na hora, sem chamar a
// Olist. Modo `show` só registra as diferenças; `apply` recalcula o preço de
// plano pela mesma função de sempre (applyProductCost). Nunca grava na Olist.
//
// Quem chama: public.invoke_olist_cost_watch (pg_cron, x-cron-worker-token),
// service role ou admin.

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";
import { requireAdmin } from "../_shared/auth.ts";
import { corsHeadersWith, errorResponse, FUNCTIONS_VERSION, jsonResponse } from "../_shared/cors.ts";
import { fetchAllRows } from "../_shared/fetch-all-rows.ts";
import { applyProductCost, loadSubscriberMarginRules } from "../_shared/olist-cost-apply.ts";
import { fetchOlistCatalogPage, setOlistCallPriority } from "../_shared/olist.ts";
import {
  type CatalogProgress,
  collectCatalog,
  emptyCatalogProgress,
  matchCosts,
  planCostChange,
  samePlanPrice,
  type SiteCost,
  subscriberMarginInfo,
} from "../_shared/olist-plan.ts";
import { timingSafeEqual } from "../_shared/webhook.ts";

const STATE_KEY = "cost_watch";
const APPLY_PER_RUN = 40;
const RUN_BUDGET_MS = 100_000;

const positive = (value: unknown): number | null => {
  const number = Number(value);
  return value !== null && value !== undefined && Number.isFinite(number) && number > 0 ? number : null;
};
const errorText = (error: unknown) => error instanceof Error ? error.message : "Erro inesperado";

async function saveState(admin: SupabaseClient, details: Record<string, unknown>) {
  const { error } = await admin.from("olist_sync_state").upsert({
    key: STATE_KEY,
    value: new Date().toISOString(),
    details,
    updated_at: new Date().toISOString(),
  });
  if (error) console.error("[olist-cost-watch] estado", error.message);
}

async function run(admin: SupabaseClient) {
  const startedAt = Date.now();
  const { data: settings, error: settingsError } = await admin.from("olist_plan_settings")
    .select("cost_read_enabled,cost_apply_mode,cost_read_minutes,plan_max_auto_change_percent").eq("id", true).maybeSingle();
  if (settingsError) throw new Error(settingsError.message);
  // Desligada (ou sem configuração): sai na hora, sem chamar a Olist.
  if (settings?.cost_read_enabled !== true) {
    return jsonResponse({ ok: true, version: FUNCTIONS_VERSION, skipped: "desligado" });
  }
  const token = Deno.env.get("OLIST_API_TOKEN") || Deno.env.get("TINY_API_TOKEN") || "";
  if (!token) return jsonResponse({ ok: true, version: FUNCTIONS_VERSION, skipped: "não configurado" });
  const apply = settings.cost_apply_mode === "apply";
  setOlistCallPriority("background");

  const { data: state } = await admin.from("olist_sync_state").select("details").eq("key", STATE_KEY).maybeSingle();
  const saved = (state?.details ?? {}) as { progress?: CatalogProgress | null; completedAt?: string | null };
  const minutes = Math.max(10, Number(settings.cost_read_minutes) || 10);
  if (!saved.progress && saved.completedAt && startedAt - Date.parse(saved.completedAt) < (minutes - 1) * 60_000) {
    return jsonResponse({ ok: true, version: FUNCTIONS_VERSION, skipped: "lido há pouco" });
  }

  // Limite cheio: guarda a página e continua na próxima rodada.
  const read = await collectCatalog(saved.progress ?? emptyCatalogProgress(), (page) => fetchOlistCatalogPage(token, page));
  if (!read.complete) {
    // Leitura incompleta nunca conclui nada sobre produto ausente.
    await saveState(admin, { progress: read.progress, completedAt: saved.completedAt ?? null, limited: read.limited, version: FUNCTIONS_VERSION });
    return jsonResponse({ ok: true, version: FUNCTIONS_VERSION, complete: false, nextPage: read.progress.nextPage });
  }

  const costRows = await fetchAllRows<{ shopify_variant_id: string; shopify_product_id: string; sku: string | null; cost: number }>(
    admin, "product_costs", "shopify_variant_id,shopify_product_id,sku,cost", { orderBy: "shopify_variant_id" });
  const site: SiteCost[] = costRows.map((row) => ({
    variantId: row.shopify_variant_id, productId: row.shopify_product_id, sku: row.sku, cost: positive(row.cost),
  }));
  const { pairs, problems } = matchCosts(read.progress.items, site);
  const differing = pairs.filter((pair) => pair.olist.cost !== null && !samePlanPrice(pair.olist.cost, pair.site.cost));
  const counts: Record<string, number> = { different: differing.length, problems: problems.length };
  const runStart = new Date(startedAt).toISOString();
  const record = async (row: Record<string, unknown>) => {
    const { error } = await admin.from("olist_cost_diffs").upsert({ ...row, checked_at: new Date().toISOString() });
    if (error) throw new Error(error.message);
  };

  const batch = differing.slice(0, apply ? APPLY_PER_RUN : differing.length);
  const variantIds = batch.map((pair) => pair.site.variantId);
  const productIds = [...new Set(batch.map((pair) => pair.site.productId))];
  const byVariant = <T extends { shopify_variant_id: string }>(rows: T[]) => new Map(rows.map((row) => [row.shopify_variant_id, row]));
  const [plans, customers, audiences, rules] = variantIds.length
    ? await Promise.all([
      fetchAllRows<{ shopify_variant_id: string; subscriber_price: number; price_origin: string }>(
        admin, "subscriber_prices", "shopify_variant_id,subscriber_price,price_origin",
        { orderBy: "shopify_variant_id", filter: (query) => query.in("shopify_variant_id", variantIds) }),
      fetchAllRows<{ shopify_variant_id: string; price: number }>(
        admin, "customer_prices", "shopify_variant_id,price",
        { orderBy: "shopify_variant_id", filter: (query) => query.in("shopify_variant_id", variantIds) }),
      fetchAllRows<{ shopify_product_id: string; audience: string }>(
        admin, "product_audience", "shopify_product_id,audience",
        { orderBy: "shopify_product_id", filter: (query) => query.in("shopify_product_id", productIds) }),
      loadSubscriberMarginRules(admin, productIds),
    ])
    : [[], [], [], { categories: [], links: [], rules: [] }] as const;
  const planByVariant = byVariant([...plans]);
  const customerByVariant = byVariant([...customers]);
  const audienceByProduct = new Map([...audiences].map((row) => [row.shopify_product_id, row.audience]));

  for (const pair of batch) {
    if (Date.now() - startedAt > RUN_BUDGET_MS) break;
    const plan = planByVariant.get(pair.site.variantId);
    // Preço de venda: Valor do Cliente; sem ele, a venda da Olist.
    const salePrice = positive(customerByVariant.get(pair.site.variantId)?.price) ?? pair.olist.price;
    const base = {
      shopify_variant_id: pair.site.variantId,
      shopify_product_id: pair.site.productId,
      sku: pair.site.sku,
      olist_product_id: pair.olist.id,
      site_cost: pair.site.cost,
      olist_cost: pair.olist.cost,
      sale_price: salePrice,
      plan_before: positive(plan?.subscriber_price),
    };
    const change = planCostChange({
      newCost: pair.olist.cost,
      currentCost: pair.site.cost,
      salePrice,
      currentPlan: positive(plan?.subscriber_price),
      priceOrigin: plan?.price_origin ?? null,
      audience: audienceByProduct.get(pair.site.productId) ?? null,
      margin: subscriberMarginInfo(pair.site.productId, [...rules.categories], [...rules.links], [...rules.rules]),
      maxChangePercent: Number(settings.plan_max_auto_change_percent ?? 0),
    });
    if (change.action === "ignore" || change.action === "same") continue;
    try {
      if (!apply) {
        await record({ ...base, plan_after: change.planAfter, status: "diff", reason: `só registrado: ${change.reason}` });
        counts.shown = (counts.shown ?? 0) + 1;
      } else if (change.action === "apply") {
        // Uma regra só: a mesma função do admin. O preço de venda não muda.
        const applied = await applyProductCost(admin, {
          productId: pair.site.productId, variantId: pair.site.variantId, sku: pair.site.sku ?? "",
        }, pair.olist.cost!, { categories: [...rules.categories], links: [...rules.links], rules: [...rules.rules] }, "olist");
        await record({ ...base, plan_after: applied.subscriberPrice, status: "applied", reason: change.reason });
        counts.applied = (counts.applied ?? 0) + 1;
      } else {
        await record({ ...base, plan_after: change.planAfter, status: change.action, reason: change.reason });
        counts[change.action] = (counts[change.action] ?? 0) + 1;
      }
    } catch (error) {
      console.error("[olist-cost-watch] variante", pair.site.variantId, errorText(error));
      counts.failed = (counts.failed ?? 0) + 1;
    }
  }
  for (const problem of problems.slice(0, 200)) {
    await record({
      shopify_variant_id: problem.site.variantId, shopify_product_id: problem.site.productId, sku: problem.site.sku,
      site_cost: problem.site.cost, status: "problem", reason: problem.reason,
    }).catch((error) => console.error("[olist-cost-watch] registrar problema", errorText(error)));
  }
  // O que não apareceu nesta leitura completa já não é diferença.
  // Só limpa quando esta rodada passou por todas as diferenças.
  if (batch.length === differing.length && Date.now() - startedAt <= RUN_BUDGET_MS) {
    const { error: cleanError } = await admin.from("olist_cost_diffs").delete()
      .lt("checked_at", runStart).in("status", ["diff", "review", "ineligible", "problem"]);
    if (cleanError) console.error("[olist-cost-watch] limpar diferenças antigas", cleanError.message);
  }

  const summary = { complete: true, mode: apply ? "apply" : "show", products: read.progress.items.length, counts };
  await saveState(admin, { progress: null, completedAt: new Date().toISOString(), ...summary, version: FUNCTIONS_VERSION, durationMs: Date.now() - startedAt });
  return jsonResponse({ ok: true, version: FUNCTIONS_VERSION, ...summary });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeadersWith("x-cron-worker-token") });
  if (req.method !== "POST") return errorResponse("Método não permitido", 405);

  const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const cronReceived = req.headers.get("x-cron-worker-token") || "";
  let authorized = Boolean(serviceRole && timingSafeEqual(serviceRole, bearer));
  if (!authorized && cronReceived.length >= 32) {
    const authClient = createClient(Deno.env.get("SUPABASE_URL")!, serviceRole);
    const { data: cred } = await authClient.from("cron_worker_credentials").select("token").eq("id", true).maybeSingle();
    const cronExpected = String(cred?.token || "");
    authorized = cronExpected.length >= 32 && timingSafeEqual(cronExpected, cronReceived);
  }
  if (!authorized) {
    const auth = await requireAdmin(req);
    if (!auth.ok) return auth.response;
  }
  await req.text().catch(() => "");
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceRole);
  try {
    return await run(admin);
  } catch (error) {
    console.error("[olist-cost-watch]", errorText(error));
    return jsonResponse({ ok: false, version: FUNCTIONS_VERSION, error: "Não foi possível concluir a leitura." });
  }
});
