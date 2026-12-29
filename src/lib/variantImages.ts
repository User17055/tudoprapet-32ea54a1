import type { ShopifyProduct } from "@/lib/shopify";

type ProductNode = ShopifyProduct["node"];
export interface GalleryImage {
  url: string;
  altText: string | null;
}

// A Shopify pode devolver a mesma foto com parâmetros diferentes (?v=, &width=).
const sameImage = (a: string, b: string) => a.split("?")[0] === b.split("?")[0];

/** Fotos do produto mais as fotos de variação que ficaram fora do limite da consulta. */
export function getGalleryImages(node: ProductNode): GalleryImage[] {
  const gallery: GalleryImage[] = node.images.edges.map((edge) => edge.node);
  for (const { node: variant } of node.variants.edges) {
    const url = variant.image?.url;
    if (url && !gallery.some((image) => sameImage(image.url, url))) {
      gallery.push({ url, altText: null });
    }
  }
  return gallery;
}

/** Posição da foto da variação na galeria, ou -1 quando ela não tem foto própria. */
export function findVariantImageIndex(node: ProductNode, variantId: string): number {
  const url = node.variants.edges.find(({ node: variant }) => variant.id === variantId)?.node.image?.url;
  return url ? getGalleryImages(node).findIndex((image) => sameImage(image.url, url)) : -1;
}

/** Foto da variação escolhida; sem foto própria (ou em sacola antiga), usa a primeira do produto. */
export function getVariantImageUrl(product: ShopifyProduct, variantId: string): string | undefined {
  const variant = product.node.variants.edges.find(({ node }) => node.id === variantId)?.node;
  return variant?.image?.url ?? product.node.images?.edges?.[0]?.node?.url;
}
