import { isTransientOlistError } from "./olist-issues.ts";
import {
  isOlistRateLimitError,
  normalizeSku,
  type OlistProductPrice,
  OlistRateLimitError,
  roundMoney,
} from "./olist-core.ts";

// As partes sem `Deno` moram em olist-core.ts (os testes do site as importam);
// continuam exportadas daqui para quem já importava de olist.ts.
export { isOlistRateLimitError, normalizeSku, OlistRateLimitError, roundMoney };
export type { OlistProductPrice };
import { checkImportedTwins, type TwinCheckResult, type TwinOrderView } from "./franchise-twin.ts";

export const OLIST_PRODUCTS_SEARCH_URL = "https://api.tiny.com.br/api2/produtos.pesquisa.php";
export const OLIST_ORDER_CREATE_URL = "https://api.tiny.com.br/api2/pedido.incluir.php";
export const OLIST_ORDER_SEARCH_URL = "https://api.tiny.com.br/api2/pedidos.pesquisa.php";
export const OLIST_RECEIVABLE_CREATE_URL = "https://api.tiny.com.br/api2/conta.receber.incluir.php";
export const OLIST_RECEIVABLE_SEARCH_URL =
  "https://api.tiny.com.br/api2/contas.receber.pesquisa.php";
export const OLIST_RECEIVABLE_GET_URL = "https://api.tiny.com.br/api2/conta.receber.obter.php";
export const OLIST_ORDER_GET_URL = "https://api.tiny.com.br/api2/pedido.obter.php";
export const OLIST_INVOICE_GENERATE_URL =
  "https://api.tiny.com.br/api2/gerar.nota.fiscal.pedido.php";
export const OLIST_INVOICE_GET_URL = "https://api.tiny.com.br/api2/nota.fiscal.obter.php";
export const OLIST_INVOICE_LINK_URL = "https://api.tiny.com.br/api2/nota.fiscal.obter.link.php";
export const OLIST_INVOICE_ISSUE_URL = "https://api.tiny.com.br/api2/nota.fiscal.emitir.php";
export const OLIST_ORDER_LAUNCH_RECEIVABLES_URL =
  "https://api.tiny.com.br/api2/pedido.lancar.contas.php";
export const OLIST_RECEIVABLE_SETTLE_URL = "https://api.tiny.com.br/api2/conta.receber.baixar.php";
export const OLIST_ORDER_STATUS_URL = "https://api.tiny.com.br/api2/pedido.alterar.situacao.php";
export const OLIST_INVOICE_LAUNCH_RECEIVABLES_URL =
  "https://api.tiny.com.br/api2/nota.fiscal.lancar.contas.php";
export const OLIST_CONTACTS_SEARCH_URL = "https://api.tiny.com.br/api2/contatos.pesquisa.php";

/** Marca gravada em `obs` de todo pedido de franquia criado pelo site. */
export const FRANCHISE_ORDER_MARKER = "Pedido de franquia TudoPraPet";

export interface OlistCost {
  id: string;
  sku: string;
  name: string;
  cost: number;
}

export interface OlistFranchiseCustomer {
  name: string;
  tradeName?: string;
  stateRegistration?: string;
  cpfCnpj: string;
  email: string;
  phone: string;
  address: string;
  number: string;
  complement?: string;
  neighborhood: string;
  postalCode: string;
  city: string;
  state: string;
}

export interface OlistFranchiseOrderItem {
  sku: string;
  description: string;
  quantity: number;
  unitPrice: number;
}

export interface OlistFranchiseOrderInput {
  externalReference: string;
  customer: OlistFranchiseCustomer;
  deliveryAddress?: OlistFranchiseCustomer;
  items: OlistFranchiseOrderItem[];
  shippingAmount: number;
  serviceFee: number;
  total: number;
  dueDate: string;
  shippingMethod?: string;
  paymentMethod?: string;
  paymentHolder?: string;
  ecommerceName?: string;
  invoicePurpose?: "resale" | "final_consumption";
  natureOperationId?: string;
}

export function olistOtherExpensesForTotal(
  items: OlistFranchiseOrderItem[],
  shippingAmount: number,
  total: number,
): number {
  const productsTotal = items.reduce(
    (sum, item) => sum + roundMoney(item.unitPrice) * item.quantity,
    0,
  );
  const otherExpenses = roundMoney(total - shippingAmount - productsTotal);
  if (!Number.isFinite(otherExpenses) || otherExpenses < 0) {
    throw new Error("Custo dos itens da Olist excede o total do pedido");
  }
  return otherExpenses;
}

export interface OlistCreatedOrder {
  id: string;
  number: string;
}

export interface OlistImportedOrder extends OlistCreatedOrder {
  externalReference: string;
}

export interface OlistOrderReconciliationDetails extends OlistImportedOrder {
  total: number;
  customerCpfCnpj: string;
  customerEmail: string;
  ecommerceName: string;
  invoiceId: string | null;
}

export interface OlistReceivable {
  id: string;
  status: "aberto" | "pago" | "cancelado" | "cancelada" | "parcial" | string;
  documentNumber?: string;
  dueDate?: string;
  amount?: number;
  balance?: number;
  boletoUrl?: string | null;
}

export interface OlistInvoice {
  id: string;
  number: string;
  series?: string;
  issued: boolean;
  /** Cancelada ou denegada: existe, mas não vale como nota da venda. */
  voided?: boolean;
  accessKey?: string | null;
  accessUrl?: string | null;
}

type OlistProduct = {
  id?: string | number;
  codigo?: string | number;
  nome?: string;
  preco_custo?: string | number;
};

type OlistSearchResponse = {
  retorno?: {
    status?: string;
    codigo_erro?: number;
    erros?: Array<{ erro?: string }>;
    produtos?: Array<{ produto?: OlistProduct }>;
  };
};

export function subscriberPriceFromCost(cost: number): number {
  return roundMoney(cost * 1.05);
}

export function normalizeOlistId(value: unknown): string | null {
  const id = String(value ?? "").trim();
  return !id || /^0+$/.test(id) ? null : id;
}

export function normalizedExternalOrderReferences(value: unknown): string[] {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return [];
  const withoutHash = raw.replace(/^#+/, "");
  return [...new Set([raw, withoutHash].filter(Boolean))];
}

export function olistExternalReferenceMatches(
  externalReference: unknown,
  references: unknown[],
): boolean {
  const external = new Set(normalizedExternalOrderReferences(externalReference));
  return references.some((reference) =>
    normalizedExternalOrderReferences(reference).some((candidate) => external.has(candidate))
  );
}

function truncate(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

export function toOlistDate(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(`${value}T12:00:00-03:00`);
  if (Number.isNaN(date.getTime())) throw new Error("Data inválida para a Olist");
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

// IE com tamanho errado (ex.: SP com 11 dígitos) vai para a NF-e e, com
// `atualizar_cliente`, sobrescreve o cadastro certo do cliente na Olist. Fora
// do tamanho válido o campo não é enviado e a Olist mantém o que já tem.
const STATE_REGISTRATION_DIGITS: Record<string, number> = { SP: 12 };

export function validOlistStateRegistration(value: unknown, state: unknown): string | null {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (!digits) return null;
  const expected = STATE_REGISTRATION_DIGITS[String(state ?? "").trim().toUpperCase()];
  if (expected ? digits.length !== expected : digits.length < 8 || digits.length > 14) return null;
  return digits;
}

function olistStateRegistration(customer: OlistFranchiseCustomer): Record<string, string> {
  const ie = validOlistStateRegistration(customer.stateRegistration, customer.state);
  return ie ? { ie } : {};
}

function olistCustomer(customer: OlistFranchiseCustomer): Record<string, unknown> {
  return {
    nome: truncate(customer.name, 50),
    ...(customer.tradeName ? { nome_fantasia: truncate(customer.tradeName, 50) } : {}),
    tipo_pessoa: customer.cpfCnpj.replace(/\D/g, "").length === 14 ? "J" : "F",
    cpf_cnpj: customer.cpfCnpj.replace(/\D/g, ""),
    ...olistStateRegistration(customer),
    endereco: truncate(customer.address, 50),
    numero: truncate(customer.number, 10),
    complemento: truncate(customer.complement, 50),
    bairro: truncate(customer.neighborhood, 30),
    cep: customer.postalCode.replace(/\D/g, "").slice(0, 8),
    cidade: truncate(customer.city, 30),
    uf: truncate(customer.state, 2).toUpperCase(),
    fone: truncate(customer.phone, 40),
    email: truncate(customer.email, 50),
    atualizar_cliente: "S",
  };
}

function olistDeliveryAddress(customer: OlistFranchiseCustomer): Record<string, unknown> {
  return {
    tipo_pessoa: customer.cpfCnpj.replace(/\D/g, "").length === 14 ? "J" : "F",
    cpf_cnpj: customer.cpfCnpj.replace(/\D/g, ""),
    ...olistStateRegistration(customer),
    endereco: truncate(customer.address, 50),
    numero: truncate(customer.number, 10),
    complemento: truncate(customer.complement, 50),
    bairro: truncate(customer.neighborhood, 30),
    cep: customer.postalCode.replace(/\D/g, "").slice(0, 8),
    cidade: truncate(customer.city, 30),
    uf: truncate(customer.state, 2).toUpperCase(),
    fone: truncate(customer.phone, 40),
    nome_destinatario: truncate(customer.name, 60),
  };
}

export function buildOlistFranchiseOrder(input: OlistFranchiseOrderInput): Record<string, unknown> {
  if (!input.items.length) throw new Error("Pedido da Olist sem itens");
  return {
    pedido: {
      data_pedido: toOlistDate(new Date()),
      cliente: olistCustomer(input.customer),
      ...(input.deliveryAddress
        ? {
          endereco_entrega: olistDeliveryAddress(input.deliveryAddress),
        }
        : {}),
      itens: input.items.map((entry) => ({
        item: {
          ...(entry.sku ? { codigo: truncate(entry.sku, 60) } : {}),
          descricao: truncate(entry.description, 120),
          unidade: "UN",
          quantidade: entry.quantity,
          valor_unitario: roundMoney(entry.unitPrice),
        },
      })),
      valor_frete: roundMoney(input.shippingAmount),
      outras_despesas: roundMoney(input.serviceFee),
      forma_frete: truncate(input.shippingMethod, 30),
      ...(input.paymentMethod ? { forma_pagamento: truncate(input.paymentMethod, 30) } : {}),
      ...(input.natureOperationId
        ? { id_natureza_operacao: truncate(input.natureOperationId, 30) }
        : {}),
      parcelas: [{
        parcela: {
          data: toOlistDate(input.dueDate),
          valor: roundMoney(input.total),
          destino: "Contas a Receber",
          ...(input.paymentMethod ? { forma_pagamento: truncate(input.paymentMethod, 30) } : {}),
        },
      }],
      // Nasce em aberto: a automação da Olist "Emitir NFe ao aprovar o pedido"
      // gera a nota sem lançar contas, e com nota gerada a Olist recusa lançar
      // as contas pelo pedido. O site lança as contas e só depois aprova
      // (`ensureOlistOrderApproved`).
      situacao: "aberto",
      numero_pedido_ecommerce: truncate(input.externalReference, 50),
      ecommerce: truncate(input.ecommerceName || "TudoPraPet", 50),
      obs: truncate(
        `${FRANCHISE_ORDER_MARKER} ${input.externalReference} - NF-e: ${
          input.invoicePurpose === "final_consumption" ? "consumo final" : "revenda"
        }`,
        100,
      ),
      obs_internas: truncate(
        `Outras despesas R$ ${roundMoney(input.serviceFee).toFixed(2)} - Finalidade: ${
          input.invoicePurpose === "final_consumption" ? "consumo final" : "revenda"
        }`,
        100,
      ),
    },
  };
}

export function buildOlistReceivable(
  input: OlistFranchiseOrderInput,
  documentNumber: string,
): Record<string, unknown> {
  return {
    conta: {
      data: toOlistDate(new Date()),
      vencimento: toOlistDate(input.dueDate),
      valor: roundMoney(input.total),
      nro_documento: truncate(documentNumber, 9),
      cliente: olistCustomer(input.customer),
      historico: truncate(`Pedido de franquia TudoPraPet ${input.externalReference}`, 300),
      ...(input.paymentMethod ? { forma_pagamento: truncate(input.paymentMethod, 30) } : {}),
      ...(input.paymentHolder ? { portador: truncate(input.paymentHolder, 100) } : {}),
      ocorrencia: "U",
    },
  };
}

function responseErrors(payload: any): string {
  const root = payload?.retorno ?? {};
  const direct = (root.erros ?? []).map((entry: any) => entry?.erro).filter(Boolean);
  const rawRecords = root.registros
    ? (Array.isArray(root.registros) ? root.registros : [root.registros])
    : [];
  const records = rawRecords.flatMap((entry: any) => {
    const record = entry?.registro ?? entry;
    return (record?.erros ?? []).map((error: any) => error?.erro).filter(Boolean);
  });
  return [...direct, ...records].join("; ") || "A Olist recusou a operação";
}

// A Olist bloqueia a API por alguns minutos quando recebe chamadas demais em
// sequência ("API Bloqueada - Excedido o número de acessos"). Como a
// conciliação roda a cada 10 minutos e pode ter um acúmulo de dias para
// processar, cada chamada espera um intervalo mínimo em relação à anterior e,
// quando a Olist sinaliza bloqueio, as próximas chamadas esperam o bloqueio
// passar em vez de insistir e renovar o bloqueio.
let olistLastCallAt = 0;
let olistBlockedUntil = 0;
const OLIST_MIN_INTERVAL_MS = 400;
const OLIST_BLOCK_BACKOFF_MS = 90_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Limite compartilhado entre TODAS as functions (tabela olist_api_rate). O
// intervalo local acima vale só dentro de uma function; várias rodando juntas
// passavam do limite do plano. As automações usam no máximo 70% do limite por
// minuto; o restante fica para o checkout (pedido, boleto, custo de franquia).
export type OlistCallPriority = "interactive" | "background";
let olistPriority: OlistCallPriority = "interactive";
let olistRateLimitedUntil = 0;
const BACKGROUND_SHARE = 0.7;

/** Automações (conciliação, sincronização, webhook) chamam no início. */
export function setOlistCallPriority(priority: OlistCallPriority) {
  olistPriority = priority;
}

export function olistCallsPerMinute(): number {
  const configured = Number(Deno.env.get("OLIST_API_CALLS_PER_MINUTE"));
  return Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : 30;
}

async function sharedLimiterRpc(name: string, body: Record<string, unknown>): Promise<unknown> {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  // Sem banco (testes) ou limitador indisponível: segue só com o intervalo local.
  if (!url || !key) return null;
  try {
    const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

async function claimOlistCall(): Promise<void> {
  // Sem banco (testes, execução local): não há limite compartilhado.
  if (!Deno.env.get("SUPABASE_URL") || !Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")) return;
  if (olistRateLimitedUntil > Date.now()) {
    throw new OlistRateLimitError(olistRateLimitedUntil - Date.now());
  }
  const limit = olistCallsPerMinute();
  const background = olistPriority === "background";
  const effective = background ? Math.max(1, Math.floor(limit * BACKGROUND_SHARE)) : limit;
  // Automação espera pouco (a fila continua na próxima rodada); checkout
  // espera mais antes de desistir.
  const giveUpAt = Date.now() + (background ? 20_000 : 15_000);
  for (;;) {
    const wait = Number(await sharedLimiterRpc("claim_olist_api_call", { p_limit: effective }));
    if (!Number.isFinite(wait) || wait <= 0) return;
    if (Date.now() + wait > giveUpAt) {
      olistRateLimitedUntil = Date.now() + wait;
      throw new OlistRateLimitError(wait);
    }
    await sleep(Math.min(wait, 5_000) + Math.floor(Math.random() * 250));
  }
}

async function olistThrottle(): Promise<void> {
  await claimOlistCall();
  const now = Date.now();
  const waitFor = Math.max(
    olistBlockedUntil - now,
    olistLastCallAt + OLIST_MIN_INTERVAL_MS - now,
  );
  if (waitFor > 0) await sleep(waitFor);
  olistLastCallAt = Date.now();
}

function noteOlistBlock() {
  olistBlockedUntil = Date.now() + OLIST_BLOCK_BACKOFF_MS;
  void sharedLimiterRpc("report_olist_api_block", {
    p_seconds: Math.round(OLIST_BLOCK_BACKOFF_MS / 1000),
  });
}

/** O registro consultado não existe (mais) na Olist: foi excluído. */
export class OlistNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OlistNotFoundError";
  }
}

// Códigos da API: 20 = consulta sem registros; 32 = registro não localizado.
function lookupError(payload: any): Error {
  const message = responseErrors(payload);
  return Number(payload?.retorno?.codigo_erro) === 20 ? new OlistNotFoundError(message) : new Error(message);
}

async function olistPost(url: string, token: string, fields: Record<string, string>): Promise<any> {
  await olistThrottle();
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body: new URLSearchParams({ token, formato: "JSON", ...fields }),
  });
  if (!response.ok) throw new Error(`Olist respondeu HTTP ${response.status}`);
  const payload = await response.json();
  if (payload?.retorno?.status === "Erro" && Number(payload?.retorno?.codigo_erro) !== 20) {
    const message = responseErrors(payload);
    if (message.includes("API Bloqueada")) noteOlistBlock();
    if (Number(payload.retorno.codigo_erro) === 32) throw new OlistNotFoundError(message);
    throw new Error(message);
  }
  return payload;
}

function firstRecord(payload: any): any {
  const records = payload?.retorno?.registros;
  const entry = Array.isArray(records) ? records[0] : records;
  return entry?.registro ?? entry ?? null;
}

export async function createOlistFranchiseOrder(
  input: OlistFranchiseOrderInput,
  token: string,
): Promise<OlistCreatedOrder> {
  const existing = await findOlistOrderByExternalReference(input.externalReference, token);
  if (existing) return existing;
  let payload: any;
  try {
    payload = await olistPost(OLIST_ORDER_CREATE_URL, token, {
      pedido: JSON.stringify(buildOlistFranchiseOrder(input)),
    });
  } catch (error) {
    const recovered = await findOlistOrderByExternalReference(input.externalReference, token);
    if (recovered) return recovered;
    throw error;
  }
  const record = firstRecord(payload);
  if (!record?.id) throw new Error(responseErrors(payload));
  return { id: String(record.id), number: String(record.numero ?? record.id) };
}

/**
 * Todos os pedidos da Olist com este número de e-commerce (o do site e,
 * quando a importação da Shopify duplica, a cópia importada).
 */
export async function listOlistOrdersByEcommerceNumber(
  externalReference: string,
  token: string,
): Promise<OlistCreatedOrder[]> {
  const found = new Map<string, OlistCreatedOrder>();
  for (const candidate of normalizedExternalOrderReferences(externalReference)) {
    const payload = await olistPost(OLIST_ORDER_SEARCH_URL, token, { numeroEcommerce: candidate });
    if (Number(payload?.retorno?.codigo_erro) === 20) continue;
    for (const entry of payload?.retorno?.pedidos ?? []) {
      const order = entry?.pedido ?? entry;
      // Aceita "#1235" e "1235": a importação Shopify pode gravar com cerquilha.
      if (!order?.id || !olistExternalReferenceMatches(order?.numero_ecommerce, [externalReference])) {
        continue;
      }
      found.set(String(order.id), { id: String(order.id), number: String(order.numero ?? order.id) });
    }
  }
  return [...found.values()];
}

export interface OlistOrderOrigin {
  /** Criado pelo checkout de franquia do site (marca em `obs`). */
  createdBySite: boolean;
  situation: string;
  invoiceId: string | null;
}

export async function getOlistOrderOrigin(id: string, token: string): Promise<OlistOrderOrigin> {
  const payload = await olistPost(OLIST_ORDER_GET_URL, token, { id });
  const order = payload?.retorno?.pedido;
  if (!order?.id) throw lookupError(payload);
  return {
    createdBySite: String(order.obs || "").includes(FRANCHISE_ORDER_MARKER),
    situation: String(order.situacao || "").trim(),
    invoiceId: normalizeOlistId(order.id_nota_fiscal),
  };
}

/**
 * Pedido de franquia que o site já criou para este número. Ignora a cópia
 * que a importação da Shopify cria: ela não tem a natureza, o vencimento nem
 * as parcelas do checkout, e lançar contas nela cobraria errado.
 */
export async function findOlistOrderByExternalReference(
  externalReference: string,
  token: string,
): Promise<OlistCreatedOrder | null> {
  for (const order of await listOlistOrdersByEcommerceNumber(externalReference, token)) {
    if ((await getOlistOrderOrigin(order.id, token)).createdBySite) return order;
  }
  return null;
}

function isOpenOlistSituation(situation: string): boolean {
  return /^(em )?aberto$/i.test(situation.trim());
}

/**
 * Aprova o pedido de franquia depois que as contas foram lançadas. A aprovação
 * dispara a automação da Olist que gera a NF-e. Pedido já aprovado (ou além)
 * fica como está. Devolve true quando aprovou agora.
 */
export async function ensureOlistOrderApproved(orderId: string, token: string): Promise<boolean> {
  const origin = await getOlistOrderOrigin(orderId, token);
  if (!isOpenOlistSituation(origin.situation)) return false;
  await olistPost(OLIST_ORDER_STATUS_URL, token, { id: orderId, situacao: "aprovado" });
  return true;
}

export type { TwinCheckResult, TwinFinding } from "./franchise-twin.ts";

/** Pedido como as regras da cópia de franquia precisam (pedido.obter). */
export async function getOlistOrderTwinView(id: string, token: string): Promise<TwinOrderView> {
  const payload = await olistPost(OLIST_ORDER_GET_URL, token, { id });
  const order = payload?.retorno?.pedido;
  if (!order?.id) throw lookupError(payload);
  return {
    id: String(order.id),
    number: String(order.numero ?? order.id),
    externalReference: String(order.numero_ecommerce || order.ecommerce?.numeroPedidoEcommerce || "").trim(),
    situation: String(order.situacao || "").trim(),
    createdBySite: String(order.obs || "").includes(FRANCHISE_ORDER_MARKER),
    invoiceId: normalizeOlistId(order.id_nota_fiscal),
    cpfCnpj: String(order.cliente?.cpf_cnpj || "").replace(/\D/g, ""),
    items: (order.itens ?? []).map((entry: any) => {
      const item = entry?.item ?? entry;
      return {
        sku: String(item?.codigo || "").trim(),
        description: String(item?.descricao || "").trim(),
        quantity: Number(item?.quantidade) || 0,
      };
    }),
  };
}

/**
 * A integração Shopify da Olist às vezes importa de novo um pedido que o site
 * já criou, e a cópia baixa o estoque pela segunda vez. Aponta a cópia com o
 * motivo e só cancela com `cancel` true (stock_settings.cancel_twins_enabled)
 * E todas as regras de franchise-twin.ts verdadeiras, lidas na hora.
 */
export function findImportedTwinOrders(
  siteOrderId: string,
  token: string,
  cancel: boolean,
): Promise<TwinCheckResult> {
  return checkImportedTwins(siteOrderId, cancel, {
    listByEcommerceNumber: (reference) => listOlistOrdersByEcommerceNumber(reference, token),
    getOrder: (id) => getOlistOrderTwinView(id, token),
    countReceivables: async (orderId) => (await listOlistReceivablesByOrigin(orderId, token)).length,
    cancelOrder: async (id) => {
      await olistPost(OLIST_ORDER_STATUS_URL, token, { id, situacao: "cancelado" });
    },
  });
}

/**
 * Busca o pedido pelo número do e-commerce, sem janela de datas. Cobre vendas
 * antigas que a varredura recente (`findImportedOlistOrders`) já não alcança,
 * para que nenhuma venda paga fique para sempre "aguardando importação".
 */
export async function findOlistOrderByEcommerceNumber(
  references: unknown[],
  token: string,
): Promise<OlistImportedOrder | null> {
  const candidates = [...new Set(references.flatMap(normalizedExternalOrderReferences))];
  for (const candidate of candidates) {
    const payload = await olistPost(OLIST_ORDER_SEARCH_URL, token, {
      numeroEcommerce: candidate,
    });
    if (Number(payload?.retorno?.codigo_erro) === 20) continue;
    for (const entry of payload?.retorno?.pedidos ?? []) {
      const order = entry?.pedido ?? entry;
      const externalReference = String(order?.numero_ecommerce || "").trim();
      if (!order?.id || !olistExternalReferenceMatches(externalReference, references)) continue;
      return {
        id: String(order.id),
        number: String(order.numero ?? order.id),
        externalReference,
      };
    }
  }
  return null;
}

/**
 * Localiza pedidos que a integração Shopify já importou no ERP. Uma única
 * varredura atende vários checkouts e evita uma chamada Olist por pedido.
 */
export async function findImportedOlistOrders(
  references: unknown[],
  token: string,
  lookbackDays = 14,
): Promise<OlistImportedOrder[]> {
  const wanted = references.flatMap(normalizedExternalOrderReferences);
  if (!wanted.length) return [];
  const todayDate = new Date();
  const initialDate = new Date(todayDate);
  initialDate.setDate(todayDate.getDate() - Math.max(1, lookbackDays));
  const found = new Map<string, OlistImportedOrder>();

  // A API pagina a pesquisa. Cinco páginas cobrem o volume normal sem deixar
  // uma conta com histórico grande transformar o cron em uma varredura infinita.
  for (let page = 1; page <= 5; page++) {
    const payload = await olistPost(OLIST_ORDER_SEARCH_URL, token, {
      dataInicial: toOlistDate(initialDate),
      dataFinal: toOlistDate(todayDate),
      pagina: String(page),
    });
    if (Number(payload?.retorno?.codigo_erro) === 20) break;
    const orders = payload?.retorno?.pedidos ?? [];
    for (const entry of orders) {
      const order = entry?.pedido ?? entry;
      const externalReference = String(order?.numero_ecommerce || "").trim();
      if (!order?.id || !olistExternalReferenceMatches(externalReference, wanted)) continue;
      found.set(String(order.id), {
        id: String(order.id),
        number: String(order.numero ?? order.id),
        externalReference,
      });
    }
    const totalPages = Number(payload?.retorno?.numero_paginas || 1);
    if (!orders.length || !Number.isFinite(totalPages) || page >= totalPages) break;
  }
  return [...found.values()];
}

export async function getOlistOrderReconciliationDetails(
  id: string,
  token: string,
): Promise<OlistOrderReconciliationDetails> {
  const payload = await olistPost(OLIST_ORDER_GET_URL, token, { id });
  const order = payload?.retorno?.pedido;
  if (!order?.id) throw new Error(responseErrors(payload));
  return {
    id: String(order.id),
    number: String(order.numero ?? order.id),
    externalReference: String(
      order.numero_ecommerce || order.ecommerce?.numeroPedidoEcommerce || "",
    ).trim(),
    total: Number(order.total_pedido),
    customerCpfCnpj: String(order.cliente?.cpf_cnpj || "").replace(/\D/g, ""),
    customerEmail: String(order.cliente?.email || "").trim().toLowerCase(),
    ecommerceName: String(order.ecommerce?.nomeEcommerce || "").trim(),
    invoiceId: normalizeOlistId(order.id_nota_fiscal),
  };
}

export async function findOlistReceivableByDocument(
  documentNumber: string,
  token: string,
): Promise<OlistReceivable | null> {
  const payload = await olistPost(OLIST_RECEIVABLE_SEARCH_URL, token, {
    numero_doc: documentNumber,
  });
  if (Number(payload?.retorno?.codigo_erro) === 20) return null;
  const entry = payload?.retorno?.contas?.[0];
  const account = entry?.conta ?? entry;
  if (!account?.id) return null;
  return {
    id: String(account.id),
    status: String(account.situacao || "aberto").toLowerCase(),
    documentNumber: String(account.numero_doc || documentNumber),
    dueDate: account.data_vencimento ? String(account.data_vencimento) : undefined,
    amount: Number(account.valor),
    balance: Number(account.saldo),
  };
}

/** Conta a receber de um cliente, como vem da pesquisa (inclui avulsas). */
export interface OlistCustomerReceivable {
  id: string;
  clientName: string;
  historico: string;
  documentNumber: string | null;
  bankNumber: string | null;
  /** situacao da Olist: aberto | pago | parcial | cancelado. */
  status: string;
  dueDate: string | null;
  issueDate: string | null;
  amount: number;
  balance: number;
}

/** Converte a data dd/mm/yyyy da Olist para ISO yyyy-mm-dd (ou null). */
export function olistDateToIso(value: unknown): string | null {
  const match = String(value ?? "").trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : null;
}

/** Status da franquia para uma conta avulsa, a partir da situacao da Olist. */
export function avulsaReceivableStatus(
  situacao: string,
  dueDateIso: string | null,
  todayIso: string,
): "received" | "processing" | "overdue" | "pending" {
  const status = situacao.toLowerCase();
  if (status === "pago") return "received";
  if (status === "parcial") return "processing";
  if (dueDateIso && dueDateIso < todayIso) return "overdue";
  return "pending";
}

const sameName = (value: string) =>
  value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Nomes dos contatos da Olist com exatamente este CNPJ/CPF (pode haver mais de
 * um cadastro). A pesquisa exige `pesquisa` (parte do nome), então tenta cada
 * nome conhecido e o começo dele, sempre confirmando o documento na resposta.
 */
export async function findOlistContactNamesByDocument(
  cpfCnpj: string,
  names: string[],
  token: string,
): Promise<string[]> {
  const digits = cpfCnpj.replace(/\D/g, "");
  if (!digits) return [];
  const terms = new Set(
    names.map((name) => name.trim()).filter(Boolean)
      .flatMap((name) => [name, name.split(/\s+/).slice(0, 2).join(" ")]),
  );
  for (const term of terms) {
    const payload = await olistPost(OLIST_CONTACTS_SEARCH_URL, token, {
      pesquisa: truncate(term, 100),
      cpf_cnpj: digits,
    });
    if (Number(payload?.retorno?.codigo_erro) === 20) continue;
    const found = (payload?.retorno?.contatos ?? [])
      .map((entry: any) => entry?.contato ?? entry)
      .filter((contact: any) =>
        contact?.nome && String(contact.cpf_cnpj || "").replace(/\D/g, "") === digits
      )
      .map((contact: any) => String(contact.nome));
    if (found.length) return [...new Set<string>(found)];
  }
  return [];
}

/**
 * Todas as contas a receber de um cliente, pela pesquisa por nome_cliente (a API
 * não filtra por CNPJ). Pagina até `maxPages` para não varrer históricos enormes.
 * Inclui as contas avulsas lançadas direto na Olist.
 */
export async function listOlistReceivablesByClientName(
  clientName: string,
  token: string,
  maxPages = 3,
): Promise<OlistCustomerReceivable[]> {
  const name = clientName.trim();
  if (!name) return [];
  const out: OlistCustomerReceivable[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const payload = await olistPost(OLIST_RECEIVABLE_SEARCH_URL, token, {
      nome_cliente: truncate(name, 100),
      pagina: String(page),
    });
    if (Number(payload?.retorno?.codigo_erro) === 20) break;
    const contas = payload?.retorno?.contas ?? [];
    for (const entry of contas) {
      const conta = entry?.conta ?? entry;
      // A pesquisa é por parte do nome: conta de outro cliente nunca pode vazar.
      if (!conta?.id || sameName(String(conta.nome_cliente || "")) !== sameName(name)) continue;
      out.push({
        id: String(conta.id),
        clientName: String(conta.nome_cliente || ""),
        historico: String(conta.historico || ""),
        documentNumber: conta.numero_doc ? String(conta.numero_doc) : null,
        bankNumber: conta.numero_banco ? String(conta.numero_banco) : null,
        status: String(conta.situacao || "aberto").toLowerCase(),
        dueDate: olistDateToIso(conta.data_vencimento),
        issueDate: olistDateToIso(conta.data_emissao),
        amount: Number(conta.valor) || 0,
        balance: Number(conta.saldo) || 0,
      });
    }
    const totalPages = Number(payload?.retorno?.numero_paginas || 1);
    if (!contas.length || !Number.isFinite(totalPages) || page >= totalPages) break;
  }
  return out;
}

export async function createOlistReceivable(
  input: OlistFranchiseOrderInput,
  documentNumber: string,
  token: string,
): Promise<OlistReceivable> {
  const existing = await findOlistReceivableByDocument(documentNumber, token);
  if (existing) return existing;
  const payload = await olistPost(OLIST_RECEIVABLE_CREATE_URL, token, {
    conta: JSON.stringify(buildOlistReceivable(input, documentNumber)),
  });
  const record = firstRecord(payload);
  if (!record?.id) throw new Error(responseErrors(payload));
  return { id: String(record.id), status: "aberto", documentNumber };
}

async function listOlistReceivablesByOrigin(
  originId: string,
  token: string,
): Promise<OlistReceivable[]> {
  const payload = await olistPost(OLIST_RECEIVABLE_SEARCH_URL, token, { id_origem: originId });
  if (Number(payload?.retorno?.codigo_erro) === 20) return [];
  return (payload?.retorno?.contas ?? [])
    .map((entry: any) => entry?.conta ?? entry)
    .filter((account: any) => account?.id)
    .map((account: any) => ({
      id: String(account.id),
      status: String(account.situacao || "aberto").toLowerCase(),
      documentNumber: account.numero_doc ? String(account.numero_doc) : undefined,
      dueDate: account.data_vencimento ? String(account.data_vencimento) : undefined,
      amount: Number(account.valor),
      balance: Number(account.saldo),
    }));
}

export async function findOlistReceivableByOrder(
  orderId: string,
  token: string,
): Promise<OlistReceivable | null> {
  return (await listOlistReceivablesByOrigin(orderId, token))[0] ?? null;
}

const CANCELLED_RECEIVABLE_STATUSES = ["cancelado", "cancelada"];

export class OlistDuplicateReceivableError extends Error {
  constructor(orderId: string, receivableIds: string[]) {
    super(
      `Duplicidade: ${receivableIds.length} contas a receber ativas para o pedido Olist ${orderId} ` +
        `(${receivableIds.join(", ")}). Nenhuma baixa foi feita; cancele a conta indevida na Olist.`,
    );
    this.name = "OlistDuplicateReceivableError";
  }
}

/**
 * Venda já paga não pode deixar outra conta viva na Olist. Antes da baixa,
 * confere todas as contas ligadas ao pedido e à nota dele; havendo outra conta
 * não cancelada, não baixa nada e deixa o financeiro decidir qual cancelar.
 */
export async function assertSingleOlistReceivable(
  orderId: string,
  receivableId: string,
  token: string,
): Promise<void> {
  const invoiceId = await getOlistOrderInvoiceId(orderId, token);
  const accounts = new Map<string, OlistReceivable>();
  for (const origin of [orderId, ...(invoiceId ? [invoiceId] : [])]) {
    for (const account of await listOlistReceivablesByOrigin(origin, token)) {
      accounts.set(account.id, account);
    }
  }
  const active = [...accounts.values()]
    .filter((account) => !CANCELLED_RECEIVABLE_STATUSES.includes(account.status));
  if (active.some((account) => account.id !== receivableId)) {
    const ids = [...new Set([receivableId, ...active.map((account) => account.id)])];
    throw new OlistDuplicateReceivableError(orderId, ids);
  }
}

export async function ensureOlistOrderReceivable(
  orderId: string,
  token: string,
): Promise<OlistReceivable> {
  const existing = await findOlistReceivableByOrder(orderId, token);
  if (existing) return existing;

  // Depois que uma NF-e e gerada, a Olist troca a origem financeira do pedido
  // pela nota. Nesse estado `id_origem = pedido` nao encontra a conta e tentar
  // lanca-la outra vez e recusado. Consulte tambem a nota antes e depois da
  // tentativa para reaproveitar a conta que a Olist ja criou.
  let invoiceId = await getOlistOrderInvoiceId(orderId, token);
  if (invoiceId) {
    const invoiceReceivable = await findOlistReceivableByOrder(invoiceId, token);
    if (invoiceReceivable) return invoiceReceivable;
    // Nota gerada sem contas (automação "Emitir NFe ao aprovar"): pelo pedido
    // a Olist recusa ("existe nota fiscal gerada"); pela nota, aceita.
    return await launchOlistReceivablesFromInvoice(orderId, invoiceId, token);
  }

  try {
    await olistPost(OLIST_ORDER_LAUNCH_RECEIVABLES_URL, token, { id: orderId });
  } catch (error) {
    // A nota pode ter sido gerada entre as consultas. Recupere a conta antes
    // de propagar o erro; se ela nao existir, preserve a falha original.
    invoiceId = await getOlistOrderInvoiceId(orderId, token);
    if (invoiceId) {
      const invoiceReceivable = await findOlistReceivableByOrder(invoiceId, token);
      if (invoiceReceivable) return invoiceReceivable;
      const message = error instanceof Error ? error.message : String(error);
      if (/existe nota fiscal gerada/i.test(message)) {
        return await launchOlistReceivablesFromInvoice(orderId, invoiceId, token);
      }
    }
    throw error;
  }

  const created = await findOlistReceivableByOrder(orderId, token) ||
    (invoiceId ? await findOlistReceivableByOrder(invoiceId, token) : null);
  if (!created) throw new Error("A Olist não devolveu a conta a receber do pedido");
  return created;
}

async function launchOlistReceivablesFromInvoice(
  orderId: string,
  invoiceId: string,
  token: string,
): Promise<OlistReceivable> {
  try {
    await olistPost(OLIST_INVOICE_LAUNCH_RECEIVABLES_URL, token, { id: invoiceId });
  } catch (error) {
    // Outra execução pode ter lançado entre a consulta e esta chamada.
    const recovered = await findOlistReceivableByOrder(invoiceId, token) ||
      await findOlistReceivableByOrder(orderId, token);
    if (recovered) return recovered;
    throw error;
  }
  const created = await findOlistReceivableByOrder(invoiceId, token) ||
    await findOlistReceivableByOrder(orderId, token);
  if (!created) throw new Error("A Olist não devolveu a conta a receber da nota do pedido");
  return created;
}

export async function getOlistReceivable(id: string, token: string): Promise<OlistReceivable> {
  const payload = await olistPost(OLIST_RECEIVABLE_GET_URL, token, {
    id,
    obter_link_boleto: "S",
  });
  const account = payload?.retorno?.conta;
  if (!account?.id) throw lookupError(payload);
  return {
    id: String(account.id),
    status: String(account.situacao || "aberto").toLowerCase(),
    documentNumber: account.nro_documento ? String(account.nro_documento) : undefined,
    dueDate: account.vencimento ? String(account.vencimento) : undefined,
    amount: Number(account.valor),
    balance: Number(account.saldo),
    boletoUrl: typeof account.link_boleto === "string" ? account.link_boleto : null,
  };
}

/**
 * A cobrança deixou de existir na Olist: a conta foi excluída E o pedido foi
 * cancelado ou excluído. Só a falta da conta não basta (podem relançá-la).
 */
export async function isOlistChargeGone(
  receivableId: string,
  orderId: string,
  token: string,
): Promise<boolean> {
  try {
    await getOlistReceivable(receivableId, token);
    return false;
  } catch (error) {
    if (!(error instanceof OlistNotFoundError)) throw error;
  }
  try {
    return /^cancelad/i.test((await getOlistOrderOrigin(orderId, token)).situation);
  } catch (error) {
    if (error instanceof OlistNotFoundError) return true;
    throw error;
  }
}

export async function settleOlistReceivable(
  id: string,
  token: string,
  input: {
    paidAt: Date;
    amount: number;
    destinationAccount?: string;
    history?: string;
  },
): Promise<void> {
  const current = await getOlistReceivable(id, token);
  if (current.status.toLowerCase() === "pago") return;
  if (["cancelado", "cancelada"].includes(current.status.toLowerCase())) {
    throw new Error("A conta a receber da Olist está cancelada");
  }
  const account = {
    id,
    data: toOlistDate(input.paidAt),
    valorPago: roundMoney(input.amount),
    ...(input.destinationAccount
      ? { contaDestino: truncate(input.destinationAccount, 100) }
      : {}),
    ...(input.history ? { historico: truncate(input.history, 300) } : {}),
  };
  try {
    const payload = await olistPost(OLIST_RECEIVABLE_SETTLE_URL, token, {
      conta: JSON.stringify({ conta: account }),
    });
    const record = firstRecord(payload);
    if (record?.status && String(record.status).toLowerCase() !== "ok") {
      throw new Error(responseErrors(payload));
    }
  } catch (error) {
    // Duas execuções podem observar "aberto" quase juntas. A segunda recebe
    // este retorno da Olist; financeiramente o resultado desejado já ocorreu.
    if (/j[aá] foi paga/i.test(error instanceof Error ? error.message : String(error))) return;
    throw error;
  }
}

export async function getOlistOrderInvoiceId(
  orderId: string,
  token: string,
): Promise<string | null> {
  const payload = await olistPost(OLIST_ORDER_GET_URL, token, { id: orderId });
  // A Olist devolve "0" quando o pedido ainda nao tem nota; nao e um ID valido.
  const invoiceId = payload?.retorno?.pedido?.id_nota_fiscal;
  return normalizeOlistId(invoiceId);
}

export async function getOlistInvoice(id: string, token: string): Promise<OlistInvoice> {
  const payload = await olistPost(OLIST_INVOICE_GET_URL, token, { id });
  const invoice = payload?.retorno?.nota_fiscal;
  if (!invoice?.id) throw new Error(responseErrors(payload));
  const accessKey = invoice.chave_acesso ? String(invoice.chave_acesso) : null;
  // Nota cancelada/denegada continua com chave de acesso, mas não vale como
  // nota da venda. A API v2 devolve a situação como código (3 = cancelada,
  // 10 = denegada) ou texto, conforme o endpoint.
  const situation = String(invoice.situacao ?? "").trim();
  const voided = situation === "3" || situation === "10" || /cancel|denegad/i.test(situation);
  const issued = !voided && (Boolean(accessKey) || /autorizad|emitid/i.test(situation));
  let accessUrl = invoice.link_acesso ? String(invoice.link_acesso) : null;
  if (!accessUrl && issued) {
    // nota.fiscal.obter nao traz o link; a API tem um endpoint proprio para ele.
    try {
      const linkPayload = await olistPost(OLIST_INVOICE_LINK_URL, token, { id: String(invoice.id) });
      const link = linkPayload?.retorno?.link_nfe;
      if (typeof link === "string" && /^https?:\/\//.test(link)) accessUrl = link;
    } catch (error) {
      console.error("olist invoice link:", error);
    }
  }
  return {
    id: String(invoice.id),
    number: String(invoice.numero ?? ""),
    series: invoice.serie !== undefined ? String(invoice.serie) : undefined,
    issued,
    voided,
    accessKey,
    accessUrl,
  };
}

export interface OlistOrderListEntry {
  id: string;
  number: string;
  externalReference: string;
  situation: string;
  orderDate: string | null;
  customerName: string;
  total: number;
}

/**
 * Uma página da pesquisa de pedidos (100 por página). `filters` aceita os
 * parâmetros da API v2, ex.: `dataAtualizacao` ou `dataInicial`/`dataFinal`.
 */
export async function listOlistOrdersPage(
  filters: Record<string, string>,
  page: number,
  token: string,
): Promise<{ orders: OlistOrderListEntry[]; totalPages: number }> {
  const payload = await olistPost(OLIST_ORDER_SEARCH_URL, token, {
    ...filters,
    pagina: String(page),
  });
  if (Number(payload?.retorno?.codigo_erro) === 20) return { orders: [], totalPages: 0 };
  const orders = (payload?.retorno?.pedidos ?? [])
    .map((entry: any) => entry?.pedido ?? entry)
    .filter((order: any) => order?.id)
    .map((order: any) => ({
      id: String(order.id),
      number: String(order.numero ?? order.id),
      externalReference: String(order.numero_ecommerce || "").trim(),
      situation: String(order.situacao || "").trim(),
      orderDate: order.data_pedido ? String(order.data_pedido) : null,
      customerName: String(order.nome || "").trim(),
      total: Number(order.valor),
    }));
  const totalPages = Number(payload?.retorno?.numero_paginas || 1);
  return { orders, totalPages: Number.isFinite(totalPages) ? totalPages : 1 };
}

export interface OlistOrderSnapshot {
  id: string;
  number: string;
  externalReference: string;
  situation: string;
  orderDate: string | null;
  total: number;
  customer: { name: string; cpfCnpj: string; email: string };
  items: Array<{ sku: string; description: string; quantity: number; unitPrice: number }>;
  trackingCode: string | null;
  invoiceId: string | null;
}

/** Pedido completo, usado para vendas lançadas direto na Olist. */
export async function getOlistOrderSnapshot(
  id: string,
  token: string,
): Promise<OlistOrderSnapshot> {
  const payload = await olistPost(OLIST_ORDER_GET_URL, token, { id });
  const order = payload?.retorno?.pedido;
  if (!order?.id) throw new Error(responseErrors(payload));
  return {
    id: String(order.id),
    number: String(order.numero ?? order.id),
    externalReference: String(
      order.numero_ecommerce || order.ecommerce?.numeroPedidoEcommerce || "",
    ).trim(),
    situation: String(order.situacao || "").trim(),
    orderDate: order.data_pedido ? String(order.data_pedido) : null,
    total: Number(order.total_pedido),
    customer: {
      name: String(order.cliente?.nome || "").trim(),
      cpfCnpj: String(order.cliente?.cpf_cnpj || "").replace(/\D/g, ""),
      email: String(order.cliente?.email || "").trim().toLowerCase(),
    },
    items: (order.itens ?? []).map((entry: any) => {
      const item = entry?.item ?? entry;
      return {
        sku: String(item?.codigo || "").trim(),
        description: String(item?.descricao || "").trim(),
        quantity: Number(item?.quantidade) || 0,
        unitPrice: Number(item?.valor_unitario) || 0,
      };
    }),
    trackingCode: order.codigo_rastreamento ? String(order.codigo_rastreamento) : null,
    invoiceId: normalizeOlistId(order.id_nota_fiscal),
  };
}

export async function generateOlistInvoice(orderId: string, token: string): Promise<OlistInvoice> {
  const existingId = await getOlistOrderInvoiceId(orderId, token);
  if (existingId) return await getOlistInvoice(existingId, token);
  const payload = await olistPost(OLIST_INVOICE_GENERATE_URL, token, {
    id: orderId,
    modelo: "NFe",
  });
  const record = firstRecord(payload);
  if (!record?.idNotaFiscal) throw new Error(responseErrors(payload));
  return {
    id: String(record.idNotaFiscal),
    number: String(record.numero ?? ""),
    series: record.serie !== undefined ? String(record.serie) : undefined,
    issued: false,
  };
}

export async function issueOlistInvoice(
  invoice: OlistInvoice,
  token: string,
): Promise<OlistInvoice> {
  const current = await getOlistInvoice(invoice.id, token);
  if (current.issued) return current;
  // Reemitir nota cancelada/denegada falha na Olist; a venda precisa de uma
  // nota nova, decidida por uma pessoa (pode ser devolução ou cancelamento).
  if (current.voided) {
    throw new Error(
      `A NF-e ${current.number || current.id} do pedido está cancelada ou denegada na Olist`,
    );
  }
  let payload: any;
  try {
    payload = await olistPost(OLIST_INVOICE_ISSUE_URL, token, {
      id: invoice.id,
      enviarEmail: "S",
    });
  } catch (error) {
    // Nota já enviada à SEFAZ (aguardando retorno) ou já autorizada: a Olist
    // recusa um novo envio. Não é rejeição fiscal — relê e segue como está.
    const message = error instanceof Error ? error.message : String(error);
    if (/apenas notas pendentes ou rejeitadas/i.test(message)) {
      return await getOlistInvoice(invoice.id, token);
    }
    throw error;
  }
  const issued = payload?.retorno?.nota_fiscal;
  if (!issued && payload?.retorno?.status !== "OK") throw new Error(responseErrors(payload));
  const confirmed = await getOlistInvoice(String(issued?.id ?? invoice.id), token);
  // A autorizacao da SEFAZ e assincrona. Quando a Olist aceitou a emissao, a
  // nota pode continuar pendente por algum tempo; isso nao deve impedir que o
  // rascunho seja concluido como pedido na Shopify. Falhas reais da chamada de
  // emissao continuam sendo lancadas acima por `olistPost`.
  return confirmed;
}

export function findExactOlistCost(
  payload: OlistSearchResponse,
  requestedSku: string,
): OlistCost | null {
  const sku = normalizeSku(requestedSku);
  const products = payload.retorno?.produtos ?? [];
  const product = products
    .map((entry) => entry.produto)
    .find((candidate) => normalizeSku(candidate?.codigo) === sku);
  if (!product) return null;

  const cost = Number(product.preco_custo);
  if (!Number.isFinite(cost) || cost <= 0) return null;
  return {
    id: String(product.id ?? ""),
    sku: String(product.codigo ?? "").trim(),
    name: String(product.nome ?? "").trim(),
    cost: roundMoney(cost),
  };
}

export async function fetchOlistCostBySku(sku: string, token: string): Promise<OlistCost | null> {
  const body = new URLSearchParams({ token, pesquisa: sku.trim(), formato: "JSON" });
  await olistThrottle();
  const response = await fetch(OLIST_PRODUCTS_SEARCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body,
  });
  if (!response.ok) throw new Error(`Olist respondeu HTTP ${response.status}`);

  const payload = await response.json() as OlistSearchResponse;
  if (payload.retorno?.status === "Erro") {
    // A API usa o erro 20 tambem quando a pesquisa simplesmente nao encontra o SKU.
    if (payload.retorno.codigo_erro === 20) return null;
    const detail = payload.retorno.erros?.map((entry) => entry.erro).filter(Boolean).join("; ");
    if (detail?.includes("API Bloqueada")) noteOlistBlock();
    throw new Error(detail || "A Olist recusou a consulta");
  }
  return findExactOlistCost(payload, sku);
}

/** Produto do catálogo da Olist, como vem em `produtos.pesquisa` (só leitura). */
export interface OlistCatalogProduct {
  id: string;
  sku: string;
  name: string;
  price: number | null;
  promoPrice: number | null;
  cost: number | null;
  status: string | null;
  variationType: string | null;
}

export interface OlistCatalogPage {
  page: number;
  totalPages: number;
  products: OlistCatalogProduct[];
}

function olistMoney(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? roundMoney(number) : null;
}

export function parseOlistCatalogProduct(raw: any): OlistCatalogProduct | null {
  const id = normalizeOlistId(raw?.id);
  if (!id) return null;
  return {
    id,
    sku: String(raw?.codigo ?? "").trim(),
    name: String(raw?.nome ?? "").trim(),
    price: olistMoney(raw?.preco),
    promoPrice: olistMoney(raw?.preco_promocional),
    cost: olistMoney(raw?.preco_custo),
    status: raw?.situacao ? String(raw.situacao) : null,
    variationType: raw?.tipoVariacao ? String(raw.tipoVariacao) : null,
  };
}

/**
 * Uma página do catálogo inteiro (pesquisa sem termo: ativos e inativos, 100
 * por página). Só leitura: o site nunca grava na Olist.
 */
export async function fetchOlistCatalogPage(token: string, page: number): Promise<OlistCatalogPage> {
  const payload = await olistPost(OLIST_PRODUCTS_SEARCH_URL, token, {
    pesquisa: "",
    pagina: String(page),
  });
  if (payload?.retorno?.status !== "OK") return { page, totalPages: page - 1, products: [] };
  const products = (payload.retorno.produtos ?? [])
    .map((entry: any) => parseOlistCatalogProduct(entry?.produto ?? entry))
    .filter((product: OlistCatalogProduct | null): product is OlistCatalogProduct => product !== null);
  return { page, totalPages: Math.max(page, Number(payload.retorno.numero_paginas) || page), products };
}

export interface OlistPriceList {
  id: string;
  name: string;
  adjustmentPercent: number;
}

export interface OlistPriceListException {
  productId: string;
  price: number | null;
  promoPrice: number | null;
}

function olistRecords(payload: any): any[] {
  const raw = payload?.retorno?.registros;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((entry: any) => entry?.registro ?? entry);
}

/** Listas de preço da Olist (ex.: Franqueados). Só leitura. */
export async function fetchOlistPriceLists(token: string): Promise<OlistPriceList[]> {
  const lists: OlistPriceList[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const payload = await olistPost(
      "https://api.tiny.com.br/api2/listas.precos.pesquisa.php",
      token,
      { pesquisa: "", pagina: String(page) },
    );
    if (payload?.retorno?.status !== "OK") break;
    for (const record of olistRecords(payload)) {
      const id = normalizeOlistId(record?.id);
      if (!id) continue;
      const percent = Number(String(record?.acrescimo_desconto ?? "0").replace(",", "."));
      lists.push({
        id,
        name: String(record?.descricao ?? "").trim(),
        adjustmentPercent: Number.isFinite(percent) ? percent : 0,
      });
    }
    if (page >= (Number(payload.retorno.numero_paginas) || 1)) break;
  }
  return lists;
}

export interface OlistPriceListExceptionPage {
  page: number;
  totalPages: number;
  exceptions: OlistPriceListException[];
}

/** Uma página (100) das exceções (preço próprio por produto) de uma lista. Só leitura. */
export async function fetchOlistPriceListExceptionsPage(
  token: string,
  listId: string,
  page: number,
): Promise<OlistPriceListExceptionPage> {
  const payload = await olistPost(
    "https://api.tiny.com.br/api2/listas.precos.excecoes.php",
    token,
    { idListaPreco: listId, pagina: String(page) },
  );
  if (payload?.retorno?.status !== "OK") return { page, totalPages: page - 1, exceptions: [] };
  const exceptions: OlistPriceListException[] = [];
  for (const record of olistRecords(payload)) {
    const productId = normalizeOlistId(record?.id_produto);
    if (!productId) continue;
    exceptions.push({
      productId,
      price: olistMoney(record?.preco),
      promoPrice: olistMoney(record?.preco_promocional),
    });
  }
  return { page, totalPages: Math.max(page, Number(payload.retorno.numero_paginas) || page), exceptions };
}

export type FranchiseInvoiceStatus = "issued" | "pending" | "rejected";

export interface FranchiseInvoiceOutcome {
  invoice: OlistInvoice | null;
  status: FranchiseInvoiceStatus;
  error: string | null;
}

/**
 * Gera/emite a NF-e da franquia sem nunca interromper o checkout.
 * A nota é obrigação fiscal posterior: rejeição da Olist/SEFAZ (CFOP, ICMS,
 * etc.) vira alerta e fica para reprocessamento, mas o pedido na Shopify
 * segue. Reaproveita o id já salvo para nunca gerar uma segunda nota.
 */
export async function issueFranchiseInvoiceSafely(
  params: {
    orderId: string;
    savedInvoice: OlistInvoice | null;
    token: string;
    onInvoiceGenerated?: (invoice: OlistInvoice) => Promise<void>;
    /**
     * Pedido de franquia nasce em aberto: aprova antes de gerar a nota. Só
     * para pedidos criados pelo checkout de franquia, nunca para importados.
     */
    approveOrder?: boolean;
    /** Espera a automação da Olist gerar a nota depois de aprovar (padrão 5 s). */
    automationWaitMs?: number;
  },
): Promise<FranchiseInvoiceOutcome> {
  let invoice = params.savedInvoice;
  try {
    try {
      return await generateAndIssue(params, invoice, (generated) => (invoice = generated));
    } catch (error) {
      // A nota salva foi excluída na Olist: sem esta retentativa a venda ficaria
      // para sempre "rejeitada". generateOlistInvoice reaproveita a nota atual
      // do pedido, se houver, e só gera uma nova quando não existe nenhuma.
      const message = error instanceof Error ? error.message : String(error);
      if (!params.savedInvoice || !/nota fiscal n[aã]o localizada/i.test(message)) throw error;
      invoice = null;
      return await generateAndIssue(params, null, (generated) => (invoice = generated));
    }
  } catch (error) {
    // Limite de chamadas não é rejeição fiscal: fica pendente e a próxima
    // rodada tenta de novo, sem aparecer como nota recusada.
    // O mesmo vale para falha passageira (rede, 5xx, bloqueio): rejeição é
    // só o que a Olist/SEFAZ recusou de fato.
    if (isOlistRateLimitError(error) || isTransientOlistError((error as Error)?.message)) {
      return { invoice, status: "pending", error: (error as Error).message };
    }
    return {
      invoice,
      status: "rejected",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function generateAndIssue(
  params: {
    orderId: string;
    token: string;
    onInvoiceGenerated?: (invoice: OlistInvoice) => Promise<void>;
    approveOrder?: boolean;
    automationWaitMs?: number;
  },
  saved: OlistInvoice | null,
  remember: (invoice: OlistInvoice) => void,
): Promise<FranchiseInvoiceOutcome> {
  let invoice = saved;
  if (!invoice) {
    // Aprovar dispara a automação "Emitir NFe ao aprovar o pedido". Espera um
    // pouco para reaproveitar a nota dela (generateOlistInvoice confere a nota
    // do pedido antes de gerar) em vez de gerar uma segunda.
    if (params.approveOrder && await ensureOlistOrderApproved(params.orderId, params.token)) {
      const wait = params.automationWaitMs ?? 5_000;
      if (wait > 0) await sleep(wait);
    }
    invoice = await generateOlistInvoice(params.orderId, params.token);
    remember(invoice);
    if (params.onInvoiceGenerated) await params.onInvoiceGenerated(invoice);
  }
  const issued = await issueOlistInvoice(invoice, params.token);
  return { invoice: issued, status: issued.issued ? "issued" : "pending", error: null };
}

// ---------------------------------------------------------------------------
// Preço de venda do site -> Olist (exceção única à mão única, 30/12/2026).
// Só a fila `olist_price_push` chama `updateOlistSalePrice`, e ela só grava o
// campo "preço de venda": custo, listas, estoque e promocional ficam fora.
// ---------------------------------------------------------------------------

export const OLIST_PRODUCT_GET_URL = "https://api.tiny.com.br/api2/produto.obter.php";
export const OLIST_PRODUCT_PRICE_UPDATE_URL =
  "https://api.tiny.com.br/api2/produto.atualizar.precos.php";

function toOlistProductPrice(raw: any): OlistProductPrice | null {
  const product = parseOlistCatalogProduct(raw);
  if (!product) return null;
  const { variationType: _variationType, ...rest } = product;
  return rest;
}

/** Leitura ao vivo de um produto (`produto.obter`). Nunca grava. */
export async function getOlistProductPrice(id: string, token: string): Promise<OlistProductPrice> {
  const payload = await olistPost(OLIST_PRODUCT_GET_URL, token, { id: String(id) });
  if (payload?.retorno?.status !== "OK") throw lookupError(payload);
  const product = toOlistProductPrice(payload.retorno.produto);
  if (!product) throw new OlistNotFoundError("Produto não localizado na Olist");
  return product;
}

/** Páginas lidas na pesquisa por SKU; acima disso o termo é amplo demais para garantir que não há repetido. */
const OLIST_SKU_SEARCH_MAX_PAGES = 3;

/**
 * Produtos cujo código é EXATAMENTE o SKU (normalizeSku), com o tipo de
 * variação (N normal, P pai, V variação). Mais de um = SKU repetido na Olist.
 */
export async function findOlistCatalogProductsBySku(sku: string, token: string): Promise<OlistCatalogProduct[]> {
  const wanted = normalizeSku(sku);
  if (!wanted) return [];
  const found = new Map<string, OlistCatalogProduct>();
  for (let page = 1; ; page++) {
    const payload = await olistPost(OLIST_PRODUCTS_SEARCH_URL, token, {
      pesquisa: sku.trim(),
      pagina: String(page),
    });
    if (payload?.retorno?.status !== "OK") break;
    for (const entry of payload.retorno.produtos ?? []) {
      const product = parseOlistCatalogProduct(entry?.produto ?? entry);
      if (product && normalizeSku(product.sku) === wanted) found.set(product.id, product);
    }
    const totalPages = Number(payload.retorno.numero_paginas) || 1;
    if (page >= totalPages) break;
    if (page >= OLIST_SKU_SEARCH_MAX_PAGES) {
      throw new Error("A pesquisa do SKU na Olist devolveu resultados demais para conferir repetidos");
    }
  }
  return [...found.values()];
}

/**
 * Produtos cujo código é EXATAMENTE o SKU (normalizeSku). Mais de um = SKU
 * repetido na Olist: quem chama não pode escolher um deles para gravar.
 */
export async function findOlistProductsBySku(sku: string, token: string): Promise<OlistProductPrice[]> {
  return (await findOlistCatalogProductsBySku(sku, token))
    .map(({ variationType: _variationType, ...product }) => product);
}

/**
 * O envio pode ou não ter chegado (rede caiu, HTTP de erro, resposta ilegível).
 * Quem chama relê a Olist antes de tentar de novo.
 */
export class OlistWriteUncertainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OlistWriteUncertainError";
  }
}

/**
 * Grava SOMENTE o preço de venda de um produto (`produto.atualizar.precos`).
 * Nunca envia `preco_promocional`. Só é sucesso com `retorno.status` "OK" e o
 * registro também "OK". O token vai na query string, então nenhuma mensagem de
 * erro daqui repassa a URL nem o texto do erro de rede (o Deno inclui a URL).
 */
export async function updateOlistSalePrice(id: string, price: number, token: string): Promise<void> {
  const productId = String(id ?? "").trim();
  if (!/^\d{1,15}$/.test(productId) || /^0+$/.test(productId)) {
    throw new Error("ID do produto na Olist inválido");
  }
  if (!Number.isFinite(price) || price <= 0) throw new Error("Preço de venda inválido");
  await olistThrottle();
  const query = new URLSearchParams({ token, formato: "JSON" });
  let response: Response;
  try {
    response = await fetch(`${OLIST_PRODUCT_PRICE_UPDATE_URL}?${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ precos: [{ id: Number(productId), preco: roundMoney(price).toFixed(2) }] }),
    });
  } catch {
    throw new OlistWriteUncertainError("Falha de rede ao enviar o preço à Olist");
  }
  if (!response.ok) throw new OlistWriteUncertainError(`Olist respondeu HTTP ${response.status}`);
  let payload: any;
  try {
    payload = await response.json();
  } catch {
    throw new OlistWriteUncertainError("Resposta ilegível da Olist ao enviar o preço");
  }
  const root = payload?.retorno;
  if (root?.status !== "OK") {
    const message = responseErrors(payload);
    if (message.includes("API Bloqueada")) noteOlistBlock();
    throw new Error(message);
  }
  const raw = root.registros;
  const records = (Array.isArray(raw) ? raw : raw ? [raw] : []).map((entry: any) => entry?.registro ?? entry);
  const record = records.find((entry: any) => String(entry?.id ?? "") === productId);
  if (!record || record.status !== "OK") throw new Error(responseErrors(payload));
}

// ---------------------------------------------------------------------------
// Estoque (30/12/2026): SÓ LEITURA. Nada no site grava estoque na Olist.
// ---------------------------------------------------------------------------

export const OLIST_PRODUCT_STOCK_URL = "https://api.tiny.com.br/api2/produto.obter.estoque.php";

export interface OlistStock {
  id: string;
  sku: string;
  name: string;
  saldo: number;
  saldoReservado: number;
  depositos: Array<{ nome: string; desconsiderar: boolean; saldo: number | null }>;
}

function strictNumber(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === "boolean") return null;
  const text = String(value).trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

/**
 * Saldo de um produto (`produto.obter.estoque`). Resposta sem saldo numérico é
 * ERRO, nunca zero: um zero inventado viraria "diferença" e, com a correção
 * ligada, zeraria o estoque da Shopify.
 */
export async function getOlistStock(id: string, token: string): Promise<OlistStock> {
  const payload = await olistPost(OLIST_PRODUCT_STOCK_URL, token, { id: String(id) });
  if (payload?.retorno?.status !== "OK") throw lookupError(payload);
  const product = payload.retorno.produto;
  const saldo = strictNumber(product?.saldo);
  if (!product || saldo === null) throw new Error("A Olist respondeu sem o saldo do produto");
  const rawDeposits = Array.isArray(product.depositos) ? product.depositos : [];
  return {
    id: String(product.id ?? id),
    sku: String(product.codigo ?? "").trim(),
    name: String(product.nome ?? "").trim(),
    saldo,
    // Reservado ausente = nada reservado; é o saldo que não pode faltar.
    saldoReservado: strictNumber(product.saldoReservado) ?? 0,
    depositos: rawDeposits.map((entry: any) => {
      const deposit = entry?.deposito ?? entry;
      return {
        nome: String(deposit?.nome ?? "").trim(),
        desconsiderar: String(deposit?.desconsiderar ?? "").trim().toUpperCase() === "S",
        saldo: strictNumber(deposit?.saldo),
      };
    }),
  };
}
