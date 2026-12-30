// API v3 da Olist (OAuth 2): só a lista de preços "Plano São Francisco".
//
// A v2 (token fixo) não grava listas; a v3 grava. Os tokens ficam em
// olist_oauth_tokens (só service role). Nenhum token, segredo ou corpo de
// resposta entra em log ou em mensagem de erro. As regras ficam em
// olist-plan.ts; aqui só a ligação com o banco e a rede.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";
import { OlistRateLimitError } from "./olist-core.ts";
import { olistCallsPerMinute } from "./olist.ts";
import {
  createV3Client,
  listPutBody,
  type OAuthTokens,
  parseTokenResponse,
  parseV3PriceList,
  type PlanList,
  refreshOlistTokens,
  type RefreshOutcome,
  type TokenResponse,
  type V3Client,
} from "./olist-plan.ts";

const V3_BASE = "https://api.tiny.com.br/public-api/v3";
const TOKEN_URL = "https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect/token";
export const OLIST_AUTH_URL = "https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect/auth";
const BACKGROUND_SHARE = 0.7;

export function v3Credentials(): { clientId: string; clientSecret: string } | null {
  const clientId = Deno.env.get("OLIST_V3_CLIENT_ID") || "";
  const clientSecret = Deno.env.get("OLIST_V3_CLIENT_SECRET") || "";
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** Endereço de retorno fixo: nunca vem da requisição. */
export function oauthRedirectUri(): string {
  return `${Deno.env.get("SUPABASE_URL")!}/functions/v1/olist-oauth`;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Chamada ao servidor de login. Falha de rede é exceção; recusa é `refused`. */
export async function requestOlistToken(fields: Record<string, string>): Promise<TokenResponse> {
  const credentials = v3Credentials();
  if (!credentials) throw new Error("conexão com a Olist não configurada");
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: credentials.clientId, client_secret: credentials.clientSecret, ...fields }),
  });
  const payload = await response.json().catch(() => null);
  return parseTokenResponse(response.status, payload);
}

function tokenFields(tokens: OAuthTokens) {
  const now = Date.now();
  // Pela documentação: o acesso vale 4 h e a renovação 1 dia.
  return {
    status: "connected",
    access_token: tokens.accessToken,
    ...(tokens.refreshToken ? { refresh_token: tokens.refreshToken } : {}),
    access_expires_at: new Date(now + (tokens.expiresInSeconds ?? 4 * 3600) * 1000).toISOString(),
    ...(tokens.refreshToken
      ? { refresh_expires_at: new Date(now + (tokens.refreshExpiresInSeconds ?? 24 * 3600) * 1000).toISOString() }
      : {}),
    refreshed_at: new Date(now).toISOString(),
    last_error: null,
    last_error_at: null,
    updated_at: new Date(now).toISOString(),
  };
}

export async function saveConnectedTokens(admin: SupabaseClient, tokens: OAuthTokens, userId: string) {
  const { error } = await admin.from("olist_oauth_tokens").update({
    ...tokenFields(tokens),
    connected_at: new Date().toISOString(),
    connected_by: userId,
  }).eq("id", true);
  if (error) throw new Error("falha ao guardar a conexão com a Olist");
}

async function noteTokenError(admin: SupabaseClient, message: string, status?: "reconnect") {
  const { error } = await admin.from("olist_oauth_tokens").update({
    ...(status ? { status } : {}),
    last_error: message.slice(0, 300),
    last_error_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("id", true);
  if (error) console.error("[olist-v3] registrar erro da conexão", error.message);
}

/** Renova o par de tokens, uma renovação por vez (trava no banco). */
export function refreshV3Tokens(admin: SupabaseClient): Promise<RefreshOutcome> {
  return refreshOlistTokens({
    claimLock: async () => {
      const { data, error } = await admin.rpc("claim_olist_oauth_refresh", { p_seconds: 60 });
      if (error) throw new Error("falha ao travar a renovação");
      return data === true;
    },
    releaseLock: async () => {
      await admin.from("olist_oauth_tokens").update({ refresh_lock_until: null }).eq("id", true);
    },
    readTokens: async () => {
      const { data, error } = await admin.from("olist_oauth_tokens").select("status,refresh_token").eq("id", true).maybeSingle();
      if (error) throw new Error("falha ao ler a conexão com a Olist");
      return data ? { status: data.status, refreshToken: data.refresh_token } : null;
    },
    requestRefresh: (refreshToken) => requestOlistToken({ grant_type: "refresh_token", refresh_token: refreshToken }),
    saveTokens: async (tokens) => {
      const { error } = await admin.from("olist_oauth_tokens").update(tokenFields(tokens)).eq("id", true);
      if (error) throw new Error("falha ao guardar a renovação");
    },
    markReconnect: (detail) => noteTokenError(admin, detail, "reconnect"),
    noteError: (message) => noteTokenError(admin, message),
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Cota compartilhada da conta (a mesma da v2), com prioridade de automação. */
async function claimBackgroundCall(admin: SupabaseClient): Promise<void> {
  const limit = Math.max(1, Math.floor(olistCallsPerMinute() * BACKGROUND_SHARE));
  const giveUpAt = Date.now() + 20_000;
  for (;;) {
    const { data, error } = await admin.rpc("claim_olist_api_call", { p_limit: limit });
    // Sem o limitador não dá para garantir a cota: não chama.
    if (error) throw new OlistRateLimitError(60_000);
    const wait = Number(data);
    if (!Number.isFinite(wait) || wait <= 0) return;
    if (Date.now() + wait > giveUpAt) throw new OlistRateLimitError(wait);
    await sleep(Math.min(wait, 5_000) + Math.floor(Math.random() * 250));
  }
}

const headerNumber = (value: string | null) => value !== null && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : null;

export function v3Client(admin: SupabaseClient): V3Client {
  return createV3Client({
    claimCall: () => claimBackgroundCall(admin),
    accessToken: async () => {
      const { data, error } = await admin.from("olist_oauth_tokens").select("status,access_token").eq("id", true).maybeSingle();
      if (error) throw new Error("falha ao ler a conexão com a Olist");
      return data?.status === "connected" && data.access_token ? data.access_token : null;
    },
    refresh: () => refreshV3Tokens(admin),
    send: async (method, path, token, body) => {
      const response = await fetch(`${V3_BASE}${path}`, {
        method,
        headers: {
          "Authorization": `Bearer ${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return {
        status: response.status,
        body: await response.json().catch(() => null),
        remaining: headerNumber(response.headers.get("x-ratelimit-remaining")),
        resetSeconds: headerNumber(response.headers.get("x-ratelimit-reset")),
      };
    },
    noteAuthRefused: (module) =>
      noteTokenError(admin, `a Olist recusou o acesso ao módulo ${module}; verificar a permissão do aplicativo`),
  });
}

const LIST_MODULE = "listas de preços";

export async function readV3PriceList(client: V3Client, listId: string): Promise<PlanList> {
  return parseV3PriceList(listId, await client.request("GET", `/listas-precos/${encodeURIComponent(listId)}`, LIST_MODULE));
}

export async function putV3PriceList(client: V3Client, listId: string, body: ReturnType<typeof listPutBody>): Promise<void> {
  await client.request("PUT", `/listas-precos/${encodeURIComponent(listId)}`, LIST_MODULE, body);
}

export async function createV3PriceList(client: V3Client, body: ReturnType<typeof listPutBody>): Promise<string> {
  const created = await client.request("POST", "/listas-precos", LIST_MODULE, body) as { id?: unknown } | null;
  const id = String(created?.id ?? "").trim();
  if (!/^\d+$/.test(id)) throw new Error("a Olist não devolveu o id da lista criada");
  return id;
}
