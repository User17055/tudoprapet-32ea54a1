import { createClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";
import { requireAdmin } from "../_shared/auth.ts";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";
import { buildFranchiseStatement } from "../_shared/franchise-statement.ts";

// Somente leitura: o admin vê as cobranças de uma franquia (boletos do site +
// avulsas da Olist, com situação real). Não grava nada.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return errorResponse("Método não permitido", 405);

  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    const userId = typeof body.userId === "string" ? body.userId : "";
    if (!/^[0-9a-f-]{36}$/i.test(userId)) return errorResponse("Franquia inválida", 400);

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("is_franchisee")
      .eq("user_id", userId)
      .maybeSingle();
    if (profileError) throw profileError;
    if (!profile?.is_franchisee) return errorResponse("O usuário não é franqueado", 409);

    const olistToken = Deno.env.get("OLIST_API_TOKEN") || Deno.env.get("TINY_API_TOKEN") || "";
    const statement = await buildFranchiseStatement(admin, userId, olistToken, {
      withLinks: body.summaryOnly !== true,
    });
    return jsonResponse(
      body.summaryOnly === true
        ? { summary: statement.summary, olistChecked: statement.olistChecked }
        : statement,
    );
  } catch (error) {
    console.error("admin-franchise-receivables:", error);
    return errorResponse("Não foi possível carregar as cobranças da franquia", 500);
  }
});
