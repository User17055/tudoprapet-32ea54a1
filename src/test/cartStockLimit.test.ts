import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CartItem } from "@/lib/shopify";

const { toast } = vi.hoisted(() => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("sonner", () => ({ toast }));

import { useCartStore } from "@/stores/cartStore";

const LINE = "line-pink";
const PINK = "variant-pink";
let stock = 5;
let inCart = 0;

/** Imita a Shopify: aceita o pedido, mas corta a linha no estoque da variação. */
const fakeShopify = vi.fn(async (_url: string, init: RequestInit) => {
  const { query, variables } = JSON.parse(String(init.body));
  const name = ["cartCreate", "cartLinesAdd", "cartLinesUpdate"]
    .find((mutation) => query.includes(`${mutation}(`)) as string;
  const line = (variables.input?.lines ?? variables.lines)[0];
  inCart = Math.min(stock, name === "cartLinesAdd" ? inCart + line.quantity : line.quantity);
  const edges = inCart > 0
    ? [{ node: { id: LINE, quantity: inCart, merchandise: { id: PINK } } }]
    : [];
  const cart = { id: "cart", checkoutUrl: "https://loja.test/c", lines: { edges } };
  return new Response(JSON.stringify({ data: { [name]: { cart, userErrors: [] } } }));
});

const pink = (quantity: number) => ({
  product: { node: { id: "bola", title: "Bola" } },
  variantId: PINK,
  variantTitle: "Pink",
  price: { amount: "7.02", currencyCode: "BRL" },
  quantity,
  selectedOptions: [],
}) as unknown as Omit<CartItem, "lineId">;

const cart = () => useCartStore.getState();

beforeEach(() => {
  stock = 5;
  inCart = 0;
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fakeShopify);
  localStorage.clear();
  useCartStore.setState({ items: [], cartId: null, checkoutUrl: null, isLoading: false, stockLimits: {} });
});

describe("limite de estoque na sacola", () => {
  it("aceita a quantidade que cabe no estoque, sem criar limite", async () => {
    expect(await cart().addItem(pink(3))).toEqual({ success: true });
    expect(cart().items[0]).toMatchObject({ quantity: 3, lineId: LINE });
    expect(cart().stockLimits).toEqual({});
  });

  it("reduz ao estoque da cor quando a sacola é criada com quantidade maior", async () => {
    expect(await cart().addItem(pink(8))).toEqual({ success: true, limitedTo: 5 });
    expect(cart().items[0].quantity).toBe(5);
    expect(cart().stockLimits[PINK]).toBe(5);
  });

  it("reduz quando a soma com o que já está na sacola passa do estoque", async () => {
    await cart().addItem(pink(3));
    expect(await cart().addItem(pink(4))).toEqual({ success: true, limitedTo: 5 });
    expect(cart().items[0].quantity).toBe(5);
  });

  it("não coloca na sacola uma cor que esgotou", async () => {
    useCartStore.setState({ cartId: "cart" });
    stock = 0;
    expect(await cart().addItem(pink(1))).toEqual({ success: false });
    expect(cart().items).toEqual([]);
  });

  it("avisa e corrige quando a quantidade é digitada na sacola", async () => {
    await cart().addItem(pink(1));
    await cart().updateQuantity(PINK, 20);
    expect(cart().items[0].quantity).toBe(5);
    expect(toast.warning).toHaveBeenCalledWith("Só temos 5 unidades em estoque", expect.anything());
  });

  it("mantém o limite ao diminuir e o esquece quando o estoque aumenta", async () => {
    await cart().addItem(pink(8));
    await cart().updateQuantity(PINK, 2);
    expect(cart().stockLimits[PINK]).toBe(5);
    stock = 10;
    await cart().updateQuantity(PINK, 7);
    expect(cart().items[0].quantity).toBe(7);
    expect(cart().stockLimits).toEqual({});
  });

  it("não salva o limite junto com a sacola", async () => {
    await cart().addItem(pink(8));
    expect(localStorage.getItem("shopify-cart")).not.toContain("stockLimits");
  });
});
