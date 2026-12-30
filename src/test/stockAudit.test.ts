import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  checkImportedTwins,
  sameTwinItems,
  type TwinDeps,
  type TwinOrderView,
} from "../../supabase/functions/_shared/franchise-twin.ts";
import {
  canUndoCorrection,
  classifyStock,
  type CorrectionDeps,
  type CorrectionRow,
  olistBalance,
  pickOlistStockProduct,
  runStockCorrection,
  shouldAutoCorrect,
  type ShopifyVariantStock,
  type StockCheckInput,
} from "../../supabase/functions/_shared/stock-audit.ts";
import { OlistRateLimitError } from "../../supabase/functions/_shared/olist-core.ts";

// Estoque Olist = Shopify (30/12/2026), com a Olist e a Shopify simuladas.
// Regra de ouro conferida em cada caso: na dúvida, nada é cancelado nem gravado.

// --------------------------------------------------------------------------
// Cópia importada do pedido de franquia
// --------------------------------------------------------------------------

const ITEMS = [
  { sku: "abc-1", description: "Ração 10 kg", quantity: 2 },
  { sku: "", description: "Brinde  sem código", quantity: 1 },
];

function order(over: Partial<TwinOrderView> = {}): TwinOrderView {
  return {
    id: "727", number: "727", externalReference: "1343", situation: "Aprovado", createdBySite: true,
    invoiceId: "900", cpfCnpj: "12345678000190", items: ITEMS, ...over,
  };
}

const twin = (over: Partial<TwinOrderView> = {}) =>
  order({ id: "728", number: "728", externalReference: "#1343", situation: "Em aberto", createdBySite: false, invoiceId: null, ...over });

/** Olist simulada: guarda os pedidos e aplica o cancelamento de verdade. */
function fakeOlistOrders(options: {
  orders: TwinOrderView[];
  receivables?: Record<string, number>;
  failRead?: string[];
  onCancel?: "apply" | "ignore" | "cancel-original-too" | "throw";
}) {
  const orders = new Map(options.orders.map((entry) => [entry.id, { ...entry }]));
  const deps: TwinDeps = {
    listByEcommerceNumber: vi.fn(async () => [...orders.values()].map(({ id, number }) => ({ id, number }))),
    getOrder: vi.fn(async (id: string) => {
      if (options.failRead?.includes(id) || !orders.has(id)) throw new Error("Pedido não localizado");
      return { ...orders.get(id)! };
    }),
    countReceivables: vi.fn(async (id: string) => options.receivables?.[id] ?? 0),
    cancelOrder: vi.fn(async (id: string) => {
      const mode = options.onCancel ?? "apply";
      if (mode === "throw") throw new Error("Olist respondeu HTTP 500");
      if (mode === "ignore") return;
      orders.get(id)!.situation = "Cancelado";
      if (mode === "cancel-original-too") orders.get("727")!.situation = "Cancelado";
    }),
  };
  return { deps, orders };
}

describe("cópia importada do pedido de franquia", () => {
  it("original cancelado com cópia ativa (caso real): não cancela nada e aponta", async () => {
    const olist = fakeOlistOrders({
      orders: [order({ situation: "Cancelado" }), twin({ situation: "Aprovado", invoiceId: "901" })],
      receivables: { "728": 1 },
    });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ number: "728", wouldCancel: false, cancelled: false });
    expect(result.findings[0].reason).toContain("original está cancelado");
  });

  it("original cancelado e cópia em aberto: também não cancela", async () => {
    const olist = fakeOlistOrders({ orders: [order({ situation: "Cancelado" }), twin()] });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    expect(result.findings[0]).toMatchObject({ wouldCancel: false, reason: "não cancelar: o pedido original está cancelado" });
  });

  it("original não encontrado: não cancela nada", async () => {
    const olist = fakeOlistOrders({ orders: [twin()] });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(result.originalProblem).toContain("não encontrado");
    expect(result.findings).toEqual([]);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    expect(olist.deps.listByEcommerceNumber).not.toHaveBeenCalled();
  });

  it("original sem a marca do site: não cancela", async () => {
    const olist = fakeOlistOrders({ orders: [order({ createdBySite: false }), twin()] });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(result.findings[0].reason).toContain("não tem a marca do site");
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
  });

  it("cópia com nota rejeitada (qualquer nota ligada ao pedido) nunca é cancelada", async () => {
    const olist = fakeOlistOrders({ orders: [order(), twin({ invoiceId: "902" })] });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    expect(result.findings).toEqual([{
      id: "728", number: "728", wouldCancel: false, cancelled: false, error: false,
      reason: "não cancelar: a cópia está em aberto; com nota; sem conta a receber; conferir à mão",
    }]);
  });

  it("cópia que saiu de em aberto (caso 1457/1458) continua apontada e nunca é cancelada", async () => {
    const olist = fakeOlistOrders({ orders: [order(), twin({ situation: "Entregue" })] });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    expect(result.findings).toEqual([{
      id: "728", number: "728", wouldCancel: false, cancelled: false, error: false,
      reason: "não cancelar: a cópia não está em aberto (Entregue); sem nota; sem conta a receber; conferir à mão",
    }]);
  });

  it("cópia em aberto com conta a receber continua apontada", async () => {
    const olist = fakeOlistOrders({ orders: [order(), twin()], receivables: { "728": 1 } });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    expect(result.findings[0]).toMatchObject({ wouldCancel: false, cancelled: false });
    expect(result.findings[0].reason).toContain("com conta a receber");
  });

  it.each([
    ["cancelada", { situation: "Cancelado" }],
    ["com a marca do site", { situation: "Entregue", createdBySite: true }],
  ])("cópia %s não é apontada (some da revisão)", async (_name, over) => {
    const olist = fakeOlistOrders({ orders: [order(), twin(over as Partial<TwinOrderView>)] });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(result.findings).toEqual([]);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
  });

  it.each([
    ["quantidade diferente", { items: [{ ...ITEMS[0], quantity: 3 }, ITEMS[1]] }, "itens ou quantidades diferentes"],
    ["item a menos", { items: [ITEMS[0]] }, "itens ou quantidades diferentes"],
    ["outro SKU", { items: [{ ...ITEMS[0], sku: "ABC-2" }, ITEMS[1]] }, "itens ou quantidades diferentes"],
    ["CPF/CNPJ diferente", { cpfCnpj: "98765432000100" }, "CPF/CNPJ diferente"],
    ["número do e-commerce diferente", { externalReference: "1344" }, "número do e-commerce diferente"],
  ])("%s: não cancela e grava o motivo", async (_name, over, reason) => {
    const olist = fakeOlistOrders({ orders: [order(), twin(over as Partial<TwinOrderView>)] });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    expect(result.findings[0].wouldCancel).toBe(false);
    expect(result.findings[0].reason).toContain(reason);
  });

  it("cópia com conta a receber, aprovada ou com a marca do site nunca é cancelada", async () => {
    for (const options of [
      { orders: [order(), twin()], receivables: { "728": 1 } },
      { orders: [order(), twin({ situation: "Aprovado" })] },
      { orders: [order(), twin({ createdBySite: true })] },
    ]) {
      const olist = fakeOlistOrders(options);
      await checkImportedTwins("727", true, olist.deps);
      expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    }
  });

  it("SKU trocado com a mesma quantidade nos dois itens não cancela", async () => {
    const originalItems = [
      { sku: "ABC-1", description: "Item 1", quantity: 2 },
      { sku: "ABC-2", description: "Item 2", quantity: 2 },
    ];
    const changedItems = [originalItems[0], { ...originalItems[1], sku: "ABC-3" }];
    expect(sameTwinItems(originalItems, changedItems)).toBe(false);
    expect(sameTwinItems(changedItems, originalItems)).toBe(false);
    const olist = fakeOlistOrders({ orders: [order({ items: originalItems }), twin({ items: changedItems })] });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    expect(result.findings[0]).toMatchObject({ wouldCancel: false, cancelled: false });
    expect(result.findings[0].reason).toContain("itens ou quantidades diferentes");
  });

  it("pedido lido sem itens nos dois lados não cancela", async () => {
    const olist = fakeOlistOrders({ orders: [order({ items: [] }), twin({ items: [] })] });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    expect(result.findings[0]).toMatchObject({ wouldCancel: false, cancelled: false });
    expect(result.findings[0].reason).toContain("itens ou quantidades diferentes");
  });

  it.each([Number.NaN, Infinity, -Infinity, 0, -1])("quantidade inválida %s em qualquer lado não cancela", async (quantity) => {
    const invalidItems = [{ ...ITEMS[0], quantity }, ITEMS[1]];
    expect(sameTwinItems(invalidItems, ITEMS)).toBe(false);
    expect(sameTwinItems(ITEMS, invalidItems)).toBe(false);
    expect(sameTwinItems(invalidItems, invalidItems)).toBe(false);
    for (const orders of [
      [order({ items: invalidItems }), twin()],
      [order(), twin({ items: invalidItems })],
    ]) {
      const olist = fakeOlistOrders({ orders });
      const result = await checkImportedTwins("727", true, olist.deps);
      expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
      expect(result.findings[0].wouldCancel).toBe(false);
    }
  });

  it("leitura da cópia com erro: não cancela e aponta", async () => {
    const olist = fakeOlistOrders({ orders: [order(), twin()], failRead: ["728"] });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    expect(result.findings[0]).toMatchObject({ error: true, wouldCancel: false });
  });

  it("chave desligada: nunca cancela, mas diz que passaria nas regras", async () => {
    const olist = fakeOlistOrders({ orders: [order(), twin()] });
    const result = await checkImportedTwins("727", false, olist.deps);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    expect(result.findings[0]).toMatchObject({ wouldCancel: true, cancelled: false });
    expect(result.findings[0].reason).toContain("passaria nas regras");
  });

  it("chave ligada e todas as regras verdadeiras: cancela e relê", async () => {
    const olist = fakeOlistOrders({ orders: [order(), twin()] });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(olist.deps.cancelOrder).toHaveBeenCalledTimes(1);
    expect(olist.deps.cancelOrder).toHaveBeenCalledWith("728");
    expect(result.findings[0]).toMatchObject({ cancelled: true, error: false });
    expect(result.disableCancel).toBe(false);
    expect(olist.orders.get("727")!.situation).toBe("Aprovado");
  });

  it("itens iguais com SKU em caixa diferente e nome com espaços contam como iguais", () => {
    expect(sameTwinItems(ITEMS, [
      { sku: " ABC-1 ", description: "outro nome", quantity: 1 },
      { sku: "ABC-1", description: "", quantity: 1 },
      { sku: "", description: "brinde sem  código", quantity: 1 },
    ])).toBe(true);
    expect(sameTwinItems([], [])).toBe(false);
  });

  it("mudou na releitura imediatamente antes de cancelar: não cancela", async () => {
    const olist = fakeOlistOrders({ orders: [order(), twin()] });
    let reads = 0;
    const getOrder = olist.deps.getOrder;
    olist.deps.getOrder = vi.fn(async (id: string) => {
      const view = await getOrder(id);
      // A terceira leitura é a do original logo antes do cancelamento.
      if (++reads === 3) return { ...view, situation: "Cancelado" };
      return view;
    });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
    expect(result.findings[0].reason).toContain("mudou na releitura");
  });

  it.each([
    ["a cópia não ficou cancelada", "ignore"],
    ["o cancelamento deu erro", "throw"],
    ["o original apareceu cancelado", "cancel-original-too"],
  ] as const)("depois de cancelar, %s: registra erro e desliga a chave", async (_name, onCancel) => {
    const olist = fakeOlistOrders({ orders: [order(), twin()], onCancel });
    const result = await checkImportedTwins("727", true, olist.deps);
    expect(result.disableCancel).toBe(true);
    expect(result.findings[0]).toMatchObject({ error: true, cancelled: false });
    expect(result.findings[0].reason).toContain("ERRO");
  });

  it("limite de chamadas sobe para a rodada parar, sem cancelar", async () => {
    const olist = fakeOlistOrders({ orders: [order(), twin()] });
    olist.deps.countReceivables = vi.fn(async () => { throw new OlistRateLimitError(30_000); });
    await expect(checkImportedTwins("727", true, olist.deps)).rejects.toBeInstanceOf(OlistRateLimitError);
    expect(olist.deps.cancelOrder).not.toHaveBeenCalled();
  });
});

// --------------------------------------------------------------------------
// Leitura do saldo
// --------------------------------------------------------------------------

const level = (available: number, committed = 0, onHand = available + committed) => ({ available, committed, onHand });

function check(over: Partial<StockCheckInput> = {}): StockCheckInput {
  return {
    sku: "ABC-1", shopifySkuCount: 1, tracked: true, activeLocations: 1, match: { kind: "one", id: "500" },
    before: level(10), after: level(10), olist: { saldo: 10, saldoReservado: 0 }, balanceField: "saldo",
    waiting: null, expiredReservedQuantity: 0, ...over,
  };
}

describe("leitura do estoque", () => {
  it("igual nos dois lados", () => {
    expect(classifyStock(check())).toMatchObject({ status: "ok", difference: 0 });
  });

  it("variante sem SKU só registra", () => {
    expect(classifyStock(check({ sku: " " }))).toMatchObject({ status: "sem_sku", difference: null });
  });

  it("SKU repetido na Shopify ou na Olist só registra", () => {
    expect(classifyStock(check({ shopifySkuCount: 2 }))).toMatchObject({ status: "sku_repetido", reason: "SKU repetido na Shopify" });
    expect(classifyStock(check({ match: { kind: "duplicate" } }))).toMatchObject({ status: "sku_repetido", reason: "SKU repetido na Olist" });
    expect(pickOlistStockProduct([{ id: "1", variationType: "N" }, { id: "2", variationType: "N" }])).toEqual({ kind: "duplicate" });
  });

  it("variação x pai: casa pela variação que tem o SKU, nunca pelo pai", () => {
    expect(pickOlistStockProduct([{ id: "pai", variationType: "P" }, { id: "var", variationType: "V" }])).toEqual({ kind: "one", id: "var" });
    expect(pickOlistStockProduct([{ id: "pai", variationType: "P" }])).toEqual({ kind: "parent" });
    expect(pickOlistStockProduct([])).toEqual({ kind: "none" });
    expect(classifyStock(check({ match: { kind: "parent" } }))).toMatchObject({ status: "sem_par" });
    expect(classifyStock(check({ match: { kind: "none" } }))).toMatchObject({ status: "sem_par", reason: "SKU não achado na Olist" });
  });

  it("Shopify mudou no meio da leitura: aguardando, com os valores gravados", () => {
    const result = classifyStock(check({ before: level(10), after: level(9, 1) }));
    expect(result).toMatchObject({ status: "aguardando", reason: "a Shopify mudou durante a leitura", difference: -1, olistValue: 10 });
  });

  it("reserva ativa, venda recente ou cópia em aberto: aguardando", () => {
    const result = classifyStock(check({ after: level(12), before: level(12), waiting: "reserva ativa deste produto no site" }));
    expect(result).toMatchObject({ status: "aguardando", difference: 2, cause: null });
  });

  it("reserva vencida com +q: diferença com a causa apontada", () => {
    const result = classifyStock(check({ before: level(13), after: level(13), expiredReservedQuantity: 3 }));
    expect(result).toMatchObject({ status: "diff", difference: 3, cause: "reserva_vencida", causeQuantity: 3 });
  });

  it("sobra diferente da reserva vencida, ou falta, não ganha a causa", () => {
    expect(classifyStock(check({ before: level(14), after: level(14), expiredReservedQuantity: 3 }))).toMatchObject({ status: "diff", cause: null });
    expect(classifyStock(check({ before: level(7), after: level(7), expiredReservedQuantity: 3 }))).toMatchObject({ status: "diff", difference: -3, cause: null });
  });

  it("saldo negativo na Olist: olist_negativo, nunca correção", () => {
    const result = classifyStock(check({ olist: { saldo: -2, saldoReservado: 0 }, expiredReservedQuantity: 12 }));
    expect(result).toMatchObject({ status: "olist_negativo", cause: null });
    expect(shouldAutoCorrect(result, { fixEnabled: true, balanceField: "saldo" })).toBe(false);
  });

  it("saldo da Olist não lido nunca vira zero", () => {
    expect(classifyStock(check({ olist: null }))).toMatchObject({ status: "aguardando", difference: null });
  });

  it("campo de saldo: físico ou disponível", () => {
    expect(olistBalance({ saldo: 10, saldoReservado: 4 }, "saldo")).toBe(10);
    expect(olistBalance({ saldo: 10, saldoReservado: 4 }, "disponivel")).toBe(6);
    expect(olistBalance({ saldo: 10, saldoReservado: 4 }, null)).toBe(10);
  });

  it("correção automática só com as duas chaves e a causa reserva_vencida", () => {
    const expired = classifyStock(check({ before: level(13), after: level(13), expiredReservedQuantity: 3 }));
    const plain = classifyStock(check({ before: level(13), after: level(13) }));
    expect(shouldAutoCorrect(expired, { fixEnabled: true, balanceField: "saldo" })).toBe(true);
    expect(shouldAutoCorrect(expired, { fixEnabled: false, balanceField: "saldo" })).toBe(false);
    expect(shouldAutoCorrect(expired, { fixEnabled: true, balanceField: null })).toBe(false);
    expect(shouldAutoCorrect(plain, { fixEnabled: true, balanceField: "saldo" })).toBe(false);
  });
});

// --------------------------------------------------------------------------
// Correção do saldo na Shopify
// --------------------------------------------------------------------------

function shopifyVariant(available: number, over: Partial<ShopifyVariantStock> = {}): ShopifyVariantStock {
  return {
    variantId: "gid://shopify/ProductVariant/1", productId: "gid://shopify/Product/1", title: "Ração", sku: "ABC-1",
    inventoryItemId: "gid://shopify/InventoryItem/1", tracked: true, activeLocations: 1,
    locationId: "gid://shopify/Location/1", level: level(available), ...over,
  };
}

function correction(over: Partial<CorrectionRow> = {}): CorrectionRow {
  return { id: "corr-1", shopify_variant_id: "gid://shopify/ProductVariant/1", value_before: 13, value_after: 10, olist_value: 10, origin: "admin", ...over };
}

/** Shopify e Olist simuladas: a gravação muda o disponível de verdade. */
function fakeStock(options: {
  available?: number;
  olist?: { saldo: number; saldoReservado: number } | null;
  fixEnabled?: boolean;
  balanceField?: "saldo" | "disponivel" | null;
  waiting?: string | null;
  onSet?: "apply" | "ignore" | "refuse";
  variant?: Partial<ShopifyVariantStock>;
  changeOnRead?: number;
} = {}) {
  let available = options.available ?? 13;
  let reads = 0;
  const events: string[] = [];
  const deps: CorrectionDeps = {
    fixEnabled: options.fixEnabled ?? false,
    balanceField: options.balanceField === undefined ? "saldo" : options.balanceField,
    readShopify: vi.fn(async () => {
      events.push("shopify");
      if (++reads === options.changeOnRead) available -= 1;
      return shopifyVariant(available, options.variant);
    }),
    readOlist: vi.fn(async () => {
      events.push("olist");
      return options.olist === undefined ? { saldo: 10, saldoReservado: 0 } : options.olist;
    }),
    waitingReason: vi.fn(async () => options.waiting ?? null),
    setAvailable: vi.fn(async (input) => {
      events.push("set");
      if (options.onSet === "refuse") throw new Error("CHANGE_FROM_QUANTITY_STALE");
      if (options.onSet !== "ignore") available = input.quantity;
    }),
  };
  return { deps, events, current: () => available };
}

describe("correção de saldo na Shopify", () => {
  it("aprovada por admin: relê os dois lados, grava com changeFromQuantity e a chave da correção, e relê", async () => {
    const stock = fakeStock();
    const outcome = await runStockCorrection(correction(), stock.deps);
    expect(stock.events).toEqual(["shopify", "olist", "shopify", "set", "shopify"]);
    expect(stock.deps.setAvailable).toHaveBeenCalledWith({
      inventoryItemId: "gid://shopify/InventoryItem/1", locationId: "gid://shopify/Location/1",
      quantity: 10, changeFromQuantity: 13, idempotencyKey: "corr-1",
    });
    expect(outcome).toMatchObject({ status: "done", after: 10 });
    expect(stock.current()).toBe(10);
  });

  it("chaves desligadas não gravam nada: a automática volta para revisão", async () => {
    for (const settings of [{ fixEnabled: false, balanceField: "saldo" as const }, { fixEnabled: true, balanceField: null }]) {
      const stock = fakeStock(settings);
      const outcome = await runStockCorrection(correction({ origin: "reserva_vencida" }), stock.deps);
      expect(outcome.status).toBe("review");
      expect(stock.deps.setAvailable).not.toHaveBeenCalled();
      expect(stock.current()).toBe(13);
    }
  });

  it("automática com as duas chaves ligadas grava", async () => {
    const stock = fakeStock({ fixEnabled: true });
    expect((await runStockCorrection(correction({ origin: "reserva_vencida" }), stock.deps)).status).toBe("done");
  });

  it("aprovada por admin sem campo de saldo definido não grava", async () => {
    const stock = fakeStock({ balanceField: null });
    expect((await runStockCorrection(correction(), stock.deps)).status).toBe("review");
    expect(stock.deps.setAvailable).not.toHaveBeenCalled();
  });

  it.each([
    ["a Shopify mudou desde a decisão", { available: 12 }, "saldo da Shopify mudou"],
    ["a Olist mudou desde a decisão", { olist: { saldo: 9, saldoReservado: 0 } }, "saldo da Olist mudou"],
    ["saldo negativo na Olist", { olist: { saldo: -1, saldoReservado: 0 } }, "saldo negativo na Olist"],
    ["produto sem par único na Olist", { olist: null }, "sem par único"],
    ["reserva ativa do produto", { waiting: "reserva ativa deste produto no site" }, "aguardando"],
    ["a Shopify mudou no meio da conferência", { changeOnRead: 2 }, "mudou durante a conferência"],
    ["mais de um local ativo", { variant: { activeLocations: 2 } }, "exatamente um local ativo"],
  ])("%s: volta para revisão sem gravar", async (_name, options, reason) => {
    const stock = fakeStock(options as Parameters<typeof fakeStock>[0]);
    const outcome = await runStockCorrection(correction(), stock.deps);
    expect(outcome.status).toBe("review");
    expect(outcome.reason).toContain(reason);
    expect(stock.deps.setAvailable).not.toHaveBeenCalled();
  });

  it("com campo 'disponivel' o destino tem que ser saldo menos reservado", async () => {
    const stock = fakeStock({ balanceField: "disponivel", olist: { saldo: 12, saldoReservado: 2 } });
    expect((await runStockCorrection(correction(), stock.deps)).status).toBe("done");
  });

  it("releitura diferente depois de gravar vira erro", async () => {
    const stock = fakeStock({ onSet: "ignore" });
    const outcome = await runStockCorrection(correction(), stock.deps);
    expect(outcome.status).toBe("error");
    expect(outcome.reason).toContain("releitura diferente");
  });

  it("Shopify recusou (saldo mudou no instante da gravação): erro, nada gravado", async () => {
    const stock = fakeStock({ onSet: "refuse" });
    const outcome = await runStockCorrection(correction(), stock.deps);
    expect(outcome.status).toBe("error");
    expect(stock.current()).toBe(13);
  });

  it("limite de chamadas na leitura da Olist sobe sem gravar", async () => {
    const stock = fakeStock();
    stock.deps.readOlist = vi.fn(async () => { throw new OlistRateLimitError(20_000); });
    await expect(runStockCorrection(correction(), stock.deps)).rejects.toBeInstanceOf(OlistRateLimitError);
    expect(stock.deps.setAvailable).not.toHaveBeenCalled();
  });

  it("voltar ao saldo anterior: só se ninguém mexeu depois", async () => {
    const done = { status: "done", origin: "admin", value_before: 13, value_after: 10 };
    expect(canUndoCorrection(done, 10, false)).toBeNull();
    expect(canUndoCorrection(done, 9, false)).toContain("mudou depois da correção");
    expect(canUndoCorrection(done, 10, true)).toContain("mais nova");
    expect(canUndoCorrection(done, null, false)).toContain("não foi possível ler");
    expect(canUndoCorrection({ ...done, origin: "desfazer" }, 10, false)).not.toBeNull();
    expect(canUndoCorrection({ ...done, status: "review" }, 10, false)).not.toBeNull();

    const stock = fakeStock({ available: 10 });
    const undo = correction({ id: "corr-2", origin: "desfazer", value_before: 10, value_after: 13 });
    expect(await runStockCorrection(undo, stock.deps)).toMatchObject({ status: "done", after: 13 });
    expect(stock.deps.readOlist).not.toHaveBeenCalled();

    const moved = fakeStock({ available: 8 });
    expect((await runStockCorrection(undo, moved.deps)).status).toBe("review");
    expect(moved.deps.setAvailable).not.toHaveBeenCalled();
  });
});

describe("travas no código", () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

  it("tudo nasce desligado e só o sistema grava", () => {
    const sql = read("supabase/migrations/20261230150000_stock_audit.sql");
    for (const key of ["read_enabled", "cancel_twins_enabled", "fix_enabled"]) {
      expect(sql).toContain(`${key} boolean not null default false`);
    }
    expect(sql).toContain("balance_field text check (balance_field in ('saldo', 'disponivel'))");
    expect(sql).not.toMatch(/to anon\b/i);
    for (const fn of ["start_stock_sweep()", "invoke_stock_audit()"]) {
      expect(sql).toContain(`revoke execute on function public.${fn} from public, anon, authenticated;`);
    }
  });

  it("nada novo grava estoque na Olist", () => {
    for (const path of ["stock-audit/index.ts", "_shared/stock-audit.ts", "_shared/shopify-inventory.ts"]) {
      const source = read(`supabase/functions/${path}`);
      expect(source).not.toMatch(/produto\.atualizar|estoque\.php["'`]\s*,\s*\{[^}]*quantidade|updateOlist/);
    }
    const olist = read("supabase/functions/_shared/olist.ts");
    expect(olist).not.toContain("produto.atualizar.estoque");
  });

  it("só stock-audit grava saldo na Shopify, e o cancelamento de cópias usa a chave da tabela", () => {
    for (const name of ["olist-reconcile-franchise", "olist-sales-sync", "olist-price-push", "checkout-prepare"]) {
      expect(read(`supabase/functions/${name}/index.ts`)).not.toContain("inventorySetQuantities");
    }
    const reconcile = read("supabase/functions/olist-reconcile-franchise/index.ts");
    expect(reconcile).not.toContain('Deno.env.get("OLIST_CANCEL_IMPORTED_TWINS")');
    expect(reconcile).toContain("settings?.cancel_twins_enabled === true");
    const inventory = read("supabase/functions/_shared/shopify-inventory.ts");
    expect(inventory).toContain("@idempotent(key: $key)");
    expect(inventory).toContain("changeFromQuantity: input.changeFromQuantity");
  });

  it("o envio de preços não foi alterado por esta entrega", () => {
    const push = read("supabase/functions/olist-price-push/index.ts");
    expect(push).not.toContain("stock");
  });
});
