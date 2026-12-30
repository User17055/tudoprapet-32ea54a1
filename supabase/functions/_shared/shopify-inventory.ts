// Leitura e correção de saldo na Shopify para o estoque Olist = Shopify.
// A gravação (inventorySetQuantities) só é chamada por stock-audit, em uma
// correção aprovada. Ver _shared/stock-audit.ts.

import { normalizeSku } from "./olist-core.ts";
import { SHOP_DOMAIN, shopifyAdminToken } from "./shopify.ts";
import type { ShopifyVariantStock } from "./stock-audit.ts";

// inventorySetQuantities com changeFromQuantity e @idempotent exige versão nova
// da API; o restante do site continua na versão de _shared/shopify.ts.
const INVENTORY_API = `https://${SHOP_DOMAIN}/admin/api/2026-10/graphql.json`;

async function shopifyInventory<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const token = shopifyAdminToken();
  if (!token) throw new Error("Token da Shopify ausente");
  const response = await fetch(INVENTORY_API, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`Shopify respondeu ${response.status}`);
  const payload = await response.json();
  if (payload?.errors?.length) {
    throw new Error(`A Shopify recusou a operação: ${String(payload.errors[0]?.message ?? "erro").slice(0, 200)}`);
  }
  return payload.data as T;
}

const VARIANT_FIELDS = `
  id title sku
  product { id title status }
  inventoryItem {
    id tracked
    inventoryLevels(first: 10) {
      nodes {
        location { id isActive }
        quantities(names: ["available", "committed", "on_hand"]) { name quantity }
      }
    }
  }
`;

// deno-lint-ignore no-explicit-any
export function parseShopifyVariantStock(node: any): ShopifyVariantStock | null {
  if (!node?.id || !node.product?.id) return null;
  const levels = (node.inventoryItem?.inventoryLevels?.nodes ?? [])
    // deno-lint-ignore no-explicit-any
    .filter((level: any) => level?.location?.isActive === true && level.location.id);
  const single = levels.length === 1 ? levels[0] : null;
  // deno-lint-ignore no-explicit-any
  const quantity = (name: string) => single?.quantities?.find((entry: any) => entry?.name === name)?.quantity;
  const available = quantity("available");
  const committed = quantity("committed");
  const onHand = quantity("on_hand");
  const complete = [available, committed, onHand].every((value) => Number.isInteger(value));
  const variantTitle = node.title && node.title !== "Default Title" ? ` · ${node.title}` : "";
  return {
    variantId: String(node.id),
    productId: String(node.product.id),
    title: `${node.product.title ?? ""}${variantTitle}`.trim(),
    sku: String(node.sku ?? "").trim(),
    inventoryItemId: node.inventoryItem?.id ? String(node.inventoryItem.id) : null,
    tracked: node.inventoryItem?.tracked === true,
    activeLocations: levels.length,
    locationId: single ? String(single.location.id) : null,
    // Quantidade ausente nunca vira zero: sem os três números não há leitura.
    level: single && complete ? { available, committed, onHand } : null,
  };
}

export async function readShopifyVariantStock(variantId: string): Promise<ShopifyVariantStock | null> {
  if (!variantId.startsWith("gid://shopify/ProductVariant/")) return null;
  const data = await shopifyInventory<{ node?: unknown }>(
    `query($id: ID!){ node(id: $id){ ... on ProductVariant { ${VARIANT_FIELDS} } } }`,
    { id: variantId },
  );
  return parseShopifyVariantStock(data.node);
}

/** Quantas variantes da Shopify usam exatamente este SKU. */
export async function shopifySkuVariantCount(sku: string): Promise<number> {
  const wanted = normalizeSku(sku);
  if (!wanted) return 0;
  const data = await shopifyInventory<{ productVariants?: { nodes?: Array<{ id: string; sku: string | null }> } }>(
    `query($q: String!){ productVariants(first: 25, query: $q){ nodes { id sku } } }`,
    { q: `sku:"${sku.trim().replace(/["\\]/g, "\\$&")}"` },
  );
  return (data.productVariants?.nodes ?? []).filter((node) => normalizeSku(node.sku) === wanted).length;
}

/** Uma página de variantes de produtos ativos (varredura inicial). */
export async function listActiveVariantIds(
  cursor: string | null,
  pageSize = 50,
): Promise<{ ids: string[]; next: string | null }> {
  const data = await shopifyInventory<{
    productVariants?: { nodes?: Array<{ id: string }>; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } };
  }>(
    `query($first: Int!, $after: String){ productVariants(first: $first, after: $after, query: "product_status:active", sortKey: ID){ nodes { id } pageInfo { hasNextPage endCursor } } }`,
    { first: pageSize, after: cursor },
  );
  const page = data.productVariants;
  return {
    ids: (page?.nodes ?? []).map((node) => node.id),
    next: page?.pageInfo?.hasNextPage ? page.pageInfo.endCursor ?? null : null,
  };
}

/**
 * Grava o disponível em valor absoluto no único local ativo. `changeFromQuantity`
 * faz a Shopify recusar se o saldo mudou desde a leitura, e a chave idempotente
 * (id da correção) impede gravar duas vezes a mesma correção.
 */
export async function setShopifyAvailable(input: {
  inventoryItemId: string;
  locationId: string;
  quantity: number;
  changeFromQuantity: number;
  idempotencyKey: string;
}): Promise<void> {
  if (!Number.isInteger(input.quantity) || input.quantity < 0) throw new Error("Quantidade inválida");
  if (!Number.isInteger(input.changeFromQuantity)) throw new Error("Saldo atual inválido");
  const data = await shopifyInventory<{
    inventorySetQuantities?: { userErrors?: Array<{ code?: string; message?: string }> };
  }>(
    `mutation($input: InventorySetQuantitiesInput!, $key: String!){
      inventorySetQuantities(input: $input) @idempotent(key: $key) {
        inventoryAdjustmentGroup { id }
        userErrors { code field message }
      }
    }`,
    {
      key: input.idempotencyKey,
      input: {
        name: "available",
        reason: "correction",
        referenceDocumentUri: `tudoprapet://stock-corrections/${input.idempotencyKey}`,
        quantities: [{
          inventoryItemId: input.inventoryItemId,
          locationId: input.locationId,
          quantity: input.quantity,
          changeFromQuantity: input.changeFromQuantity,
        }],
      },
    },
  );
  const errors = data.inventorySetQuantities?.userErrors ?? [];
  if (errors.length) {
    throw new Error(errors.map((error) => error.code || error.message || "erro").join("; ").slice(0, 200));
  }
  if (!data.inventorySetQuantities) throw new Error("A Shopify não confirmou a gravação");
}
