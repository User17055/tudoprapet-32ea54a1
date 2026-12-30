// Estoque Olist = Shopify (30/12/2026). A Olist manda no saldo.
//
// SÓ LEITURA na Olist e na Shopify, sempre, com uma única exceção: uma correção
// `approved` em stock_corrections grava o disponível na Shopify. Correção só
// existe por decisão de um admin ou, com fix_enabled E balance_field, quando a
// sobra é exatamente a de uma reserva vencida. Nada aqui grava na Olist.
//
// Nasce desligada (stock_settings). Quem chama: a rotina de 10 min (service
// role, depois da fila de preços), public.invoke_stock_audit /
// start_stock_sweep (x-cron-worker-token) e o Admin > Estoque (admin).

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";
import { requireAdmin } from "../_shared/auth.ts";
import { corsHeadersWith, errorResponse, FUNCTIONS_VERSION, jsonResponse } from "../_shared/cors.ts";
import {
  findOlistCatalogProductsBySku,
  getOlistStock,
  normalizeSku,
  OlistNotFoundError,
  OlistRateLimitError,
  setOlistCallPriority,
} from "../_shared/olist.ts";
import {
  listActiveVariantIds,
  readShopifyVariantStock,
  setShopifyAvailable,
  shopifySkuVariantCount,
} from "../_shared/shopify-inventory.ts";
import {
  type BalanceField,
  canUndoCorrection,
  classifyStock,
  type CorrectionDeps,
  type CorrectionRow,
  isOlistRateLimitError,
  olistBalance,
  type OlistMatch,
  type OlistStockValues,
  pickOlistStockProduct,
  runStockCorrection,
  shouldAutoCorrect,
} from "../_shared/stock-audit.ts";
import { timingSafeEqual } from "../_shared/webhook.ts";

const VARIANTS_PER_ROUND = 8;
const DISCOVER_PER_ROUND = 3;
const RUN_BUDGET_MS = 90_000;
const LOCK_SECONDS = 150;
const MAX_SWEEP_ROUNDS = 200;
const RECENT_SALE_MINUTES = 15;
const DAY_MS = 24 * 60 * 60_000;
const CLOSED_SESSION_STATUSES = ["cancelled", "expired", "failed"];

type Body = Record<string, unknown>;
interface Settings {
  read_enabled: boolean;
  cancel_twins_enabled: boolean;
  fix_enabled: boolean;
  balance_field: BalanceField | null;
  sweep_started_at: string | null;
  sweep_finished_at: string | null;
  sweep_rounds: number;
  sweep_cursor: string | null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const errorText = (error: unknown) => error instanceof Error ? error.message : "Erro inesperado";
const itemsJson = (variantId: string) => JSON.stringify([{ variantId }]);

function quantityOf(items: unknown, variantId: string): number {
  if (!Array.isArray(items)) return 0;
  return items.reduce((sum, item) =>
    item?.variantId === variantId ? sum + (Number(item.quantity) || 0) : sum, 0);
}

async function loadSettings(admin: SupabaseClient): Promise<Settings> {
  const { data, error } = await admin.from("stock_settings")
    .select("read_enabled,cancel_twins_enabled,fix_enabled,balance_field,sweep_started_at,sweep_finished_at,sweep_rounds,sweep_cursor")
    .eq("id", true).maybeSingle();
  if (error) throw new Error(error.message);
  // Sem a linha de configuração vale o mais seguro: tudo desligado.
  return {
    read_enabled: data?.read_enabled === true,
    cancel_twins_enabled: data?.cancel_twins_enabled === true,
    fix_enabled: data?.fix_enabled === true,
    balance_field: data?.balance_field === "saldo" || data?.balance_field === "disponivel" ? data.balance_field : null,
    sweep_started_at: data?.sweep_started_at ?? null,
    sweep_finished_at: data?.sweep_finished_at ?? null,
    sweep_rounds: Number(data?.sweep_rounds) || 0,
    sweep_cursor: data?.sweep_cursor ?? null,
  };
}

/** Reserva ativa, venda recente sem pedido na Olist ou cópia de franquia em aberto. */
async function waitingInfo(admin: SupabaseClient, variantId: string): Promise<{ reason: string | null; siteReserved: number }> {
  const now = new Date().toISOString();
  const recent = new Date(Date.now() - RECENT_SALE_MINUTES * 60_000).toISOString();
  const contains = itemsJson(variantId);
  const [reserved, sold, twins, openOrders] = await Promise.all([
    admin.from("checkout_sessions").select("id,status,items_snapshot")
      .contains("items_snapshot", contains).gt("inventory_reserved_until", now).is("shopify_order_id", null).limit(50),
    admin.from("checkout_sessions").select("id")
      .contains("items_snapshot", contains).not("shopify_order_id", "is", null).is("olist_order_id", null)
      .gte("updated_at", recent).limit(1),
    admin.from("checkout_sessions").select("id")
      .contains("items_snapshot", contains).eq("olist_twin_status", "found").limit(1),
    admin.from("franchise_open_orders").select("id,items")
      .contains("items", contains).eq("status", "open").limit(50),
  ]);
  const failed = reserved.error || sold.error || twins.error || openOrders.error;
  if (failed) throw new Error(`Falha ao ler reservas do site: ${failed.message}`);
  const active = (reserved.data ?? []).filter((row) => !CLOSED_SESSION_STATUSES.includes(String(row.status)));
  const siteReserved = active.reduce((sum, row) => sum + quantityOf(row.items_snapshot, variantId), 0) +
    (openOrders.data ?? []).reduce((sum, row) => sum + quantityOf(row.items, variantId), 0);
  const reason = active.length || openOrders.data?.length
    ? "reserva ativa deste produto no site"
    : sold.data?.length
    ? `venda do site dos últimos ${RECENT_SALE_MINUTES} min ainda sem pedido na Olist`
    : twins.data?.length
    ? "cópia de pedido de franquia em aberto com este produto"
    : null;
  return { reason, siteReserved };
}

/** Unidades de reservas deste produto vencidas ou canceladas desde `since`. */
async function expiredReservedQuantity(admin: SupabaseClient, variantId: string, since: string): Promise<number> {
  const now = new Date().toISOString();
  const contains = itemsJson(variantId);
  const [expired, closed, openOrders] = await Promise.all([
    admin.from("checkout_sessions").select("id,items_snapshot")
      .contains("items_snapshot", contains).is("shopify_order_id", null)
      .gte("inventory_reserved_until", since).lte("inventory_reserved_until", now).limit(50),
    admin.from("checkout_sessions").select("id,items_snapshot")
      .contains("items_snapshot", contains).is("shopify_order_id", null)
      .not("inventory_reserved_until", "is", null).in("status", CLOSED_SESSION_STATUSES)
      .gte("updated_at", since).limit(50),
    admin.from("franchise_open_orders").select("id,items")
      .contains("items", contains).in("status", ["expired", "cancelled"]).gte("updated_at", since).limit(50),
  ]);
  const failed = expired.error || closed.error || openOrders.error;
  if (failed) throw new Error(`Falha ao ler reservas vencidas: ${failed.message}`);
  const sessions = new Map<string, unknown>();
  for (const row of [...(expired.data ?? []), ...(closed.data ?? [])]) sessions.set(row.id, row.items_snapshot);
  return [...sessions.values()].reduce((sum: number, items) => sum + quantityOf(items, variantId), 0) +
    (openOrders.data ?? []).reduce((sum, row) => sum + quantityOf(row.items, variantId), 0);
}

/** Produto da Olist do SKU: aproveita o retrato do catálogo quando o SKU é único nele. */
async function matchOlistProduct(admin: SupabaseClient, sku: string, token: string): Promise<OlistMatch> {
  const { data, error } = await admin.from("olist_product_snapshot")
    .select("olist_product_id,variation_type").eq("sku_key", normalizeSku(sku)).limit(5);
  if (error) throw new Error(error.message);
  if (data?.length === 1) {
    return pickOlistStockProduct([{ id: data[0].olist_product_id, variationType: data[0].variation_type }]);
  }
  const live = await findOlistCatalogProductsBySku(sku, token);
  return pickOlistStockProduct(live.map((product) => ({ id: product.id, variationType: product.variationType })));
}

/** Saldo ao vivo do produto ligado ao SKU; null quando não há par único. */
async function readOlistBySku(admin: SupabaseClient, sku: string, token: string): Promise<{ id: string; stock: OlistStockValues } | null> {
  const match = await matchOlistProduct(admin, sku, token);
  if (match.kind !== "one") return null;
  try {
    const stock = await getOlistStock(match.id, token);
    if (normalizeSku(stock.sku) && normalizeSku(stock.sku) !== normalizeSku(sku)) return null;
    return { id: match.id, stock };
  } catch (error) {
    if (error instanceof OlistNotFoundError) return null;
    throw error;
  }
}

type AuditOutcome = "ok" | "diff" | "problem" | "waiting" | "missing";

/** Lê uma variante nos dois lados e grava a leitura. Nunca grava saldo. */
async function auditVariant(admin: SupabaseClient, variantId: string, settings: Settings, token: string): Promise<AuditOutcome> {
  const before = await readShopifyVariantStock(variantId);
  if (!before) {
    await admin.from("stock_checks").delete().eq("shopify_variant_id", variantId);
    return "missing";
  }
  const sku = before.sku;
  const skuCount = normalizeSku(sku) ? Math.max(await shopifySkuVariantCount(sku), 1) : 0;
  let match: OlistMatch = { kind: "none" };
  let olistId: string | null = null;
  let olist: OlistStockValues | null = null;
  if (normalizeSku(sku) && skuCount === 1) {
    match = await matchOlistProduct(admin, sku, token);
    if (match.kind === "one") {
      olistId = match.id;
      try {
        const stock = await getOlistStock(match.id, token);
        if (normalizeSku(stock.sku) && normalizeSku(stock.sku) !== normalizeSku(sku)) match = { kind: "none" };
        else olist = stock;
      } catch (error) {
        // Produto do retrato que não existe mais: sem par. Outro erro sobe.
        if (!(error instanceof OlistNotFoundError)) throw error;
        match = { kind: "none" };
      }
    }
  }
  // Shopify de novo, logo depois da leitura da Olist.
  const after = await readShopifyVariantStock(variantId);
  const waiting = await waitingInfo(admin, variantId);

  const { data: previous } = await admin.from("stock_checks").select("status,checked_at")
    .eq("shopify_variant_id", variantId).maybeSingle();
  const since = previous?.status === "ok" && previous.checked_at
    ? previous.checked_at
    : new Date(Date.now() - DAY_MS).toISOString();
  const expired = await expiredReservedQuantity(admin, variantId, since);

  const result = classifyStock({
    sku,
    shopifySkuCount: skuCount,
    tracked: before.tracked,
    activeLocations: before.activeLocations,
    match,
    before: before.level,
    after: after?.level ?? null,
    olist,
    balanceField: settings.balance_field,
    waiting: waiting.reason,
    expiredReservedQuantity: expired,
  });
  const level = after?.level ?? before.level;
  const { error } = await admin.from("stock_checks").upsert({
    shopify_variant_id: variantId,
    shopify_product_id: before.productId,
    sku: sku || null,
    title: before.title || null,
    olist_product_id: match.kind === "one" ? olistId : null,
    olist_saldo: olist?.saldo ?? null,
    olist_reservado: olist?.saldoReservado ?? null,
    shopify_available: level?.available ?? null,
    shopify_committed: level?.committed ?? null,
    shopify_on_hand: level?.onHand ?? null,
    site_reserved: waiting.siteReserved,
    difference: result.difference,
    reason: result.status === "diff" && !settings.balance_field
      ? `${result.reason} (campo de saldo da Olist ainda não definido: comparado com o saldo físico)`
      : result.reason,
    status: result.status,
    cause: result.cause,
    cause_quantity: result.causeQuantity,
    checked_at: new Date().toISOString(),
  });
  if (error) throw new Error(`Falha ao gravar a leitura: ${error.message}`);

  // Correção automática: só a sobra exata de reserva vencida, com as duas chaves.
  if (level && shouldAutoCorrect(result, { fixEnabled: settings.fix_enabled, balanceField: settings.balance_field })) {
    const { error: insertError } = await admin.from("stock_corrections").insert({
      shopify_variant_id: variantId,
      sku: sku || null,
      value_before: level.available,
      value_after: result.olistValue,
      olist_value: result.olistValue,
      origin: "reserva_vencida",
      status: "approved",
      reason: result.reason,
    });
    // 23505: já existe uma correção aberta para a variante.
    if (insertError && insertError.code !== "23505") console.error("[stock-audit] propor correção", insertError.message);
  }
  if (result.status === "ok") return "ok";
  if (result.status === "aguardando") return "waiting";
  return result.status === "diff" || result.status === "olist_negativo" ? "diff" : "problem";
}

/** Uma variante com erro (Shopify fora, dado estranho) não derruba a rodada. */
async function safeAudit(admin: SupabaseClient, variantId: string, settings: Settings, token: string): Promise<AuditOutcome | "failed"> {
  try {
    return await auditVariant(admin, variantId, settings, token);
  } catch (error) {
    if (isOlistRateLimitError(error)) throw error;
    console.error("[stock-audit] variante", variantId, errorText(error));
    return "failed";
  }
}

function correctionDeps(admin: SupabaseClient, settings: Settings, token: string): CorrectionDeps {
  return {
    fixEnabled: settings.fix_enabled,
    balanceField: settings.balance_field,
    readShopify: (variantId) => readShopifyVariantStock(variantId),
    readOlist: async (sku) => (await readOlistBySku(admin, sku, token))?.stock ?? null,
    waitingReason: async (variantId) => (await waitingInfo(admin, variantId)).reason,
    setAvailable: (input) => setShopifyAvailable(input),
  };
}

/** Pega a correção (approved -> processing) e a executa. Devolve o estado final. */
async function processCorrection(admin: SupabaseClient, id: string, settings: Settings, token: string) {
  const { data: row, error } = await admin.from("stock_corrections")
    // `done_at` guarda o início enquanto processa, para achar correção interrompida.
    .update({ status: "processing", done_at: new Date().toISOString() })
    .eq("id", id).eq("status", "approved").select("*").maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) return null;
  try {
    const outcome = await runStockCorrection(row as CorrectionRow, correctionDeps(admin, settings, token));
    await admin.from("stock_corrections").update({
      status: outcome.status,
      reason: outcome.reason,
      done_at: outcome.status === "review" ? null : new Date().toISOString(),
    }).eq("id", id);
    return outcome;
  } catch (processError) {
    // Limite de chamadas na leitura: nada foi gravado, volta para a fila.
    const limited = isOlistRateLimitError(processError);
    await admin.from("stock_corrections").update({
      status: limited ? "approved" : "review",
      reason: limited ? row.reason : `conferência falhou antes de gravar: ${errorText(processError)}`,
      done_at: null,
    }).eq("id", id);
    if (limited) throw processError;
    return { status: "review" as const, reason: errorText(processError) };
  }
}

async function processApprovedCorrections(admin: SupabaseClient, settings: Settings, token: string, deadline: number) {
  const counts: Record<string, number> = {};
  // Interrompida no meio (function morreu): nunca tenta gravar de novo sozinha.
  await admin.from("stock_corrections").update({
    status: "review",
    reason: "interrompida durante a gravação: conferir o saldo na Shopify antes de aprovar de novo",
    done_at: null,
  }).eq("status", "processing").lt("done_at", new Date(Date.now() - 15 * 60_000).toISOString());
  const { data, error } = await admin.from("stock_corrections").select("id")
    .eq("status", "approved").order("created_at").limit(5);
  if (error) throw new Error(error.message);
  for (const row of data ?? []) {
    if (Date.now() > deadline) break;
    const outcome = await processCorrection(admin, row.id, settings, token);
    if (outcome) counts[outcome.status] = (counts[outcome.status] ?? 0) + 1;
  }
  return counts;
}

/** Variantes da rodada normal, na ordem de prioridade. */
async function pickRoundVariants(admin: SupabaseClient, state: Record<string, unknown>): Promise<{ ids: string[]; cursor: string | null }> {
  const now = Date.now();
  const dayAgo = new Date(now - DAY_MS).toISOString();
  const [expired, sold] = await Promise.all([
    admin.from("checkout_sessions").select("items_snapshot,inventory_reserved_until")
      .is("shopify_order_id", null).gte("inventory_reserved_until", dayAgo)
      .lte("inventory_reserved_until", new Date(now).toISOString())
      .order("inventory_reserved_until", { ascending: false }).limit(50),
    admin.from("checkout_sessions").select("items_snapshot,updated_at")
      .not("shopify_order_id", "is", null).gte("updated_at", dayAgo)
      .order("updated_at", { ascending: false }).limit(100),
  ]);
  if (expired.error || sold.error) throw new Error("Falha ao listar reservas e vendas recentes");
  const wanted = new Map<string, number>();
  const note = (items: unknown, at: string | null) => {
    if (!Array.isArray(items) || !at) return;
    for (const item of items) {
      const id = String(item?.variantId ?? "");
      if (id.startsWith("gid://shopify/ProductVariant/")) wanted.set(id, Math.max(wanted.get(id) ?? 0, Date.parse(at)));
    }
  };
  // 1. reservas vencidas ou canceladas; 2. SKUs vendidos nas últimas 24 h.
  for (const row of expired.data ?? []) note(row.items_snapshot, row.inventory_reserved_until);
  const first = [...wanted.keys()];
  for (const row of sold.data ?? []) note(row.items_snapshot, row.updated_at);
  const candidates = [...first, ...[...wanted.keys()].filter((id) => !first.includes(id))].slice(0, 200);

  const ids: string[] = [];
  if (candidates.length) {
    // leitura-limitada: no máximo 200 variantes candidatas da rodada.
    const { data: checks, error } = await admin.from("stock_checks").select("shopify_variant_id,checked_at")
      .in("shopify_variant_id", candidates);
    if (error) throw new Error(error.message);
    const checkedAt = new Map((checks ?? []).map((row) => [row.shopify_variant_id, Date.parse(row.checked_at)]));
    for (const id of candidates) {
      if (ids.length >= VARIANTS_PER_ROUND) break;
      if ((checkedAt.get(id) ?? 0) <= (wanted.get(id) ?? 0)) ids.push(id);
    }
  }

  // Variantes ainda nunca lidas (sem varredura inicial): poucas por rodada.
  let cursor = typeof state.listCursor === "string" ? state.listCursor : null;
  if (ids.length < VARIANTS_PER_ROUND) {
    const page = await listActiveVariantIds(cursor, 25);
    cursor = page.next;
    if (page.ids.length) {
      // leitura-limitada: uma página de 25 variantes.
      const { data: known, error } = await admin.from("stock_checks").select("shopify_variant_id")
        .in("shopify_variant_id", page.ids);
      if (error) throw new Error(error.message);
      const seen = new Set((known ?? []).map((row) => row.shopify_variant_id));
      const unseen = page.ids.filter((id) => !seen.has(id) && !ids.includes(id));
      ids.push(...unseen.slice(0, Math.min(DISCOVER_PER_ROUND, VARIANTS_PER_ROUND - ids.length)));
      // Página com variantes novas sobrando: volta nela na próxima rodada.
      if (unseen.length > DISCOVER_PER_ROUND) cursor = typeof state.listCursor === "string" ? state.listCursor : null;
    }
  }

  // 3. os conferidos há mais tempo.
  if (ids.length < VARIANTS_PER_ROUND) {
    const { data: oldest, error } = await admin.from("stock_checks").select("shopify_variant_id")
      .order("checked_at", { ascending: true }).limit(VARIANTS_PER_ROUND * 2);
    if (error) throw new Error(error.message);
    for (const row of oldest ?? []) {
      if (ids.length >= VARIANTS_PER_ROUND) break;
      if (!ids.includes(row.shopify_variant_id)) ids.push(row.shopify_variant_id);
    }
  }
  return { ids, cursor };
}

/** A fila de preços tem prioridade sobre a leitura de estoque. */
async function priceQueueBusy(admin: SupabaseClient): Promise<boolean> {
  const { data: price } = await admin.from("olist_price_settings").select("auto_enabled").eq("id", true).maybeSingle();
  const statuses = price?.auto_enabled === true ? ["approved", "processing", "pending"] : ["approved", "processing"];
  const { count, error } = await admin.from("olist_price_push").select("id", { count: "exact", head: true })
    .in("status", statuses).or(`next_attempt_at.is.null,next_attempt_at.lte.${new Date().toISOString()}`);
  if (error) return false;
  return (count ?? 0) > 0;
}

async function saveState(admin: SupabaseClient, details: Record<string, unknown>) {
  const { error } = await admin.from("olist_sync_state").upsert({
    key: "stock_audit_run",
    value: new Date().toISOString(),
    details,
    updated_at: new Date().toISOString(),
  });
  if (error) console.error("[stock-audit] estado", error.message);
}

async function runRound(admin: SupabaseClient, source: string) {
  const token = Deno.env.get("OLIST_API_TOKEN") || Deno.env.get("TINY_API_TOKEN") || "";
  const startedAt = Date.now();
  const deadline = startedAt + RUN_BUDGET_MS;
  const settings = await loadSettings(admin);
  const result: Record<string, unknown> = {
    version: FUNCTIONS_VERSION, source, readEnabled: settings.read_enabled, fixEnabled: settings.fix_enabled,
    balanceField: settings.balance_field,
  };
  if (!token) return { ...result, skipped: "OLIST_API_TOKEN não configurado" };

  const { data: claimed, error: lockError } = await admin.rpc("claim_stock_audit_run", { p_seconds: LOCK_SECONDS });
  if (lockError) throw new Error(lockError.message);
  if (!claimed) return { ...result, skipped: "outra rodada em andamento" };

  setOlistCallPriority("background");
  const sweeping = settings.read_enabled && Boolean(settings.sweep_started_at) && !settings.sweep_finished_at &&
    settings.sweep_rounds < MAX_SWEEP_ROUNDS;
  let limitedMs = 0;
  let sweepDone = false;
  const counts: Record<string, number> = {};
  const count = (key: string) => (counts[key] = (counts[key] ?? 0) + 1);
  try {
    const { data: previousState } = await admin.from("olist_sync_state").select("details")
      .eq("key", "stock_audit_run").maybeSingle();
    const state = (previousState?.details ?? {}) as Record<string, unknown>;
    let listCursor = typeof state.listCursor === "string" ? state.listCursor : null;

    if (await priceQueueBusy(admin)) {
      result.skipped = "fila de preços com itens: ela tem prioridade";
      limitedMs = 45_000;
    } else {
      try {
        // Correções aprovadas andam mesmo com a leitura desligada (decisão de admin).
        result.corrections = await processApprovedCorrections(admin, settings, token, deadline);

        if (!settings.read_enabled) {
          result.skipped = "leitura desligada";
        } else if (sweeping) {
          let cursor = settings.sweep_cursor;
          for (;;) {
            if (Date.now() > deadline) break;
            const page = await listActiveVariantIds(cursor, 50);
            let pending = page.ids;
            if (pending.length) {
              // leitura-limitada: uma página de 50 variantes.
              const { data: done, error } = await admin.from("stock_checks").select("shopify_variant_id")
                .in("shopify_variant_id", pending).gte("checked_at", settings.sweep_started_at!);
              if (error) throw new Error(error.message);
              const seen = new Set((done ?? []).map((row) => row.shopify_variant_id));
              pending = pending.filter((id) => !seen.has(id));
            }
            let finishedPage = true;
            for (const id of pending) {
              if (Date.now() > deadline) {
                finishedPage = false;
                break;
              }
              count(await safeAudit(admin, id, settings, token));
            }
            if (!finishedPage) break;
            cursor = page.next;
            await admin.from("stock_settings").update({ sweep_cursor: cursor }).eq("id", true);
            if (!cursor) {
              sweepDone = true;
              break;
            }
          }
        } else {
          const picked = await pickRoundVariants(admin, state);
          listCursor = picked.cursor;
          for (const id of picked.ids) {
            if (Date.now() > deadline) break;
            count(await safeAudit(admin, id, settings, token));
          }
        }
      } catch (error) {
        if (!isOlistRateLimitError(error)) throw error;
        // Limite cheio (checkout e fila de preços na frente): para e continua depois.
        limitedMs = Math.max(1_000, (error as OlistRateLimitError).waitMs);
        result.limited = true;
      }
    }

    result.counts = counts;
    result.mode = sweeping ? "varredura" : "normal";
    if (sweeping) {
      const rounds = settings.sweep_rounds + 1;
      await admin.from("stock_settings").update({
        sweep_rounds: rounds,
        ...(sweepDone ? { sweep_finished_at: new Date().toISOString(), sweep_cursor: null } : {}),
      }).eq("id", true);
      result.sweep = { round: rounds, finished: sweepDone, stopped: !sweepDone && rounds >= MAX_SWEEP_ROUNDS };
    }
    await saveState(admin, { ...result, listCursor, durationMs: Date.now() - startedAt });
  } catch (error) {
    console.error("[stock-audit] rodada", errorText(error));
    result.error = errorText(error);
    await saveState(admin, { ...result, counts, durationMs: Date.now() - startedAt });
  } finally {
    const { error } = await admin.from("stock_settings").update({ run_lock_until: null }).eq("id", true);
    if (error) console.error("[stock-audit] liberar trava", error.message);
  }

  // Varredura inicial: a function se chama de novo até acabar (no máximo 200 rodadas).
  if (sweeping && !sweepDone && settings.sweep_rounds + 1 < MAX_SWEEP_ROUNDS && !result.error) {
    if (limitedMs > 0) await sleep(Math.min(limitedMs, 45_000));
    const { error } = await admin.rpc("invoke_stock_audit");
    if (error) console.error("[stock-audit] continuar varredura", error.message);
  }
  return result;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ok = (extra: Record<string, unknown> = {}) => jsonResponse({ ok: true, version: FUNCTIONS_VERSION, ...extra });
const fail = (error: string) => jsonResponse({ ok: false, version: FUNCTIONS_VERSION, error });

async function adminAction(admin: SupabaseClient, action: string, body: Body, userId: string) {
  const settings = await loadSettings(admin);
  const token = Deno.env.get("OLIST_API_TOKEN") || Deno.env.get("TINY_API_TOKEN") || "";

  if (action === "settings") {
    const update: Record<string, unknown> = { updated_by: userId };
    for (const key of ["read_enabled", "cancel_twins_enabled", "fix_enabled"] as const) {
      if (body[key] !== undefined) {
        if (typeof body[key] !== "boolean") return errorResponse("Valor inválido", 400);
        update[key] = body[key];
      }
    }
    if (body.balance_field !== undefined) {
      if (body.balance_field !== null && body.balance_field !== "saldo" && body.balance_field !== "disponivel") {
        return errorResponse("Campo de saldo inválido", 400);
      }
      update.balance_field = body.balance_field;
    }
    if (Object.keys(update).length === 1) return errorResponse("Nada para alterar", 400);
    const { error } = await admin.from("stock_settings").update(update).eq("id", true);
    if (error) throw new Error(error.message);
    return ok();
  }

  if (action === "sweep") {
    if (!settings.read_enabled) return fail("Ligue a leitura de estoque antes de iniciar a varredura.");
    const { data, error } = await admin.rpc("start_stock_sweep");
    if (error) throw new Error(error.message);
    return ok({ message: data });
  }

  if (!token) return fail("A conexão com a Olist não está configurada.");
  setOlistCallPriority("background");

  if (action === "check_now" || action === "approve") {
    const variantId = String(body.variantId ?? "");
    if (!variantId.startsWith("gid://shopify/ProductVariant/")) return errorResponse("Variante inválida", 400);
    if (!settings.read_enabled) return fail("A leitura de estoque está desligada.");

    if (action === "check_now") {
      const outcome = await auditVariant(admin, variantId, settings, token);
      return ok({ outcome });
    }

    if (!settings.balance_field) return fail("Defina antes qual número da Olist vale como saldo.");
    // Aprova o que está na tela: a leitura gravada. Na hora de gravar tudo é
    // relido; se qualquer valor mudou, a correção volta para revisão.
    const { data: check, error } = await admin.from("stock_checks").select("*")
      .eq("shopify_variant_id", variantId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!check || check.status !== "diff" || check.olist_saldo === null || check.shopify_available === null) {
      return fail("Este produto não tem uma diferença que possa ser corrigida. Confira de novo.");
    }
    const target = olistBalance(
      { saldo: Number(check.olist_saldo), saldoReservado: Number(check.olist_reservado ?? 0) },
      settings.balance_field,
    );
    if (!Number.isInteger(target) || target < 0) return fail("O saldo da Olist é negativo ou fracionado: não é gravado.");
    const { data: created, error: insertError } = await admin.from("stock_corrections").insert({
      shopify_variant_id: variantId,
      sku: check.sku,
      value_before: check.shopify_available,
      value_after: target,
      olist_value: target,
      origin: "admin",
      status: "approved",
      approved_by: userId,
    }).select("id").single();
    if (insertError) {
      return fail(insertError.code === "23505" ? "Já existe uma correção aberta para este produto." : "Não foi possível aprovar.");
    }
    const outcome = await processCorrection(admin, created.id, settings, token);
    await auditVariant(admin, variantId, settings, token).catch(() => undefined);
    return ok({ outcome });
  }

  if (action === "undo" || action === "refuse") {
    const id = String(body.id ?? "");
    if (!UUID.test(id)) return errorResponse("Item inválido", 400);
    const { data: row, error } = await admin.from("stock_corrections").select("*").eq("id", id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) return fail("Correção não encontrada.");

    if (action === "refuse") {
      const { data: updated, error: updateError } = await admin.from("stock_corrections").update({
        status: "error", reason: "Recusada no painel", done_at: new Date().toISOString(),
      }).eq("id", id).in("status", ["review", "approved"]).select("id").maybeSingle();
      if (updateError) throw new Error(updateError.message);
      return updated ? ok() : fail("Esta correção não pode mais ser recusada.");
    }

    const { data: newer, error: newerError } = await admin.from("stock_corrections").select("id")
      .eq("shopify_variant_id", row.shopify_variant_id).gt("created_at", row.created_at)
      .in("status", ["approved", "processing", "review", "done"]).limit(1).maybeSingle();
    if (newerError) throw new Error(newerError.message);
    const current = await readShopifyVariantStock(row.shopify_variant_id);
    const blocked = canUndoCorrection(row, current?.level?.available ?? null, Boolean(newer));
    if (blocked) return fail(`Não é possível voltar: ${blocked}.`);
    const { data: created, error: insertError } = await admin.from("stock_corrections").insert({
      shopify_variant_id: row.shopify_variant_id,
      sku: row.sku,
      value_before: row.value_after,
      value_after: row.value_before,
      olist_value: row.olist_value,
      origin: "desfazer",
      status: "approved",
      approved_by: userId,
    }).select("id").single();
    if (insertError) {
      return fail(insertError.code === "23505" ? "Já existe uma correção aberta para este produto." : "Não foi possível voltar.");
    }
    const outcome = await processCorrection(admin, created.id, settings, token);
    if (settings.read_enabled) await auditVariant(admin, row.shopify_variant_id, settings, token).catch(() => undefined);
    return ok({ outcome });
  }

  return errorResponse("Ação inválida", 400);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeadersWith("x-cron-worker-token") });
  if (req.method !== "POST") return errorResponse("Método não permitido", 405);

  // Mesma autorização de olist-price-push: service role, credencial do
  // agendamento ou admin. Nunca grava em log nem devolve a credencial.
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
    if (action === "run") {
      // Responde na hora e trabalha em segundo plano: quem dispara (a rotina de
      // 10 min, o banco) não fica esperando a rodada inteira.
      const source = typeof body.source === "string" ? body.source.slice(0, 40) : "manual";
      const task = runRound(admin, source).catch((error) => console.error("[stock-audit]", errorText(error)));
      const runtime = (globalThis as unknown as {
        EdgeRuntime?: { waitUntil(value: Promise<unknown>): void };
      }).EdgeRuntime;
      if (runtime) {
        runtime.waitUntil(task);
        return jsonResponse({ ok: true, version: FUNCTIONS_VERSION, started: true }, 202);
      }
      return jsonResponse({ ok: true, version: FUNCTIONS_VERSION, result: await task });
    }
    // As decisões (conferir, aprovar, voltar, chaves) sempre têm um admin identificado.
    if (!adminUserId) return errorResponse("Ação restrita a administradores", 403);
    return await adminAction(admin, action, body, adminUserId);
  } catch (error) {
    console.error("[stock-audit]", action, errorText(error));
    return jsonResponse({
      ok: false,
      version: FUNCTIONS_VERSION,
      error: isOlistRateLimitError(error)
        ? "A Olist está no limite de consultas agora. Tente de novo em um minuto."
        : "Não foi possível concluir a operação.",
    });
  }
});
