import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  findOlistProductsBySku,
  getOlistProductPrice,
  OlistWriteUncertainError,
  updateOlistSalePrice,
} from "./olist.ts";

// Preço de venda do site -> Olist (30/12/2026): formato exato do envio, o que
// conta como sucesso, e o token nunca aparecendo em mensagem de erro.

const TOKEN = "segredo-de-teste-123";

function withOlist(
  respond: (url: string, init?: RequestInit) => Response | Promise<Response>,
  run: (calls: Array<{ url: string; init?: RequestInit }>) => Promise<void>,
) {
  const previous = [Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")];
  Deno.env.delete("SUPABASE_URL");
  Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return Promise.resolve().then(() => respond(String(url), init));
  }) as typeof fetch;
  return run(calls).finally(() => {
    globalThis.fetch = original;
    if (previous[0] !== undefined) Deno.env.set("SUPABASE_URL", previous[0]);
    if (previous[1] !== undefined) Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", previous[1]);
  });
}

const ok = (id: number) => new Response(JSON.stringify({ retorno: { status: "OK", registros: [{ registro: { id, status: "OK" } }] } }));

Deno.test("envia só o preço de venda, em JSON puro, com token e formato na query", () =>
  withOlist(() => ok(123), async (calls) => {
    await updateOlistSalePrice("123", 5.25, TOKEN);
    assertEquals(calls.length, 1);
    const url = new URL(calls[0].url);
    assertEquals(url.origin + url.pathname, "https://api.tiny.com.br/api2/produto.atualizar.precos.php");
    assertEquals(url.searchParams.get("token"), TOKEN);
    assertEquals(url.searchParams.get("formato"), "JSON");
    assertEquals(calls[0].init?.method, "POST");
    assertEquals((calls[0].init?.headers as Record<string, string>)["Content-Type"], "application/json");
    assertEquals(String(calls[0].init?.body), '{"precos":[{"id":123,"preco":"5.25"}]}');
  }));

Deno.test("retorno OK com registro em erro não é sucesso", () =>
  withOlist(() => new Response(JSON.stringify({
    retorno: { status: "OK", registros: [{ registro: { id: 123, status: "Erro", erros: [{ erro: "Produto não localizado" }] } }] },
  })), async () => {
    const error = await assertRejects(() => updateOlistSalePrice("123", 5.25, TOKEN), Error);
    assertEquals(error.message, "Produto não localizado");
  }));

Deno.test("retorno OK sem o registro do produto não é sucesso", () =>
  withOlist(() => ok(999), async () => {
    await assertRejects(() => updateOlistSalePrice("123", 5.25, TOKEN), Error);
  }));

Deno.test("retorno Erro não é sucesso", () =>
  withOlist(() => new Response(JSON.stringify({ retorno: { status: "Erro", erros: [{ erro: "Token inválido" }] } })), async () => {
    const error = await assertRejects(() => updateOlistSalePrice("123", 5.25, TOKEN), Error);
    assertEquals(error.message, "Token inválido");
  }));

Deno.test("erro de rede vira envio incerto e nunca expõe o token", () =>
  withOlist(
    (url) => { throw new TypeError(`error sending request for url (${url})`); },
    async () => {
      const error = await assertRejects(() => updateOlistSalePrice("123", 5.25, TOKEN), OlistWriteUncertainError);
      assertEquals(error.message.includes(TOKEN), false);
      assertEquals(error.message.includes("api.tiny"), false);
    },
  ));

Deno.test("HTTP de erro vira envio incerto", () =>
  withOlist(() => new Response("gateway", { status: 502 }), async () => {
    await assertRejects(() => updateOlistSalePrice("123", 5.25, TOKEN), OlistWriteUncertainError);
  }));

Deno.test("id ou preço inválido nem chama a Olist", () =>
  withOlist(() => ok(1), async (calls) => {
    await assertRejects(() => updateOlistSalePrice("abc", 5, TOKEN), Error);
    await assertRejects(() => updateOlistSalePrice("0", 5, TOKEN), Error);
    await assertRejects(() => updateOlistSalePrice("123", 0, TOKEN), Error);
    await assertRejects(() => updateOlistSalePrice("123", Number.NaN, TOKEN), Error);
    assertEquals(calls.length, 0);
  }));

Deno.test("leitura ao vivo devolve id, código, nome, preços, custo e situação", () =>
  withOlist(() => new Response(JSON.stringify({
    retorno: { status: "OK", produto: { id: 123, codigo: " ABC-1 ", nome: "Ração", preco: "10.50", preco_promocional: "0", preco_custo: "6.00", situacao: "A" } },
  })), async (calls) => {
    assertEquals(await getOlistProductPrice("123", TOKEN), {
      id: "123", sku: "ABC-1", name: "Ração", price: 10.5, promoPrice: null, cost: 6, status: "A",
    });
    assertEquals(calls[0].url, "https://api.tiny.com.br/api2/produto.obter.php");
    assertEquals(new URLSearchParams(String(calls[0].init?.body)).get("id"), "123");
  }));

Deno.test("pesquisa por SKU devolve só os de código exatamente igual; mais de um = repetido", () =>
  withOlist(() => new Response(JSON.stringify({
    retorno: { status: "OK", numero_paginas: 1, produtos: [
      { produto: { id: 1, codigo: "abc-1", nome: "A", preco: "10" } },
      { produto: { id: 2, codigo: "ABC-10", nome: "B", preco: "11" } },
      { produto: { id: 3, codigo: " ABC-1", nome: "C", preco: "12" } },
    ] },
  })), async () => {
    const found = await findOlistProductsBySku("ABC-1", TOKEN);
    assertEquals(found.map((product) => product.id), ["1", "3"]);
  }));

Deno.test("pesquisa sem registros devolve lista vazia", () =>
  withOlist(() => new Response(JSON.stringify({ retorno: { status: "Erro", codigo_erro: 20, erros: [{ erro: "A consulta não retornou registros" }] } })), async () => {
    assertEquals(await findOlistProductsBySku("NADA", TOKEN), []);
  }));
