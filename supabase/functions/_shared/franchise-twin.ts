// Cópia importada de um pedido de franquia (30/12/2026).
//
// A integração Shopify da Olist às vezes importa de novo um pedido que o site
// já criou. A cópia baixa o estoque pela segunda vez. Aqui ficam as regras para
// apontar a cópia e, só quando TODAS passam, cancelá-la.
//
// Tudo é puro: as leituras e o cancelamento chegam por `deps`, para os testes
// rodarem com a Olist simulada. Na dúvida (regra falhou ou leitura deu erro),
// NÃO cancela: só aponta com o motivo.
//
// Caso real que motivou as regras: o pedido original estava CANCELADO e a
// "cópia" era o pedido ativo. Cancelar a cópia deixaria a venda sem pedido.

import { isOlistRateLimitError, normalizeSku } from "./olist-core.ts";

export interface TwinOrderView {
  id: string;
  number: string;
  externalReference: string;
  situation: string;
  /** Marca do site em `obs` (pedido criado pelo checkout de franquia). */
  createdBySite: boolean;
  /** Qualquer nota ligada ao pedido, inclusive rejeitada ou não autorizada. */
  invoiceId: string | null;
  cpfCnpj: string;
  items: Array<{ sku: string; description: string; quantity: number }>;
}

export interface TwinDeps {
  listByEcommerceNumber(reference: string): Promise<Array<{ id: string; number: string }>>;
  getOrder(id: string): Promise<TwinOrderView>;
  /** Contas a receber lançadas pelo pedido. */
  countReceivables(orderId: string): Promise<number>;
  cancelOrder(id: string): Promise<void>;
}

export interface TwinFinding {
  id: string;
  number: string;
  /** Passou em todas as regras (seria cancelada com a chave ligada). */
  wouldCancel: boolean;
  /** Por que não pode cancelar, ou o que aconteceu. */
  reason: string;
  cancelled: boolean;
  error: boolean;
}

export interface TwinCheckResult {
  /** Cópias apontadas (canceladas ou não). */
  findings: TwinFinding[];
  /** Problema com o pedido original que impede qualquer cancelamento. */
  originalProblem: string | null;
  /** A releitura depois do cancelamento não bateu: desligar a chave. */
  disableCancel: boolean;
}

export function isOpenSituation(situation: string): boolean {
  return /^(em )?aberto$/i.test(String(situation ?? "").trim());
}

export function isCancelledSituation(situation: string): boolean {
  return /^cancelad[oa]$/i.test(String(situation ?? "").trim());
}

const digits = (value: unknown) => String(value ?? "").replace(/\D/g, "");
const referenceKey = (value: unknown) => String(value ?? "").trim().replace(/^#/, "").toLocaleUpperCase("pt-BR");
const nameKey = (value: unknown) =>
  String(value ?? "").trim().replace(/\s+/g, " ").toLocaleUpperCase("pt-BR");

/** Itens somados por SKU normalizado (ou pelo nome, quando o item não tem SKU). */
export function twinItemTotals(items: TwinOrderView["items"]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const item of items) {
    const sku = normalizeSku(item.sku);
    const key = sku ? `sku:${sku}` : `nome:${nameKey(item.description)}`;
    totals.set(key, (totals.get(key) ?? 0) + (Number(item.quantity) || 0));
  }
  return totals;
}

export function sameTwinItems(a: TwinOrderView["items"], b: TwinOrderView["items"]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  if ([...a, ...b].some((item) => !Number.isFinite(item.quantity) || item.quantity <= 0)) return false;
  const left = twinItemTotals(a);
  const right = twinItemTotals(b);
  if (left.size === 0 || left.size !== right.size) return false;
  for (const [key, quantity] of left) {
    if (!right.has(key)) return false;
    const otherQuantity = right.get(key)!;
    if (!Number.isFinite(quantity) || !Number.isFinite(otherQuantity)) return false;
    if (Math.abs(otherQuantity - quantity) > 1e-9) return false;
  }
  return true;
}

/** Regra (a): o original existe, tem a marca do site e NÃO está cancelado. */
export function originalBlocksCancel(original: TwinOrderView): string | null {
  if (!original.createdBySite) return "o pedido original não tem a marca do site";
  if (isCancelledSituation(original.situation)) return "o pedido original está cancelado";
  return null;
}

/** É uma cópia a apontar? Em aberto, sem nota, sem conta e sem a marca do site. */
export function looksLikeTwin(order: TwinOrderView, receivables: number): boolean {
  return !order.createdBySite && !order.invoiceId && isOpenSituation(order.situation) && receivables === 0;
}

/**
 * Regras (b) e (c). Devolve o motivo que impede o cancelamento, ou null
 * quando a cópia passa em todas.
 */
export function twinBlocksCancel(original: TwinOrderView, twin: TwinOrderView, receivables: number): string | null {
  if (twin.createdBySite) return "a cópia tem a marca do site";
  if (!isOpenSituation(twin.situation)) return `a cópia não está em aberto (${twin.situation || "sem situação"})`;
  if (twin.invoiceId) return "a cópia tem nota fiscal";
  if (receivables > 0) return "a cópia tem conta a receber";
  if (!referenceKey(original.externalReference) || referenceKey(original.externalReference) !== referenceKey(twin.externalReference)) {
    return "número do e-commerce diferente do pedido original";
  }
  if (!sameTwinItems(original.items, twin.items)) return "itens ou quantidades diferentes do pedido original";
  const originalDocument = digits(original.cpfCnpj);
  const twinDocument = digits(twin.cpfCnpj);
  if (originalDocument && twinDocument && originalDocument !== twinDocument) {
    return "CPF/CNPJ diferente do pedido original";
  }
  return null;
}

/** Motivo da cópia ativa que não pode ser cancelada: situação atual, nota e conta. */
export function activeTwinReason(twin: TwinOrderView, receivables: number, originalCancelled: boolean): string {
  const parts = [
    originalCancelled ? "o pedido original está cancelado e este é o pedido ativo" : null,
    isOpenSituation(twin.situation)
      ? "a cópia está em aberto"
      : `a cópia não está em aberto (${twin.situation || "sem situação"})`,
    twin.invoiceId ? "com nota" : "sem nota",
    receivables > 0 ? "com conta a receber" : "sem conta a receber",
    "conferir à mão",
  ];
  return `não cancelar: ${parts.filter(Boolean).join("; ")}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "erro inesperado";
}

/**
 * Confere as cópias de um pedido do site. Com `cancelEnabled` false nunca
 * chama `cancelOrder`: só diz o motivo e se a cópia passaria nas regras.
 * Erro de limite de chamadas sobe para a rodada parar (nada foi cancelado).
 */
export async function checkImportedTwins(
  siteOrderId: string,
  cancelEnabled: boolean,
  deps: TwinDeps,
): Promise<TwinCheckResult> {
  const result: TwinCheckResult = { findings: [], originalProblem: null, disableCancel: false };

  let original: TwinOrderView;
  try {
    original = await deps.getOrder(siteOrderId);
  } catch (error) {
    if (isOlistRateLimitError(error)) throw error;
    result.originalProblem = `pedido original não encontrado ou ilegível na Olist (${errorText(error)})`;
    return result;
  }
  if (!original.externalReference) {
    result.originalProblem = "pedido original sem número de e-commerce";
    return result;
  }
  const originalBlock = originalBlocksCancel(original);

  const others = (await deps.listByEcommerceNumber(original.externalReference))
    .filter((order) => order.id !== siteOrderId);

  for (const other of others) {
    const finding: TwinFinding = {
      id: other.id, number: other.number, wouldCancel: false, reason: "", cancelled: false, error: false,
    };
    let twin: TwinOrderView;
    let receivables: number;
    try {
      twin = await deps.getOrder(other.id);
      if (twin.createdBySite || isCancelledSituation(twin.situation)) continue;
      receivables = await deps.countReceivables(other.id);
    } catch (error) {
      if (isOlistRateLimitError(error)) throw error;
      finding.reason = `não foi possível ler a cópia na Olist (${errorText(error)})`;
      finding.error = true;
      result.findings.push(finding);
      continue;
    }

    if (!looksLikeTwin(twin, receivables)) {
      // Pedido ativo com o mesmo número e sem a marca do site, já movimentado
      // (fora de "Em aberto", com nota ou com conta). NUNCA é cancelado, mas
      // continua apontado: ele segue reservando estoque e só sai da Revisão
      // Olist quando estiver cancelado ou não existir mais (caso 1457/1458).
      finding.reason = activeTwinReason(twin, receivables, isCancelledSituation(original.situation));
      result.findings.push(finding);
      continue;
    }

    const block = originalBlock ?? twinBlocksCancel(original, twin, receivables);
    if (block) {
      finding.reason = `não cancelar: ${block}`;
      result.findings.push(finding);
      continue;
    }
    finding.wouldCancel = true;
    if (!cancelEnabled) {
      finding.reason = "passaria nas regras; cancelamento automático desligado";
      result.findings.push(finding);
      continue;
    }

    // Leitura na Olist IMEDIATAMENTE antes de cancelar: original e cópia de novo.
    try {
      const freshOriginal = await deps.getOrder(siteOrderId);
      const freshTwin = await deps.getOrder(other.id);
      const freshReceivables = await deps.countReceivables(other.id);
      const freshBlock = originalBlocksCancel(freshOriginal) ?? twinBlocksCancel(freshOriginal, freshTwin, freshReceivables);
      if (freshBlock) {
        finding.wouldCancel = false;
        finding.reason = `não cancelar: ${freshBlock} (mudou na releitura)`;
        result.findings.push(finding);
        continue;
      }
    } catch (error) {
      if (isOlistRateLimitError(error)) throw error;
      finding.wouldCancel = false;
      finding.error = true;
      finding.reason = `não cancelar: releitura antes do cancelamento falhou (${errorText(error)})`;
      result.findings.push(finding);
      continue;
    }

    let cancelError: string | null = null;
    try {
      await deps.cancelOrder(other.id);
    } catch (error) {
      // Limite cheio: o limitador barra antes da chamada, nada foi enviado.
      if (isOlistRateLimitError(error)) throw error;
      cancelError = errorText(error);
    }

    // Depois de cancelar, relê: a cópia tem que estar cancelada e o original ativo.
    try {
      const afterTwin = await deps.getOrder(other.id);
      const afterOriginal = await deps.getOrder(siteOrderId);
      if (isCancelledSituation(afterOriginal.situation)) {
        finding.error = true;
        finding.reason = "ERRO: depois do cancelamento o pedido original aparece cancelado; cancelamento automático desligado";
        result.disableCancel = true;
      } else if (!isCancelledSituation(afterTwin.situation)) {
        finding.error = true;
        finding.reason = `ERRO: a cópia não ficou cancelada (${cancelError ?? `situação ${afterTwin.situation || "desconhecida"}`}); cancelamento automático desligado`;
        result.disableCancel = true;
      } else {
        finding.cancelled = true;
        finding.reason = "cópia cancelada e conferida; pedido original segue ativo";
      }
    } catch (error) {
      finding.error = true;
      finding.reason = `ERRO: não foi possível reler a Olist depois do cancelamento (${isOlistRateLimitError(error) ? "limite de chamadas" : errorText(error)}); cancelamento automático desligado`;
      result.disableCancel = true;
    }
    result.findings.push(finding);
    // Um erro depois de cancelar para tudo: nenhuma outra cópia é cancelada.
    if (result.disableCancel) break;
  }
  return result;
}
