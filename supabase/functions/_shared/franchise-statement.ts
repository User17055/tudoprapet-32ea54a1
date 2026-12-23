// Monta o extrato de cobranças de uma franquia: boletos criados pelo site +
// contas a receber avulsas (lançadas direto na Olist), com o status real da
// Olist e um resumo. Reaproveitado pela tela do franqueado (própria) e pelo
// painel admin (qualquer franquia, somente leitura).

import { type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";
import {
  avulsaReceivableStatus,
  findOlistContactNamesByDocument,
  getOlistInvoice,
  getOlistReceivable,
  listOlistReceivablesByClientName,
  type OlistCallPriority,
  setOlistCallPriority,
} from "./olist.ts";

export interface FranchisePaymentEntry {
  id: string;
  checkoutSessionId: string;
  orderNumber: string | null;
  invoiceNumber: string | null;
  invoiceUrl: string | null;
  invoicePurpose: "resale" | "final_consumption" | null;
  paymentTermDays: number | null;
  paymentScheduleType: "days_after_order" | "fixed_day_next_month";
  paymentDueDay: number | null;
  amount: number;
  currency: string;
  status: string;
  dueDate: string | null;
  paymentUrl: string | null;
  providerPaymentId: string | null;
  receivablePending: boolean;
  createdAt: string;
  source: "site" | "olist-avulsa";
  description: string | null;
}

export interface FranchiseStatementSummary {
  openCount: number;
  openAmount: number;
  overdueCount: number;
  overdueAmount: number;
  paidAmount: number;
  total: number;
  upToDate: boolean;
}

export interface FranchiseStatement {
  payments: FranchisePaymentEntry[];
  summary: FranchiseStatementSummary;
  /** false = a Olist não respondeu ou não há cadastro com o CNPJ/CPF: faltam avulsas. */
  olistChecked: boolean;
}

const PAID = new Set(["received", "paid"]);
const OPEN = new Set(["pending", "processing", "confirmed", "overdue"]);

/** Resumo financeiro a partir das linhas do extrato (função pura, testável). */
export function summarizeFranchiseStatement(
  payments: FranchisePaymentEntry[],
): FranchiseStatementSummary {
  let openCount = 0, openAmount = 0, overdueCount = 0, overdueAmount = 0, paidAmount = 0;
  for (const payment of payments) {
    const amount = Number(payment.amount) || 0;
    if (PAID.has(payment.status)) paidAmount += amount;
    else if (OPEN.has(payment.status)) {
      openCount++;
      openAmount += amount;
      if (payment.status === "overdue") {
        overdueCount++;
        overdueAmount += amount;
      }
    }
  }
  return {
    openCount,
    openAmount,
    overdueCount,
    overdueAmount,
    paidAmount,
    total: openAmount + paidAmount,
    upToDate: overdueCount === 0,
  };
}

export async function buildFranchiseStatement(
  admin: SupabaseClient,
  userId: string,
  olistToken: string,
  { withLinks = true, priority = "background" }: { withLinks?: boolean; priority?: OlistCallPriority } = {},
): Promise<FranchiseStatement> {
  const { data: sessions, error: sessionsError } = await admin.from("checkout_sessions")
    .select(
      "id,created_at,status,currency,total,invoice_purpose,franchise_payment_term_days,franchise_payment_schedule_type,franchise_payment_due_day,olist_order_id,olist_order_number,olist_receivable_id,olist_invoice_id,olist_invoice_number,olist_invoice_url,customer_snapshot",
    )
    .eq("user_id", userId)
    .eq("customer_type", "franchise")
    .order("created_at", { ascending: false })
    .limit(100);
  if (sessionsError) throw sessionsError;

  // Pedidos antigos não tinham o link da NF-e salvo. Recupera na Olist e persiste.
  const missingInvoiceLinks = (sessions || [])
    .filter((session) => session.olist_invoice_id && !session.olist_invoice_url)
    .slice(0, 10);
  if (withLinks && olistToken && missingInvoiceLinks.length) {
    await Promise.all(missingInvoiceLinks.map(async (session) => {
      try {
        const invoice = await getOlistInvoice(String(session.olist_invoice_id), olistToken);
        session.olist_invoice_number = invoice.number || session.olist_invoice_number;
        session.olist_invoice_url = invoice.accessUrl || null;
        if (invoice.number || invoice.accessUrl) {
          const { error: invoiceUpdateError } = await admin.from("checkout_sessions").update({
            olist_invoice_number: session.olist_invoice_number,
            olist_invoice_url: session.olist_invoice_url,
          }).eq("id", session.id);
          if (invoiceUpdateError) console.error("franchise-statement invoice save:", invoiceUpdateError);
        }
      } catch (invoiceError) {
        console.error(`franchise-statement invoice ${session.olist_invoice_id}:`, invoiceError);
      }
    }));
  }

  const sessionIds = (sessions || []).map((session) => session.id);
  // leitura-limitada: pagamentos dos ate 100 pedidos (limit 100 nas sessões acima)
  const { data: paymentRows, error: paymentsError } = !sessionIds.length
    ? { data: [], error: null }
    : await admin.from("payments")
    .select(
      "id,checkout_session_id,amount,status,due_date,provider_payment_id,provider_payment_url,created_at",
    )
    .in("checkout_session_id", sessionIds)
    .eq("provider", "olist")
    .order("created_at", { ascending: false });
  if (paymentsError) throw paymentsError;

  const latestBySession = new Map<string, Record<string, unknown>>();
  for (const payment of paymentRows || []) {
    if (!latestBySession.has(payment.checkout_session_id)) {
      latestBySession.set(payment.checkout_session_id, payment);
    }
  }

  const payments: FranchisePaymentEntry[] = (sessions || []).flatMap((session) => {
    const payment = latestBySession.get(session.id);
    // Sem pedido e sem conta na Olist, o checkout não chegou a virar cobrança.
    if (!session.olist_order_id && !payment?.provider_payment_id) return [];
    return [{
      id: String(payment?.id || session.id),
      checkoutSessionId: session.id,
      orderNumber: session.olist_order_number || session.olist_order_id || null,
      invoiceNumber: session.olist_invoice_number || null,
      invoiceUrl: session.olist_invoice_url || null,
      invoicePurpose: session.invoice_purpose || null,
      paymentTermDays: session.franchise_payment_term_days || null,
      paymentScheduleType: session.franchise_payment_schedule_type || "days_after_order",
      paymentDueDay: session.franchise_payment_due_day || null,
      amount: Number(payment?.amount ?? session.total),
      currency: session.currency || "BRL",
      status: String(payment?.status || (session.status === "cancelled" ? "cancelled" : "processing")),
      dueDate: payment?.due_date ? String(payment.due_date) : null,
      paymentUrl: payment?.provider_payment_url ? String(payment.provider_payment_url) : null,
      providerPaymentId: payment?.provider_payment_id ? String(payment.provider_payment_id) : null,
      receivablePending: Boolean(session.olist_order_id && !session.olist_receivable_id) &&
        !["cancelled", "expired", "failed"].includes(String(session.status)),
      createdAt: String(payment?.created_at || session.created_at),
      source: "site",
      description: null,
    }];
  });

  // Avulsas: contas a receber lançadas direto na Olist. Resolve o cliente pelo
  // CNPJ/CPF da própria franquia (cadastro e pedidos) e acrescenta as que o site não criou. Falha aqui
  // nunca derruba o extrato.
  // shortcut: consulta a Olist a cada chamada (2-4 requisições, background); se
  // ficar pesado, cachear um snapshot por franquia no banco.
  let olistChecked = false;
  try {
    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("name,cpf,cnpj,company_legal_name")
      .eq("user_id", userId)
      .maybeSingle();
    if (profileError) throw profileError;
    const snapshots = (sessions || [])
      .map((session) => session.customer_snapshot as { name?: string; cpfCnpj?: string } | null);
    const documents = new Set(
      [profile?.cnpj, profile?.cpf, ...snapshots.map((customer) => customer?.cpfCnpj)]
        .map((value) => String(value || "").replace(/\D/g, "")).filter(Boolean),
    );
    const names = [...new Set(
      [profile?.company_legal_name, ...snapshots.map((customer) => customer?.name), profile?.name]
        .map((value) => String(value || "").trim()).filter(Boolean),
    )];
    if (olistToken && documents.size) {
      setOlistCallPriority(priority);
      const contactNames = new Set<string>();
      for (const document of documents) {
        for (const name of await findOlistContactNamesByDocument(document, names, olistToken)) {
          contactNames.add(name);
        }
      }
      if (contactNames.size) {
        const siteReceivableIds = new Set(
          (paymentRows || [])
            .map((payment) => (payment.provider_payment_id ? String(payment.provider_payment_id) : ""))
            .filter(Boolean),
        );
        const todayIso = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" })
          .format(new Date());
        const avulsas: FranchisePaymentEntry[] = [];
        const receivables = [];
        for (const name of contactNames) {
          receivables.push(...await listOlistReceivablesByClientName(name, olistToken));
        }
        for (const receivable of receivables) {
          if (siteReceivableIds.has(receivable.id)) continue;
          siteReceivableIds.add(receivable.id);
          if (["cancelado", "cancelada"].includes(receivable.status)) continue;
          avulsas.push({
            id: `olist-${receivable.id}`,
            checkoutSessionId: "",
            orderNumber: null,
            invoiceNumber: receivable.documentNumber,
            invoiceUrl: null,
            invoicePurpose: null,
            paymentTermDays: null,
            paymentScheduleType: "days_after_order",
            paymentDueDay: null,
            amount: receivable.amount,
            currency: "BRL",
            status: avulsaReceivableStatus(receivable.status, receivable.dueDate, todayIso),
            dueDate: receivable.dueDate,
            paymentUrl: null,
            providerPaymentId: receivable.id,
            receivablePending: false,
            createdAt: receivable.issueDate ? `${receivable.issueDate}T12:00:00-03:00` : new Date().toISOString(),
            source: "olist-avulsa",
            description: receivable.historico || null,
          });
        }
        // Link do boleto das avulsas em aberto, INCLUSIVE vencidas (devem ser
        // exibidas ao franqueado). A pesquisa não traz o link, busca uma a uma
        // (obter_link_boleto), com teto para não estourar o limite da Olist. Se a
        // Olist não devolver link (ex.: recusa boleto vencido), fica "Lançada na
        // Olist". Falha por item não derruba.
        // shortcut: teto de 12 chamadas por carregamento; se precisar mais, paginar.
        const needLink = (withLinks ? avulsas : [])
          .filter((entry) => entry.status === "overdue" || entry.status === "pending")
          .slice(0, 12);
        await Promise.all(needLink.map(async (entry) => {
          try {
            const full = await getOlistReceivable(entry.providerPaymentId!, olistToken);
            if (full.boletoUrl) entry.paymentUrl = full.boletoUrl;
          } catch (linkError) {
            console.error(`franchise-statement boleto ${entry.providerPaymentId}:`, linkError);
          }
        }));
        payments.push(...avulsas);
        olistChecked = true;
      }
    }
  } catch (avulsaError) {
    console.error("franchise-statement avulsas:", avulsaError);
  }

  return { payments, summary: summarizeFranchiseStatement(payments), olistChecked };
}
