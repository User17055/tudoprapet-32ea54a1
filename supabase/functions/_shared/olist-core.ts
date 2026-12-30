// Partes da integração Olist que não dependem do runtime (sem `Deno`, sem rede).
//
// Existe para que regras puras e os testes do site (vitest/tsc) importem daqui
// sem puxar olist.ts, que usa `Deno.env`. olist.ts reexporta tudo, então quem
// já importava de lá continua igual e as classes são as mesmas.

export function normalizeSku(value: unknown): string {
  return String(value ?? "").trim().toLocaleUpperCase("pt-BR");
}

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** O limite de chamadas está cheio: a automação para e retoma na próxima rodada. */
export class OlistRateLimitError extends Error {
  readonly waitMs: number;
  constructor(waitMs: number) {
    super(`Limite de chamadas à API da Olist atingido; nova tentativa em ${Math.ceil(waitMs / 1000)} s`);
    this.name = "OlistRateLimitError";
    this.waitMs = Math.max(0, Math.ceil(waitMs));
  }
}

export function isOlistRateLimitError(error: unknown): boolean {
  return error instanceof OlistRateLimitError;
}

/** Produto lido ao vivo da Olist, só com o que a fila de preço precisa. */
export interface OlistProductPrice {
  id: string;
  sku: string;
  name: string;
  price: number | null;
  promoPrice: number | null;
  cost: number | null;
  status: string | null;
}
