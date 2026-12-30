import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import StockTab from "@/pages/admin/StockTab";
import { canRefuse, canUndo, cleanSearch, correctionTarget, splitRange } from "@/lib/stockList";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  failTable: null as string | null,
  invokes: [] as Array<{ name: string; body: Record<string, unknown> }>,
  invokeResult: { ok: true } as Record<string, unknown>,
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => {
  // Banco simulado em memória: aplica os mesmos filtros que a tela pede.
  const query = (table: string) => {
    let rows = [...(state.tables[table] ?? [])];
    let head = false;
    let range: [number, number] | null = null;
    const builder: Record<string, unknown> = {
      select: (_columns: string, options?: { head?: boolean }) => { head = Boolean(options?.head); return builder; },
      in: (column: string, values: unknown[]) => { rows = rows.filter((row) => values.includes(row[column])); return builder; },
      not: (column: string, _op: string, list: string) => {
        const values = list.replace(/[()]/g, "").split(",");
        rows = rows.filter((row) => !values.includes(String(row[column])));
        return builder;
      },
      gte: (column: string, value: string) => { rows = rows.filter((row) => String(row[column]) >= value); return builder; },
      or: (expression: string) => {
        const text = (expression.match(/%(.*?)%/)?.[1] ?? "").toLowerCase();
        rows = rows.filter((row) => `${row.title ?? ""} ${row.sku ?? ""}`.toLowerCase().includes(text));
        return builder;
      },
      order: (column: string, options?: { ascending?: boolean }) => {
        const direction = options?.ascending === false ? -1 : 1;
        // Ordenação estável: a segunda chave só desempata.
        rows = rows.map((row, index) => ({ row, index })).sort((a, b) =>
          String(a.row[column]) === String(b.row[column]) ? a.index - b.index
            : String(a.row[column]) > String(b.row[column]) ? direction : -direction).map((item) => item.row);
        return builder;
      },
      range: (from: number, to: number) => { range = [from, to]; return builder; },
      limit: (size: number) => { range = [0, size - 1]; return builder; },
      then: (resolve: (value: unknown) => unknown) => {
        if (state.failTable === table) return Promise.resolve({ data: null, count: null, error: { message: "falhou" } }).then(resolve);
        const data = head ? null : range ? rows.slice(range[0], range[1] + 1) : rows;
        return Promise.resolve({ data, count: rows.length, error: null }).then(resolve);
      },
    };
    return builder;
  };
  return {
    supabase: {
      from: (table: string) => query(table),
      functions: {
        invoke: (name: string, options: { body: Record<string, unknown> }) => {
          state.invokes.push({ name, body: options.body });
          return Promise.resolve({ data: state.invokeResult, error: null });
        },
      },
    },
  };
});

const check = (id: number, status: string, extra: Row = {}): Row => ({
  shopify_variant_id: `gid://shopify/ProductVariant/${id}`,
  sku: `SKU${id}`,
  title: `Produto ${id}`,
  olist_saldo: 10,
  olist_reservado: 0,
  shopify_available: 10,
  difference: 0,
  reason: "igual",
  status,
  cause: null,
  checked_at: `2026-12-30T12:${String(id % 60).padStart(2, "0")}:00Z`,
  ...extra,
});

const settings = (extra: Row = {}): Row => ({
  read_enabled: true, cancel_twins_enabled: false, fix_enabled: false, balance_field: "saldo",
  sweep_started_at: null, sweep_finished_at: null, sweep_rounds: 0, ...extra,
});

const renderTab = (url = "/admin?tab=stock") =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}><StockTab /></MemoryRouter>
    </QueryClientProvider>,
  );

const itemOf = (name: string) => screen.getByText(name).closest("li")!;

beforeEach(() => {
  state.failTable = null;
  state.invokes.length = 0;
  state.invokeResult = { ok: true };
  state.tables = {
    stock_settings: [settings()],
    stock_checks: [
      check(1, "ok"),
      check(2, "diff", { title: "Ração Golden 15kg", shopify_available: 13, difference: 3, reason: "Shopify com 3 a mais que a Olist" }),
      check(3, "sem_par", { olist_saldo: null, shopify_available: 4, difference: null, reason: "SKU não achado na Olist" }),
      check(4, "aguardando", { reason: "reserva ativa deste produto no site" }),
    ],
    stock_corrections: [],
    profiles: [],
  };
});

describe("Admin > Estoque", () => {
  it("mostra o resumo e lista as diferenças primeiro", async () => {
    renderTab();
    const first = await screen.findByText("Ração Golden 15kg");
    const names = within(first.closest("ul")!).getAllByRole("listitem").map((item) => item.querySelector("p")!.textContent);
    expect(names[0]).toBe("Ração Golden 15kg");
    expect(names).toHaveLength(4);
    expect(screen.getByText("Shopify com 3 a mais que a Olist")).toBeTruthy();
    expect(within(screen.getByRole("button", { name: /Com diferença/ })).getByText("1")).toBeTruthy();
    expect(within(screen.getByRole("button", { name: /Iguais/ })).getByText("1")).toBeTruthy();
    expect(screen.getByText("Nenhuma correção foi feita até agora.")).toBeTruthy();
  });

  it("filtra por situação, busca por nome ou SKU e pagina", async () => {
    state.tables.stock_checks = Array.from({ length: 45 }, (_, index) => check(index + 1, index < 3 ? "diff" : "ok"));
    renderTab();
    await screen.findByText("Produto 1");
    expect(screen.getByText(/45 produtos · página 1 de 3/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByText(/página 2 de 3/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Com diferença/ }));
    expect(await screen.findByText(/3 produtos · página 1 de 1/)).toBeTruthy();
    expect(screen.queryByText("Produto 10")).toBeNull();

    fireEvent.change(screen.getByLabelText("Buscar produto ou SKU"), { target: { value: "sku2" } });
    await waitFor(() => expect(screen.queryByText("Produto 1")).toBeNull());
    expect(screen.getByText("Produto 2")).toBeTruthy();
  });

  it("corrigir na Shopify pede confirmação mostrando antes e depois", async () => {
    renderTab();
    await screen.findByText("Ração Golden 15kg");
    fireEvent.click(within(itemOf("Ração Golden 15kg")).getByRole("button", { name: "Corrigir na Shopify" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("passa de 13 para 10");
    expect(state.invokes).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Corrigir na Shopify" }));
    await waitFor(() => expect(state.invokes).toEqual([
      { name: "stock-audit", body: { action: "approve", variantId: "gid://shopify/ProductVariant/2" } },
    ]));
  });

  it("cancelar a confirmação não chama nada", async () => {
    renderTab();
    await screen.findByText("Ração Golden 15kg");
    fireEvent.click(within(itemOf("Ração Golden 15kg")).getByRole("button", { name: "Corrigir na Shopify" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(state.invokes).toHaveLength(0);
  });

  it("sem o campo de saldo definido não deixa corrigir nem ligar a correção automática", async () => {
    state.tables.stock_settings = [settings({ balance_field: null })];
    renderTab();
    await screen.findByText("Ração Golden 15kg");
    expect((within(itemOf("Ração Golden 15kg")).getByRole("button", { name: "Corrigir na Shopify" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("switch", { name: "Corrigir sobra de reserva vencida" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("conferir de novo chama a leitura só daquele produto", async () => {
    renderTab();
    await screen.findByText("Ração Golden 15kg");
    fireEvent.click(within(itemOf("Produto 1")).getByRole("button", { name: "Conferir de novo" }));
    await waitFor(() => expect(state.invokes).toEqual([
      { name: "stock-audit", body: { action: "check_now", variantId: "gid://shopify/ProductVariant/1" } },
    ]));
  });

  it("ligar o cancelamento de cópias explica que não tem volta antes de ligar", async () => {
    renderTab();
    await screen.findByText("Ração Golden 15kg");
    fireEvent.click(screen.getByRole("switch", { name: "Cancelar cópias de pedido de franquia" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("não tem volta");
    expect(state.invokes).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Ligar cancelamento" }));
    await waitFor(() => expect(state.invokes).toEqual([
      { name: "stock-audit", body: { action: "settings", cancel_twins_enabled: true } },
    ]));
  });

  it("desligar uma chave não pede confirmação", async () => {
    state.tables.stock_settings = [settings({ cancel_twins_enabled: true })];
    renderTab();
    await screen.findByText("Ração Golden 15kg");
    fireEvent.click(screen.getByRole("switch", { name: "Cancelar cópias de pedido de franquia" }));
    await waitFor(() => expect(state.invokes).toEqual([
      { name: "stock-audit", body: { action: "settings", cancel_twins_enabled: false } },
    ]));
  });

  it("mostra as correções com antes, depois, quem aprovou e as ações que cabem", async () => {
    const variant = "gid://shopify/ProductVariant/2";
    state.tables.profiles = [{ user_id: "u1", name: "Marco", email: "marco@example.com" }];
    state.tables.stock_corrections = [
      { id: "c2", shopify_variant_id: "gid://shopify/ProductVariant/1", sku: "SKU1", value_before: 7, value_after: 5, origin: "admin",
        status: "review", reason: "a Shopify mudou desde a decisão", approved_by: "u1", created_at: "2026-12-30T13:00:00Z", done_at: null },
      { id: "c1", shopify_variant_id: variant, sku: "SKU2", value_before: 13, value_after: 10, origin: "admin",
        status: "done", reason: "gravado", approved_by: "u1", created_at: "2026-12-30T12:00:00Z", done_at: "2026-12-30T12:00:05Z" },
    ];
    renderTab();
    const section = (await screen.findByText("Correções feitas")).closest("div")!.parentElement!;
    const done = (await within(section).findByText("Ração Golden 15kg")).closest("li")!;
    expect(done.textContent).toContain("13 → 10");
    expect(done.textContent).toContain("por Marco");
    expect(within(done).queryByRole("button", { name: "Recusar" })).toBeNull();
    const review = within(section).getByText("Produto 1").closest("li")!;
    expect(within(review).queryByRole("button", { name: "Voltar ao saldo anterior" })).toBeNull();
    expect(within(review).getByRole("button", { name: "Recusar" })).toBeTruthy();

    fireEvent.click(within(done).getByRole("button", { name: "Voltar ao saldo anterior" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("volta de 10 para 13");
    fireEvent.click(within(dialog).getByRole("button", { name: "Voltar ao saldo anterior" }));
    await waitFor(() => expect(state.invokes).toEqual([{ name: "stock-audit", body: { action: "undo", id: "c1" } }]));
  });

  it("mostra a varredura em andamento", async () => {
    state.tables.stock_settings = [settings({ sweep_started_at: "2026-12-30T12:00:00Z", sweep_rounds: 6 })];
    renderTab();
    expect((await screen.findByRole("status")).textContent).toContain("4 produtos lidos, rodada 6 de no máximo 200");
    expect((screen.getByRole("button", { name: /Ler todos os produtos/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("trata lista vazia e erro de carregamento", async () => {
    state.tables.stock_checks = [];
    state.tables.stock_settings = [settings({ read_enabled: false })];
    const view = renderTab();
    expect(await screen.findByText(/A leitura do estoque está desligada/)).toBeTruthy();
    view.unmount();

    state.failTable = "stock_settings";
    renderTab();
    expect(await screen.findByText("Não foi possível carregar o estoque.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });
});

describe("regras da lista de estoque", () => {
  it("divide a página entre diferenças e o restante", () => {
    expect(splitRange(0, 20, 3)).toEqual({ first: { from: 0, to: 2 }, rest: { from: 0, to: 16 } });
    expect(splitRange(20, 20, 3)).toEqual({ first: null, rest: { from: 17, to: 36 } });
    expect(splitRange(20, 20, 50)).toEqual({ first: { from: 20, to: 39 }, rest: null });
    expect(splitRange(0, 20, 0)).toEqual({ first: null, rest: { from: 0, to: 19 } });
  });

  it("valor da correção segue o campo de saldo e nunca é negativo, fracionado ou sem campo", () => {
    const row = { status: "diff", olist_saldo: 10, olist_reservado: 4, shopify_available: 13 };
    expect(correctionTarget(row, "saldo")).toBe(10);
    expect(correctionTarget(row, "disponivel")).toBe(6);
    expect(correctionTarget(row, null)).toBeNull();
    expect(correctionTarget({ ...row, olist_saldo: -1 }, "saldo")).toBeNull();
    expect(correctionTarget({ ...row, olist_saldo: 2.5 }, "saldo")).toBeNull();
    expect(correctionTarget({ ...row, olist_saldo: null }, "saldo")).toBeNull();
    expect(correctionTarget({ ...row, status: "olist_negativo" }, "saldo")).toBeNull();
  });

  it("só a correção concluída mais recente do produto pode voltar; só aberta pode ser recusada", () => {
    const older = { id: "a", shopify_variant_id: "v", status: "done", origin: "admin", created_at: "2026-12-30T10:00:00Z" };
    const newer = { ...older, id: "b", created_at: "2026-12-30T11:00:00Z" };
    expect(canUndo(older, [older])).toBe(true);
    expect(canUndo(older, [newer, older])).toBe(false);
    expect(canUndo(newer, [newer, older])).toBe(true);
    expect(canUndo({ ...older, origin: "desfazer" }, [])).toBe(false);
    expect(canUndo({ ...older, status: "error" }, [])).toBe(false);
    expect(canRefuse({ status: "review" })).toBe(true);
    expect(canRefuse({ status: "done" })).toBe(false);
  });

  it("limpa a busca de caracteres de filtro", () => {
    expect(cleanSearch("  ração,(10%)  ")).toBe("ração 10");
  });
});
