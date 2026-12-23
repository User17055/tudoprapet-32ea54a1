import { createClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";
import { requireAdmin } from "../_shared/auth.ts";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";
import { fetchAllRows } from "../_shared/fetch-all-rows.ts";

// Somente leitura: lista TODAS as franquias com o total dos boletos do site, o
// mesmo status que a trava de pagamento usa. Não chama a Olist: a tela soma as
// avulsas depois, uma franquia por vez (admin-franchise-receivables).
const PAID = new Set(["received", "paid"]);
const OPEN = new Set(["pending", "processing", "confirmed", "overdue"]);

interface ProfileRow {
  user_id: string;
  name: string | null;
  email: string | null;
  company_trade_name: string | null;
  company_legal_name: string | null;
}
interface SessionRow { id: string; user_id: string }
interface PaymentRow { checkout_session_id: string; amount: number; status: string }
interface CreditRow {
  user_id: string;
  manually_blocked: boolean | null;
  skip_payment_block: boolean | null;
  block_on_any_open_invoice: boolean | null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return errorResponse("Método não permitido", 405);

  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  try {
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const profiles = await fetchAllRows<ProfileRow>(admin, "profiles", "user_id,name,email,company_trade_name,company_legal_name", {
      orderBy: "user_id",
      filter: (query) => query.eq("is_franchisee", true),
    });
    if (!profiles.length) return jsonResponse({ franchises: [], summary: emptySummary() });

    const userIds = profiles.map((profile) => profile.user_id);
    const sessions = await fetchAllRows<SessionRow>(admin, "checkout_sessions", "id,user_id", {
      orderBy: "id",
      filter: (query) => query.eq("customer_type", "franchise").in("user_id", userIds),
    });
    const sessionUser = new Map(sessions.map((session) => [session.id, session.user_id]));

    // Só a franquia usa provider olist, então basta filtrar por ele (evita um
    // .in gigante de IDs de sessão na URL).
    const payments = await fetchAllRows<PaymentRow>(admin, "payments", "checkout_session_id,amount,status", {
      orderBy: "id",
      filter: (query) => query.eq("provider", "olist"),
    });

    const totals = new Map<string, { openCount: number; openAmount: number; overdueCount: number; overdueAmount: number }>();
    for (const payment of payments) {
      const userId = sessionUser.get(payment.checkout_session_id);
      if (!userId) continue;
      if (PAID.has(payment.status) || !OPEN.has(payment.status)) continue;
      const amount = Number(payment.amount) || 0;
      const entry = totals.get(userId) ?? { openCount: 0, openAmount: 0, overdueCount: 0, overdueAmount: 0 };
      entry.openCount++;
      entry.openAmount += amount;
      if (payment.status === "overdue") {
        entry.overdueCount++;
        entry.overdueAmount += amount;
      }
      totals.set(userId, entry);
    }

    const credits = await fetchAllRows<CreditRow>(admin, "franchise_credit_accounts",
      "user_id,manually_blocked,skip_payment_block,block_on_any_open_invoice", {
        orderBy: "user_id",
        filter: (query) => query.in("user_id", userIds),
      });
    const creditByUser = new Map(credits.map((credit) => [credit.user_id, credit]));

    const franchises = profiles
      .map((profile) => {
        const t = totals.get(profile.user_id) ?? { openCount: 0, openAmount: 0, overdueCount: 0, overdueAmount: 0 };
        const credit = creditByUser.get(profile.user_id);
        const blocked = Boolean(credit?.manually_blocked) || (
          !credit?.skip_payment_block && (credit?.block_on_any_open_invoice ? t.openCount > 0 : t.overdueCount > 0)
        );
        return {
          userId: profile.user_id,
          name: profile.name || profile.email || "Franquia",
          email: profile.email,
          company: profile.company_trade_name || profile.company_legal_name || null,
          ...t,
          blocked,
          manuallyBlocked: Boolean(credit?.manually_blocked),
          skipPaymentBlock: Boolean(credit?.skip_payment_block),
          blockOnAnyOpenInvoice: Boolean(credit?.block_on_any_open_invoice),
        };
      })
      .sort((a, b) => b.overdueAmount - a.overdueAmount || b.openAmount - a.openAmount);

    const summary = {
      franchisesOwing: franchises.filter((franchise) => franchise.openCount > 0).length,
      blockedCount: franchises.filter((franchise) => franchise.blocked).length,
      openAmount: franchises.reduce((sum, franchise) => sum + franchise.openAmount, 0),
      overdueAmount: franchises.reduce((sum, franchise) => sum + franchise.overdueAmount, 0),
    };
    return jsonResponse({ franchises, summary });
  } catch (error) {
    console.error("admin-franchise-debts:", error);
    return errorResponse("Não foi possível carregar as franquias devedoras", 500);
  }
});

function emptySummary() {
  return { franchisesOwing: 0, blockedCount: 0, openAmount: 0, overdueAmount: 0 };
}
