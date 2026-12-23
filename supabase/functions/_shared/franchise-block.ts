// Trava de compra da franquia por cobrança vencida: boletos do site e avulsas
// lançadas direto na Olist. Usada por todo caminho que cria pedido de franquia.

import { type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";
import { fetchAllRows } from "./fetch-all-rows.ts";
import { buildFranchiseStatement } from "./franchise-statement.ts";

export interface FranchiseBlockSettings {
  manually_blocked?: boolean | null;
  blocked_reason?: string | null;
  skip_payment_block?: boolean | null;
  block_on_any_open_invoice?: boolean | null;
}

const OLIST_TIMEOUT_MS = 12_000;
export const FRANCHISE_OVERDUE_MESSAGE =
  "Existe uma cobrança pendente que bloqueia novos pedidos. Veja em Pagamentos o que falta quitar.";

/** Situações de cobrança que impedem a compra. */
export function blockingStatuses(settings: FranchiseBlockSettings | null): string[] {
  if (settings?.skip_payment_block) return [];
  return settings?.block_on_any_open_invoice
    ? ["pending", "processing", "confirmed", "overdue"]
    : ["overdue"];
}

/** Mensagem do bloqueio, ou null se a franquia pode comprar. */
export async function franchisePurchaseBlock(
  admin: SupabaseClient,
  userId: string,
  settings: FranchiseBlockSettings | null,
  olistToken: string,
): Promise<string | null> {
  if (settings?.manually_blocked) return settings.blocked_reason || "Franquia bloqueada para novos pedidos";
  const statuses = blockingStatuses(settings);
  if (!statuses.length) return null;

  // Todas as sessões, sem corte: uma que ficasse de fora escaparia da trava.
  const sessions = await fetchAllRows<{ id: string }>(admin, "checkout_sessions", "id", {
    orderBy: "id",
    filter: (query) => query.eq("user_id", userId).eq("customer_type", "franchise"),
  });
  if (sessions.length) {
    const { count, error } = await admin.from("payments").select("id", { count: "exact", head: true })
      .in("checkout_session_id", sessions.map((session) => session.id))
      .in("status", statuses);
    if (error) throw error;
    if ((count ?? 0) > 0) return FRANCHISE_OVERDUE_MESSAGE;
  }

  // Olist fora do ar ou lenta não segura a venda: valem só os boletos do site.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const statement = await Promise.race([
      buildFranchiseStatement(admin, userId, olistToken, { withLinks: false, priority: "interactive" }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("a Olist demorou para responder")), OLIST_TIMEOUT_MS);
      }),
    ]);
    if (!statement.olistChecked) console.warn(`franchise-block: avulsas de ${userId} não conferidas`);
    return statement.payments.some((payment) =>
        payment.source === "olist-avulsa" && statuses.includes(payment.status)
      )
      ? FRANCHISE_OVERDUE_MESSAGE
      : null;
  } catch (error) {
    console.error("franchise-block avulsas:", error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
