// Regras do estoque Olist = Shopify (30/12/2026). A Olist manda no saldo.
//
// Tudo aqui é puro: as leituras e a gravação chegam por `deps`, para os testes
// rodarem com a Olist e a Shopify simuladas. Regra geral: na dúvida, NÃO grava.
// Nada aqui (nem em lugar nenhum do site) grava estoque na Olist.

import { isOlistRateLimitError, normalizeSku } from "./olist-core.ts";

export type BalanceField = "saldo" | "disponivel";
export type StockStatus = "ok" | "diff" | "sem_par" | "sem_sku" | "sku_repetido" | "olist_negativo" | "aguardando";

export interface ShopifyQuantities {
  available: number;
  committed: number;
  onHand: number;
}

/** Variante lida na Shopify. `level` é o saldo no ÚNICO local ativo. */
export interface ShopifyVariantStock {
  variantId: string;
  productId: string;
  title: string;
  sku: string;
  inventoryItemId: string | null;
  tracked: boolean;
  /** Locais ativos em que o item tem saldo. A correção exige exatamente 1. */
  activeLocations: number;
  locationId: string | null;
  level: ShopifyQuantities | null;
}

export interface OlistStockValues {
  saldo: number;
  saldoReservado: number;
}

/** Produto da Olist com o tipo de variação (N normal, P pai, V variação). */
export interface OlistSkuCandidate {
  id: string;
  variationType: string | null;
}

export type OlistMatch =
  | { kind: "one"; id: string }
  | { kind: "none" }
  | { kind: "parent" }
  | { kind: "duplicate" };

/**
 * Escolhe o produto da Olist de um SKU. Produto com variações: casa pela
 * variação que tem o SKU, NUNCA pelo pai (o pai não tem saldo próprio).
 */
export function pickOlistStockProduct(candidates: OlistSkuCandidate[]): OlistMatch {
  if (candidates.length === 0) return { kind: "none" };
  const usable = candidates.filter((candidate) => String(candidate.variationType ?? "").toUpperCase() !== "P");
  if (usable.length === 0) return { kind: "parent" };
  if (usable.length > 1) return { kind: "duplicate" };
  return { kind: "one", id: usable[0].id };
}

/** O número da Olist que vale como saldo. Sem campo definido, o saldo físico (só para comparar). */
export function olistBalance(stock: OlistStockValues, field: BalanceField | null): number {
  return field === "disponivel" ? stock.saldo - stock.saldoReservado : stock.saldo;
}

export const sameQuantities = (a: ShopifyQuantities | null, b: ShopifyQuantities | null): boolean =>
  a !== null && b !== null && a.available === b.available && a.committed === b.committed && a.onHand === b.onHand;

export interface StockCheckInput {
  sku: string;
  /** Quantas variantes da Shopify usam este SKU. */
  shopifySkuCount: number;
  tracked: boolean;
  activeLocations: number;
  match: OlistMatch;
  /** Shopify lida logo ANTES e logo DEPOIS da leitura da Olist. */
  before: ShopifyQuantities | null;
  after: ShopifyQuantities | null;
  olist: OlistStockValues | null;
  balanceField: BalanceField | null;
  /** Motivo para esperar (reserva ativa, venda recente, cópia em aberto) ou null. */
  waiting: string | null;
  /** Unidades de reservas deste SKU vencidas/canceladas desde a última leitura igual. */
  expiredReservedQuantity: number;
}

export interface StockCheckResult {
  status: StockStatus;
  reason: string;
  /** Shopify disponível - saldo da Olist. */
  difference: number | null;
  cause: "reserva_vencida" | null;
  causeQuantity: number | null;
  olistValue: number | null;
}

/** Classifica a leitura. Não decide gravação nenhuma. */
export function classifyStock(input: StockCheckInput): StockCheckResult {
  const base = { difference: null, cause: null, causeQuantity: null, olistValue: null } as const;
  if (!normalizeSku(input.sku)) return { status: "sem_sku", reason: "variante sem SKU na Shopify", ...base };
  if (input.shopifySkuCount > 1) return { status: "sku_repetido", reason: "SKU repetido na Shopify", ...base };
  if (input.match.kind === "duplicate") return { status: "sku_repetido", reason: "SKU repetido na Olist", ...base };
  if (input.match.kind === "none") return { status: "sem_par", reason: "SKU não achado na Olist", ...base };
  if (input.match.kind === "parent") {
    return { status: "sem_par", reason: "na Olist o SKU é do produto pai, não de uma variação", ...base };
  }
  if (!input.tracked) return { status: "sem_par", reason: "a Shopify não controla o estoque deste produto", ...base };
  if (input.activeLocations !== 1 || !input.after || !input.before) {
    return { status: "sem_par", reason: "o produto não tem saldo em exatamente um local ativo da Shopify", ...base };
  }
  if (!input.olist) return { status: "aguardando", reason: "saldo da Olist não lido", ...base };

  const olistValue = olistBalance(input.olist, input.balanceField);
  const difference = input.after.available - olistValue;
  const values = { difference, olistValue, cause: null, causeQuantity: null } as const;

  if (!sameQuantities(input.before, input.after)) {
    return { status: "aguardando", reason: "a Shopify mudou durante a leitura", ...values };
  }
  if (input.waiting) return { status: "aguardando", reason: input.waiting, ...values };
  if (olistValue < 0) return { status: "olist_negativo", reason: "saldo negativo na Olist: nunca é gravado na Shopify", ...values };
  if (!Number.isInteger(olistValue)) {
    return { status: "diff", reason: "saldo fracionado na Olist: não dá para igualar na Shopify", ...values };
  }
  if (difference === 0) return { status: "ok", reason: "igual", ...values };

  const expired = input.expiredReservedQuantity;
  if (difference > 0 && expired > 0 && difference === expired) {
    return {
      status: "diff",
      reason: `Shopify com ${difference} a mais: reserva vencida ou cancelada devolveu ${expired} depois de a Olist gravar o saldo`,
      difference, olistValue, cause: "reserva_vencida", causeQuantity: expired,
    };
  }
  return {
    status: "diff",
    reason: difference > 0 ? `Shopify com ${difference} a mais que a Olist` : `Shopify com ${-difference} a menos que a Olist`,
    ...values,
  };
}

// --------------------------------------------------------------------------
// Correção do saldo na Shopify
// --------------------------------------------------------------------------

export type CorrectionOrigin = "admin" | "reserva_vencida" | "desfazer";

export interface CorrectionRow {
  id: string;
  shopify_variant_id: string;
  value_before: number;
  value_after: number;
  olist_value: number | null;
  origin: CorrectionOrigin;
}

export interface CorrectionDeps {
  fixEnabled: boolean;
  balanceField: BalanceField | null;
  readShopify(variantId: string): Promise<ShopifyVariantStock | null>;
  /** Saldo ao vivo do produto da Olist ligado ao SKU; null = sem par único. */
  readOlist(sku: string): Promise<OlistStockValues | null>;
  /** Reserva ativa, venda recente ou cópia em aberto: motivo para não gravar agora. */
  waitingReason(variantId: string, sku: string): Promise<string | null>;
  /** inventorySetQuantities (available) com changeFromQuantity e chave idempotente. */
  setAvailable(input: {
    inventoryItemId: string; locationId: string; quantity: number; changeFromQuantity: number; idempotencyKey: string;
  }): Promise<void>;
}

export interface CorrectionOutcome {
  status: "done" | "review" | "error";
  reason: string;
  /** Disponível lido na Shopify depois da gravação. */
  after?: number;
}

/**
 * Anda uma correção `approved`. Relê a Olist e a Shopify na hora; se qualquer
 * valor mudou desde a decisão, volta para revisão sem gravar. Erro de limite
 * de chamadas na leitura sobe para a rodada parar (nada foi gravado).
 */
export async function runStockCorrection(row: CorrectionRow, deps: CorrectionDeps): Promise<CorrectionOutcome> {
  const review = (reason: string): CorrectionOutcome => ({ status: "review", reason });
  const automatic = row.origin === "reserva_vencida";
  if (automatic && !deps.fixEnabled) return review("correção automática desligada");
  if (row.origin !== "desfazer" && !deps.balanceField) return review("campo de saldo da Olist ainda não definido");
  if (!Number.isInteger(row.value_after) || row.value_after < 0) return review("valor de destino inválido");

  const before = await deps.readShopify(row.shopify_variant_id);
  if (!before) return review("variante não encontrada na Shopify");
  if (!before.tracked || before.activeLocations !== 1 || !before.level || !before.locationId || !before.inventoryItemId) {
    return review("o produto não tem saldo em exatamente um local ativo da Shopify");
  }
  if (before.level.available !== row.value_before) {
    return review(`o saldo da Shopify mudou desde a decisão: era ${row.value_before}, agora ${before.level.available}`);
  }

  if (row.origin !== "desfazer") {
    const olist = await deps.readOlist(before.sku);
    if (!olist) return review("produto sem par único na Olist");
    const olistValue = olistBalance(olist, deps.balanceField);
    if (olistValue < 0) return review("saldo negativo na Olist: nunca é gravado na Shopify");
    if (row.olist_value === null || olistValue !== Number(row.olist_value)) {
      return review(`o saldo da Olist mudou desde a decisão: era ${row.olist_value ?? "desconhecido"}, agora ${olistValue}`);
    }
    if (olistValue !== row.value_after) return review("o valor de destino não é o saldo da Olist");
    const waiting = await deps.waitingReason(row.shopify_variant_id, before.sku);
    if (waiting) return review(`aguardando: ${waiting}`);
  }

  // Shopify de novo, logo antes de gravar: nada pode ter mudado no meio.
  const now = await deps.readShopify(row.shopify_variant_id);
  if (!now?.level || !sameQuantities(before.level, now.level)) return review("a Shopify mudou durante a conferência");
  if (now.level.available === row.value_after) return { status: "done", reason: "já estava igual", after: now.level.available };

  let sendError: string | null = null;
  try {
    await deps.setAvailable({
      inventoryItemId: before.inventoryItemId,
      locationId: before.locationId,
      quantity: row.value_after,
      changeFromQuantity: now.level.available,
      idempotencyKey: row.id,
    });
  } catch (error) {
    sendError = error instanceof Error ? error.message : "erro inesperado";
  }

  // Sempre relê depois.
  let after: ShopifyVariantStock | null;
  try {
    after = await deps.readShopify(row.shopify_variant_id);
  } catch {
    return { status: "error", reason: sendError ? `gravação falhou (${sendError}) e a releitura também` : "gravado, mas não foi possível reler a Shopify" };
  }
  const afterAvailable = after?.level?.available;
  if (afterAvailable === row.value_after) {
    return { status: "done", reason: sendError ? "gravado (confirmado na releitura)" : "gravado", after: afterAvailable };
  }
  if (sendError) return { status: "error", reason: `a Shopify recusou: ${sendError}`, after: afterAvailable };
  return { status: "error", reason: `releitura diferente: gravado ${row.value_after}, a Shopify ficou com ${afterAvailable ?? "?"}`, after: afterAvailable };
}

/** A leitura permite propor a correção automática (reserva vencida)? */
export function shouldAutoCorrect(
  check: StockCheckResult,
  settings: { fixEnabled: boolean; balanceField: BalanceField | null },
): boolean {
  return settings.fixEnabled && settings.balanceField !== null && check.status === "diff" &&
    check.cause === "reserva_vencida" && check.olistValue !== null && check.olistValue >= 0 &&
    Number.isInteger(check.olistValue) && (check.difference ?? 0) > 0;
}

/** "Voltar ao saldo anterior" só se ninguém mexeu depois da correção. */
export function canUndoCorrection(
  done: { status: string; origin: string; value_before: number; value_after: number },
  shopifyAvailableNow: number | null,
  hasNewerCorrection: boolean,
): string | null {
  if (done.status !== "done") return "esta correção não foi concluída";
  if (done.origin === "desfazer") return "esta já é uma volta ao saldo anterior";
  if (hasNewerCorrection) return "há uma correção mais nova para este produto";
  if (shopifyAvailableNow === null) return "não foi possível ler o saldo atual na Shopify";
  if (shopifyAvailableNow !== done.value_after) {
    return `o saldo da Shopify mudou depois da correção (era ${done.value_after}, agora ${shopifyAvailableNow})`;
  }
  return null;
}

export { isOlistRateLimitError };
