import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  auditVariantPrice,
  highestKnownCost,
  keepSiteSalePrice,
  type PushDeps,
  type PushPatch,
  type PushRow,
  runPriceCheck,
  runPricePush,
  type SiteVariant,
} from "../../supabase/functions/_shared/olist-price-push.ts";
import { OlistRateLimitError, type OlistProductPrice } from "../../supabase/functions/_shared/olist-core.ts";

// Fila "preço de venda do site -> Olist" (30/12/2026), com a Olist simulada.
// Regra de ouro conferida em cada caso: na dúvida, `updatePrice` NÃO é chamado.

const VARIANT = "gid://shopify/ProductVariant/1";

function olistProduct(over: Partial<OlistProductPrice> = {}): OlistProductPrice {
  return { id: "500", sku: "ABC-1", name: "Ração", price: 100, promoPrice: null, cost: 60, status: "A", ...over };
}

function siteVariant(over: Partial<SiteVariant> = {}): SiteVariant {
  return {
    productId: "gid://shopify/Product/1", variantId: VARIANT, sku: "abc-1", sitePrice: 105,
    skuVariantCount: 1, audience: "ambos", cost: 60, ...over,
  };
}

function pushRow(over: Partial<PushRow> = {}): PushRow {
  return {
    id: "row-1", shopify_variant_id: VARIANT, shopify_product_id: null, sku: null, olist_product_id: null,
    site_price: null, expected_site_price: null, expected_olist_price: null, olist_price_before: null,
    origin: "customer_price", attempts: 1, ...over,
  };
}

/** Olist simulada: guarda o preço, aceita o envio e devolve o que tem na releitura. */
function fakeOlist(options: {
  products?: OlistProductPrice[];
  site?: SiteVariant | null;
  autoEnabled?: boolean;
  maxAutoChangePercent?: number;
  /** O que acontece no envio: grava, ignora (releitura diferente) ou falha. */
  onUpdate?: "apply" | "ignore" | "network-applied" | "network-lost" | "refuse" | "rate-limit";
  failReread?: boolean;
} = {}) {
  const products = (options.products ?? [olistProduct()]).map((product) => ({ ...product }));
  const events: string[] = [];
  const saved: PushPatch[] = [];
  let reads = 0;
  const deps: PushDeps = {
    autoEnabled: options.autoEnabled ?? true,
    maxAutoChangePercent: options.maxAutoChangePercent ?? 10,
    readSite: vi.fn(async () => options.site === undefined ? siteVariant() : options.site),
    findBySku: vi.fn(async () => products.map((product) => ({ ...product }))),
    getProduct: vi.fn(async (id: string) => {
      reads += 1;
      events.push("read");
      if (options.failReread && reads > 1) throw new Error("rede caiu");
      return { ...products.find((product) => product.id === id)! };
    }),
    updatePrice: vi.fn(async (id: string, price: number) => {
      events.push("update");
      const mode = options.onUpdate ?? "apply";
      if (mode === "rate-limit") throw new OlistRateLimitError(30_000);
      if (mode === "refuse") throw new Error("Produto bloqueado para edição");
      if (mode === "apply" || mode === "network-applied") products.find((product) => product.id === id)!.price = price;
      if (mode === "network-applied" || mode === "network-lost") throw new Error("Falha de rede ao enviar o preço à Olist");
    }),
    saveBefore: vi.fn(async (patch: PushPatch) => {
      events.push("saveBefore");
      saved.push({ ...patch });
    }),
  };
  return { deps, events, saved, products };
}

describe("envio do preço de venda para a Olist", () => {
  it("chave desligada não envia pending", async () => {
    const olist = fakeOlist({ autoEnabled: false });
    const outcome = await runPricePush(pushRow(), "pending", olist.deps);
    expect(outcome.status).toBe("skip");
    expect(olist.deps.readSite).not.toHaveBeenCalled();
    expect(olist.deps.findBySku).not.toHaveBeenCalled();
    expect(olist.deps.updatePrice).not.toHaveBeenCalled();
  });

  it("approved é enviado mesmo com a chave desligada", async () => {
    const olist = fakeOlist({ autoEnabled: false });
    const outcome = await runPricePush(pushRow(), "approved", olist.deps);
    expect(outcome.status).toBe("done");
    expect(olist.deps.updatePrice).toHaveBeenCalledWith("500", 105);
    expect(olist.products[0].price).toBe(105);
  });

  it("salva o preço anterior ANTES de gravar e relê depois", async () => {
    const olist = fakeOlist();
    const outcome = await runPricePush(pushRow(), "pending", olist.deps);
    expect(olist.events).toEqual(["read", "saveBefore", "update", "read"]);
    expect(olist.saved[0]).toMatchObject({ olist_price_before: 100, olist_product_id: "500", site_price: 105 });
    expect(outcome).toMatchObject({ status: "done", reason: "enviado", patch: { olist_price_before: 100, olist_price_after: 105 } });
  });

  it("se não conseguir salvar o preço anterior, não envia", async () => {
    const olist = fakeOlist();
    olist.deps.saveBefore = vi.fn(async () => { throw new Error("banco fora"); });
    await expect(runPricePush(pushRow(), "approved", olist.deps)).rejects.toThrow("banco fora");
    expect(olist.deps.updatePrice).not.toHaveBeenCalled();
  });

  it("já igual: done sem gravar", async () => {
    const olist = fakeOlist({ products: [olistProduct({ price: 105 })] });
    const outcome = await runPricePush(pushRow(), "pending", olist.deps);
    expect(outcome).toMatchObject({ status: "done", reason: "já estava igual" });
    expect(olist.deps.updatePrice).not.toHaveBeenCalled();
    expect(olist.deps.saveBefore).not.toHaveBeenCalled();
  });

  it("approved com preço do site esperado diferente vai para review", async () => {
    const olist = fakeOlist();
    const outcome = await runPricePush(pushRow({ expected_site_price: 110 }), "approved", olist.deps);
    expect(outcome.status).toBe("review");
    expect(outcome.reason).toContain("preço do site mudou");
    expect(olist.deps.updatePrice).not.toHaveBeenCalled();
  });

  it("approved com preço da Olist esperado diferente vai para review", async () => {
    const olist = fakeOlist();
    const outcome = await runPricePush(pushRow({ expected_olist_price: 90 }), "approved", olist.deps);
    expect(outcome.status).toBe("review");
    expect(outcome.reason).toContain("preço na Olist mudou");
    expect(olist.deps.updatePrice).not.toHaveBeenCalled();
  });

  it("valores esperados iguais aos lidos agora são enviados", async () => {
    const olist = fakeOlist();
    const outcome = await runPricePush(pushRow({ expected_site_price: 105, expected_olist_price: 100 }), "approved", olist.deps);
    expect(outcome.status).toBe("done");
  });

  it.each([
    ["SKU vazio", { site: siteVariant({ sku: "  " }) }, "SKU vazio"],
    ["SKU repetido na Shopify", { site: siteVariant({ skuVariantCount: 2 }) }, "SKU repetido na Shopify"],
    ["não achado na Olist", { products: [] }, "não achado na Olist"],
    ["SKU repetido na Olist", { products: [olistProduct(), olistProduct({ id: "501" })] }, "SKU repetido na Olist"],
    ["variante sumiu da Shopify", { site: null }, "variante não encontrada na Shopify"],
  ])("%s nunca é gravado, nem aprovado", async (_name, options, reason) => {
    for (const kind of ["approved", "pending"] as const) {
      const olist = fakeOlist(options as Parameters<typeof fakeOlist>[0]);
      const outcome = await runPricePush(pushRow(), kind, olist.deps);
      expect(outcome).toMatchObject({ status: "review", reason });
      expect(olist.deps.updatePrice).not.toHaveBeenCalled();
    }
  });

  it("código do produto na Olist diferente do SKU vai para review", async () => {
    const olist = fakeOlist();
    olist.deps.getProduct = vi.fn(async () => olistProduct({ sku: "OUTRO" }));
    const outcome = await runPricePush(pushRow(), "approved", olist.deps);
    expect(outcome).toMatchObject({ status: "review", reason: "código do produto na Olist diferente do SKU" });
    expect(olist.deps.updatePrice).not.toHaveBeenCalled();
  });

  it.each([["franquia"], [null]])("produto com público %s: review para approved, ignorado para pending", async (audience) => {
    const approved = fakeOlist({ site: siteVariant({ audience }) });
    expect(await runPricePush(pushRow(), "approved", approved.deps)).toMatchObject({ status: "review", reason: "produto não é vendido a cliente comum" });
    const pending = fakeOlist({ site: siteVariant({ audience }) });
    expect(await runPricePush(pushRow(), "pending", pending.deps)).toMatchObject({ status: "undone", reason: "ignorado: produto não é vendido a cliente comum" });
    expect(approved.deps.updatePrice).not.toHaveBeenCalled();
    expect(pending.deps.updatePrice).not.toHaveBeenCalled();
    expect(pending.deps.findBySku).not.toHaveBeenCalled();
  });

  it.each([
    ["igual ao custo do site", { site: siteVariant({ sitePrice: 60, cost: 60 }), products: [olistProduct({ cost: null })] }],
    ["abaixo do custo do site", { site: siteVariant({ sitePrice: 59.99, cost: 60 }), products: [olistProduct({ cost: 10 })] }],
    ["abaixo do custo da Olist", { site: siteVariant({ sitePrice: 70, cost: 50 }), products: [olistProduct({ cost: 80 })] }],
  ])("preço %s nunca é gravado, inclusive aprovado", async (_name, options) => {
    for (const kind of ["approved", "pending"] as const) {
      const olist = fakeOlist({ ...options, maxAutoChangePercent: 100 });
      const outcome = await runPricePush(pushRow(), kind, olist.deps);
      expect(outcome.status).toBe("review");
      expect(outcome.reason).toContain("custo");
      expect(olist.deps.updatePrice).not.toHaveBeenCalled();
    }
  });

  it("um centavo acima do maior custo é enviado", async () => {
    const olist = fakeOlist({ site: siteVariant({ sitePrice: 60.01, cost: 60 }), products: [olistProduct({ price: 61, cost: 55 })] });
    expect((await runPricePush(pushRow(), "pending", olist.deps)).status).toBe("done");
    expect(highestKnownCost(60, 55)).toBe(60);
    expect(highestKnownCost(null, null)).toBeNull();
  });

  it("preço promocional ativo na Olist vai para review", async () => {
    for (const kind of ["approved", "pending"] as const) {
      const olist = fakeOlist({ products: [olistProduct({ promoPrice: 89.9 })] });
      const outcome = await runPricePush(pushRow(), kind, olist.deps);
      expect(outcome).toMatchObject({ status: "review", reason: "preço promocional ativo na Olist" });
      expect(olist.deps.updatePrice).not.toHaveBeenCalled();
    }
  });

  it("pending com mudança acima do limite vai para review; approved é enviado", async () => {
    const site = siteVariant({ sitePrice: 120 });
    const pending = fakeOlist({ site });
    const outcome = await runPricePush(pushRow(), "pending", pending.deps);
    expect(outcome.status).toBe("review");
    expect(outcome.reason).toContain("acima do limite automático de 10%");
    expect(pending.deps.updatePrice).not.toHaveBeenCalled();

    const approved = fakeOlist({ site });
    expect((await runPricePush(pushRow(), "approved", approved.deps)).status).toBe("done");
  });

  it("pending exatamente no limite é enviado", async () => {
    const olist = fakeOlist({ site: siteVariant({ sitePrice: 110 }) });
    expect((await runPricePush(pushRow(), "pending", olist.deps)).status).toBe("done");
  });

  it("releitura diferente vira error", async () => {
    const olist = fakeOlist({ onUpdate: "ignore" });
    const outcome = await runPricePush(pushRow(), "approved", olist.deps);
    expect(outcome.status).toBe("error");
    expect(outcome.reason).toContain("releitura diferente");
    expect(outcome.patch).toMatchObject({ olist_price_before: 100, olist_price_after: 100 });
  });

  it("erro de rede depois do envio: relê antes de tentar de novo", async () => {
    const arrived = fakeOlist({ onUpdate: "network-applied" });
    const done = await runPricePush(pushRow(), "approved", arrived.deps);
    expect(arrived.events).toEqual(["read", "saveBefore", "update", "read"]);
    expect(done).toMatchObject({ status: "done", reason: "enviado (confirmado na releitura)" });

    const lost = fakeOlist({ onUpdate: "network-lost" });
    const retry = await runPricePush(pushRow(), "approved", lost.deps);
    expect(lost.events).toEqual(["read", "saveBefore", "update", "read"]);
    expect(retry.status).toBe("retry");
    expect(lost.deps.updatePrice).toHaveBeenCalledTimes(1);
  });

  it("no máximo 3 tentativas", async () => {
    const third = fakeOlist({ onUpdate: "network-lost" });
    expect((await runPricePush(pushRow({ attempts: 3 }), "approved", third.deps)).status).toBe("error");

    const fourth = fakeOlist();
    const outcome = await runPricePush(pushRow({ attempts: 4 }), "approved", fourth.deps);
    expect(outcome.status).toBe("error");
    expect(fourth.deps.updatePrice).not.toHaveBeenCalled();
  });

  it("recusa da Olist não é dada como enviada", async () => {
    const olist = fakeOlist({ onUpdate: "refuse" });
    const outcome = await runPricePush(pushRow(), "approved", olist.deps);
    expect(outcome.status).toBe("retry");
    expect(outcome.reason).toContain("Produto bloqueado para edição");
  });

  it("limite de chamadas cheio no envio sobe para a rodada parar", async () => {
    const olist = fakeOlist({ onUpdate: "rate-limit" });
    await expect(runPricePush(pushRow(), "approved", olist.deps)).rejects.toBeInstanceOf(OlistRateLimitError);
  });

  it("enviado mas sem conseguir reler: tenta de novo, nunca dá como concluído", async () => {
    const olist = fakeOlist({ failReread: true });
    const outcome = await runPricePush(pushRow(), "approved", olist.deps);
    expect(outcome.status).toBe("retry");
    expect(outcome.reason).toContain("não foi possível reler");
  });

  it("volta ao preço anterior usa o preço guardado, não o do site", async () => {
    const olist = fakeOlist({ products: [olistProduct({ price: 105 })] });
    const row = pushRow({ origin: "revert", site_price: 100, expected_olist_price: 105 });
    const outcome = await runPricePush(row, "approved", olist.deps);
    expect(olist.deps.updatePrice).toHaveBeenCalledWith("500", 100);
    expect(outcome).toMatchObject({ status: "done", heldSitePrice: 105 });
  });

  it("volta ao preço anterior também respeita o custo", async () => {
    const olist = fakeOlist({ products: [olistProduct({ price: 105, cost: 100 })] });
    const outcome = await runPricePush(pushRow({ origin: "revert", site_price: 100 }), "approved", olist.deps);
    expect(outcome.status).toBe("review");
    expect(olist.deps.updatePrice).not.toHaveBeenCalled();
  });
});

describe("check e conferência periódica só leem", () => {
  it.each([
    ["igual", { products: [olistProduct({ price: 105 })] }],
    ["diferente", {}],
    ["não achado", { products: [] }],
    ["SKU repetido", { products: [olistProduct(), olistProduct({ id: "501" })] }],
  ])("check registra o motivo %s e nunca grava", async (reason, options) => {
    const olist = fakeOlist(options as Parameters<typeof fakeOlist>[0]);
    const outcome = await runPriceCheck(pushRow(), olist.deps);
    expect(outcome).toMatchObject({ status: "checked", reason });
    expect(outcome.patch.site_price).toBe(105);
    expect(olist.deps.updatePrice).not.toHaveBeenCalled();
    expect(olist.deps.saveBefore).not.toHaveBeenCalled();
  });

  it("check guarda o id e o preço lidos da Olist", async () => {
    const outcome = await runPriceCheck(pushRow(), fakeOlist().deps);
    expect(outcome.patch).toMatchObject({ olist_product_id: "500", olist_price_before: 100, sku: "abc-1" });
  });

  it("conferência registra a diferença sem gravar", async () => {
    const olist = fakeOlist();
    expect(await auditVariantPrice(siteVariant(), olist.deps)).toMatchObject({
      reason: "diferente", sitePrice: 105, olistPrice: 100, difference: 5, olistProductId: "500",
    });
    expect(await auditVariantPrice(siteVariant({ sitePrice: 100 }), olist.deps)).toMatchObject({ reason: "igual" });
    expect(await auditVariantPrice(siteVariant({ skuVariantCount: 3 }), olist.deps)).toMatchObject({ reason: "SKU repetido" });
    expect(olist.deps.updatePrice).not.toHaveBeenCalled();
  });
});

describe("aplicação do catálogo com o envio automático ligado", () => {
  const plan = {
    variantId: VARIANT, status: "ok", changed: true,
    sale: { before: 105, after: 100 },
    cost: { before: 60, after: 60 },
    franchise: { before: 60, after: 62 },
    subscriber: { before: 63, after: 63 },
  };

  it("não copia a venda da Olist e diz que o preço é do site", () => {
    const kept = keepSiteSalePrice(plan);
    expect(kept.sale).toEqual({ before: 105, after: null });
    expect(kept.saleSource).toBe("site");
    expect(kept.franchise).toEqual(plan.franchise);
    expect(kept.changed).toBe(true);
  });

  it("só a venda mudava: deixa de contar como alteração", () => {
    const kept = keepSiteSalePrice({ ...plan, franchise: { before: 60, after: 60 } });
    expect(kept.changed).toBe(false);
  });
});

describe("travas no código", () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

  it("só a fila de preço chama a gravação de preço na Olist", () => {
    const olist = read("supabase/functions/_shared/olist.ts");
    const update = olist.slice(olist.indexOf("export async function updateOlistSalePrice"));
    expect(update).not.toContain("preco_promocional");
    expect(update).toContain("OLIST_PRODUCT_PRICE_UPDATE_URL");
    for (const name of ["admin-olist-catalog", "admin-variant-price", "admin-olist-cost-sync", "olist-sales-sync", "olist-reconcile-franchise"]) {
      expect(read(`supabase/functions/${name}/index.ts`)).not.toContain("updateOlistSalePrice");
    }
    expect(read("supabase/functions/olist-price-push/index.ts")).toContain("updateOlistSalePrice");
  });

  it("o gatilho só cria fila com a chave ligada e nunca falha o salvamento", () => {
    const sql = read("supabase/migrations/20261230120000_olist_price_push.sql");
    expect(sql).toContain("auto_enabled boolean not null default false");
    expect(sql).toContain("audit_enabled boolean not null default false");
    const trigger = sql.slice(sql.indexOf("function public.queue_olist_price_push_from_customer_price"), sql.indexOf("create trigger customer_prices_olist_price_push"));
    expect(trigger).toContain("if coalesce(v_auto, false) then");
    expect(trigger).toContain("exception when others then");
    expect(sql).not.toMatch(/insert into public\.olist_price_push\s*\(.*\)\s*select/is);
    expect(sql).not.toMatch(/to anon/i);
  });

  it("com a chave desligada a aplicação do catálogo não muda", () => {
    const source = read("supabase/functions/admin-olist-catalog/index.ts");
    expect(source).toContain("const plans = siteOwnsSalePrice ? basePlans.map((plan) => keepSiteSalePrice(plan)) : basePlans;");
    expect(source).toContain('pushSettings?.auto_enabled === true');
  });
});
