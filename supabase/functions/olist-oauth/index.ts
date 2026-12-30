// Conexão OAuth 2 com a API v3 da Olist (30/12/2026).
//
// POST `start` e `status`: só admin logado. GET: retorno do login da Olist
// (sem JWT; a proteção é o `state` de uso único, guardado como hash e ligado
// ao admin que começou). Nunca devolve nem registra token.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";
import { requireAdmin } from "../_shared/auth.ts";
import { corsHeaders, errorResponse, FUNCTIONS_VERSION, jsonResponse } from "../_shared/cors.ts";
import { finishOAuthCallback, OAUTH_STATE_MINUTES } from "../_shared/olist-plan.ts";
import {
  oauthRedirectUri,
  OLIST_AUTH_URL,
  requestOlistToken,
  saveConnectedTokens,
  sha256Hex,
  v3Credentials,
} from "../_shared/olist-v3.ts";

// Endereço fixo do painel: o destino do retorno nunca vem da requisição.
const PANEL_URL = "https://tudoprapet.com.br/admin?tab=values";

function backToPanel(result: "ok" | "erro"): Response {
  return new Response(null, { status: 302, headers: { Location: `${PANEL_URL}&olist=${result}`, "Cache-Control": "no-store" } });
}

function randomState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  if (req.method === "GET") {
    try {
      if (!v3Credentials()) return backToPanel("erro");
      const url = new URL(req.url);
      const result = await finishOAuthCallback(
        { code: url.searchParams.get("code"), state: url.searchParams.get("state") },
        {
          hashState: sha256Hex,
          consumeState: async (hash) => {
            const { data, error } = await admin.rpc("consume_olist_oauth_state", { p_hash: hash });
            if (error) throw new Error("falha ao conferir o state");
            return typeof data === "string" && data ? data : null;
          },
          exchangeCode: (code) =>
            requestOlistToken({ grant_type: "authorization_code", code, redirect_uri: oauthRedirectUri() }),
          saveTokens: (tokens, userId) => saveConnectedTokens(admin, tokens, userId),
        },
      );
      if (!result.ok) console.error("[olist-oauth] retorno recusado:", result.reason);
      return backToPanel(result.ok ? "ok" : "erro");
    } catch (error) {
      console.error("[olist-oauth] retorno", error instanceof Error ? error.message : "erro");
      return backToPanel("erro");
    }
  }

  if (req.method !== "POST") return errorResponse("Método não permitido", 405);
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const credentials = v3Credentials();

  try {
    if (body.action === "status") {
      const { data, error } = await admin.from("olist_oauth_tokens")
        .select("status,refreshed_at,connected_at,last_error,last_error_at").eq("id", true).maybeSingle();
      if (error) throw new Error(error.message);
      return jsonResponse({
        ok: true,
        version: FUNCTIONS_VERSION,
        configured: credentials !== null,
        connected: credentials !== null && data?.status === "connected",
        status: credentials === null ? "não configurado" : data?.status ?? "disconnected",
        lastRefreshAt: data?.refreshed_at ?? null,
        connectedAt: data?.connected_at ?? null,
        lastError: data?.last_error ?? null,
        lastErrorAt: data?.last_error_at ?? null,
      });
    }

    if (body.action === "start") {
      if (!credentials) {
        return jsonResponse({ ok: false, version: FUNCTIONS_VERSION, configured: false, error: "não configurado" });
      }
      const state = randomState();
      const { error } = await admin.from("olist_oauth_states").insert({
        state_hash: await sha256Hex(state),
        user_id: auth.auth.userId,
        expires_at: new Date(Date.now() + OAUTH_STATE_MINUTES * 60_000).toISOString(),
      });
      if (error) throw new Error(error.message);
      const url = new URL(OLIST_AUTH_URL);
      url.searchParams.set("client_id", credentials.clientId);
      url.searchParams.set("redirect_uri", oauthRedirectUri());
      url.searchParams.set("scope", "openid");
      url.searchParams.set("response_type", "code");
      url.searchParams.set("state", state);
      return jsonResponse({ ok: true, version: FUNCTIONS_VERSION, configured: true, url: url.toString() });
    }
    return errorResponse("Ação inválida", 400);
  } catch (error) {
    console.error("[olist-oauth]", String(body.action), error instanceof Error ? error.message : "erro");
    return jsonResponse({ ok: false, version: FUNCTIONS_VERSION, error: "Não foi possível concluir a operação." });
  }
});
