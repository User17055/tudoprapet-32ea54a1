import { findOlistContactNamesByDocument, isOlistChargeGone, listOlistReceivablesByClientName } from "./olist.ts";
import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  assertSingleOlistReceivable,
  avulsaReceivableStatus,
  olistDateToIso,
  buildOlistFranchiseOrder,
  findOlistOrderByEcommerceNumber,
  OlistDuplicateReceivableError,
  buildOlistReceivable,
  findExactOlistCost,
  ensureOlistOrderReceivable,
  issueFranchiseInvoiceSafely,
  olistOtherExpensesForTotal,
  getOlistOrderReconciliationDetails,
  issueOlistInvoice,
  normalizeOlistId,
  normalizeSku,
  olistExternalReferenceMatches,
  roundMoney,
  settleOlistReceivable,
  subscriberPriceFromCost,
} from "./olist.ts";

Deno.test("normaliza SKU sem remover pontuacao significativa", () => {
  assertEquals(normalizeSku("  ab-12.3 "), "AB-12.3");
});

Deno.test("converte data dd/mm/yyyy da Olist para ISO", () => {
  assertEquals(olistDateToIso("10/12/2026"), "2026-12-10");
  assertEquals(olistDateToIso(""), null);
  assertEquals(olistDateToIso("2026-12-10"), null);
});

Deno.test("status da conta avulsa: pago, parcial, vencido e em aberto", () => {
  assertEquals(avulsaReceivableStatus("pago", "2026-12-01", "2026-12-15"), "received");
  assertEquals(avulsaReceivableStatus("parcial", "2026-12-01", "2026-12-15"), "processing");
  assertEquals(avulsaReceivableStatus("aberto", "2026-12-10", "2026-12-15"), "overdue");
  assertEquals(avulsaReceivableStatus("aberto", "2026-12-20", "2026-12-15"), "pending");
  assertEquals(avulsaReceivableStatus("aberto", null, "2026-12-15"), "pending");
});

Deno.test("relaciona o numero Shopify com ou sem cerquilha", () => {
  assertEquals(olistExternalReferenceMatches("#1542", ["1542"]), true);
  assertEquals(olistExternalReferenceMatches("1542", ["#1542"]), true);
  assertEquals(olistExternalReferenceMatches("1542", ["1543"]), false);
});

Deno.test("nao trata o identificador zero da Olist como nota fiscal existente", () => {
  assertEquals(normalizeOlistId("0"), null);
  assertEquals(normalizeOlistId(0), null);
  assertEquals(normalizeOlistId("000"), null);
  assertEquals(normalizeOlistId(" 123 "), "123");
});

Deno.test("permite seguir com o pedido quando a emissao da nota foi aceita e segue pendente", async () => {
  const originalFetch = globalThis.fetch;
  const responses = [
    { retorno: { nota_fiscal: { id: 321, numero: 42, situacao: "Pendente" } } },
    { retorno: { status: "OK", nota_fiscal: { id: 321 } } },
    { retorno: { nota_fiscal: { id: 321, numero: 42, situacao: "Pendente" } } },
  ];
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(JSON.stringify(responses.shift()), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )) as typeof fetch;

  try {
    const invoice = await issueOlistInvoice(
      { id: "321", number: "42", issued: false },
      "token-test",
    );
    assertEquals(invoice, {
      id: "321",
      number: "42",
      series: undefined,
      issued: false,
      voided: false,
      accessKey: null,
      accessUrl: null,
    });
    assertEquals(responses.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("baixa conta Olist com valor, data e conta Asaas", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; body: URLSearchParams }> = [];
  const responses = [
    { retorno: { status: "OK", conta: { id: 77, situacao: "aberto", valor: 50, saldo: 50 } } },
    { retorno: { status: "OK", registros: [{ registro: { status: "OK", id: 77 } }] } },
  ];
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: new URLSearchParams(String(init?.body || "")) });
    return Promise.resolve(new Response(JSON.stringify(responses.shift()), { status: 200 }));
  }) as typeof fetch;

  try {
    await settleOlistReceivable("77", "token-test", {
      paidAt: new Date("2026-10-07T15:00:00-03:00"),
      amount: 50,
      destinationAccount: "Asaas",
      history: "Pagamento Pix confirmado",
    });
    assertEquals(calls.length, 2);
    assertEquals(calls[1].url.endsWith("conta.receber.baixar.php"), true);
    assertEquals(JSON.parse(calls[1].body.get("conta") || "{}"), {
      conta: {
        id: "77",
        data: "07/10/2026",
        valorPago: 50,
        contaDestino: "Asaas",
        historico: "Pagamento Pix confirmado",
      },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("confere referencia, total e cliente no pedido completo da Olist", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          retorno: {
            pedido: {
              id: 501,
              numero: 156,
              numero_ecommerce: "#1042",
              total_pedido: "1106.99",
              cliente: {
                cpf_cnpj: "123.456.789-00",
                email: "CLIENTE@EXEMPLO.COM",
              },
              ecommerce: { nomeEcommerce: "Loja TudoPraPet" },
            },
          },
        }),
        { status: 200 },
      ),
    )) as typeof fetch;

  try {
    assertEquals(await getOlistOrderReconciliationDetails("501", "token-test"), {
      id: "501",
      number: "156",
      externalReference: "#1042",
      total: 1106.99,
      customerCpfCnpj: "12345678900",
      customerEmail: "cliente@exemplo.com",
      ecommerceName: "Loja TudoPraPet",
      invoiceId: null,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("reaproveita conta a receber vinculada a nota fiscal do pedido", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; body: URLSearchParams }> = [];
  const responses = [
    { retorno: { status: "Erro", codigo_erro: 20, erros: [{ erro: "sem registros" }] } },
    { retorno: { status: "OK", pedido: { id: 501, id_nota_fiscal: 9001 } } },
    {
      retorno: {
        status: "OK",
        contas: [{ conta: { id: 77, situacao: "aberto", valor: "110.00", saldo: "110.00" } }],
      },
    },
  ];
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: new URLSearchParams(String(init?.body || "")) });
    return Promise.resolve(new Response(JSON.stringify(responses.shift()), { status: 200 }));
  }) as typeof fetch;

  try {
    const receivable = await ensureOlistOrderReceivable("501", "token-test");
    assertEquals(receivable.id, "77");
    assertEquals(calls.length, 3);
    assertEquals(calls[0].body.get("id_origem"), "501");
    assertEquals(calls[2].body.get("id_origem"), "9001");
    assertEquals(calls.some((call) => call.url.includes("pedido.lancar.contas.php")), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function stubOlist(responses: unknown[]) {
  const calls: Array<{ url: string; body: URLSearchParams }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: new URLSearchParams(String(init?.body || "")) });
    return Promise.resolve(new Response(JSON.stringify(responses.shift()), { status: 200 }));
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = originalFetch) };
}

const noRecords = { retorno: { status: "Erro", codigo_erro: 20, erros: [{ erro: "sem registros" }] } };
const accounts = (...items: Array<{ id: number; situacao: string }>) => ({
  retorno: {
    status: "OK",
    contas: items.map((item) => ({ conta: { ...item, valor: "110.00", saldo: "110.00" } })),
  },
});

Deno.test("venda paga com uma unica conta pode ser baixada", async () => {
  const stub = stubOlist([
    { retorno: { status: "OK", pedido: { id: 501, id_nota_fiscal: 9001 } } },
    accounts({ id: 77, situacao: "aberto" }),
    noRecords,
  ]);
  try {
    await assertSingleOlistReceivable("501", "77", "token-test");
    assertEquals(stub.calls[1].body.get("id_origem"), "501");
    assertEquals(stub.calls[2].body.get("id_origem"), "9001");
  } finally {
    stub.restore();
  }
});

Deno.test("conta do pedido e conta da nota ativas bloqueiam a baixa", async () => {
  const stub = stubOlist([
    { retorno: { status: "OK", pedido: { id: 501, id_nota_fiscal: 9001 } } },
    accounts({ id: 77, situacao: "aberto" }),
    accounts({ id: 78, situacao: "aberto" }),
  ]);
  try {
    const error = await assertRejects(
      () => assertSingleOlistReceivable("501", "77", "token-test"),
      OlistDuplicateReceivableError,
    );
    assertEquals(error.message.includes("77, 78"), true);
    assertEquals(stub.calls.some((call) => call.url.includes("conta.receber.baixar")), false);
  } finally {
    stub.restore();
  }
});

Deno.test("conta cancelada nao conta como duplicidade", async () => {
  const stub = stubOlist([
    { retorno: { status: "OK", pedido: { id: 501, id_nota_fiscal: 0 } } },
    accounts({ id: 77, situacao: "aberto" }, { id: 76, situacao: "cancelada" }),
  ]);
  try {
    await assertSingleOlistReceivable("501", "77", "token-test");
    // id_nota_fiscal "0" nao e nota: so a origem do pedido e consultada.
    assertEquals(stub.calls.length, 2);
  } finally {
    stub.restore();
  }
});

Deno.test("conta salva diferente da unica conta ativa e duplicidade", async () => {
  const stub = stubOlist([
    { retorno: { status: "OK", pedido: { id: 501, id_nota_fiscal: 0 } } },
    accounts({ id: 80, situacao: "aberto" }),
  ]);
  try {
    await assertRejects(
      () => assertSingleOlistReceivable("501", "77", "token-test"),
      OlistDuplicateReceivableError,
    );
  } finally {
    stub.restore();
  }
});

Deno.test("acha pedido antigo pelo numero do e-commerce sem janela de datas", async () => {
  const stub = stubOlist([
    noRecords,
    {
      retorno: {
        status: "OK",
        pedidos: [
          { pedido: { id: 1, numero: 10, numero_ecommerce: "9999" } },
          { pedido: { id: 501, numero: 321, numero_ecommerce: "#1235" } },
        ],
      },
    },
  ]);
  try {
    const order = await findOlistOrderByEcommerceNumber(["#1235", "1235"], "token-test");
    assertEquals(order, { id: "501", number: "321", externalReference: "#1235" });
    assertEquals(stub.calls[0].body.get("numeroEcommerce"), "#1235");
    assertEquals(stub.calls[1].body.get("numeroEcommerce"), "1235");
    assertEquals(stub.calls.some((call) => call.body.has("dataInicial")), false);
  } finally {
    stub.restore();
  }
});

Deno.test("seleciona somente o codigo exato e calcula centavos", () => {
  const result = findExactOlistCost({
    retorno: {
      produtos: [
        { produto: { id: 1, codigo: "1234", nome: "outro", preco_custo: "99.00" } },
        { produto: { id: 2, codigo: "123", nome: "Racao", preco_custo: "100.555" } },
      ],
    },
  }, "123");
  assertEquals(result, { id: "2", sku: "123", name: "Racao", cost: 100.56 });
  assertEquals(roundMoney(result!.cost * 1.12), 112.63);
});

Deno.test("ignora produto sem custo positivo", () => {
  assertEquals(
    findExactOlistCost({
      retorno: {
        produtos: [
          { produto: { id: 1, codigo: "123", preco_custo: "0" } },
        ],
      },
    }, "123"),
    null,
  );
});

Deno.test("calcula preco de assinante com 5% sobre o custo", () => {
  assertEquals(subscriberPriceFromCost(100), 105);
  assertEquals(subscriberPriceFromCost(100.55), 105.58);
});

Deno.test("pedido de franquia leva taxa e conta com vencimento integral", () => {
  const input = {
    externalReference: "12345678-1234-1234-1234-123456789012",
    customer: {
      name: "Franquia Teste",
      tradeName: "Franquia Teste Centro",
      stateRegistration: "123456789012",
      cpfCnpj: "12345678000199",
      email: "franquia@teste.com",
      phone: "18999999999",
      address: "Rua Teste",
      number: "10",
      neighborhood: "Centro",
      postalCode: "19000000",
      city: "Presidente Prudente",
      state: "SP",
    },
    items: [{ sku: "RACAO-1", description: "Racao", quantity: 2, unitPrice: 25 }],
    shippingAmount: 10,
    serviceFee: 2,
    total: 62,
    dueDate: "2026-10-02",
    ecommerceName: "Shopify TudoPraPet",
    invoicePurpose: "resale" as const,
    natureOperationId: "12345",
  };
  const order = buildOlistFranchiseOrder(input) as any;
  assertEquals(order.pedido.outras_despesas, 2);
  assertEquals(order.pedido.cliente.nome_fantasia, "Franquia Teste Centro");
  assertEquals(order.pedido.cliente.ie, "123456789012");
  assertEquals(order.pedido.itens[0].item.codigo, "RACAO-1");
  assertEquals(order.pedido.situacao, "aberto");
  assertEquals(order.pedido.id_natureza_operacao, "12345");
  assertEquals(order.pedido.ecommerce, "Shopify TudoPraPet");
  assertEquals(order.pedido.obs.includes("revenda"), true);
  assertEquals(order.pedido.parcelas[0].parcela.data, "02/10/2026");
  assertEquals(order.pedido.parcelas[0].parcela.valor, 62);
  const receivable = buildOlistReceivable(input, "ABC123456") as any;
  assertEquals(receivable.conta.valor, 62);
  assertEquals(receivable.conta.cliente.ie, "123456789012");
  assertEquals(receivable.conta.vencimento, "02/10/2026");
});

Deno.test("concilia preco fiscal de custo com o total comercial", () => {
  const items = [
    { sku: "A", description: "Produto A", quantity: 2, unitPrice: 20 },
    { sku: "B", description: "Produto B", quantity: 1, unitPrice: 30 },
  ];
  assertEquals(olistOtherExpensesForTotal(items, 10, 102), 22);
});

Deno.test("recusa custo fiscal maior que o total comercial", () => {
  let message = "";
  try {
    olistOtherExpensesForTotal(
      [{ sku: "A", description: "Produto A", quantity: 1, unitPrice: 100 }],
      10,
      90,
    );
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assertEquals(message, "Custo dos itens da Olist excede o total do pedido");
});

Deno.test("emissao aceita pela Olist mas pendente na SEFAZ nao interrompe o fluxo", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input: Request | URL | string) => {
    const url = String(input);
    if (url.includes("nota.fiscal.emitir.php")) {
      return Promise.resolve(new Response(JSON.stringify({
        retorno: { status: "OK", nota_fiscal: { id: "555" } },
      })));
    }
    if (url.includes("nota.fiscal.obter.php")) {
      // Nota ainda sem chave de acesso: pendente na SEFAZ.
      return Promise.resolve(new Response(JSON.stringify({
        retorno: {
          status: "OK",
          nota_fiscal: { id: "555", numero: "000007", serie: "1", situacao: "pendente" },
        },
      })));
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  };
  try {
    const result = await issueOlistInvoice(
      { id: "555", number: "000007", issued: false },
      "token-de-teste",
    );
    assertEquals(result.id, "555");
    assertEquals(result.issued, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("rejeicao fiscal da Olist vira alerta e nao interrompe o fluxo", async () => {
  const originalFetch = globalThis.fetch;
  let generateCalls = 0;
  globalThis.fetch = (input: Request | URL | string) => {
    const url = String(input);
    if (url.includes("gerar.nota.fiscal") || url.includes("nota.fiscal.gerar")) generateCalls++;
    if (url.includes("nota.fiscal.emitir.php")) {
      return Promise.resolve(new Response(JSON.stringify({
        retorno: {
          status: "Erro",
          erros: [{ erro: "O CFOP informado em um dos itens está inválido" }],
        },
      })));
    }
    if (url.includes("nota.fiscal.obter.php")) {
      return Promise.resolve(new Response(JSON.stringify({
        retorno: { status: "OK", nota_fiscal: { id: "777", numero: "000091", situacao: "pendente" } },
      })));
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  };
  try {
    const outcome = await issueFranchiseInvoiceSafely({
      orderId: "156",
      savedInvoice: { id: "777", number: "000091", issued: false },
      token: "token-de-teste",
    });
    assertEquals(outcome.status, "rejected");
    assertEquals(outcome.invoice?.id, "777");
    assertEquals(Boolean(outcome.error), true);
    // Nota já salva: nunca gera uma segunda.
    assertEquals(generateCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

async function withOlistResponses(
  respond: (url: string, body: URLSearchParams) => unknown,
  run: () => Promise<void>,
) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(
      Response.json({ retorno: respond(String(url), new URLSearchParams(String(init?.body))) }),
    )) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const olistError = (codigo_erro: number) => ({ status: "Erro", codigo_erro, erros: [{ erro: "erro" }] });

Deno.test("cobrança só some quando conta e pedido não existem mais na Olist", async () => {
  const gone = (account: unknown, order: unknown) => {
    let result: boolean | undefined;
    return withOlistResponses(
      (url) => url.includes("pedido") ? order : account,
      async () => { result = await isOlistChargeGone("1", "2", "t"); },
    ).then(() => result);
  };
  const order = (situacao: string) => ({ status: "OK", pedido: { id: "2", situacao } });
  assertEquals(await gone(olistError(32), order("Cancelado")), true);
  assertEquals(await gone(olistError(32), olistError(32)), true);
  assertEquals(await gone(olistError(32), order("Entregue")), false);
  assertEquals(await gone({ status: "OK", conta: { id: "1" } }, order("Cancelado")), false);
  // Falha qualquer da Olist nunca pode cancelar dívida.
  await assertRejects(() => gone(olistError(35), order("Cancelado")));
  await assertRejects(() => gone(olistError(32), olistError(35)));
});

Deno.test("contas por nome descartam cliente de nome parecido", async () => {
  await withOlistResponses(
    () => ({
      status: "OK",
      numero_paginas: 1,
      contas: [
        { conta: { id: "1", nome_cliente: "JOSÉ  SILVA LTDA" } },
        { conta: { id: "2", nome_cliente: "Jose Silva Ltda Filial" } },
      ],
    }),
    async () => {
      const found = await listOlistReceivablesByClientName("Jose Silva Ltda", "t");
      assertEquals(found.map((item) => item.id), ["1"]);
    },
  );
});

Deno.test("contato é achado pelo documento mesmo com nome diferente", async () => {
  await withOlistResponses(
    (_url, body) =>
      body.get("pesquisa") === "JOSE SILVA"
        ? {
          status: "OK",
          contatos: [
            { contato: { id: "1", nome: "JOSE SILVA (FRANQUIA)", cpf_cnpj: "111.222.333-44" } },
            { contato: { id: "2", nome: "JOSE SILVA OUTRO", cpf_cnpj: "999.999.999-99" } },
          ],
        }
        : olistError(20),
    async () => {
      assertEquals(
        await findOlistContactNamesByDocument("11122233344", ["JOSE SILVA PET LTDA"], "t"),
        ["JOSE SILVA (FRANQUIA)"],
      );
    },
  );
});
