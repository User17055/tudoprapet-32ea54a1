// Preço de plano automático (30/12/2026): regras puras, sem `Deno` e sem rede.
//
// Quando o custo muda na Olist, o site recalcula o preço de assinante e grava
// esse preço na lista "Plano São Francisco" (1871) da Olist, pela API v3.
// Leituras e gravações chegam por `deps`, para os testes rodarem com a Olist
// simulada. Regra geral, igual à da fila de preço de venda: na dúvida, NÃO
// grava na Olist.

import { isOlistRateLimitError, normalizeSku, type OlistProductPrice, OlistRateLimitError, roundMoney } from "./olist-core.ts";
import {
  FEED_SUBSCRIBER_MARGIN,
  isProductInFeedCategory,
  priceFromCostAndMargin,
  type SubscriberCategory,
  type SubscriberCategoryRule,
  subscriberMarginForProduct,
  type SubscriberProductCategory,
} from "./subscriber-category.ts";

/** Única lista que o site grava. É constante de código, nunca vem de fora. */
export const PLAN_LIST_ID = "1871";
/** Lista Franqueados: nunca é gravada pelo site. */
export const FRANCHISE_LIST_ID = "1872";
export const PROBE_LIST_NAME = "TESTE SITE - PODE APAGAR";
export const PLAN_MAX_ATTEMPTS = 3;
/** Públicos em que o produto é vendido a assinante. */
export const SUBSCRIBER_AUDIENCES = ["ambos", "cliente"];

/** Só a 1871; na ação de teste, só a lista criada pelo próprio teste. */
export function listWriteAllowed(listId: string, probeListId?: string | null): boolean {
  const id = String(listId ?? "").trim();
  if (!/^\d+$/.test(id) || id === FRANCHISE_LIST_ID) return false;
  if (probeListId !== undefined && probeListId !== null) {
    return id === String(probeListId) && id !== PLAN_LIST_ID;
  }
  return id === PLAN_LIST_ID;
}

const money = (value: unknown): number | null => {
  const number = Number(value);
  return value !== null && value !== undefined && value !== "" && Number.isFinite(number) && number > 0
    ? roundMoney(number)
    : null;
};
export const samePlanPrice = (a: number | null, b: number | null): boolean =>
  a !== null && b !== null && Math.abs(a - b) < 0.005;
const brl = (value: number | null) => value === null ? "sem valor" : `R$ ${value.toFixed(2).replace(".", ",")}`;
const errorText = (error: unknown) => error instanceof Error ? error.message : "erro inesperado";
const percentText = (value: number) => value.toFixed(1).replace(".", ",");
const safeLimit = (value: number) => Number.isFinite(value) && value >= 0 ? value : 0;

// ---------------------------------------------------------------------------
// 1. Conexão OAuth 2 com a API v3
// ---------------------------------------------------------------------------

export const OAUTH_STATE_MINUTES = 10;
export const TOKEN_REFRESH_HOURS = 3;
const STATE_FORMAT = /^[A-Za-z0-9_-]{32,128}$/;

export interface OAuthTokens {
  accessToken: string;
  /** null quando a Olist não mandou um novo: o anterior continua valendo. */
  refreshToken: string | null;
  expiresInSeconds: number | null;
  refreshExpiresInSeconds: number | null;
}

/** Resposta do servidor de login. Falha de rede NÃO passa por aqui: é exceção. */
export type TokenResponse = { kind: "ok"; tokens: OAuthTokens } | { kind: "refused"; detail: string };

/** Interpreta a resposta do endpoint de token sem nunca guardar o corpo em texto. */
export function parseTokenResponse(status: number, payload: unknown): TokenResponse {
  const body = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  if (status >= 200 && status < 300 && typeof body.access_token === "string" && body.access_token) {
    const seconds = (value: unknown) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
    return {
      kind: "ok",
      tokens: {
        accessToken: body.access_token,
        refreshToken: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : null,
        expiresInSeconds: seconds(body.expires_in),
        refreshExpiresInSeconds: seconds(body.refresh_expires_in),
      },
    };
  }
  // 4xx é recusa de verdade (credencial ou renovação inválida). 5xx é a Olist
  // fora do ar: tratado como falha de rede, tenta na próxima rodada.
  if (status >= 400 && status < 500) {
    const code = typeof body.error === "string" ? body.error.slice(0, 60) : `HTTP ${status}`;
    return { kind: "refused", detail: code };
  }
  throw new Error(`servidor de login da Olist respondeu HTTP ${status}`);
}

export interface OAuthCallbackDeps {
  hashState(state: string): Promise<string>;
  /** Confere E consome o state numa operação só. Devolve o admin dono, ou null. */
  consumeState(hash: string): Promise<string | null>;
  exchangeCode(code: string): Promise<TokenResponse>;
  saveTokens(tokens: OAuthTokens, userId: string): Promise<void>;
}

export type OAuthCallbackResult = { ok: true } | { ok: false; reason: "state" | "code" | "refused" | "error" };

/** Retorno do login: o state vale uma vez só, por 10 min, e é conferido antes de tudo. */
export async function finishOAuthCallback(
  params: { code: string | null; state: string | null },
  deps: OAuthCallbackDeps,
): Promise<OAuthCallbackResult> {
  const state = String(params.state ?? "");
  if (!STATE_FORMAT.test(state)) return { ok: false, reason: "state" };
  // Consome primeiro: mesmo que o resto falhe, o state não serve de novo.
  const userId = await deps.consumeState(await deps.hashState(state));
  if (!userId) return { ok: false, reason: "state" };
  const code = String(params.code ?? "");
  if (!code || code.length > 4000) return { ok: false, reason: "code" };
  let response: TokenResponse;
  try {
    response = await deps.exchangeCode(code);
  } catch {
    return { ok: false, reason: "error" };
  }
  if (response.kind !== "ok" || !response.tokens.refreshToken) return { ok: false, reason: "refused" };
  await deps.saveTokens(response.tokens, userId);
  return { ok: true };
}

export function needsTokenRefresh(refreshedAt: string | null, now = Date.now(), hours = TOKEN_REFRESH_HOURS): boolean {
  const last = refreshedAt ? Date.parse(refreshedAt) : NaN;
  return !Number.isFinite(last) || now - last >= hours * 60 * 60_000;
}

export type ConnectionStatus = "disconnected" | "connected" | "reconnect";
export type RefreshOutcome = "refreshed" | "busy" | "reconnect" | "retry" | "not_connected";

export interface RefreshDeps {
  /** Trava no banco: uma renovação por vez. */
  claimLock(): Promise<boolean>;
  releaseLock(): Promise<void>;
  /** Lido DEPOIS da trava, para pegar o par que outra rodada acabou de gravar. */
  readTokens(): Promise<{ status: ConnectionStatus; refreshToken: string | null } | null>;
  requestRefresh(refreshToken: string): Promise<TokenResponse>;
  /** Grava o par novo; refreshToken null mantém o anterior. */
  saveTokens(tokens: OAuthTokens): Promise<void>;
  /** Renovação recusada: estado "reconectar". O envio de plano para. */
  markReconnect(detail: string): Promise<void>;
  noteError(message: string): Promise<void>;
}

/**
 * Renova o par de tokens. Recusa -> "reconnect" e não tenta de novo sozinho.
 * Falha de rede não é recusa: "retry", tenta na próxima rodada.
 */
export async function refreshOlistTokens(deps: RefreshDeps): Promise<RefreshOutcome> {
  if (!(await deps.claimLock())) return "busy";
  try {
    const current = await deps.readTokens();
    if (!current || current.status === "disconnected" || !current.refreshToken) return "not_connected";
    // Já recusada: só um novo login resolve. Nada de tentar em laço.
    if (current.status === "reconnect") return "reconnect";
    let response: TokenResponse;
    try {
      response = await deps.requestRefresh(current.refreshToken);
    } catch (error) {
      await deps.noteError(`renovação não concluída (${errorText(error)}); nova tentativa na próxima rodada`);
      return "retry";
    }
    if (response.kind === "refused") {
      await deps.markReconnect(`renovação recusada pela Olist (${response.detail})`);
      return "reconnect";
    }
    await deps.saveTokens(response.tokens);
    return "refreshed";
  } finally {
    await deps.releaseLock().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// 2. Chamadas à API v3
// ---------------------------------------------------------------------------

export interface V3Response {
  status: number;
  body: unknown;
  /** X-RateLimit-Remaining e X-RateLimit-Reset (segundos), quando vierem. */
  remaining: number | null;
  resetSeconds: number | null;
}

export class OlistV3AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OlistV3AuthError";
  }
}
export const isOlistV3AuthError = (error: unknown) => error instanceof OlistV3AuthError;

export interface V3ClientDeps {
  /** Cota compartilhada (claim_olist_api_call, prioridade background). */
  claimCall(): Promise<void>;
  accessToken(): Promise<string | null>;
  refresh(): Promise<RefreshOutcome>;
  send(method: string, path: string, token: string, body?: unknown): Promise<V3Response>;
  /** 401 repetido: registra qual módulo recusou (pode ser permissão) e para. */
  noteAuthRefused(module: string): Promise<void>;
  now?(): number;
}

export function createV3Client(deps: V3ClientDeps) {
  const now = () => deps.now ? deps.now() : Date.now();
  let blockedUntil = 0;
  const call = async (method: string, path: string, token: string, body?: unknown) => {
    if (blockedUntil > now()) throw new OlistRateLimitError(blockedUntil - now());
    await deps.claimCall();
    const response = await deps.send(method, path, token, body);
    const resetMs = (response.resetSeconds !== null && response.resetSeconds > 0 ? response.resetSeconds : 60) * 1000;
    if (response.status === 429) {
      blockedUntil = now() + resetMs;
      throw new OlistRateLimitError(resetMs);
    }
    // Cota da conta esgotada: a próxima chamada espera a janela virar.
    if (response.remaining !== null && response.remaining <= 0) blockedUntil = now() + resetMs;
    return response;
  };
  return {
    async request(method: string, path: string, module: string, body?: unknown): Promise<unknown> {
      const token = await deps.accessToken();
      if (!token) throw new OlistV3AuthError("conta da Olist não conectada");
      let response = await call(method, path, token, body);
      if (response.status === 401) {
        // Renova uma vez. Se repetir, não é token vencido: para e registra o módulo.
        const outcome = await deps.refresh();
        // Outra rodada está renovando agora: espera a próxima, sem acusar recusa.
        if (outcome === "busy" || outcome === "retry") throw new OlistRateLimitError(60_000);
        const fresh = outcome === "refreshed" ? await deps.accessToken() : null;
        if (!fresh) throw new OlistV3AuthError("acesso à Olist recusado; reconectar a conta");
        response = await call(method, path, fresh, body);
        if (response.status === 401) {
          await deps.noteAuthRefused(module);
          throw new OlistV3AuthError(`a Olist recusou o acesso ao módulo ${module} (verificar a permissão do aplicativo)`);
        }
      }
      if (response.status === 403) {
        await deps.noteAuthRefused(module);
        throw new OlistV3AuthError(`a Olist recusou o acesso ao módulo ${module} (verificar a permissão do aplicativo)`);
      }
      // O corpo do erro não entra na mensagem: pode trazer dados da conta.
      if (response.status < 200 || response.status >= 300) throw new Error(`Olist v3 respondeu HTTP ${response.status}`);
      return response.body;
    },
  };
}
export type V3Client = ReturnType<typeof createV3Client>;

// ---------------------------------------------------------------------------
// 3. Lista de preços
// ---------------------------------------------------------------------------

export interface PlanException {
  productId: string;
  /** Valor cheio. */
  price: number | null;
  /** Preço que vale na lista. */
  promoPrice: number | null;
}

export interface PlanList {
  id: string;
  description: string;
  adjustment: number;
  exceptions: PlanException[];
}

/** `excecoes` aparece na documentação como objeto; aceita objeto ou array. */
export function parseV3PriceList(id: string, payload: unknown): PlanList {
  const body = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const description = typeof body.descricao === "string" ? body.descricao.trim() : "";
  if (!description) throw new Error("lista de preços sem descrição na resposta da Olist");
  const adjustment = Number(body.acrescimoDesconto ?? 0);
  if (!Number.isFinite(adjustment)) throw new Error("lista de preços com acréscimo/desconto inválido");
  const raw = body.excecoes ?? body.itens ?? [];
  const entries: Array<[string | null, Record<string, unknown>]> = Array.isArray(raw)
    ? raw.map((entry) => [null, entry as Record<string, unknown>])
    : raw && typeof raw === "object"
    ? Object.entries(raw as Record<string, Record<string, unknown>>)
    : [];
  const exceptions: PlanException[] = [];
  const seen = new Set<string>();
  for (const [key, entry] of entries) {
    if (!entry || typeof entry !== "object") throw new Error("exceção da lista em formato desconhecido");
    const product = entry.produto as Record<string, unknown> | undefined;
    const productId = String(entry.idProduto ?? product?.id ?? entry.id ?? key ?? "").trim();
    if (!/^\d+$/.test(productId) || /^0+$/.test(productId)) throw new Error("exceção da lista sem produto");
    if (seen.has(productId)) throw new Error("produto repetido nas exceções da lista");
    seen.add(productId);
    exceptions.push({ productId, price: money(entry.preco), promoPrice: money(entry.precoPromocional) });
  }
  return { id: String(id), description, adjustment, exceptions };
}

export interface PlanItem {
  productId: string;
  price: number;
  promoPrice: number;
}

/** Corpo do PUT: sempre reenvia `descricao` e `acrescimoDesconto` lidos na hora. */
export function listPutBody(list: PlanList, items: PlanItem[]) {
  return {
    descricao: list.description,
    acrescimoDesconto: list.adjustment,
    itens: items.map((item) => ({
      idProduto: Number(item.productId),
      preco: item.price,
      precoPromocional: item.promoPrice,
    })),
  };
}

/** Exceções da cópia salva, para reenviar a lista como estava. */
export function backupItems(list: PlanList): PlanItem[] {
  return list.exceptions
    .filter((entry) => entry.price !== null || entry.promoPrice !== null)
    .map((entry) => ({
      productId: entry.productId,
      price: (entry.price ?? entry.promoPrice)!,
      promoPrice: (entry.promoPrice ?? entry.price)!,
    }));
}

/** Depois do PUT: o que mudou sem ser para mudar, e o que era para mudar e não mudou. */
export function compareLists(before: PlanList, after: PlanList, changed: Map<string, PlanItem>) {
  const afterById = new Map(after.exceptions.map((entry) => [entry.productId, entry]));
  const beforeIds = new Set(before.exceptions.map((entry) => entry.productId));
  const same = (a: number | null, b: number | null) => (a === null && b === null) || samePlanPrice(a, b);
  const unexpected: string[] = [];
  const notApplied: string[] = [];
  for (const entry of before.exceptions) {
    if (changed.has(entry.productId)) continue;
    const now = afterById.get(entry.productId);
    if (!now) unexpected.push(`${entry.productId} sumiu`);
    else if (!same(now.price, entry.price) || !same(now.promoPrice, entry.promoPrice)) unexpected.push(`${entry.productId} mudou`);
  }
  for (const entry of after.exceptions) {
    if (!beforeIds.has(entry.productId) && !changed.has(entry.productId)) unexpected.push(`${entry.productId} apareceu`);
  }
  for (const [productId, item] of changed) {
    const now = afterById.get(productId);
    if (!now || !samePlanPrice(now.promoPrice, item.promoPrice) || !samePlanPrice(now.price, item.price)) notApplied.push(productId);
  }
  return { unexpected, notApplied };
}

// ---------------------------------------------------------------------------
// 4. Fila do plano (site -> Olist)
// ---------------------------------------------------------------------------

export type PlanKind = "approved" | "pending";
export type ListWriteMode = "off" | "partial" | "full";

export interface PlanRow {
  id: string;
  shopify_variant_id: string;
  shopify_product_id: string | null;
  sku: string | null;
  olist_product_id: string | null;
  /** Preço de plano a enviar; na volta ao anterior, o valor a restaurar. */
  plan_price: number | null;
  expected_site_price: number | null;
  /** Último valor da Olist que o site conhecia. */
  expected_olist_price: number | null;
  origin: string | null;
  attempts: number;
}

/** O que o site sabe da variante, lido na hora. */
export interface PlanSite {
  productId: string;
  variantId: string;
  sku: string;
  skuVariantCount: number;
  audience: string | null;
  cost: number | null;
  /** subscriber_prices.subscriber_price */
  planPrice: number | null;
  /** subscriber_prices.price_origin: rule | manual | olist */
  priceOrigin: string | null;
  /** Margem cadastrada na categoria (ou Ração). O padrão de 5% por falta de cadastro não conta. */
  marginDefined: boolean;
  /** Valor do Cliente; sem ele, o preço da variante na Shopify. */
  salePrice: number | null;
}

export interface PlanPatch {
  shopify_product_id?: string;
  sku?: string;
  olist_product_id?: string;
  plan_price?: number | null;
  olist_price_before?: number | null;
  olist_full_before?: number | null;
  had_exception_before?: boolean;
  olist_price_after?: number | null;
}

export type PlanOutcomeStatus = "done" | "review" | "error" | "undone" | "retry" | "skip";
export interface PlanOutcome {
  rowId: string;
  status: PlanOutcomeStatus;
  reason: string;
  patch: PlanPatch;
}

export interface PlanItemDeps {
  autoEnabled: boolean;
  maxAutoChangePercent: number;
  readSite(variantId: string): Promise<PlanSite | null>;
  findBySku(sku: string): Promise<OlistProductPrice[]>;
  getProduct(id: string): Promise<OlistProductPrice>;
}

type Prepared = { status: "ready"; item: PlanItem; patch: PlanPatch } | { status: Exclude<PlanOutcomeStatus, "retry">; reason: string; patch: PlanPatch };

/** Confere uma linha contra o site e a lista lidos na hora. Não grava nada. */
export async function preparePlanItem(row: PlanRow, kind: PlanKind, list: PlanList, deps: PlanItemDeps): Promise<Prepared> {
  if (row.attempts > PLAN_MAX_ATTEMPTS) {
    return { status: "error", reason: `sem sucesso depois de ${PLAN_MAX_ATTEMPTS} tentativas`, patch: {} };
  }
  const site = await deps.readSite(row.shopify_variant_id);
  if (!site) return { status: "review", reason: "variante não encontrada na Shopify", patch: {} };
  // Voltar ao anterior: única exceção à regra de usar o preço do site.
  const revert = row.origin === "revert";
  const currentSite = money(site.planPrice);
  let target = revert ? money(row.plan_price) : currentSite;
  const patch: PlanPatch = { shopify_product_id: site.productId, sku: site.sku, plan_price: target };
  const review = (reason: string): Prepared => ({ status: "review", reason, patch });
  const leaveOut = (reason: string): Prepared =>
    kind === "pending" ? { status: "undone", reason: `ignorado: ${reason}`, patch } : review(reason);

  if (!SUBSCRIBER_AUDIENCES.includes(site.audience ?? "")) return leaveOut("produto não é vendido a assinante");
  if (!revert) {
    if (site.priceOrigin !== "rule" && site.priceOrigin !== "manual") return leaveOut("preço de plano veio da Olist ou não existe no site");
    if (site.priceOrigin === "rule" && !site.marginDefined) return leaveOut("sem margem definida");
    if (target === null) return review("preço de plano indisponível no site");
  }
  if (!normalizeSku(site.sku)) return review("SKU vazio");
  if (site.skuVariantCount > 1) return review("SKU repetido na Shopify");
  const matches = await deps.findBySku(site.sku);
  if (matches.length === 0) return review("não achado na Olist");
  if (matches.length > 1) return review("SKU repetido na Olist");
  const live = await deps.getProduct(matches[0].id);
  patch.olist_product_id = live.id;
  if (normalizeSku(live.sku) !== normalizeSku(site.sku)) return review("código do produto na Olist diferente do SKU");

  const sale = money(live.price);
  const exception = list.exceptions.find((entry) => entry.productId === live.id) ?? null;
  // Numa exceção o preço que vale é o promocional; `preco` guarda o valor cheio.
  const current = exception ? exception.promoPrice ?? exception.price : null;
  if (revert && target === null) {
    // Não havia exceção antes: voltar = plano igual ao preço de venda. Nunca exclui.
    target = sale;
    patch.plan_price = target;
  }
  if (target === null) return review("produto sem preço de venda na Olist");

  if (exception && samePlanPrice(current, target)) {
    return { status: "done", reason: "já estava igual", patch: { ...patch, olist_price_after: current } };
  }
  patch.olist_price_before = current;
  patch.olist_full_before = exception?.price ?? null;
  patch.had_exception_before = exception !== null;

  const expectedSite = money(row.expected_site_price);
  if (!revert && expectedSite !== null && !samePlanPrice(expectedSite, currentSite)) {
    return review(`preço de plano do site mudou: esperado ${brl(expectedSite)}, agora ${brl(currentSite)}`);
  }
  const known = money(row.expected_olist_price);
  if (exception && !samePlanPrice(known, current)) {
    return review(`valor na Olist (${brl(current)}) diferente do último que o site conhecia (${brl(known)})`);
  }

  if (!revert) {
    const costs = [money(site.cost), money(live.cost)].filter((cost): cost is number => cost !== null);
    const cost = costs.length ? Math.max(...costs) : null;
    if (cost !== null && target <= cost + 0.004) return review(`plano ${brl(target)} igual ou abaixo do custo ${brl(cost)}`);
    if (sale === null) return review("produto sem preço de venda na Olist");
    const sales = [sale, money(site.salePrice)].filter((value): value is number => value !== null);
    if (target >= Math.min(...sales) - 0.004) return review(`plano ${brl(target)} igual ou acima do preço de venda ${brl(Math.min(...sales))}`);
  }
  const full = exception ? exception.price ?? sale : sale;
  if (full === null) return review("produto sem valor cheio na Olist");
  if (full < target - 0.004) return review(`valor cheio da exceção (${brl(full)}) menor que o plano novo (${brl(target)})`);

  if (kind === "pending") {
    const baseline = current ?? known;
    if (baseline !== null) {
      const percent = Math.abs(target - baseline) / baseline * 100;
      const limit = safeLimit(deps.maxAutoChangePercent);
      if (percent > limit + 1e-9) {
        return review(`mudança de ${percentText(percent)}% acima do limite automático de ${String(limit).replace(".", ",")}%`);
      }
    }
  }
  // Altera só o promocional e reenvia o valor cheio lido agora.
  return { status: "ready", item: { productId: live.id, price: full, promoPrice: target }, patch };
}

export interface PlanRoundDeps extends PlanItemDeps {
  listId: string;
  writeMode: ListWriteMode;
  /** Lista inteira pela v3, lida na hora. */
  readList(): Promise<PlanList>;
  /** Contagem das exceções pela v2 (todas as páginas). */
  countExceptionsV2(): Promise<number>;
  /** Cópia da lista inteira ANTES do PUT. Se falhar, nada é enviado. */
  saveBackup(list: PlanList): Promise<void>;
  /** Preço anterior da linha ANTES do envio. Se falhar, nada é enviado. */
  saveBefore(rowId: string, patch: PlanPatch): Promise<void>;
  putList(body: ReturnType<typeof listPutBody>): Promise<void>;
  /** Desliga plan_auto_enabled e list_write_mode e registra o alerta. */
  disableWrites(alert: string): Promise<void>;
}

export interface PlanRoundResult {
  outcomes: PlanOutcome[];
  put: boolean;
  restored: boolean;
  alert: string | null;
}

/**
 * Uma rodada: confere as linhas, junta as prontas e faz UM PUT. Erro de limite
 * de chamadas ou de acesso antes do PUT sobe para quem chamou devolver as
 * linhas à fila sem contar tentativa.
 */
export async function runPlanRound(rows: Array<{ row: PlanRow; kind: PlanKind }>, deps: PlanRoundDeps): Promise<PlanRoundResult> {
  const result: PlanRoundResult = { outcomes: [], put: false, restored: false, alert: null };
  if (!listWriteAllowed(deps.listId)) throw new Error("lista de preços não permitida");
  const add = (row: PlanRow, status: PlanOutcomeStatus, reason: string, patch: PlanPatch = {}) =>
    result.outcomes.push({ rowId: row.id, status, reason, patch });

  const active: Array<{ row: PlanRow; kind: PlanKind }> = [];
  for (const entry of rows) {
    if (entry.kind === "pending" && !deps.autoEnabled) add(entry.row, "skip", "envio automático desligado");
    else if (deps.writeMode === "off") add(entry.row, "skip", "gravação da lista desligada");
    else active.push(entry);
  }
  if (!active.length) return result;

  const list = await deps.readList();
  const ready: Array<{ row: PlanRow; item: PlanItem; patch: PlanPatch }> = [];
  const usedProducts = new Set<string>();
  for (const { row, kind } of active) {
    let prepared: Prepared;
    try {
      prepared = await preparePlanItem(row, kind, list, deps);
    } catch (error) {
      if (isOlistRateLimitError(error) || isOlistV3AuthError(error)) throw error;
      add(row, row.attempts >= PLAN_MAX_ATTEMPTS ? "error" : "retry", `falha na conferência: ${errorText(error)}`);
      continue;
    }
    if (prepared.status !== "ready") {
      add(row, prepared.status, prepared.reason, prepared.patch);
    } else if (usedProducts.has(prepared.item.productId)) {
      add(row, "review", "outra linha desta rodada aponta para o mesmo produto da Olist", prepared.patch);
    } else {
      usedProducts.add(prepared.item.productId);
      ready.push({ row, item: prepared.item, patch: prepared.patch });
    }
  }
  if (!ready.length) return result;
  const giveUpOrRetry = (row: PlanRow, reason: string, patch: PlanPatch) =>
    add(row, row.attempts >= PLAN_MAX_ATTEMPTS ? "error" : "retry", reason, patch);

  // A leitura da v3 veio completa? Compara com a contagem da v2.
  const count = await deps.countExceptionsV2();
  if (count !== list.exceptions.length) {
    for (const entry of ready) {
      giveUpOrRetry(entry.row, `leitura da lista incompleta (v3 trouxe ${list.exceptions.length} exceções, v2 ${count}); nada foi enviado`, entry.patch);
    }
    return result;
  }

  await deps.saveBackup(list);
  for (const entry of ready) await deps.saveBefore(entry.row.id, entry.patch);

  const changed = new Map(ready.map((entry) => [entry.item.productId, entry.item]));
  const items = deps.writeMode === "full"
    ? [...backupItems(list).filter((item) => !changed.has(item.productId)), ...changed.values()]
    : [...changed.values()];
  let sendError: string | null = null;
  try {
    await deps.putList(listPutBody(list, items));
    result.put = true;
  } catch (error) {
    // Limite cheio ou acesso recusado: barrado antes do envio, nada saiu.
    if (isOlistRateLimitError(error) || isOlistV3AuthError(error)) throw error;
    sendError = errorText(error);
    result.put = true;
  }

  // Sempre relê e compara TODAS as exceções, com erro no envio ou não.
  let after: PlanList;
  try {
    after = await deps.readList();
  } catch (error) {
    result.alert = `não foi possível conferir a lista depois do envio (${isOlistRateLimitError(error) ? "limite de chamadas" : errorText(error)}); envio de plano desligado`;
    await deps.disableWrites(result.alert);
    for (const entry of ready) add(entry.row, "error", result.alert, entry.patch);
    return result;
  }
  const comparison = compareLists(list, after, changed);
  if (comparison.unexpected.length) {
    result.alert = `o envio alterou exceções que não eram para mudar (${comparison.unexpected.slice(0, 8).join(", ")}${comparison.unexpected.length > 8 ? ", ..." : ""}); envio de plano desligado`;
    await deps.disableWrites(result.alert);
    // Reenvia a cópia salva UMA única vez.
    try {
      await deps.putList(listPutBody(list, backupItems(list)));
      result.restored = true;
      result.alert += "; cópia anterior reenviada";
    } catch (error) {
      result.alert += `; a cópia anterior NÃO foi reenviada (${errorText(error)})`;
    }
    for (const entry of ready) add(entry.row, "error", result.alert, entry.patch);
    return result;
  }
  const afterById = new Map(after.exceptions.map((entry) => [entry.productId, entry]));
  for (const entry of ready) {
    const now = afterById.get(entry.item.productId)?.promoPrice ?? null;
    if (!comparison.notApplied.includes(entry.item.productId)) {
      add(entry.row, "done", sendError ? "enviado (confirmado na releitura)" : "enviado", { ...entry.patch, olist_price_after: now });
    } else if (sendError) {
      giveUpOrRetry(entry.row, `envio falhou: ${sendError}`, entry.patch);
    } else {
      add(entry.row, "error", `releitura diferente: enviado ${brl(entry.item.promoPrice)}, a Olist ficou com ${brl(now)}`, { ...entry.patch, olist_price_after: now });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// 5. Custo (Olist -> site) e recálculo
// ---------------------------------------------------------------------------

/** Margem da categoria e se ela foi CADASTRADA (ou é Ração). O padrão de 5% não conta. */
export function subscriberMarginInfo(
  productId: string,
  categories: SubscriberCategory[],
  links: SubscriberProductCategory[],
  rules: SubscriberCategoryRule[],
): { percent: number; defined: boolean } {
  if (isProductInFeedCategory(productId, categories, links)) return { percent: FEED_SUBSCRIBER_MARGIN, defined: true };
  const percent = subscriberMarginForProduct(productId, categories, links, rules, -1);
  return percent < 0 ? { percent: 5, defined: false } : { percent, defined: true };
}

export interface CatalogItem {
  id: string;
  sku: string;
  cost: number | null;
  price: number | null;
}

export interface CatalogProgress {
  nextPage: number;
  totalPages: number | null;
  items: CatalogItem[];
}

export const emptyCatalogProgress = (): CatalogProgress => ({ nextPage: 1, totalPages: null, items: [] });

/**
 * Lê o catálogo a partir da página guardada. Limite cheio: para, guarda a
 * página e continua na próxima rodada. Só `complete` permite concluir algo.
 */
export async function collectCatalog(
  progress: CatalogProgress,
  fetchPage: (page: number) => Promise<{ totalPages: number; products: CatalogItem[] }>,
  maxPages = 60,
): Promise<{ progress: CatalogProgress; complete: boolean; limited: boolean }> {
  const state: CatalogProgress = { ...progress, items: [...progress.items] };
  while (state.totalPages === null || state.nextPage <= state.totalPages) {
    if (state.nextPage > maxPages) throw new Error("catálogo da Olist maior que o esperado");
    let page;
    try {
      page = await fetchPage(state.nextPage);
    } catch (error) {
      if (isOlistRateLimitError(error)) return { progress: state, complete: false, limited: true };
      throw error;
    }
    state.totalPages = page.totalPages;
    state.items.push(...page.products.map(({ id, sku, cost, price }) => ({ id, sku, cost, price })));
    state.nextPage += 1;
  }
  return { progress: state, complete: state.totalPages !== null && state.totalPages >= 1 && state.items.length > 0, limited: false };
}

export interface SiteCost {
  variantId: string;
  productId: string;
  sku: string | null;
  cost: number | null;
}

/** Casa por SKU exato e único nos dois lados. Só chamar com a leitura COMPLETA. */
export function matchCosts(catalog: CatalogItem[], site: SiteCost[]) {
  const group = <T>(rows: T[], key: (row: T) => string) => {
    const map = new Map<string, T[]>();
    for (const row of rows) {
      const value = key(row);
      if (value) map.set(value, [...(map.get(value) ?? []), row]);
    }
    return map;
  };
  const olistBySku = group(catalog, (row) => normalizeSku(row.sku));
  const siteBySku = group(site, (row) => normalizeSku(row.sku));
  const pairs: Array<{ site: SiteCost; olist: CatalogItem }> = [];
  const problems: Array<{ site: SiteCost; reason: string }> = [];
  for (const row of site) {
    const sku = normalizeSku(row.sku);
    if (!sku) problems.push({ site: row, reason: "SKU ausente" });
    else if ((siteBySku.get(sku)?.length ?? 0) > 1) problems.push({ site: row, reason: "SKU repetido no site" });
    else if ((olistBySku.get(sku)?.length ?? 0) > 1) problems.push({ site: row, reason: "SKU repetido na Olist" });
    else if (olistBySku.has(sku)) pairs.push({ site: row, olist: olistBySku.get(sku)![0] });
  }
  return { pairs, problems };
}

export interface CostChangeInput {
  newCost: number | null;
  currentCost: number | null;
  salePrice: number | null;
  currentPlan: number | null;
  priceOrigin: string | null;
  audience: string | null;
  margin: { percent: number; defined: boolean };
  maxChangePercent: number;
}

export interface CostChange {
  action: "apply" | "review" | "ineligible" | "ignore" | "same";
  reason: string;
  planAfter: number | null;
}

/** Decide o que fazer com um custo novo. Só "apply" grava (por applyProductCost). */
export function planCostChange(input: CostChangeInput): CostChange {
  const newCost = money(input.newCost);
  const none = (action: CostChange["action"], reason: string): CostChange => ({ action, reason, planAfter: null });
  if (newCost === null) return none("ignore", "custo novo vazio, zero ou negativo");
  if (samePlanPrice(newCost, money(input.currentCost))) return none("same", "custo igual");
  if (!SUBSCRIBER_AUDIENCES.includes(input.audience ?? "")) return none("ineligible", "produto não é vendido a assinante");
  if (input.priceOrigin !== "rule") {
    return none("ineligible", input.priceOrigin === "manual"
      ? "preço de plano definido à mão"
      : input.priceOrigin === "olist"
      ? "preço de plano vindo da lista da Olist"
      : "sem preço de plano por regra");
  }
  if (!input.margin.defined) return none("ineligible", "sem margem definida");
  const planAfter = priceFromCostAndMargin(newCost, input.margin.percent);
  const review = (reason: string): CostChange => ({ action: "review", reason, planAfter });
  const sale = money(input.salePrice);
  if (sale === null) return review("preço de venda desconhecido");
  if (newCost >= sale - 0.004) return review(`custo novo ${brl(newCost)} igual ou acima do preço de venda ${brl(sale)}: o produto sumiria da loja`);
  if (planAfter <= newCost + 0.004) return review(`plano novo ${brl(planAfter)} igual ou abaixo do custo`);
  if (planAfter >= sale - 0.004) return review(`plano novo ${brl(planAfter)} igual ou acima do preço de venda ${brl(sale)}`);
  const currentPlan = money(input.currentPlan);
  if (currentPlan === null) return review("sem preço de plano atual para comparar");
  const percent = Math.abs(planAfter - currentPlan) / currentPlan * 100;
  const limit = safeLimit(input.maxChangePercent);
  if (percent > limit + 1e-9) {
    return review(`plano mudaria ${percentText(percent)}% (de ${brl(currentPlan)} para ${brl(planAfter)}), acima do limite de ${String(limit).replace(".", ",")}%`);
  }
  return { action: "apply", reason: "recalculado pelo custo novo", planAfter };
}
