// Regras da fila "preço de venda do site -> Olist" (30/12/2026).
//
// Tudo aqui é puro: leituras e gravações chegam por `deps`, para os testes
// rodarem com a Olist simulada. Regra geral: na dúvida, NÃO grava na Olist.

import { isOlistRateLimitError, normalizeSku, type OlistProductPrice, roundMoney } from "./olist-core.ts";

export const PUSH_MAX_ATTEMPTS = 3;
/** Públicos em que o produto é vendido ao cliente comum. */
export const COMMON_CUSTOMER_AUDIENCES = ["ambos", "cliente"];

export type PushKind = "approved" | "pending";

export interface PushRow {
  id: string;
  shopify_variant_id: string;
  shopify_product_id: string | null;
  sku: string | null;
  olist_product_id: string | null;
  site_price: number | null;
  expected_site_price: number | null;
  expected_olist_price: number | null;
  olist_price_before: number | null;
  origin: string | null;
  attempts: number;
}

/** O que o site sabe da variante, lido na hora. */
export interface SiteVariant {
  productId: string;
  variantId: string;
  sku: string;
  /** customer_prices.price; sem linha, o preço da variante na Shopify. */
  sitePrice: number | null;
  /** Quantas variantes da Shopify usam este mesmo SKU (1 = só ela). */
  skuVariantCount: number;
  /** product_audience.audience; null quando não há linha. */
  audience: string | null;
  /** product_costs.cost; null quando não há custo. */
  cost: number | null;
}

export interface PushDeps {
  autoEnabled: boolean;
  maxAutoChangePercent: number;
  readSite(variantId: string): Promise<SiteVariant | null>;
  findBySku(sku: string): Promise<OlistProductPrice[]>;
  getProduct(id: string): Promise<OlistProductPrice>;
  updatePrice(id: string, price: number): Promise<void>;
  /** Persiste `olist_price_before` ANTES do envio; se falhar, nada é enviado. */
  saveBefore(patch: PushPatch): Promise<void>;
}

export interface PushPatch {
  shopify_product_id?: string;
  sku?: string;
  olist_product_id?: string;
  site_price?: number | null;
  olist_price_before?: number | null;
  olist_price_after?: number | null;
}

export type PushOutcomeStatus =
  | "done"
  | "review"
  | "error"
  | "undone"
  | "checked"
  /** Volta para a fila e tenta de novo depois (relê a Olist antes). */
  | "retry"
  /** Devolve a linha intacta: `pending` com a chave automática desligada. */
  | "skip";

export interface PushOutcome {
  status: PushOutcomeStatus;
  reason: string;
  patch: PushPatch;
  /** Só na volta ao preço anterior: preço do site naquele momento. */
  heldSitePrice?: number | null;
}

const money = (value: unknown): number | null => {
  const number = Number(value);
  return value !== null && value !== undefined && Number.isFinite(number) && number > 0 ? roundMoney(number) : null;
};

export const samePrice = (a: number | null, b: number | null): boolean =>
  a !== null && b !== null && Math.abs(a - b) < 0.005;

const brl = (value: number | null) => value === null ? "sem preço" : `R$ ${value.toFixed(2).replace(".", ",")}`;

/** Maior custo conhecido entre o site e a Olist. */
export function highestKnownCost(siteCost: number | null, olistCost: number | null): number | null {
  const costs = [money(siteCost), money(olistCost)].filter((cost): cost is number => cost !== null);
  return costs.length ? Math.max(...costs) : null;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Erro inesperado";
}

/**
 * `check`: só lê. Devolve o motivo "igual", "diferente", "não achado" ou
 * "SKU repetido". Não tem acesso a `updatePrice` nem a `saveBefore`.
 */
export async function runPriceCheck(
  row: PushRow,
  deps: Pick<PushDeps, "readSite" | "findBySku" | "getProduct">,
): Promise<PushOutcome> {
  const site = await deps.readSite(row.shopify_variant_id);
  if (!site) return { status: "checked", reason: "não achado", patch: {} };
  const patch: PushPatch = { shopify_product_id: site.productId, sku: site.sku, site_price: money(site.sitePrice) };
  if (!normalizeSku(site.sku)) return { status: "checked", reason: "não achado", patch };
  if (site.skuVariantCount > 1) return { status: "checked", reason: "SKU repetido", patch };
  const matches = await deps.findBySku(site.sku);
  if (matches.length === 0) return { status: "checked", reason: "não achado", patch };
  if (matches.length > 1) return { status: "checked", reason: "SKU repetido", patch };
  const live = await deps.getProduct(matches[0].id);
  patch.olist_product_id = live.id;
  patch.olist_price_before = money(live.price);
  return {
    status: "checked",
    reason: samePrice(patch.site_price ?? null, patch.olist_price_before) ? "igual" : "diferente",
    patch,
  };
}

/**
 * `approved` ou `pending`: confere tudo na hora e só então grava o preço de
 * venda. Erro de limite de chamadas (OlistRateLimitError) antes do envio sobe
 * para quem chamou, que devolve a linha à fila sem contar tentativa.
 */
export async function runPricePush(row: PushRow, kind: PushKind, deps: PushDeps): Promise<PushOutcome> {
  if (kind === "pending" && !deps.autoEnabled) {
    return { status: "skip", reason: "envio automático desligado", patch: {} };
  }
  if (row.attempts > PUSH_MAX_ATTEMPTS) {
    return { status: "error", reason: `sem sucesso depois de ${PUSH_MAX_ATTEMPTS} tentativas`, patch: {} };
  }

  const site = await deps.readSite(row.shopify_variant_id);
  if (!site) return { status: "review", reason: "variante não encontrada na Shopify", patch: {} };

  // Volta ao preço anterior: única exceção à regra de usar o preço do site.
  const revert = row.origin === "revert";
  const currentSite = money(site.sitePrice);
  const target = revert ? money(row.site_price) : currentSite;
  const patch: PushPatch = { shopify_product_id: site.productId, sku: site.sku, site_price: target };
  const review = (reason: string): PushOutcome => ({ status: "review", reason, patch });

  if (!COMMON_CUSTOMER_AUDIENCES.includes(site.audience ?? "")) {
    const reason = "produto não é vendido a cliente comum";
    return kind === "pending" ? { status: "undone", reason: `ignorado: ${reason}`, patch } : review(reason);
  }
  if (target === null) return review("preço do site indisponível");
  if (!normalizeSku(site.sku)) return review("SKU vazio");
  if (site.skuVariantCount > 1) return review("SKU repetido na Shopify");

  const matches = await deps.findBySku(site.sku);
  if (matches.length === 0) return review("não achado na Olist");
  if (matches.length > 1) return review("SKU repetido na Olist");

  const live = await deps.getProduct(matches[0].id);
  patch.olist_product_id = live.id;
  const livePrice = money(live.price);
  if (normalizeSku(live.sku) !== normalizeSku(site.sku)) {
    patch.olist_price_before = livePrice;
    return review("código do produto na Olist diferente do SKU");
  }

  if (samePrice(livePrice, target)) {
    return {
      status: "done",
      reason: "já estava igual",
      patch: { ...patch, olist_price_after: livePrice },
      heldSitePrice: revert ? currentSite : undefined,
    };
  }

  // Daqui em diante a linha em revisão mostra o que foi lido agora.
  patch.olist_price_before = livePrice;

  const expectedSite = money(row.expected_site_price);
  if (!revert && expectedSite !== null && !samePrice(expectedSite, currentSite)) {
    return review(`preço do site mudou: esperado ${brl(expectedSite)}, agora ${brl(currentSite)}`);
  }
  const expectedOlist = money(row.expected_olist_price);
  if (expectedOlist !== null && !samePrice(expectedOlist, livePrice)) {
    return review(`preço na Olist mudou: esperado ${brl(expectedOlist)}, agora ${brl(livePrice)}`);
  }

  const cost = highestKnownCost(site.cost, live.cost);
  if (cost !== null && target <= cost + 0.004) {
    return review(`preço ${brl(target)} igual ou abaixo do custo ${brl(cost)}`);
  }
  if (money(live.promoPrice) !== null) return review("preço promocional ativo na Olist");

  if (kind === "pending") {
    if (livePrice === null) return review("produto sem preço de venda na Olist");
    const percent = Math.abs(target - livePrice) / livePrice * 100;
    const limit = Number.isFinite(deps.maxAutoChangePercent) && deps.maxAutoChangePercent >= 0
      ? deps.maxAutoChangePercent
      : 0;
    if (percent > limit + 1e-9) {
      return review(`mudança de ${percent.toFixed(1).replace(".", ",")}% acima do limite automático de ${String(limit).replace(".", ",")}%`);
    }
  }

  // O preço anterior fica salvo antes do envio. Se isto falhar, nada é enviado.
  await deps.saveBefore(patch);

  const lastTry = row.attempts >= PUSH_MAX_ATTEMPTS;
  const giveUpOrRetry = (reason: string): PushOutcome => ({ status: lastTry ? "error" : "retry", reason, patch });

  let sendError: string | null = null;
  try {
    await deps.updatePrice(live.id, target);
  } catch (error) {
    // Limite cheio: o limitador barra ANTES da chamada, então nada foi enviado.
    if (isOlistRateLimitError(error)) throw error;
    sendError = message(error);
  }

  // Sempre relê: com erro no envio (pode ter chegado) e depois do sucesso.
  let after: OlistProductPrice;
  try {
    after = await deps.getProduct(live.id);
  } catch (error) {
    return giveUpOrRetry(
      sendError
        ? `envio falhou (${sendError}) e não foi possível reler a Olist`
        : `preço enviado, mas não foi possível reler a Olist (${isOlistRateLimitError(error) ? "limite de chamadas" : message(error)})`,
    );
  }
  const afterPrice = money(after.price);
  if (samePrice(afterPrice, target)) {
    return {
      status: "done",
      reason: sendError ? "enviado (confirmado na releitura)" : "enviado",
      patch: { ...patch, olist_price_after: afterPrice },
      heldSitePrice: revert ? currentSite : undefined,
    };
  }
  if (sendError) return giveUpOrRetry(`envio falhou: ${sendError}`);
  return {
    status: "error",
    reason: `releitura diferente: enviado ${brl(target)}, a Olist ficou com ${brl(afterPrice)}`,
    patch: { ...patch, olist_price_after: afterPrice },
  };
}

export interface PriceAudit {
  reason: "igual" | "diferente" | "não achado" | "SKU repetido";
  olistProductId: string | null;
  sitePrice: number | null;
  olistPrice: number | null;
  difference: number | null;
}

/** Conferência periódica: só registra a diferença, nunca grava preço. */
export async function auditVariantPrice(
  site: SiteVariant,
  deps: Pick<PushDeps, "findBySku">,
): Promise<PriceAudit> {
  const sitePrice = money(site.sitePrice);
  const empty = { olistProductId: null, sitePrice, olistPrice: null, difference: null };
  if (!normalizeSku(site.sku)) return { reason: "não achado", ...empty };
  if (site.skuVariantCount > 1) return { reason: "SKU repetido", ...empty };
  const matches = await deps.findBySku(site.sku);
  if (matches.length === 0) return { reason: "não achado", ...empty };
  if (matches.length > 1) return { reason: "SKU repetido", ...empty };
  const olistPrice = money(matches[0].price);
  const equal = samePrice(sitePrice, olistPrice);
  return {
    reason: equal ? "igual" : "diferente",
    olistProductId: matches[0].id,
    sitePrice,
    olistPrice,
    difference: sitePrice !== null && olistPrice !== null ? roundMoney(sitePrice - olistPrice) : null,
  };
}

/**
 * Com o envio automático ligado quem manda no preço de venda é o site: a
 * aplicação do catálogo deixa de copiar a venda da Olist para o Valor do
 * Cliente. Vale igual na prévia e na gravação.
 */
export function keepSiteSalePrice<T extends {
  status: string;
  sale: { before: number | null; after: number | null };
  cost: { before: number | null; after: number | null };
  franchise: { before: number | null; after: number | null };
  subscriber: { before: number | null; after: number | null };
  changed: boolean;
}>(plan: T): T & { saleSource: "site" } {
  const differs = (value: { before: number | null; after: number | null }) =>
    value.after !== null && !samePrice(value.before, value.after);
  return {
    ...plan,
    sale: { before: plan.sale.before, after: null },
    saleSource: "site",
    changed: plan.status === "ok" && (differs(plan.cost) || differs(plan.franchise) || differs(plan.subscriber)),
  };
}
