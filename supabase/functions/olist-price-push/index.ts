// Fila "preço de venda do site -> Olist" (30/12/2026).
//
// Única função que grava na Olist fora de pedidos/notas/cobranças, e grava só o
// preço de venda. Nasce desligada: `pending` só anda com auto_enabled, e a
// conferência periódica só roda com audit_enabled. `approved` (decisão de um
// admin) anda mesmo com as chaves desligadas.
//
// Quem chama: a rotina de 10 min (service role), public.invoke_olist_price_push
// (x-cron-worker-token) e os botões do Admin > Valores (admin autenticado).

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";
import { requireAdmin } from "../_shared/auth.ts";
import { corsHeadersWith, errorResponse, FUNCTIONS_VERSION, jsonResponse } from "../_shared/cors.ts";
import {
  findOlistProductsBySku,
  getOlistProductPrice,
  isOlistRateLimitError,
  normalizeSku,
  setOlistCallPriority,
  updateOlistSalePrice,
} from "../_shared/olist.ts";
import {
  auditVariantPrice,
  PUSH_MAX_ATTEMPTS,
  type PushDeps,
  type PushOutcome,
  type PushRow,
  runPriceCheck,
  runPricePush,
  samePrice,
  type SiteVariant,
} from "../_shared/olist-price-push.ts";
import { ADMIN_API, shopifyAdminToken } from "../_shared/shopify.ts";
import { timingSafeEqual } from "../_shared/webhook.ts";

const ROWS_PER_RUN = 10;
const AUDIT_VARIANTS_PER_RUN = 5;
const AUDIT_PRODUCTS_PER_RUN = 5;
const RUN_BUDGET_MS = 100_000;
const RETRY_MINUTES = 10;

type Body = Record<string, unknown>;
type QueueRow = PushRow & { status: string; claimed_from: string | null };

const positive = (value: unknown): number | null => {
  const number = Number(value);
  return value !== null && value !== undefined && Number.isFinite(number) && number > 0 ? number : null;
};

const sameOrBothEmpty = (a: number | null, b: number | null) => (a === null && b === null) || samePrice(a, b);

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Erro inesperado";
}

async function shopifyAdmin<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const token = shopifyAdminToken();
  if (!token) throw new Error("Token da Shopify ausente");
  const response = await fetch(`${ADMIN_API}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`Shopify respondeu ${response.status}`);
  const payload = await response.json();
  if (payload?.errors?.length) throw new Error("A Shopify recusou a consulta");
  return payload.data as T;
}

/** Quantas variantes da Shopify usam exatamente este SKU. */
async function shopifySkuCount(sku: string): Promise<number> {
  const wanted = normalizeSku(sku);
  if (!wanted) return 0;
  const data = await shopifyAdmin<{ productVariants?: { nodes?: Array<{ id: string; sku: string | null }> } }>(
    `query($q: String!){ productVariants(first: 25, query: $q){ nodes { id sku } } }`,
    { q: `sku:"${sku.trim().replace(/["\\]/g, "\\$&")}"` },
  );
  return (data.productVariants?.nodes ?? []).filter((node) => normalizeSku(node.sku) === wanted).length;
}

/** Preço do site (customer_prices ou Shopify), público, custo e SKU, lidos na hora. */
async function readSiteVariant(admin: SupabaseClient, variantId: string): Promise<SiteVariant | null> {
  if (!variantId.startsWith("gid://shopify/ProductVariant/")) return null;
  const data = await shopifyAdmin<{ node?: { id?: string; sku?: string | null; price?: string; product?: { id?: string } } | null }>(
    `query($id: ID!){ node(id: $id){ ... on ProductVariant { id sku price product { id } } } }`,
    { id: variantId },
  );
  const node = data.node;
  if (!node?.id || !node.product?.id) return null;
  const sku = String(node.sku ?? "").trim();
  const [customer, audience, cost, count] = await Promise.all([
    admin.from("customer_prices").select("price").eq("shopify_variant_id", variantId).maybeSingle(),
    admin.from("product_audience").select("audience").eq("shopify_product_id", node.product.id).maybeSingle(),
    admin.from("product_costs").select("cost").eq("shopify_variant_id", variantId).maybeSingle(),
    shopifySkuCount(sku),
  ]);
  const failed = customer.error || audience.error || cost.error;
  if (failed) throw new Error("Falha ao ler os valores do site");
  return {
    productId: node.product.id,
    variantId,
    sku,
    sitePrice: positive(customer.data?.price) ?? positive(node.price),
    skuVariantCount: Math.max(count, 1),
    audience: audience.data?.audience ?? null,
    cost: positive(cost.data?.cost),
  };
}

async function updateRow(admin: SupabaseClient, id: string, fields: Record<string, unknown>) {
  const { error } = await admin.from("olist_price_push").update(fields).eq("id", id);
  if (error) throw new Error(`Falha ao gravar a fila de preço: ${error.message}`);
}

/** Devolve a linha à fila sem contar tentativa (limite de chamadas ou fim do tempo). */
async function release(admin: SupabaseClient, row: QueueRow) {
  await updateRow(admin, row.id, {
    status: row.status === "check" ? "check" : (row.claimed_from ?? "pending"),
    attempts: Math.max(0, row.attempts - 1),
    next_attempt_at: null,
  }).catch((error) => console.error("[olist-price-push] devolver linha", row.id, errorText(error)));
}

async function settle(admin: SupabaseClient, row: QueueRow, outcome: PushOutcome, autoEnabled: boolean) {
  const now = new Date().toISOString();
  if (outcome.status === "skip") return release(admin, row);
  if (outcome.status === "retry") {
    return updateRow(admin, row.id, {
      ...outcome.patch,
      status: row.claimed_from ?? "pending",
      reason: outcome.reason,
      next_attempt_at: new Date(Date.now() + RETRY_MINUTES * 60_000).toISOString(),
    });
  }
  await updateRow(admin, row.id, {
    ...outcome.patch,
    status: outcome.status,
    reason: outcome.reason,
    next_attempt_at: null,
    done_at: outcome.status === "review" ? null : now,
  });
  if (outcome.status !== "done") return;

  if (row.origin === "revert") {
    // O preço anterior fica valendo até o preço do site mudar de novo: a
    // conferência periódica reconhece esta diferença e não a reapresenta.
    const { error } = await admin.from("olist_price_audit").upsert({
      shopify_variant_id: row.shopify_variant_id,
      shopify_product_id: outcome.patch.shopify_product_id ?? row.shopify_product_id ?? "",
      sku: outcome.patch.sku ?? row.sku,
      olist_product_id: outcome.patch.olist_product_id ?? row.olist_product_id,
      site_price: outcome.heldSitePrice ?? null,
      olist_price: outcome.patch.olist_price_after ?? null,
      difference: null,
      reason: "preço anterior restaurado",
      status: "held",
      noted_site_price: outcome.heldSitePrice ?? null,
      noted_olist_price: outcome.patch.olist_price_after ?? null,
      checked_at: now,
    });
    if (error) console.error("[olist-price-push] registrar volta ao preço anterior", error.message);
    return;
  }
  if (!autoEnabled) return;
  // Uma mudança de preço que chegou durante o envio não pôde entrar na fila
  // (a linha estava em processamento). Confere e, se mudou, abre outra.
  try {
    const { data } = await admin.from("customer_prices").select("price")
      .eq("shopify_variant_id", row.shopify_variant_id).maybeSingle();
    const current = positive(data?.price);
    if (current !== null && !samePrice(current, outcome.patch.site_price ?? null)) {
      await admin.rpc("enqueue_olist_price_push", {
        p_product: outcome.patch.shopify_product_id ?? row.shopify_product_id,
        p_variant: row.shopify_variant_id,
        p_sku: outcome.patch.sku ?? row.sku,
        p_site_price: current,
        p_status: "pending",
        p_origin: "recheck",
      });
    }
  } catch (error) {
    console.error("[olist-price-push] conferir mudança durante o envio", errorText(error));
  }
}

async function auditRound(admin: SupabaseClient, token: string, deadline: number) {
  const summary = { checked: 0, different: 0, limited: false };
  const { data: products, error } = await admin.rpc("next_olist_price_audit_products", { p_limit: AUDIT_PRODUCTS_PER_RUN });
  if (error) throw new Error(error.message);
  const productRows = (products ?? []) as Array<{ shopify_product_id: string; checked_at: string | null }>;
  if (!productRows.length) return summary;
  const ids = productRows.map((row) => row.shopify_product_id);
  const data = await shopifyAdmin<{ nodes?: Array<{ id?: string; variants?: { nodes?: Array<{ id: string; sku: string | null; price: string }> } } | null> }>(
    `query($ids: [ID!]!){ nodes(ids: $ids){ ... on Product { id variants(first: 50){ nodes { id sku price } } } } }`,
    { ids },
  );
  const variantsByProduct = new Map<string, Array<{ id: string; sku: string | null; price: string }>>();
  for (const node of data.nodes ?? []) if (node?.id) variantsByProduct.set(node.id, node.variants?.nodes ?? []);
  const variantIds = [...variantsByProduct.values()].flat().map((variant) => variant.id);

  const previous = new Map<string, Record<string, unknown>>();
  const customers = new Map<string, number>();
  if (variantIds.length) {
    const [auditResult, customerResult] = await Promise.all([
      // leitura-limitada: variantes de até 5 produtos (50 por produto).
      admin.from("olist_price_audit").select("*").in("shopify_variant_id", variantIds),
      // leitura-limitada: variantes de até 5 produtos (50 por produto).
      admin.from("customer_prices").select("shopify_variant_id,price").in("shopify_variant_id", variantIds),
    ]);
    if (auditResult.error || customerResult.error) throw new Error("Falha ao ler a conferência de preços");
    for (const row of auditResult.data ?? []) previous.set(row.shopify_variant_id, row);
    for (const row of customerResult.data ?? []) customers.set(row.shopify_variant_id, Number(row.price));
  }

  let budget = AUDIT_VARIANTS_PER_RUN;
  for (const product of productRows) {
    const variants = variantsByProduct.get(product.shopify_product_id) ?? [];
    const due = variants.filter((variant) => {
      const last = previous.get(variant.id)?.checked_at as string | undefined;
      return !last || !product.checked_at || Date.parse(last) <= Date.parse(product.checked_at);
    });
    let finished = true;
    for (const variant of due) {
      if (budget <= 0 || Date.now() > deadline) {
        finished = false;
        break;
      }
      const sku = String(variant.sku ?? "").trim();
      const site: SiteVariant = {
        productId: product.shopify_product_id,
        variantId: variant.id,
        sku,
        sitePrice: positive(customers.get(variant.id)) ?? positive(variant.price),
        skuVariantCount: Math.max(await shopifySkuCount(sku), 1),
        audience: "cliente",
        cost: null,
      };
      let audit;
      try {
        audit = await auditVariantPrice(site, { findBySku: (value) => findOlistProductsBySku(value, token) });
      } catch (auditError) {
        if (isOlistRateLimitError(auditError)) {
          summary.limited = true;
          return summary;
        }
        throw auditError;
      }
      budget -= 1;
      const before = previous.get(variant.id);
      let status = audit.reason === "igual" ? "ok" : "diff";
      if (status === "diff" && before && ["dismissed", "held", "queued"].includes(String(before.status))) {
        const sameSite = sameOrBothEmpty(positive(before.noted_site_price ?? before.site_price), audit.sitePrice);
        const sameOlist = sameOrBothEmpty(positive(before.noted_olist_price ?? before.olist_price), audit.olistPrice);
        // "held" vale até o preço do SITE mudar; os outros, até qualquer um dos dois mudar.
        if (sameSite && (before.status === "held" || sameOlist)) status = String(before.status);
      }
      const keep = status !== "ok" && status !== "diff";
      const { error: saveError } = await admin.from("olist_price_audit").upsert({
        shopify_variant_id: variant.id,
        shopify_product_id: product.shopify_product_id,
        sku,
        olist_product_id: audit.olistProductId,
        site_price: audit.sitePrice,
        olist_price: audit.olistPrice,
        difference: audit.difference,
        reason: keep ? String(before?.reason ?? audit.reason) : audit.reason,
        status,
        noted_site_price: keep ? before?.noted_site_price ?? null : null,
        noted_olist_price: keep ? before?.noted_olist_price ?? null : null,
        checked_at: new Date().toISOString(),
      });
      if (saveError) throw new Error(saveError.message);
      summary.checked += 1;
      if (status === "diff") summary.different += 1;
    }
    if (!finished) break;
    const { error: productError } = await admin.from("olist_price_audit_products")
      .upsert({ shopify_product_id: product.shopify_product_id, checked_at: new Date().toISOString() });
    if (productError) throw new Error(productError.message);
  }
  return summary;
}

async function run(admin: SupabaseClient) {
  const token = Deno.env.get("OLIST_API_TOKEN") || Deno.env.get("TINY_API_TOKEN") || "";
  if (!token) return jsonResponse({ ok: false, version: FUNCTIONS_VERSION, error: "OLIST_API_TOKEN não configurado" });
  setOlistCallPriority("background");
  const startedAt = Date.now();
  const deadline = startedAt + RUN_BUDGET_MS;

  const { data: settings, error: settingsError } = await admin.from("olist_price_settings")
    .select("auto_enabled,max_auto_change_percent,audit_enabled").eq("id", true).maybeSingle();
  if (settingsError) throw new Error(settingsError.message);
  // Sem a linha de configuração vale o mais seguro: tudo desligado.
  const autoEnabled = settings?.auto_enabled === true;
  const auditEnabled = settings?.audit_enabled === true;
  const maxAutoChangePercent = Number(settings?.max_auto_change_percent ?? 0);

  const { data: claimed, error: claimError } = await admin.rpc("claim_olist_price_push", {
    p_limit: ROWS_PER_RUN,
    p_include_pending: autoEnabled,
  });
  if (claimError) throw new Error(claimError.message);
  const rows = (claimed ?? []) as QueueRow[];
  const counts: Record<string, number> = {};
  let limited = false;

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (limited || Date.now() > deadline) {
      await release(admin, row);
      counts.released = (counts.released ?? 0) + 1;
      continue;
    }
    const deps: PushDeps = {
      autoEnabled,
      maxAutoChangePercent,
      readSite: (variantId) => readSiteVariant(admin, variantId),
      findBySku: (sku) => findOlistProductsBySku(sku, token),
      getProduct: (id) => getOlistProductPrice(id, token),
      updatePrice: (id, price) => updateOlistSalePrice(id, price, token),
      saveBefore: (patch) => updateRow(admin, row.id, { ...patch }),
    };
    try {
      const outcome = row.status === "check"
        ? await runPriceCheck(row, deps)
        // Só é `approved` quem foi pego nesse estado; qualquer outra coisa
        // segue a regra mais restrita (precisa da chave automática).
        : await runPricePush(row, row.claimed_from === "approved" ? "approved" : "pending", deps);
      await settle(admin, row, outcome, autoEnabled);
      counts[outcome.status] = (counts[outcome.status] ?? 0) + 1;
    } catch (error) {
      if (isOlistRateLimitError(error)) {
        // Limite cheio: para e continua na próxima rodada.
        limited = true;
        await release(admin, row);
        counts.released = (counts.released ?? 0) + 1;
        continue;
      }
      console.error("[olist-price-push] linha", row.id, errorText(error));
      const giveUp = row.attempts >= PUSH_MAX_ATTEMPTS;
      await updateRow(admin, row.id, {
        status: giveUp ? "error" : row.status === "check" ? "check" : (row.claimed_from ?? "pending"),
        reason: `falha na rodada: ${errorText(error)}`,
        next_attempt_at: giveUp ? null : new Date(Date.now() + RETRY_MINUTES * 60_000).toISOString(),
        done_at: giveUp ? new Date().toISOString() : null,
      }).catch((updateError) => console.error("[olist-price-push] registrar falha", row.id, errorText(updateError)));
      counts.failed = (counts.failed ?? 0) + 1;
    }
  }

  let audit: Record<string, unknown> = { skipped: auditEnabled ? "sem espaço na rodada" : "desligada" };
  if (auditEnabled && !limited && rows.length < ROWS_PER_RUN && Date.now() < deadline) {
    try {
      audit = await auditRound(admin, token, deadline);
    } catch (error) {
      console.error("[olist-price-push] conferência", errorText(error));
      audit = { error: errorText(error) };
    }
  }

  const result = { ok: true, version: FUNCTIONS_VERSION, autoEnabled, auditEnabled, claimed: rows.length, counts, limited, audit };
  const { error: stateError } = await admin.from("olist_sync_state").upsert({
    key: "price_push_run",
    value: new Date().toISOString(),
    details: { ...result, durationMs: Date.now() - startedAt },
    updated_at: new Date().toISOString(),
  });
  if (stateError) console.error("[olist-price-push] estado", stateError.message);
  return jsonResponse(result);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (error: string) => jsonResponse({ ok: false, version: FUNCTIONS_VERSION, error });

async function adminAction(admin: SupabaseClient, action: string, body: Body, userId: string) {
  if (action === "approve" || action === "refuse" || action === "revert") {
    const id = String(body.id ?? "");
    if (!UUID.test(id)) return errorResponse("Item inválido", 400);
    const { data: row, error } = await admin.from("olist_price_push").select("*").eq("id", id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) return fail("Item não encontrado.");

    if (action === "approve") {
      if (!["review", "error"].includes(row.status)) return fail("Este item não está aguardando decisão.");
      // Aprova exatamente o que está na tela: se o preço do site ou o da Olist
      // mudar até o envio, a linha volta para revisão em vez de gravar.
      const { data: updated, error: updateError } = await admin.from("olist_price_push").update({
        status: "approved",
        claimed_from: null,
        approved_by: userId,
        attempts: 0,
        next_attempt_at: null,
        done_at: null,
        reason: null,
        expected_site_price: row.origin === "revert" ? null : row.site_price,
        expected_olist_price: row.olist_price_before,
      }).eq("id", id).in("status", ["review", "error"]).select("id").maybeSingle();
      if (updateError) {
        return fail(updateError.code === "23505"
          ? "Já existe uma mudança aberta para este produto."
          : "Não foi possível aprovar.");
      }
      if (!updated) return fail("Este item mudou. Atualize a lista.");
      return jsonResponse({ ok: true, version: FUNCTIONS_VERSION });
    }

    if (action === "refuse") {
      const { data: updated, error: updateError } = await admin.from("olist_price_push").update({
        status: "undone",
        reason: "Recusado no painel",
        next_attempt_at: null,
        done_at: new Date().toISOString(),
      }).eq("id", id).in("status", ["review", "error", "pending", "approved"]).select("id").maybeSingle();
      if (updateError) throw new Error(updateError.message);
      if (!updated) return fail("Este item não pode mais ser recusado.");
      return jsonResponse({ ok: true, version: FUNCTIONS_VERSION });
    }

    // Voltar ao preço anterior: única exceção à regra de usar o preço do site.
    const before = positive(row.olist_price_before);
    const after = positive(row.olist_price_after);
    if (row.status !== "done" || row.origin === "revert" || before === null || after === null || samePrice(before, after)) {
      return fail("Este envio não tem preço anterior para restaurar.");
    }
    const { data: newer, error: newerError } = await admin.from("olist_price_push").select("id")
      .eq("shopify_variant_id", row.shopify_variant_id).gt("created_at", row.created_at)
      .in("status", ["done", "pending", "approved", "processing", "review"]).limit(1).maybeSingle();
    if (newerError) throw new Error(newerError.message);
    if (newer) return fail("Há uma mudança mais nova para este produto.");
    const { data: queued, error: queueError } = await admin.rpc("enqueue_olist_price_push", {
      p_product: row.shopify_product_id,
      p_variant: row.shopify_variant_id,
      p_sku: row.sku,
      p_site_price: before,
      p_status: "approved",
      p_origin: "revert",
      p_expected_site: null,
      p_expected_olist: after,
      p_approved_by: userId,
    });
    if (queueError) throw new Error(queueError.message);
    if (!queued) return fail("Este produto está sendo enviado agora. Tente de novo em instantes.");
    return jsonResponse({ ok: true, version: FUNCTIONS_VERSION });
  }

  if (action === "approve_difference" || action === "dismiss_difference") {
    const variantId = String(body.variantId ?? "");
    if (!variantId.startsWith("gid://shopify/ProductVariant/")) return errorResponse("Variante inválida", 400);
    const { data: audit, error } = await admin.from("olist_price_audit").select("*")
      .eq("shopify_variant_id", variantId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!audit || audit.status !== "diff") return fail("Esta diferença não está mais aberta.");
    if (action === "approve_difference") {
      if (audit.reason !== "diferente" || positive(audit.site_price) === null) {
        return fail("Só é possível enviar quando o produto foi achado na Olist com preço diferente.");
      }
      const { data: queued, error: queueError } = await admin.rpc("enqueue_olist_price_push", {
        p_product: audit.shopify_product_id,
        p_variant: variantId,
        p_sku: audit.sku,
        p_site_price: audit.site_price,
        p_status: "approved",
        p_origin: "audit",
        p_expected_site: audit.site_price,
        p_expected_olist: audit.olist_price,
        p_approved_by: userId,
      });
      if (queueError) throw new Error(queueError.message);
      if (!queued) return fail("Este produto está sendo enviado agora. Tente de novo em instantes.");
    }
    const { error: updateError } = await admin.from("olist_price_audit").update({
      status: action === "approve_difference" ? "queued" : "dismissed",
      noted_site_price: audit.site_price,
      noted_olist_price: audit.olist_price,
    }).eq("shopify_variant_id", variantId);
    if (updateError) throw new Error(updateError.message);
    return jsonResponse({ ok: true, version: FUNCTIONS_VERSION });
  }

  if (action === "check") {
    const items = Array.isArray(body.items) ? body.items as Array<Record<string, unknown>> : [];
    if (items.length < 1 || items.length > 50 || !items.every((item) =>
      String(item?.variantId ?? "").startsWith("gid://shopify/ProductVariant/") &&
      (item.productId === undefined || String(item.productId).startsWith("gid://shopify/Product/")))) {
      return errorResponse("Envie de 1 a 50 variantes válidas", 400);
    }
    for (const item of items) {
      const { error } = await admin.rpc("enqueue_olist_price_push", {
        p_product: item.productId ? String(item.productId) : null,
        p_variant: String(item.variantId),
        p_sku: null,
        p_site_price: null,
        p_status: "check",
        p_origin: "check",
      });
      if (error) throw new Error(error.message);
    }
    return jsonResponse({ ok: true, version: FUNCTIONS_VERSION, queued: items.length });
  }

  return errorResponse("Ação inválida", 400);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeadersWith("x-cron-worker-token") });
  if (req.method !== "POST") return errorResponse("Método não permitido", 405);

  // Mesma autorização de asaas-process-events: service role ou a credencial do
  // agendamento. Nunca grava em log nem devolve a credencial.
  const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const cronReceived = req.headers.get("x-cron-worker-token") || "";
  let workerAuthorized = Boolean(serviceRole && timingSafeEqual(serviceRole, bearer));
  if (!workerAuthorized && cronReceived.length >= 32) {
    const authClient = createClient(Deno.env.get("SUPABASE_URL")!, serviceRole);
    const { data: cred } = await authClient.from("cron_worker_credentials")
      .select("token").eq("id", true).maybeSingle();
    const cronExpected = String(cred?.token || "");
    workerAuthorized = cronExpected.length >= 32 && timingSafeEqual(cronExpected, cronReceived);
  }
  let adminUserId: string | null = null;
  if (!workerAuthorized) {
    const auth = await requireAdmin(req);
    if (!auth.ok) return auth.response;
    adminUserId = auth.auth.userId;
  }

  const body = await req.json().catch(() => ({})) as Body;
  const action = typeof body.action === "string" ? body.action : "run";
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceRole);
  try {
    if (action === "run") return await run(admin);
    // As decisões (aprovar, recusar, voltar) sempre têm um admin identificado.
    if (!adminUserId) return errorResponse("Ação restrita a administradores", 403);
    return await adminAction(admin, action, body, adminUserId);
  } catch (error) {
    console.error("[olist-price-push]", action, errorText(error));
    return jsonResponse({ ok: false, version: FUNCTIONS_VERSION, error: "Não foi possível concluir a operação." });
  }
});
