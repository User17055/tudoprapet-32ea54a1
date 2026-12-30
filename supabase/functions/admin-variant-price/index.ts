// Atualiza o preço "normal" (varejo) de uma variante na Shopify.
// Só admin autenticado — a identidade vem do JWT, nunca do corpo.

import { corsHeaders, errorResponse, FUNCTIONS_VERSION, jsonResponse } from "../_shared/cors.ts";
import { requireAdmin } from "../_shared/auth.ts";
import { ADMIN_API } from "../_shared/shopify.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";

/**
 * Preço-base mudou e a variante não tem Valor do Cliente: o preço do site
 * mudou, então entra na fila da Olist. Só com o envio automático LIGADO, e
 * nunca faz falhar o salvamento (a Shopify já confirmou).
 */
async function queueOlistPricePush(productId: string, variantId: string, price: number) {
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: settings } = await admin.from("olist_price_settings")
      .select("auto_enabled").eq("id", true).maybeSingle();
    if (settings?.auto_enabled !== true) return;
    const { data: customer, error } = await admin.from("customer_prices")
      .select("shopify_variant_id").eq("shopify_variant_id", variantId).maybeSingle();
    if (error || customer) return;
    const { error: queueError } = await admin.rpc("enqueue_olist_price_push", {
      p_product: productId,
      p_variant: variantId,
      p_sku: null,
      p_site_price: price,
      p_status: "pending",
      p_origin: "shopify_price",
    });
    if (queueError) console.error("[admin-variant-price] fila de preço da Olist", queueError.message);
  } catch (error) {
    console.error("[admin-variant-price] fila de preço da Olist", error instanceof Error ? error.message : "erro");
  }
}

const MUTATION = `
  mutation SetVariantPrice($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants) {
      productVariants { id price }
      userErrors { field message }
    }
  }
`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  let body: { productId?: string; variantId?: string; price?: number | string };
  try {
    body = await req.json();
  } catch {
    return errorResponse("JSON inválido", 400);
  }

  const productId = String(body.productId || "");
  const variantId = String(body.variantId || "");
  const price = Number(String(body.price ?? "").replace(",", "."));

  if (!productId.startsWith("gid://shopify/Product/")) return errorResponse("productId inválido", 400);
  if (!variantId.startsWith("gid://shopify/ProductVariant/")) return errorResponse("variantId inválido", 400);
  if (!Number.isFinite(price) || price <= 0) return errorResponse("Preço inválido", 400);

  // O token offline da integração nem sempre recebe write_products. Tokens online
  // são salvos por usuário, então buscamos todos sem depender de um ID fixo.
  const onlineTokens = Object.entries(Deno.env.toObject())
    .filter(([name]) => name.startsWith("SHOPIFY_ONLINE_ACCESS_TOKEN:"))
    .map(([, token]) => token);
  const tokens = [Deno.env.get("SHOPIFY_ACCESS_TOKEN"), ...onlineTokens]
    .filter((token, index, all): token is string => Boolean(token) && all.indexOf(token) === index);
  if (!tokens.length) return errorResponse("Token Shopify ausente", 500);

  let result: { productVariants?: Array<{ id: string; price: string }>; userErrors?: Array<{ message: string }> } | null = null;
  let lastError = "A Shopify recusou a atualização do preço";

  for (const token of tokens) {
    const response = await fetch(`${ADMIN_API}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({
        query: MUTATION,
        variables: {
          productId,
          variants: [{ id: variantId, price: price.toFixed(2) }],
        },
      }),
    });

    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      lastError = `Shopify respondeu ${response.status}`;
      console.error("[admin-variant-price] HTTP", response.status);
      continue;
    }

    const graphqlErrors = data.errors as Array<{ message?: string }> | undefined;
    if (graphqlErrors?.length) {
      lastError = graphqlErrors.map((error) => error.message || "Erro na Shopify").join("; ");
      console.error("[admin-variant-price] graphql", lastError);
      continue;
    }

    const mutationResult = data.data?.productVariantsBulkUpdate;
    if (mutationResult?.userErrors?.length) {
      lastError = mutationResult.userErrors
        .map((error: { message: string }) => error.message)
        .join("; ");
      console.error("[admin-variant-price] userErrors", lastError);
      continue;
    }

    result = mutationResult;
    break;
  }

  // 200 com ok:false de propósito: o supabase-js esconde o corpo em respostas
  // não-2xx, e sem o corpo o admin só vê "non-2xx status code".
  if (!result) return jsonResponse({ ok: false, version: FUNCTIONS_VERSION, error: lastError });

  await queueOlistPricePush(productId, variantId, price);

  return jsonResponse({
    ok: true,
    version: FUNCTIONS_VERSION,
    variant: result?.productVariants?.[0] ?? null,
  });
});
