import { describe, expect, it } from "vitest";
import type { ShopifyProduct } from "@/lib/shopify";
import { findVariantImageIndex, getGalleryImages, getVariantImageUrl } from "@/lib/variantImages";

const product = (
  images: string[],
  variants: Array<{ id: string; image?: { url: string } | null }>,
) => ({
  node: {
    images: { edges: images.map((url) => ({ node: { url, altText: null } })) },
    variants: { edges: variants.map((node) => ({ node })) },
  },
}) as unknown as ShopifyProduct;

const ball = product(["todas.jpg?v=1", "amarelo.jpg?v=1", "pink.jpg?v=1"], [
  { id: "amarelo", image: { url: "amarelo.jpg?v=1" } },
  { id: "pink", image: { url: "pink.jpg?v=2&width=800" } },
  { id: "sem-foto", image: null },
  { id: "sacola-antiga" },
]);

describe("foto da variação", () => {
  it("encontra a foto de cada cor mesmo com parâmetros diferentes na URL", () => {
    expect(findVariantImageIndex(ball.node, "amarelo")).toBe(1);
    expect(findVariantImageIndex(ball.node, "pink")).toBe(2);
    expect(getGalleryImages(ball.node)).toHaveLength(3);
  });

  it("não troca a foto quando a variação não tem foto própria", () => {
    expect(findVariantImageIndex(ball.node, "sem-foto")).toBe(-1);
    expect(findVariantImageIndex(ball.node, "inexistente")).toBe(-1);
  });

  it("inclui na galeria a foto de variação que ficou fora do limite da consulta", () => {
    const item = product(["1.jpg"], [{ id: "azul", image: { url: "azul.jpg" } }]);
    expect(getGalleryImages(item.node).map((image) => image.url)).toEqual(["1.jpg", "azul.jpg"]);
    expect(findVariantImageIndex(item.node, "azul")).toBe(1);
  });

  it("usa a foto da cor na sacola e a primeira do produto quando não há", () => {
    expect(getVariantImageUrl(ball, "pink")).toBe("pink.jpg?v=2&width=800");
    expect(getVariantImageUrl(ball, "sem-foto")).toBe("todas.jpg?v=1");
    expect(getVariantImageUrl(ball, "sacola-antiga")).toBe("todas.jpg?v=1");
    expect(getVariantImageUrl(product([], [{ id: "x" }]), "x")).toBeUndefined();
  });
});
