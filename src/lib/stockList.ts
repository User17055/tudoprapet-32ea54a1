// Regras de apresentação da tela Admin > Estoque. Nada aqui grava nada: a
// decisão final é sempre refeita pela function stock-audit, que relê a Olist e
// a Shopify na hora.

export type StockFilter = "todas" | "diff" | "ok" | "cadastro" | "aguardando";
export type BalanceField = "saldo" | "disponivel";

/** Situações que contam como diferença e aparecem primeiro na lista. */
export const DIFF_STATUSES = ["diff", "olist_negativo"];
export const REGISTRATION_STATUSES = ["sem_par", "sem_sku", "sku_repetido"];

export const FILTER_STATUSES: Record<Exclude<StockFilter, "todas">, string[]> = {
  diff: DIFF_STATUSES,
  ok: ["ok"],
  cadastro: REGISTRATION_STATUSES,
  aguardando: ["aguardando"],
};

export const FILTER_LABELS: Record<StockFilter, string> = {
  todas: "Todas",
  diff: "Com diferença",
  ok: "Iguais",
  cadastro: "Sem par",
  aguardando: "Aguardando",
};

export const STATUS_LABELS: Record<string, string> = {
  ok: "Igual",
  diff: "Diferente",
  olist_negativo: "Olist negativa",
  sem_par: "Sem par na Olist",
  sem_sku: "Sem SKU",
  sku_repetido: "SKU repetido",
  aguardando: "Aguardando",
};

export const isStockFilter = (value: string | null): value is StockFilter =>
  value !== null && value in FILTER_LABELS;

/**
 * A lista "Todas" mostra as diferenças primeiro e depois o resto. Dado o começo
 * da página e quantas diferenças existem, diz quais linhas buscar de cada grupo.
 */
export function splitRange(offset: number, size: number, firstCount: number) {
  const fromFirst = Math.max(0, Math.min(size, firstCount - offset));
  return {
    first: fromFirst > 0 ? { from: offset, to: offset + fromFirst - 1 } : null,
    rest: size - fromFirst > 0
      ? { from: Math.max(0, offset - firstCount), to: Math.max(0, offset - firstCount) + (size - fromFirst) - 1 }
      : null,
  };
}

/** Texto de busca seguro para o filtro do banco (sem caracteres de sintaxe). */
export const cleanSearch = (value: string) => value.replace(/[%_,()*\\"']/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);

/**
 * Valor que a Shopify passaria a ter: o número da Olist escolhido como saldo.
 * Devolve null quando não dá para corrigir (sem campo definido, saldo ausente,
 * negativo ou fracionado) — mesma regra da function.
 */
export function correctionTarget(
  check: { status: string; olist_saldo: number | null; olist_reservado: number | null; shopify_available: number | null },
  field: BalanceField | null,
): number | null {
  if (check.status !== "diff" || !field) return null;
  if (check.olist_saldo === null || check.olist_saldo === undefined || check.shopify_available === null) return null;
  const saldo = Number(check.olist_saldo);
  const target = field === "disponivel" ? saldo - Number(check.olist_reservado ?? 0) : saldo;
  return Number.isInteger(target) && target >= 0 ? target : null;
}

type CorrectionLike = { id: string; shopify_variant_id: string; status: string; origin: string; created_at: string };

/** Só a correção concluída mais recente de cada produto pode voltar ao saldo anterior. */
export function canUndo(row: CorrectionLike, all: CorrectionLike[]): boolean {
  if (row.status !== "done" || row.origin === "desfazer") return false;
  return !all.some((other) =>
    other.id !== row.id && other.shopify_variant_id === row.shopify_variant_id && other.created_at > row.created_at &&
    ["approved", "processing", "review", "done"].includes(other.status));
}

export const canRefuse = (row: { status: string }) => row.status === "review" || row.status === "approved";
