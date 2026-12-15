import { createClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";
import { optionalCheckoutUser } from "../_shared/checkout-access.ts";
import { buildFranchiseStatement } from "../_shared/franchise-statement.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return errorResponse("Método não permitido", 405);

  try {
    const auth = await optionalCheckoutUser(req);
    if (auth.invalidAuthorization || !auth.user) return errorResponse("Não autorizado", 401);

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("is_franchisee")
      .eq("user_id", auth.user.id)
      .maybeSingle();
    if (profileError) throw profileError;
    if (!profile?.is_franchisee) return errorResponse("Acesso exclusivo para franquias", 403);

    const olistToken = Deno.env.get("OLIST_API_TOKEN") || Deno.env.get("TINY_API_TOKEN") || "";
    const statement = await buildFranchiseStatement(admin, auth.user.id, olistToken);
    return jsonResponse(statement);
  } catch (error) {
    console.error("franchise-payments:", error);
    return errorResponse("Não foi possível carregar os pagamentos da franquia", 500);
  }
});
