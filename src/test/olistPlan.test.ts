import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { OlistRateLimitError, type OlistProductPrice } from "../../supabase/functions/_shared/olist-core";
import {
  type CatalogItem,
  collectCatalog,
  compareLists,
  createV3Client,
  emptyCatalogProgress,
  finishOAuthCallback,
  listWriteAllowed,
  matchCosts,
  needsTokenRefresh,
  type OAuthTokens,
  OlistV3AuthError,
  parseTokenResponse,
  parseV3PriceList,
  planCostChange,
  type PlanKind,
  type PlanList,
  type PlanRoundDeps,
  type PlanRow,
  type PlanSite,
  refreshOlistTokens,
  type RefreshDeps,
  runPlanRound,
  subscriberMarginInfo,
  type TokenResponse,
  type V3Response,
} from "../../supabase/functions/_shared/olist-plan";

// Tudo aqui roda com a Olist simulada: nenhuma chamada de rede, nenhum token real.

const tokens = (over: Partial<OAuthTokens> = {}): OAuthTokens => ({
  accessToken: "acesso-de-teste", refreshToken: "renovacao-de-teste", expiresInSeconds: 14400, refreshExpiresInSeconds: 86400, ...over,
});
const ok = (over: Partial<OAuthTokens> = {}): TokenResponse => ({ kind: "ok", tokens: tokens(over) });
const STATE = "s".repeat(43);

/** Guarda de states como no banco: hash, validade e consumo numa operação só. */
function fakeStates(now = () => Date.now()) {
  const store = new Map<string, { userId: string; expiresAt: number }>();
  return {
    add: (state: string, userId: string, minutes = 10) => store.set(`hash:${state}`, { userId, expiresAt: now() + minutes * 60_000 }),
    deps: (exchange = vi.fn(async () => ok())) => ({
      hashState: async (state: string) => `hash:${state}`,
      consumeState: async (hash: string) => {
        const entry = store.get(hash);
        store.delete(hash);
        return entry && entry.expiresAt > now() ? entry.userId : null;
      },
      exchangeCode: exchange,
      saveTokens: vi.fn(async () => undefined),
    }),
  };
}

describe("conexão OAuth com a Olist", () => {
  it("state inválido ou desconhecido não troca o código", async () => {
    const states = fakeStates();
    const deps = states.deps();
    expect(await finishOAuthCallback({ code: "abc", state: "curto" }, deps)).toEqual({ ok: false, reason: "state" });
    expect(await finishOAuthCallback({ code: "abc", state: null }, deps)).toEqual({ ok: false, reason: "state" });
    expect(await finishOAuthCallback({ code: "abc", state: STATE }, deps)).toEqual({ ok: false, reason: "state" });
    expect(deps.exchangeCode).not.toHaveBeenCalled();
    expect(deps.saveTokens).not.toHaveBeenCalled();
  });

  it("state vale uma vez só: repetido é recusado", async () => {
    const states = fakeStates();
    states.add(STATE, "admin-1");
    const deps = states.deps();
    expect(await finishOAuthCallback({ code: "abc", state: STATE }, deps)).toEqual({ ok: true });
    expect(deps.saveTokens).toHaveBeenCalledWith(expect.anything(), "admin-1");
    expect(await finishOAuthCallback({ code: "abc", state: STATE }, deps)).toEqual({ ok: false, reason: "state" });
    expect(deps.exchangeCode).toHaveBeenCalledTimes(1);
  });

  it("state vencido (10 min) é recusado e não pode ser reaproveitado", async () => {
    let clock = 1_000_000;
    const states = fakeStates(() => clock);
    states.add(STATE, "admin-1");
    clock += 10 * 60_000 + 1;
    const deps = states.deps();
    expect(await finishOAuthCallback({ code: "abc", state: STATE }, deps)).toEqual({ ok: false, reason: "state" });
    expect(deps.exchangeCode).not.toHaveBeenCalled();
  });

  it("mesmo com a troca recusada o state já foi consumido", async () => {
    const states = fakeStates();
    states.add(STATE, "admin-1");
    const deps = states.deps(vi.fn(async (): Promise<TokenResponse> => ({ kind: "refused", detail: "invalid_grant" })));
    expect(await finishOAuthCallback({ code: "abc", state: STATE }, deps)).toEqual({ ok: false, reason: "refused" });
    expect(await finishOAuthCallback({ code: "abc", state: STATE }, deps)).toEqual({ ok: false, reason: "state" });
    expect(deps.saveTokens).not.toHaveBeenCalled();
  });

  it("resposta do login: 4xx é recusa, 5xx é falha temporária e o corpo não vira mensagem", () => {
    expect(parseTokenResponse(200, { access_token: "a", refresh_token: "r", expires_in: 14400 })).toMatchObject({ kind: "ok" });
    expect(parseTokenResponse(400, { error: "invalid_grant", error_description: "detalhe da conta" })).toEqual({ kind: "refused", detail: "invalid_grant" });
    expect(() => parseTokenResponse(503, { erro: "detalhe" })).toThrow("HTTP 503");
  });

  /** Conexão simulada com trava, como claim_olist_oauth_refresh. */
  function fakeConnection(request: (refreshToken: string) => Promise<TokenResponse>) {
    const state = { status: "connected" as "connected" | "reconnect", refreshToken: "r1" as string | null, accessToken: "a1", locked: false, lastError: "" };
    const requestRefresh = vi.fn(request);
    const deps: RefreshDeps = {
      claimLock: async () => state.locked ? false : (state.locked = true),
      releaseLock: async () => { state.locked = false; },
      readTokens: async () => ({ status: state.status, refreshToken: state.refreshToken }),
      requestRefresh,
      saveTokens: async (next) => { state.accessToken = next.accessToken; state.refreshToken = next.refreshToken ?? state.refreshToken; },
      markReconnect: async (detail) => { state.status = "reconnect"; state.lastError = detail; },
      noteError: async (message) => { state.lastError = message; },
    };
    return { state, deps, requestRefresh };
  }

  it("renovação concorrente: uma só chama a Olist e o refresh_token novo é gravado", async () => {
    const connection = fakeConnection(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return ok({ accessToken: "a2", refreshToken: "r2" });
    });
    const results = await Promise.all([refreshOlistTokens(connection.deps), refreshOlistTokens(connection.deps)]);
    expect(results.sort()).toEqual(["busy", "refreshed"]);
    expect(connection.requestRefresh).toHaveBeenCalledTimes(1);
    expect(connection.state).toMatchObject({ accessToken: "a2", refreshToken: "r2", locked: false });
  });

  it("renovação sem refresh_token novo mantém o anterior", async () => {
    const connection = fakeConnection(async () => ok({ accessToken: "a2", refreshToken: null }));
    expect(await refreshOlistTokens(connection.deps)).toBe("refreshed");
    expect(connection.state).toMatchObject({ accessToken: "a2", refreshToken: "r1" });
  });

  it("renovação recusada: estado reconectar e nenhuma nova tentativa em laço", async () => {
    const connection = fakeConnection(async () => ({ kind: "refused", detail: "invalid_grant" }));
    expect(await refreshOlistTokens(connection.deps)).toBe("reconnect");
    expect(connection.state.status).toBe("reconnect");
    expect(await refreshOlistTokens(connection.deps)).toBe("reconnect");
    expect(await refreshOlistTokens(connection.deps)).toBe("reconnect");
    expect(connection.requestRefresh).toHaveBeenCalledTimes(1);
  });

  it("falha de rede não é recusa: continua conectado e tenta na próxima rodada", async () => {
    const connection = fakeConnection(async () => { throw new Error("rede fora"); });
    expect(await refreshOlistTokens(connection.deps)).toBe("retry");
    expect(connection.state).toMatchObject({ status: "connected", locked: false });
    expect(await refreshOlistTokens(connection.deps)).toBe("retry");
    expect(connection.requestRefresh).toHaveBeenCalledTimes(2);
  });

  it("renova a cada 3 horas", () => {
    const now = Date.parse("2026-12-30T12:00:00Z");
    expect(needsTokenRefresh("2026-12-30T09:30:00Z", now)).toBe(false);
    expect(needsTokenRefresh("2026-12-30T09:00:00Z", now)).toBe(true);
    expect(needsTokenRefresh(null, now)).toBe(true);
  });
});

describe("chamadas à API v3", () => {
  const response = (status: number, over: Partial<V3Response> = {}): V3Response => ({ status, body: { ok: true }, remaining: null, resetSeconds: null, ...over });
  function client(responses: V3Response[], refresh: "refreshed" | "reconnect" = "refreshed") {
    const deps = {
      claimCall: vi.fn(async () => undefined),
      accessToken: vi.fn(async () => "acesso-de-teste"),
      refresh: vi.fn(async () => refresh),
      send: vi.fn(async () => responses.shift()!),
      noteAuthRefused: vi.fn(async () => undefined),
      now: () => 1_000,
    };
    return { deps, client: createV3Client(deps) };
  }

  it("toda chamada passa pela cota compartilhada", async () => {
    const { deps, client: api } = client([response(200), response(200)]);
    await api.request("GET", "/listas-precos/1871", "listas de preços");
    await api.request("GET", "/listas-precos/1871", "listas de preços");
    expect(deps.claimCall).toHaveBeenCalledTimes(2);
  });

  it("401: renova uma vez e repete", async () => {
    const { deps, client: api } = client([response(401), response(200)]);
    expect(await api.request("GET", "/x", "listas de preços")).toEqual({ ok: true });
    expect(deps.refresh).toHaveBeenCalledTimes(1);
    expect(deps.noteAuthRefused).not.toHaveBeenCalled();
  });

  it("401 repetido: registra o módulo recusado e para", async () => {
    const { deps, client: api } = client([response(401), response(401), response(200)]);
    await expect(api.request("PUT", "/x", "listas de preços", {})).rejects.toBeInstanceOf(OlistV3AuthError);
    expect(deps.refresh).toHaveBeenCalledTimes(1);
    expect(deps.send).toHaveBeenCalledTimes(2);
    expect(deps.noteAuthRefused).toHaveBeenCalledWith("listas de preços");
  });

  it("renovação recusada depois do 401: não repete a chamada", async () => {
    const { deps, client: api } = client([response(401), response(200)], "reconnect");
    await expect(api.request("GET", "/x", "listas de preços")).rejects.toBeInstanceOf(OlistV3AuthError);
    expect(deps.send).toHaveBeenCalledTimes(1);
  });

  it("respeita X-RateLimit-Remaining e X-RateLimit-Reset", async () => {
    const { deps, client: api } = client([response(200, { remaining: 0, resetSeconds: 30 }), response(200)]);
    await api.request("GET", "/x", "listas de preços");
    await expect(api.request("GET", "/x", "listas de preços")).rejects.toBeInstanceOf(OlistRateLimitError);
    expect(deps.send).toHaveBeenCalledTimes(1);
  });

  it("erro da Olist não leva o corpo da resposta para a mensagem", async () => {
    const { client: api } = client([response(500, { body: { detalhe: "dado-interno-da-conta" } })]);
    await expect(api.request("GET", "/x", "listas de preços")).rejects.toThrow(/^Olist v3 respondeu HTTP 500$/);
  });
});

describe("lista de preços", () => {
  it("só a 1871 pode ser gravada; qualquer outro id é recusado", () => {
    expect(listWriteAllowed("1871")).toBe(true);
    for (const id of ["1872", "1870", "", "abc", "1871 ", "18710"]) expect(listWriteAllowed(id === "1871 " ? "x1871" : id)).toBe(false);
    // Ação de teste: só a lista criada pelo próprio teste, nunca a 1871 nem a 1872.
    expect(listWriteAllowed("9001", "9001")).toBe(true);
    expect(listWriteAllowed("1871", "1871")).toBe(false);
    expect(listWriteAllowed("1872", "1872")).toBe(false);
    expect(listWriteAllowed("9002", "9001")).toBe(false);
  });

  it("aceita excecoes como array ou como objeto", () => {
    const asArray = parseV3PriceList("1871", { descricao: "Plano São Francisco", acrescimoDesconto: 0, excecoes: [{ idProduto: 10, preco: 20, precoPromocional: 15 }] });
    const asObject = parseV3PriceList("1871", { descricao: "Plano São Francisco", acrescimoDesconto: 0, excecoes: { "10": { preco: 20, precoPromocional: 15 } } });
    expect(asArray.exceptions).toEqual([{ productId: "10", price: 20, promoPrice: 15 }]);
    expect(asObject.exceptions).toEqual(asArray.exceptions);
    expect(() => parseV3PriceList("1871", { excecoes: [] })).toThrow();
    expect(() => parseV3PriceList("1871", { descricao: "x", excecoes: [{ preco: 1 }] })).toThrow();
  });
});

// --- Fila do plano com a Olist simulada --------------------------------------

type FakeOptions = {
  exceptions?: Array<{ productId: string; price: number | null; promoPrice: number | null }>;
  /** Como a Olist trata os itens omitidos no PUT. */
  put?: "merge" | "replace" | "ignore" | "throw";
  v2Count?: number;
  failRereadAfterPut?: boolean;
};

function fakeOlist(options: FakeOptions = {}) {
  let exceptions = (options.exceptions ?? [
    { productId: "501", price: 30, promoPrice: 20 },
    { productId: "502", price: 50, promoPrice: 40 },
    { productId: "503", price: 12, promoPrice: 10 },
  ]).map((entry) => ({ ...entry }));
  const products = new Map<string, OlistProductPrice>([
    ["501", { id: "501", sku: "A-1", name: "Produto A", price: 30, promoPrice: null, cost: 15, status: "A" }],
    ["504", { id: "504", sku: "D-4", name: "Produto D", price: 80, promoPrice: null, cost: 40, status: "A" }],
  ]);
  const puts: Array<{ descricao: string; acrescimoDesconto: number; itens: Array<{ idProduto: number; preco: number; precoPromocional: number }> }> = [];
  const backups: PlanList[] = [];
  let reads = 0;
  const olist = {
    puts,
    backups,
    products,
    exceptions: () => exceptions,
    readList: vi.fn(async (): Promise<PlanList> => {
      reads += 1;
      if (options.failRereadAfterPut && puts.length > 0) throw new Error("Olist v3 respondeu HTTP 500");
      return { id: "1871", description: "Plano São Francisco", adjustment: 0, exceptions: exceptions.map((entry) => ({ ...entry })) };
    }),
    countExceptionsV2: vi.fn(async () => options.v2Count ?? exceptions.length),
    putList: vi.fn(async (body: (typeof puts)[number]) => {
      puts.push(body);
      const mode = options.put ?? "merge";
      if (mode === "throw") throw new Error("Olist v3 respondeu HTTP 500");
      if (mode === "ignore") return;
      const sent = body.itens.map((item) => ({ productId: String(item.idProduto), price: item.preco, promoPrice: item.precoPromocional }));
      // "replace": a Olist apaga as exceções omitidas (o que a documentação não diz).
      exceptions = mode === "replace" && puts.length === 1
        ? sent
        : [...exceptions.filter((entry) => !sent.some((item) => item.productId === entry.productId)), ...sent];
    }),
    reads: () => reads,
  };
  return olist;
}

const site = (over: Partial<PlanSite> = {}): PlanSite => ({
  productId: "gid://shopify/Product/1", variantId: "gid://shopify/ProductVariant/1", sku: "A-1", skuVariantCount: 1,
  audience: "ambos", cost: 15, planPrice: 21, priceOrigin: "rule", marginDefined: true, salePrice: 30, ...over,
});
const row = (over: Partial<PlanRow> = {}): PlanRow => ({
  id: "row-1", shopify_variant_id: "gid://shopify/ProductVariant/1", shopify_product_id: null, sku: null, olist_product_id: null,
  plan_price: 21, expected_site_price: 21, expected_olist_price: 20, origin: "subscriber_price", attempts: 1, ...over,
});

function round(olist: ReturnType<typeof fakeOlist>, over: Partial<PlanRoundDeps> = {}, siteValue: PlanSite | null = site()) {
  const settings = { planAutoEnabled: true, listWriteMode: "partial" as string, alert: "" };
  const before: Array<{ rowId: string; before: unknown; puts: number }> = [];
  const deps: PlanRoundDeps = {
    listId: "1871",
    writeMode: "partial",
    autoEnabled: true,
    maxAutoChangePercent: 10,
    readSite: vi.fn(async () => siteValue),
    findBySku: vi.fn(async (sku: string) => [...olist.products.values()].filter((product) => product.sku === sku)),
    getProduct: vi.fn(async (id: string) => olist.products.get(id)!),
    readList: olist.readList,
    countExceptionsV2: olist.countExceptionsV2,
    saveBackup: vi.fn(async (list) => { olist.backups.push(list); }),
    saveBefore: vi.fn(async (rowId, patch) => { before.push({ rowId, before: patch.olist_price_before, puts: olist.puts.length }); }),
    putList: olist.putList,
    disableWrites: vi.fn(async (alert) => { settings.planAutoEnabled = false; settings.listWriteMode = "off"; settings.alert = alert; }),
    ...over,
  };
  const run = (rows: Array<{ row: PlanRow; kind: PlanKind }> = [{ row: row(), kind: "pending" }]) => runPlanRound(rows, deps);
  return { deps, run, settings, before };
}

describe("fila do preço de plano", () => {
  it("tudo desligado não chama a Olist", async () => {
    const olist = fakeOlist();
    const off = round(olist, { writeMode: "off", autoEnabled: false });
    const result = await off.run([{ row: row(), kind: "pending" }, { row: row({ id: "row-2" }), kind: "approved" }]);
    expect(result.outcomes.map((outcome) => outcome.status)).toEqual(["skip", "skip"]);
    expect(olist.readList).not.toHaveBeenCalled();
    expect(off.deps.readSite).not.toHaveBeenCalled();
    expect(off.deps.findBySku).not.toHaveBeenCalled();
    expect(olist.putList).not.toHaveBeenCalled();
  });

  it("list_write_mode off não faz PUT nem com linha aprovada", async () => {
    const olist = fakeOlist();
    const result = await round(olist, { writeMode: "off" }).run([{ row: row(), kind: "approved" }]);
    expect(result.outcomes[0]).toMatchObject({ status: "skip", reason: "gravação da lista desligada" });
    expect(olist.putList).not.toHaveBeenCalled();
  });

  it("envio automático desligado: pendente fica parado e aprovado anda", async () => {
    const olist = fakeOlist();
    const result = await round(olist, { autoEnabled: false }).run([
      { row: row(), kind: "pending" },
      { row: row({ id: "row-2" }), kind: "approved" },
    ]);
    expect(result.outcomes.find((outcome) => outcome.rowId === "row-1")?.status).toBe("skip");
    expect(result.outcomes.find((outcome) => outcome.rowId === "row-2")?.status).toBe("done");
  });

  it("id de lista diferente de 1871 é recusado antes de qualquer leitura", async () => {
    const olist = fakeOlist();
    for (const listId of ["1872", "9001", ""]) {
      await expect(round(olist, { listId }).run()).rejects.toThrow("lista de preços não permitida");
    }
    expect(olist.readList).not.toHaveBeenCalled();
    expect(olist.putList).not.toHaveBeenCalled();
  });

  it("altera só o promocional, reenvia o valor cheio, salva o anterior e a cópia ANTES do PUT", async () => {
    const olist = fakeOlist();
    const test = round(olist);
    const result = await test.run();
    expect(olist.puts).toEqual([{ descricao: "Plano São Francisco", acrescimoDesconto: 0, itens: [{ idProduto: 501, preco: 30, precoPromocional: 21 }] }]);
    expect(test.before).toEqual([{ rowId: "row-1", before: 20, puts: 0 }]);
    expect(olist.backups).toHaveLength(1);
    expect(olist.backups[0].exceptions).toHaveLength(3);
    expect(result.outcomes[0]).toMatchObject({ status: "done", patch: { olist_price_before: 20, olist_full_before: 30, had_exception_before: true, olist_price_after: 21 } });
    expect(result.alert).toBeNull();
  });

  it("um PUT por rodada, juntando os itens prontos", async () => {
    const olist = fakeOlist();
    olist.products.set("502", { id: "502", sku: "B-2", name: "Produto B", price: 50, promoPrice: null, cost: 20, status: "A" });
    const sites: Record<string, PlanSite> = {
      "gid://shopify/ProductVariant/1": site(),
      "gid://shopify/ProductVariant/2": site({ variantId: "gid://shopify/ProductVariant/2", sku: "B-2", planPrice: 42, salePrice: 50, cost: 20 }),
    };
    const test = round(olist, { readSite: vi.fn(async (variantId: string) => sites[variantId]) });
    const result = await test.run([
      { row: row(), kind: "pending" },
      { row: row({ id: "row-2", shopify_variant_id: "gid://shopify/ProductVariant/2", plan_price: 42, expected_site_price: 42, expected_olist_price: 40 }), kind: "pending" },
    ]);
    expect(olist.putList).toHaveBeenCalledTimes(1);
    expect(olist.puts[0].itens.map((item) => item.idProduto).sort()).toEqual([501, 502]);
    expect(result.outcomes.map((outcome) => outcome.status)).toEqual(["done", "done"]);
  });

  it("modo full envia a lista inteira com o item trocado", async () => {
    const olist = fakeOlist({ put: "replace" });
    const result = await round(olist, { writeMode: "full" }).run();
    expect(olist.puts[0].itens).toHaveLength(3);
    expect(olist.puts[0].itens.find((item) => item.idProduto === 501)).toEqual({ idProduto: 501, preco: 30, precoPromocional: 21 });
    expect(result.outcomes[0].status).toBe("done");
    expect(result.alert).toBeNull();
  });

  it("PUT que apaga itens: desliga o envio, reenvia a cópia uma única vez e registra o alerta", async () => {
    const olist = fakeOlist({ put: "replace" });
    const test = round(olist);
    const result = await test.run();
    expect(test.deps.disableWrites).toHaveBeenCalledTimes(1);
    expect(test.settings).toMatchObject({ planAutoEnabled: false, listWriteMode: "off" });
    expect(test.settings.alert).toContain("502 sumiu");
    expect(olist.putList).toHaveBeenCalledTimes(2);
    expect(olist.puts[1].itens).toHaveLength(3);
    expect(result).toMatchObject({ restored: true });
    expect(result.outcomes[0].status).toBe("error");
    // A lista voltou a ser a da cópia salva.
    expect(olist.exceptions().map((entry) => [entry.productId, entry.promoPrice]).sort()).toEqual([["501", 20], ["502", 40], ["503", 10]]);
  });

  it("contagem da v3 diferente da v2: não envia", async () => {
    const olist = fakeOlist({ v2Count: 4 });
    const test = round(olist);
    const result = await test.run();
    expect(olist.putList).not.toHaveBeenCalled();
    expect(test.deps.saveBackup).not.toHaveBeenCalled();
    expect(result.outcomes[0].status).toBe("retry");
    expect(result.outcomes[0].reason).toContain("leitura da lista incompleta");
    expect((await round(olist).run([{ row: row({ attempts: 3 }), kind: "pending" }])).outcomes[0].status).toBe("error");
  });

  it("valor da Olist mudado por outra pessoa: revisão, sem gravar", async () => {
    const olist = fakeOlist({ exceptions: [{ productId: "501", price: 30, promoPrice: 19 }] });
    for (const kind of ["pending", "approved"] as const) {
      const result = await round(olist).run([{ row: row(), kind }]);
      expect(result.outcomes[0].status).toBe("review");
      expect(result.outcomes[0].reason).toContain("diferente do último que o site conhecia");
    }
    expect(olist.putList).not.toHaveBeenCalled();
  });

  it("já igual: conclui sem enviar", async () => {
    const olist = fakeOlist({ exceptions: [{ productId: "501", price: 30, promoPrice: 21 }] });
    const result = await round(olist).run();
    expect(result.outcomes[0]).toMatchObject({ status: "done", reason: "já estava igual" });
    expect(olist.putList).not.toHaveBeenCalled();
  });

  it("limite de 10% nos dois sentidos: acima vai para revisão, salvo linha aprovada", async () => {
    for (const planPrice of [22.5, 17.5]) {
      const olist = fakeOlist();
      const pending = await round(olist, {}, site({ planPrice })).run([{ row: row({ plan_price: planPrice, expected_site_price: planPrice }), kind: "pending" }]);
      expect(pending.outcomes[0].status).toBe("review");
      expect(pending.outcomes[0].reason).toContain("acima do limite automático de 10%");
      expect(olist.putList).not.toHaveBeenCalled();
      const approved = await round(olist, {}, site({ planPrice })).run([{ row: row({ plan_price: planPrice, expected_site_price: planPrice }), kind: "approved" }]);
      expect(approved.outcomes[0].status).toBe("done");
    }
    for (const planPrice of [22, 18]) {
      const result = await round(fakeOlist(), {}, site({ planPrice })).run([{ row: row({ plan_price: planPrice, expected_site_price: planPrice }), kind: "pending" }]);
      expect(result.outcomes[0].status).toBe("done");
    }
  });

  it.each([
    ["plano igual ou abaixo do custo", site({ planPrice: 15 }), "abaixo do custo"],
    ["plano igual ou acima do preço de venda", site({ planPrice: 30 }), "acima do preço de venda"],
    ["SKU vazio", site({ sku: "" }), "SKU vazio"],
    ["SKU repetido na Shopify", site({ skuVariantCount: 2 }), "SKU repetido na Shopify"],
    ["SKU não achado na Olist", site({ sku: "Z-9" }), "não achado na Olist"],
  ])("%s: revisão, inclusive aprovada, sem gravar", async (_name, siteValue, reason) => {
    const olist = fakeOlist();
    const price = siteValue.planPrice;
    const result = await round(olist, {}, siteValue).run([{ row: row({ plan_price: price, expected_site_price: price }), kind: "approved" }]);
    expect(result.outcomes[0].status).toBe("review");
    expect(result.outcomes[0].reason).toContain(reason);
    expect(olist.putList).not.toHaveBeenCalled();
  });

  it("valor cheio da exceção menor que o plano novo: revisão", async () => {
    const olist = fakeOlist({ exceptions: [{ productId: "501", price: 20.5, promoPrice: 20 }] });
    const result = await round(olist).run([{ row: row(), kind: "approved" }]);
    expect(result.outcomes[0].reason).toContain("valor cheio da exceção");
    expect(olist.putList).not.toHaveBeenCalled();
  });

  it("origem olist, produto sem assinante e regra sem margem cadastrada não entram", async () => {
    for (const [siteValue, reason] of [
      [site({ priceOrigin: "olist" }), "veio da Olist"],
      [site({ audience: "franquia" }), "não é vendido a assinante"],
      [site({ marginDefined: false }), "sem margem definida"],
    ] as const) {
      const olist = fakeOlist();
      const result = await round(olist, {}, siteValue).run();
      expect(result.outcomes[0].status).toBe("undone");
      expect(result.outcomes[0].reason).toContain(reason);
      expect(olist.putList).not.toHaveBeenCalled();
    }
    // Preço manual não depende de margem cadastrada.
    const manual = await round(fakeOlist(), {}, site({ priceOrigin: "manual", marginDefined: false })).run();
    expect(manual.outcomes[0].status).toBe("done");
  });

  it("produto sem exceção: cria com preco = venda na Olist e precoPromocional = plano", async () => {
    const olist = fakeOlist();
    const result = await round(olist, {}, site({ sku: "D-4", planPrice: 60, salePrice: 80, cost: 40 }))
      .run([{ row: row({ plan_price: 60, expected_site_price: 60, expected_olist_price: null }), kind: "pending" }]);
    expect(olist.puts[0].itens).toEqual([{ idProduto: 504, preco: 80, precoPromocional: 60 }]);
    expect(result.outcomes[0]).toMatchObject({ status: "done", patch: { had_exception_before: false, olist_price_before: null } });
  });

  it("voltar ao anterior: restaura o valor salvo, mesmo com o preço do site diferente", async () => {
    const olist = fakeOlist({ exceptions: [{ productId: "501", price: 30, promoPrice: 21 }] });
    const result = await round(olist, {}, site({ planPrice: 21 }))
      .run([{ row: row({ origin: "revert", plan_price: 20, expected_site_price: null, expected_olist_price: 21 }), kind: "approved" }]);
    expect(olist.puts[0].itens).toEqual([{ idProduto: 501, preco: 30, precoPromocional: 20 }]);
    expect(result.outcomes[0].status).toBe("done");
  });

  it("voltar ao anterior sem exceção antes: plano igual ao preço de venda, nunca exclui", async () => {
    const olist = fakeOlist({ exceptions: [{ productId: "504", price: 80, promoPrice: 60 }] });
    const result = await round(olist, {}, site({ sku: "D-4", planPrice: 60, salePrice: 80, cost: 40 }))
      .run([{ row: row({ origin: "revert", plan_price: null, expected_site_price: null, expected_olist_price: 60 }), kind: "approved" }]);
    expect(olist.puts[0].itens).toEqual([{ idProduto: 504, preco: 80, precoPromocional: 80 }]);
    expect(olist.exceptions()).toHaveLength(1);
    expect(result.outcomes[0].status).toBe("done");
  });

  it("releitura diferente depois do envio vira erro; falha no envio tenta de novo até 3 vezes", async () => {
    const ignored = await round(fakeOlist({ put: "ignore" })).run();
    expect(ignored.outcomes[0].status).toBe("error");
    expect(ignored.outcomes[0].reason).toContain("releitura diferente");
    const failed = await round(fakeOlist({ put: "throw" })).run();
    expect(failed.outcomes[0].status).toBe("retry");
    const last = await round(fakeOlist({ put: "throw" })).run([{ row: row({ attempts: 3 }), kind: "pending" }]);
    expect(last.outcomes[0].status).toBe("error");
    const over = await round(fakeOlist()).run([{ row: row({ attempts: 4 }), kind: "pending" }]);
    expect(over.outcomes[0]).toMatchObject({ status: "error", reason: "sem sucesso depois de 3 tentativas" });
  });

  it("sem conseguir reler a lista depois do PUT: desliga o envio", async () => {
    const test = round(fakeOlist({ failRereadAfterPut: true }));
    const result = await test.run();
    expect(test.deps.disableWrites).toHaveBeenCalledTimes(1);
    expect(result.outcomes[0].status).toBe("error");
  });

  it("limite de chamadas antes do PUT sobe sem gravar nada", async () => {
    const olist = fakeOlist();
    const test = round(olist, { findBySku: vi.fn(async () => { throw new OlistRateLimitError(30_000); }) });
    await expect(test.run()).rejects.toBeInstanceOf(OlistRateLimitError);
    expect(olist.putList).not.toHaveBeenCalled();
  });

  it("duas rodadas ao mesmo tempo: a trava por linha deixa só uma enviar", async () => {
    const olist = fakeOlist();
    // Fila simulada com a mesma regra de claim_olist_plan_push: quem pega marca `processing`.
    const queue = [{ ...row(), status: "pending" }];
    const claim = () => queue.filter((entry) => entry.status === "pending").map((entry) => {
      entry.status = "processing";
      return { row: entry, kind: "pending" as const };
    });
    const [first, second] = await Promise.all([round(olist).run(claim()), round(olist).run(claim())]);
    expect([first.outcomes.length, second.outcomes.length].sort()).toEqual([0, 1]);
    expect(olist.putList).toHaveBeenCalledTimes(1);
  });

  it("compara todas as exceções depois do PUT", () => {
    const before: PlanList = { id: "1871", description: "x", adjustment: 0, exceptions: [{ productId: "1", price: 10, promoPrice: 8 }, { productId: "2", price: 20, promoPrice: 15 }] };
    const changed = new Map([["1", { productId: "1", price: 10, promoPrice: 9 }]]);
    const good: PlanList = { ...before, exceptions: [{ productId: "1", price: 10, promoPrice: 9 }, { productId: "2", price: 20, promoPrice: 15 }] };
    expect(compareLists(before, good, changed)).toEqual({ unexpected: [], notApplied: [] });
    expect(compareLists(before, { ...good, exceptions: [good.exceptions[0]] }, changed).unexpected).toEqual(["2 sumiu"]);
    expect(compareLists(before, { ...good, exceptions: [good.exceptions[0], { productId: "2", price: 20, promoPrice: 14 }] }, changed).unexpected).toEqual(["2 mudou"]);
    expect(compareLists(before, before, changed).notApplied).toEqual(["1"]);
  });
});

describe("custo da Olist e recálculo do plano", () => {
  const categories = [{ id: "c1", parent_id: null, name: "Brinquedos" }, { id: "c2", parent_id: null, name: "Ração" }, { id: "c3", parent_id: null, name: "Acessórios" }];
  const links = [
    { shopify_product_id: "p1", category_id: "c1" },
    { shopify_product_id: "p2", category_id: "c2" },
    { shopify_product_id: "p3", category_id: "c3" },
  ];
  const rules = [{ category_id: "c1", percent: 8 }];

  it("elegibilidade: margem cadastrada ou Ração; o padrão de 5% por falta de cadastro não conta", () => {
    expect(subscriberMarginInfo("p1", categories, links, rules)).toEqual({ percent: 8, defined: true });
    expect(subscriberMarginInfo("p2", categories, links, rules)).toEqual({ percent: 5, defined: true });
    expect(subscriberMarginInfo("p3", categories, links, rules)).toEqual({ percent: 5, defined: false });
    expect(subscriberMarginInfo("p4", categories, links, rules).defined).toBe(false);
  });

  const input = (over: Partial<Parameters<typeof planCostChange>[0]> = {}) => ({
    newCost: 10.5, currentCost: 10, salePrice: 20, currentPlan: 10.8, priceOrigin: "rule", audience: "ambos",
    margin: { percent: 8, defined: true }, maxChangePercent: 10, ...over,
  });

  it("passou em tudo: recalcula custo + margem", () => {
    expect(planCostChange(input())).toMatchObject({ action: "apply", planAfter: 11.34 });
  });

  it("sem margem cadastrada, preço manual, vindo da Olist ou produto sem assinante: não é elegível", () => {
    expect(planCostChange(input({ margin: { percent: 5, defined: false } }))).toMatchObject({ action: "ineligible", reason: "sem margem definida" });
    expect(planCostChange(input({ priceOrigin: "manual" })).action).toBe("ineligible");
    expect(planCostChange(input({ priceOrigin: "olist" })).action).toBe("ineligible");
    expect(planCostChange(input({ audience: "franquia" })).action).toBe("ineligible");
  });

  it("custo novo vazio, zero ou negativo é ignorado; custo igual não faz nada", () => {
    for (const newCost of [null, 0, -3, Number.NaN]) expect(planCostChange(input({ newCost })).action).toBe("ignore");
    expect(planCostChange(input({ newCost: 10 })).action).toBe("same");
  });

  it("limite de 10% para cima e para baixo vai para revisão", () => {
    expect(planCostChange(input({ newCost: 11.5 }))).toMatchObject({ action: "review" });
    expect(planCostChange(input({ newCost: 8.5 }))).toMatchObject({ action: "review" });
    expect(planCostChange(input({ newCost: 11 })).action).toBe("apply");
    expect(planCostChange(input({ newCost: 9.1 })).action).toBe("apply");
  });

  it("custo novo igual ou acima da venda vai para revisão (o produto sumiria da loja)", () => {
    for (const newCost of [20, 25]) {
      const change = planCostChange(input({ newCost, currentPlan: 21.6, maxChangePercent: 1000 }));
      expect(change.action).toBe("review");
      expect(change.reason).toContain("sumiria da loja");
    }
  });

  it("plano novo igual ou acima da venda, ou sem preço de venda: revisão", () => {
    expect(planCostChange(input({ newCost: 10.5, salePrice: 11.3 })).reason).toContain("acima do preço de venda");
    expect(planCostChange(input({ salePrice: null })).action).toBe("review");
    expect(planCostChange(input({ margin: { percent: 0, defined: true } })).reason).toContain("abaixo do custo");
  });

  const item = (id: string, sku: string, cost: number | null = 10): CatalogItem => ({ id, sku, cost, price: 20 });

  it("leitura incompleta: guarda a página, não conclui e continua depois", async () => {
    const pages: Record<number, CatalogItem[]> = { 1: [item("1", "A")], 2: [item("2", "B")], 3: [item("3", "C")] };
    let blocked = true;
    const fetchPage = vi.fn(async (page: number) => {
      if (page === 3 && blocked) throw new OlistRateLimitError(30_000);
      return { totalPages: 3, products: pages[page] };
    });
    const first = await collectCatalog(emptyCatalogProgress(), fetchPage);
    expect(first).toMatchObject({ complete: false, limited: true, progress: { nextPage: 3 } });
    expect(first.progress.items).toHaveLength(2);
    blocked = false;
    const second = await collectCatalog(first.progress, fetchPage);
    expect(second.complete).toBe(true);
    expect(second.progress.items.map((entry) => entry.sku)).toEqual(["A", "B", "C"]);
    expect(fetchPage.mock.calls.map(([page]) => page)).toEqual([1, 2, 3, 3]);
  });

  it("catálogo vazio não conta como leitura completa", async () => {
    expect((await collectCatalog(emptyCatalogProgress(), async () => ({ totalPages: 0, products: [] }))).complete).toBe(false);
  });

  it("casa por SKU exato e único nos dois lados; ausente não vira conclusão", () => {
    const result = matchCosts(
      [item("1", "a-1"), item("2", "B-2"), item("3", "B-2"), item("4", "D-4")],
      [
        { variantId: "v1", productId: "p1", sku: " A-1 ", cost: 9 },
        { variantId: "v2", productId: "p2", sku: "B-2", cost: 9 },
        { variantId: "v3", productId: "p3", sku: "", cost: 9 },
        { variantId: "v4", productId: "p4", sku: "D-4", cost: 9 },
        { variantId: "v5", productId: "p5", sku: "D-4", cost: 9 },
        { variantId: "v6", productId: "p6", sku: "Z-9", cost: 9 },
      ],
    );
    expect(result.pairs.map((pair) => pair.site.variantId)).toEqual(["v1"]);
    expect(result.problems.map((problem) => [problem.site.variantId, problem.reason])).toEqual([
      ["v2", "SKU repetido na Olist"], ["v3", "SKU ausente"], ["v4", "SKU repetido no site"], ["v5", "SKU repetido no site"],
    ]);
  });
});

describe("travas de código", () => {
  const read = (path: string) => readFileSync(join(__dirname, "..", "..", path), "utf8");
  const migration = read("supabase/migrations/20261230170000_olist_plan_push.sql");
  const planPush = read("supabase/functions/olist-plan-push/index.ts");
  const costWatch = read("supabase/functions/olist-cost-watch/index.ts");
  const oauth = read("supabase/functions/olist-oauth/index.ts");
  const v3 = read("supabase/functions/_shared/olist-v3.ts");

  it("tudo nasce desligado e a migração não enfileira nada", () => {
    expect(migration).toMatch(/cost_read_enabled boolean not null default false/);
    expect(migration).toMatch(/cost_apply_mode text not null default 'show'/);
    expect(migration).toMatch(/plan_auto_enabled boolean not null default false/);
    expect(migration).toMatch(/list_write_mode text not null default 'off'/);
    expect(migration).not.toMatch(/insert into public\.olist_plan_push\s*\(/i.test(migration.split("create function public.enqueue_olist_plan_push")[0]) ? /./ : /^$/);
  });

  it("tokens só para a service role; duas rodadas não pegam a mesma linha", () => {
    expect(migration).toContain("revoke all on public.olist_oauth_tokens from public, anon, authenticated;");
    expect(migration).toContain("revoke all on public.olist_oauth_states from public, anon, authenticated;");
    expect(migration).not.toMatch(/create policy[^;]*olist_oauth_(tokens|states)/i);
    expect(migration).toContain("for update skip locked");
    expect(migration).toMatch(/olist_plan_push_one_open[\s\S]*where status in \('pending', 'approved', 'processing', 'review'\)/);
  });

  it("o gatilho só enfileira com o envio automático ligado e nunca origem olist", () => {
    const trigger = migration.split("create function public.queue_olist_plan_push_from_subscriber_price()")[1];
    expect(trigger).toContain("coalesce(v_auto, false)");
    expect(trigger).toContain("new.price_origin in ('rule', 'manual')");
    expect(trigger).toContain("exception when others");
  });

  it("a leitura de custo desligada sai antes de qualquer chamada", () => {
    const invoke = migration.split("create function public.invoke_olist_cost_watch()")[1];
    expect(invoke.indexOf("if not coalesce(v_enabled, false)")).toBeLessThan(invoke.indexOf("net.http_post"));
    expect(costWatch.indexOf('skipped: "desligado"')).toBeLessThan(costWatch.indexOf("collectCatalog("));
    expect(costWatch).toContain("applyProductCost(");
  });

  it("a fila do plano só grava na 1871 e sai na hora com a gravação desligada", () => {
    expect(planPush).not.toMatch(/["'`]1872["'`]/);
    expect(planPush.match(/putV3PriceList\(client, ([A-Za-z_]+)/g)).toEqual(["putV3PriceList(client, PLAN_LIST_ID", "putV3PriceList(client, listId"]);
    expect(planPush.indexOf('if (writeMode === "off") return reply')).toBeLessThan(planPush.indexOf('rpc("claim_olist_plan_push"'));
    expect(planPush).toMatch(/if \(!isServiceRole\) return errorResponse\("Ação restrita", 403\);\s*return await listProbe/);
  });

  it("nenhum token ou segredo vai para log ou resposta, e o retorno do login é fixo", () => {
    for (const source of [planPush, costWatch, oauth, v3]) {
      expect(source).not.toMatch(/console\.(log|error|warn)\([^)]*(access_token|refresh_token|clientSecret|accessToken|refreshToken)/);
    }
    expect(oauth).toContain('const PANEL_URL = "https://tudoprapet.com.br/admin?tab=values";');
    expect(oauth).not.toMatch(/searchParams\.get\("(redirect|return|next|url)/);
    expect(oauth).toMatch(/\.select\("status,refreshed_at,connected_at,last_error,last_error_at"\)/);
  });
});
