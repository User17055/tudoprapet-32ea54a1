// Fila "preço de plano do site -> lista Plano São Francisco (1871) da Olist" (30/12/2026).
//
// Nasce desligada (olist_plan_settings): com plan_auto_enabled false e
// list_write_mode 'off' responde na hora, sem chamar a Olist. Só grava na lista
// 1871 (constante de código), um PUT por rodada, com cópia da lista antes e
// conferência de todas as exceções depois. Nunca toca na lista Franqueados.
//
// Quem chama: a rotina de 10 min (service role, depois da fila de venda e
// antes do estoque), a credencial do agendamento e o painel (admin).

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";
import { requireAdmin } from "../_shared/auth.ts";
import { corsHeadersWith, errorResponse, FUNCTIONS_VERSION, jsonResponse } from "../_shared/cors.ts";
import { isOlistRateLimitError, normalizeSku } from "../_shared/olist-core.ts";
import { loadSubscriberMarginRules } from "../_shared/olist-cost-apply.ts";
import {
  fetchOlistCatalogPage,
  fetchOlistPriceListExceptionsPage,
  findOlistProductsBySku,
  getOlistProductPrice,
  setOlistCallPriority,
} from "../_shared/olist.ts";
import {
  isOlistV3AuthError,
  type ListWriteMode,
  listPutBody,
  listWriteAllowed,
  needsTokenRefresh,
  PLAN_LIST_ID,
  PLAN_MAX_ATTEMPTS,
  type PlanKind,
  type PlanList,
  type PlanOutcome,
  type PlanRow,
  type PlanSite,
  PROBE_LIST_NAME,
  runPlanRound,
  samePlanPrice,
  subscriberMarginInfo,
} from "../_shared/olist-plan.ts";
import { createV3PriceList, putV3PriceList, readV3PriceList, refreshV3Tokens, v3Client, v3Credentials } from "../_shared/olist-v3.ts";
import { ADMIN_API, shopifyAdminToken } from "../_shared/shopify.ts";
import { timingSafeEqual } from "../_shared/webhook.ts";

const ROWS_PER_RUN = 20;
const RETRY_MINUTES = 10;
const BACKUPS_KEPT = 30;

type Body = Record<string, unknown>;
type QueueRow = PlanRow & { status: string; claimed_from: string | null };

const positive = (value: unknown): number | null => {
  const number = Number(value);
  return value !== null && value !== undefined && Number.isFinite(number) && number > 0 ? number : null;
};
const errorText = (error: unknown) => error instanceof Error ? error.message : "Erro inesperado";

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

/** Preço de plano, origem, público, custo, margem e SKU da variante, lidos na hora. */
async function readPlanSite(admin: SupabaseClient, variantId: string): Promise<PlanSite | null> {
  if (!variantId.startsWith("gid://shopify/ProductVariant/")) return null;
  const data = await shopifyAdmin<{ node?: { id?: string; sku?: string | null; price?: string; product?: { id?: string } } | null }>(
    `query($id: ID!){ node(id: $id){ ... on ProductVariant { id sku price product { id } } } }`,
    { id: variantId },
  );
  const node = data.node;
  if (!node?.id || !node.product?.id) return null;
  const productId = node.product.id;
  const sku = String(node.sku ?? "").trim();
  const wanted = normalizeSku(sku);
  const [plan, audience, cost, customer, sameSku, rules] = await Promise.all([
    admin.from("subscriber_prices").select("subscriber_price,price_origin").eq("shopify_variant_id", variantId).maybeSingle(),
    admin.from("product_audience").select("audience").eq("shopify_product_id", productId).maybeSingle(),
    admin.from("product_costs").select("cost").eq("shopify_variant_id", variantId).maybeSingle(),
    admin.from("customer_prices").select("price").eq("shopify_variant_id", variantId).maybeSingle(),
    wanted
      ? shopifyAdmin<{ productVariants?: { nodes?: Array<{ sku: string | null }> } }>(
        `query($q: String!){ productVariants(first: 25, query: $q){ nodes { sku } } }`,
        { q: `sku:"${sku.replace(/["\\]/g, "\\$&")}"` },
      )
      : Promise.resolve({ productVariants: { nodes: [] } }),
    loadSubscriberMarginRules(admin, [productId]),
  ]);
  if (plan.error || audience.error || cost.error || customer.error) throw new Error("Falha ao ler os valores do site");
  const count = (sameSku.productVariants?.nodes ?? []).filter((entry) => normalizeSku(entry.sku) === wanted).length;
  return {
    productId,
    variantId,
    sku,
    skuVariantCount: Math.max(count, 1),
    audience: audience.data?.audience ?? null,
    cost: positive(cost.data?.cost),
    planPrice: positive(plan.data?.subscriber_price),
    priceOrigin: plan.data?.price_origin ?? null,
    marginDefined: subscriberMarginInfo(productId, rules.categories, rules.links, rules.rules).defined,
    salePrice: positive(customer.data?.price) ?? positive(node.price),
  };
}

async function updateRow(admin: SupabaseClient, id: string, fields: Record<string, unknown>) {
  const { error } = await admin.from("olist_plan_push").update(fields).eq("id", id);
  if (error) throw new Error(`Falha ao gravar a fila do plano: ${error.message}`);
}

/** Devolve a linha à fila sem contar tentativa. */
async function release(admin: SupabaseClient, row: QueueRow) {
  await updateRow(admin, row.id, {
    status: row.claimed_from ?? "pending",
    attempts: Math.max(0, row.attempts - 1),
    next_attempt_at: null,
  }).catch((error) => console.error("[olist-plan-push] devolver linha", row.id, errorText(error)));
}

async function settle(admin: SupabaseClient, row: QueueRow, outcome: PlanOutcome, autoEnabled: boolean) {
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
    reason: outcome.reason.slice(0, 900),
    next_attempt_at: null,
    done_at: outcome.status === "review" ? null : new Date().toISOString(),
  });
  if (outcome.status !== "done" || row.origin === "revert" || !autoEnabled) return;
  // Uma mudança que chegou durante o envio não pôde entrar na fila (a linha
  // estava em processamento). Confere e, se mudou, abre outra.
  try {
    const { data } = await admin.from("subscriber_prices").select("subscriber_price,price_origin")
      .eq("shopify_variant_id", row.shopify_variant_id).maybeSingle();
    const current = positive(data?.subscriber_price);
    if (current !== null && data?.price_origin !== "olist" && !samePlanPrice(current, outcome.patch.plan_price ?? null)) {
      await admin.rpc("enqueue_olist_plan_push", {
        p_product: outcome.patch.shopify_product_id ?? row.shopify_product_id,
        p_variant: row.shopify_variant_id,
        p_sku: outcome.patch.sku ?? row.sku,
        p_plan_price: current,
        p_status: "pending",
        p_origin: "recheck",
        p_expected_site: current,
        p_expected_olist: outcome.patch.olist_price_after ?? null,
      });
    }
  } catch (error) {
    console.error("[olist-plan-push] conferir mudança durante o envio", errorText(error));
  }
}

/** Contagem das exceções da lista pela v2, todas as páginas. */
async function countExceptionsV2(token: string, listId: string): Promise<number> {
  let total = 0;
  for (let page = 1; page <= 100; page += 1) {
    const result = await fetchOlistPriceListExceptionsPage(token, listId, page);
    total += result.exceptions.length;
    if (page >= result.totalPages) return total;
  }
  throw new Error("lista de preços maior que o esperado");
}

async function saveBackup(admin: SupabaseClient, list: PlanList) {
  const { error } = await admin.from("olist_plan_list_backup").insert({
    list_id: list.id,
    description: list.description,
    adjustment: list.adjustment,
    exception_count: list.exceptions.length,
    exceptions: list.exceptions,
  });
  if (error) throw new Error("falha ao salvar a cópia da lista; nada foi enviado");
  // Guarda as 30 últimas.
  const { data: old } = await admin.from("olist_plan_list_backup").select("id")
    .eq("list_id", list.id).order("created_at", { ascending: false }).range(BACKUPS_KEPT, BACKUPS_KEPT + 99);
  if (old?.length) {
    const { error: pruneError } = await admin.from("olist_plan_list_backup").delete().in("id", old.map((row) => row.id));
    if (pruneError) console.error("[olist-plan-push] limpar cópias antigas", pruneError.message);
  }
}

async function saveState(admin: SupabaseClient, details: Record<string, unknown>) {
  const { error } = await admin.from("olist_sync_state").upsert({
    key: "plan_push_run",
    value: new Date().toISOString(),
    details,
    updated_at: new Date().toISOString(),
  });
  if (error) console.error("[olist-plan-push] estado", error.message);
}

async function run(admin: SupabaseClient) {
  const startedAt = Date.now();
  const [settingsResult, tokenResult] = await Promise.all([
    admin.from("olist_plan_settings").select("plan_auto_enabled,plan_max_auto_change_percent,list_write_mode").eq("id", true).maybeSingle(),
    admin.from("olist_oauth_tokens").select("status,refreshed_at").eq("id", true).maybeSingle(),
  ]);
  if (settingsResult.error || tokenResult.error) throw new Error("Falha ao ler a configuração do plano");
  // Sem a linha de configuração vale o mais seguro: tudo desligado.
  const autoEnabled = settingsResult.data?.plan_auto_enabled === true;
  const mode = settingsResult.data?.list_write_mode;
  const writeMode: ListWriteMode = mode === "partial" || mode === "full" ? mode : "off";
  const maxAutoChangePercent = Number(settingsResult.data?.plan_max_auto_change_percent ?? 0);
  const configured = v3Credentials() !== null;
  let connection = configured ? String(tokenResult.data?.status ?? "disconnected") : "não configurado";
  const reply = (extra: Record<string, unknown>) =>
    jsonResponse({ ok: true, version: FUNCTIONS_VERSION, configured, connection, autoEnabled, writeMode, ...extra });

  // A conexão é mantida viva mesmo com o envio desligado: o par é renovado a
  // cada 3 h. Recusa vira "reconectar" e não se tenta de novo sozinho.
  if (configured && connection === "connected" && needsTokenRefresh(tokenResult.data?.refreshed_at ?? null)) {
    try {
      const outcome = await refreshV3Tokens(admin);
      if (outcome === "reconnect") connection = "reconnect";
    } catch (error) {
      console.error("[olist-plan-push] renovação", errorText(error));
    }
  }

  // Tudo desligado: responde na hora, sem pegar linhas nem chamar a Olist.
  if (writeMode === "off") return reply({ skipped: autoEnabled ? "gravação da lista desligada" : "desligado" });
  if (!configured) return reply({ skipped: "não configurado" });
  if (connection !== "connected") return reply({ skipped: "reconectar a conta da Olist" });
  const token = Deno.env.get("OLIST_API_TOKEN") || Deno.env.get("TINY_API_TOKEN") || "";
  if (!token) return reply({ skipped: "não configurado" });
  setOlistCallPriority("background");

  const { data: claimed, error: claimError } = await admin.rpc("claim_olist_plan_push", {
    p_limit: ROWS_PER_RUN,
    p_include_pending: autoEnabled,
  });
  if (claimError) throw new Error(claimError.message);
  const rows = (claimed ?? []) as QueueRow[];
  if (!rows.length) return reply({ claimed: 0 });

  const client = v3Client(admin);
  const counts: Record<string, number> = {};
  let limited = false;
  let alert: string | null = null;
  const settled = new Set<string>();
  try {
    const result = await runPlanRound(
      // Só é `approved` quem foi pego nesse estado; o resto segue a regra mais restrita.
      rows.map((row) => ({ row, kind: (row.claimed_from === "approved" ? "approved" : "pending") as PlanKind })),
      {
        listId: PLAN_LIST_ID,
        writeMode,
        autoEnabled,
        maxAutoChangePercent,
        readSite: (variantId) => readPlanSite(admin, variantId),
        findBySku: (sku) => findOlistProductsBySku(sku, token),
        getProduct: (id) => getOlistProductPrice(id, token),
        readList: () => readV3PriceList(client, PLAN_LIST_ID),
        countExceptionsV2: () => countExceptionsV2(token, PLAN_LIST_ID),
        saveBackup: (list) => saveBackup(admin, list),
        saveBefore: (rowId, patch) => updateRow(admin, rowId, { ...patch }),
        putList: (body) => putV3PriceList(client, PLAN_LIST_ID, body),
        disableWrites: async (message) => {
          const { error } = await admin.from("olist_plan_settings").update({
            plan_auto_enabled: false,
            list_write_mode: "off",
            alert: message.slice(0, 900),
            alert_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }).eq("id", true);
          if (error) console.error("[olist-plan-push] desligar o envio", error.message);
          console.error("[olist-plan-push] ENVIO DE PLANO DESLIGADO:", message);
        },
      },
    );
    alert = result.alert;
    for (const outcome of result.outcomes) {
      const row = rows.find((entry) => entry.id === outcome.rowId)!;
      await settle(admin, row, outcome, autoEnabled);
      settled.add(row.id);
      counts[outcome.status] = (counts[outcome.status] ?? 0) + 1;
    }
  } catch (error) {
    limited = isOlistRateLimitError(error);
    const stopped = limited || isOlistV3AuthError(error);
    if (!stopped) console.error("[olist-plan-push] rodada", errorText(error));
    for (const row of rows.filter((entry) => !settled.has(entry.id))) {
      // Limite cheio ou acesso recusado: nada foi enviado; volta sem contar tentativa.
      if (stopped) {
        await release(admin, row);
        counts.released = (counts.released ?? 0) + 1;
        continue;
      }
      const giveUp = row.attempts >= PLAN_MAX_ATTEMPTS;
      await updateRow(admin, row.id, {
        status: giveUp ? "error" : (row.claimed_from ?? "pending"),
        reason: `falha na rodada: ${errorText(error)}`.slice(0, 900),
        next_attempt_at: giveUp ? null : new Date(Date.now() + RETRY_MINUTES * 60_000).toISOString(),
        done_at: giveUp ? new Date().toISOString() : null,
      }).catch((updateError) => console.error("[olist-plan-push] registrar falha", row.id, errorText(updateError)));
      counts.failed = (counts.failed ?? 0) + 1;
    }
    if (isOlistV3AuthError(error)) connection = "acesso recusado";
  }
  const summary = { claimed: rows.length, counts, limited, alert };
  await saveState(admin, { ...summary, version: FUNCTIONS_VERSION, connection, autoEnabled, writeMode, durationMs: Date.now() - startedAt });
  return reply(summary);
}

/**
 * Teste do PUT numa lista separada: descobre se a Olist apaga as exceções
 * omitidas em `itens`. Nunca toca na 1871 nem na 1872. Só service role.
 */
async function listProbe(admin: SupabaseClient) {
  if (!v3Credentials()) return jsonResponse({ ok: false, version: FUNCTIONS_VERSION, error: "não configurado" });
  const token = Deno.env.get("OLIST_API_TOKEN") || Deno.env.get("TINY_API_TOKEN") || "";
  if (!token) return jsonResponse({ ok: false, version: FUNCTIONS_VERSION, error: "não configurado" });
  setOlistCallPriority("background");
  const client = v3Client(admin);
  const page = await fetchOlistCatalogPage(token, 1);
  const products = page.products.filter((product) => product.price !== null).slice(0, 3);
  if (products.length < 3) return jsonResponse({ ok: false, version: FUNCTIONS_VERSION, error: "Catálogo sem 3 produtos com preço." });
  const items = products.map((product) => ({ productId: product.id, price: product.price!, promoPrice: product.price! }));
  const base: PlanList = { id: "", description: PROBE_LIST_NAME, adjustment: 0, exceptions: [] };
  const listId = await createV3PriceList(client, listPutBody(base, items));
  if (!listWriteAllowed(listId, listId)) throw new Error("lista de teste não permitida");
  const before = await readV3PriceList(client, listId);
  const changed = { ...items[0], promoPrice: Math.round(items[0].price * 99) / 100 };
  await putV3PriceList(client, listId, listPutBody(before, [changed]));
  const after = await readV3PriceList(client, listId);
  return jsonResponse({
    ok: true,
    version: FUNCTIONS_VERSION,
    listId,
    sent: [changed.productId],
    before: before.exceptions.map((entry) => entry.productId),
    after: after.exceptions.map((entry) => entry.productId),
    putErasesOmittedItems: before.exceptions.some((entry) => !after.exceptions.some((now) => now.productId === entry.productId)),
    changedApplied: samePlanPrice(after.exceptions.find((entry) => entry.productId === changed.productId)?.promoPrice ?? null, changed.promoPrice),
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const done = () => jsonResponse({ ok: true, version: FUNCTIONS_VERSION });
const fail = (error: string) => jsonResponse({ ok: false, version: FUNCTIONS_VERSION, error });

async function adminAction(admin: SupabaseClient, action: string, body: Body, userId: string) {
  if (action !== "approve" && action !== "refuse" && action !== "revert") return errorResponse("Ação inválida", 400);
  const id = String(body.id ?? "");
  if (!UUID.test(id)) return errorResponse("Item inválido", 400);
  const { data: row, error } = await admin.from("olist_plan_push").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) return fail("Item não encontrado.");

  if (action === "approve") {
    // Aprova exatamente o que está na tela: se o preço do site ou o da Olist
    // mudar até o envio, a linha volta para revisão em vez de gravar.
    const { data: updated, error: updateError } = await admin.from("olist_plan_push").update({
      status: "approved",
      claimed_from: null,
      approved_by: userId,
      attempts: 0,
      next_attempt_at: null,
      done_at: null,
      reason: null,
      expected_site_price: row.origin === "revert" ? null : row.plan_price,
      expected_olist_price: row.olist_price_before,
    }).eq("id", id).in("status", ["review", "error"]).select("id").maybeSingle();
    if (updateError) {
      return fail(updateError.code === "23505" ? "Já existe uma mudança aberta para este produto." : "Não foi possível aprovar.");
    }
    return updated ? done() : fail("Este item não está aguardando decisão.");
  }

  if (action === "refuse") {
    const { data: updated, error: updateError } = await admin.from("olist_plan_push").update({
      status: "undone",
      reason: "Recusado no painel",
      next_attempt_at: null,
      done_at: new Date().toISOString(),
    }).eq("id", id).in("status", ["review", "error", "pending", "approved"]).select("id").maybeSingle();
    if (updateError) throw new Error(updateError.message);
    return updated ? done() : fail("Este item não pode mais ser recusado.");
  }

  // Voltar ao anterior. Sem exceção antes: o plano fica igual ao preço de
  // venda (plan_price nulo); a exceção nunca é excluída.
  const before = row.had_exception_before ? positive(row.olist_price_before) : null;
  const after = positive(row.olist_price_after);
  if (row.status !== "done" || row.origin === "revert" || after === null || samePlanPrice(before, after)) {
    return fail("Este envio não tem valor anterior para restaurar.");
  }
  const { data: newer, error: newerError } = await admin.from("olist_plan_push").select("id")
    .eq("shopify_variant_id", row.shopify_variant_id).gt("created_at", row.created_at)
    .in("status", ["done", "pending", "approved", "processing", "review"]).limit(1).maybeSingle();
  if (newerError) throw new Error(newerError.message);
  if (newer) return fail("Há uma mudança mais nova para este produto.");
  const { data: queued, error: queueError } = await admin.rpc("enqueue_olist_plan_push", {
    p_product: row.shopify_product_id,
    p_variant: row.shopify_variant_id,
    p_sku: row.sku,
    p_plan_price: before,
    p_status: "approved",
    p_origin: "revert",
    p_expected_site: null,
    p_expected_olist: after,
    p_approved_by: userId,
  });
  if (queueError) throw new Error(queueError.message);
  return queued ? done() : fail("Este produto está sendo enviado agora. Tente de novo em instantes.");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeadersWith("x-cron-worker-token") });
  if (req.method !== "POST") return errorResponse("Método não permitido", 405);

  // Mesma autorização de olist-price-push: service role, credencial do
  // agendamento ou admin. Nunca grava em log nem devolve a credencial.
  const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const cronReceived = req.headers.get("x-cron-worker-token") || "";
  const isServiceRole = Boolean(serviceRole && timingSafeEqual(serviceRole, bearer));
  let workerAuthorized = isServiceRole;
  if (!workerAuthorized && cronReceived.length >= 32) {
    const authClient = createClient(Deno.env.get("SUPABASE_URL")!, serviceRole);
    const { data: cred } = await authClient.from("cron_worker_credentials").select("token").eq("id", true).maybeSingle();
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
    if (action === "list_probe") {
      if (!isServiceRole) return errorResponse("Ação restrita", 403);
      return await listProbe(admin);
    }
    if (!adminUserId) return errorResponse("Ação restrita a administradores", 403);
    return await adminAction(admin, action, body, adminUserId);
  } catch (error) {
    console.error("[olist-plan-push]", action, errorText(error));
    return jsonResponse({
      ok: false,
      version: FUNCTIONS_VERSION,
      error: isOlistRateLimitError(error)
        ? "A Olist está no limite de consultas agora. Tente de novo em um minuto."
        : "Não foi possível concluir a operação.",
    });
  }
});
