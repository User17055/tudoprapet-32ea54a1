import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ChevronLeft, ChevronRight, Loader2, RefreshCw, Search } from "@/components/icons";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import {
  type BalanceField, canRefuse, canUndo, cleanSearch, correctionTarget, DIFF_STATUSES, FILTER_LABELS,
  FILTER_STATUSES, isStockFilter, REGISTRATION_STATUSES, splitRange, STATUS_LABELS, type StockFilter,
} from "@/lib/stockList";

// Admin > Estoque. A Olist manda no saldo. Esta tela só lê as tabelas do
// estoque; toda decisão passa pela function stock-audit, que relê a Olist e a
// Shopify na hora. Nada aqui grava estoque na Olist.

type Settings = {
  read_enabled: boolean;
  cancel_twins_enabled: boolean;
  fix_enabled: boolean;
  balance_field: BalanceField | null;
  sweep_started_at: string | null;
  sweep_finished_at: string | null;
  sweep_rounds: number;
};

type Check = {
  shopify_variant_id: string;
  sku: string | null;
  title: string | null;
  olist_saldo: number | null;
  olist_reservado: number | null;
  shopify_available: number | null;
  difference: number | null;
  reason: string | null;
  status: string;
  cause: string | null;
  checked_at: string;
};

type Correction = {
  id: string;
  shopify_variant_id: string;
  sku: string | null;
  value_before: number;
  value_after: number;
  origin: string;
  status: string;
  reason: string | null;
  approved_by: string | null;
  created_at: string;
  done_at: string | null;
};

type SettingKey = "read_enabled" | "cancel_twins_enabled" | "fix_enabled";
type Pending =
  | { kind: "setting"; key: SettingKey }
  | { kind: "fix"; check: Check; target: number }
  | { kind: "undo"; row: Correction }
  | { kind: "refuse"; row: Correction };

const PAGE_SIZE = 20;
const MAX_SWEEP_ROUNDS = 200;
const CHECK_COLUMNS =
  "shopify_variant_id,sku,title,olist_saldo,olist_reservado,shopify_available,difference,reason,status,cause,checked_at";
const QUERY_KEY = "admin-stock";

const ORIGIN_LABELS: Record<string, string> = {
  admin: "Aprovada no painel",
  reserva_vencida: "Automática (reserva vencida)",
  desfazer: "Volta ao saldo anterior",
};
const CORRECTION_STATUS: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  approved: { label: "Aprovada", variant: "outline" },
  processing: { label: "Gravando", variant: "outline" },
  done: { label: "Feita", variant: "default" },
  review: { label: "Em revisão", variant: "secondary" },
  error: { label: "Não feita", variant: "destructive" },
};
const SETTING_TEXT: Record<SettingKey, { title: string; description: string; confirm?: string; action?: string }> = {
  read_enabled: {
    title: "Leitura do estoque",
    description: "Lê o saldo da Olist e da Shopify e mostra as diferenças aqui. Não altera nada.",
  },
  cancel_twins_enabled: {
    title: "Cancelar cópias de pedido de franquia",
    description: "Cancela na Olist a cópia que a integração importa de um pedido de franquia, para o estoque não baixar duas vezes.",
    confirm:
      "A partir de agora o sistema cancela sozinho, na Olist, a cópia importada de um pedido de franquia quando todas as conferências passam (pedido original ativo, cópia em aberto sem nota e sem cobrança, mesmos itens). Um cancelamento na Olist não tem volta. Antes de ligar, confira na Revisão Olist as cópias apontadas e o motivo gravado em cada uma.",
    action: "Ligar cancelamento",
  },
  fix_enabled: {
    title: "Corrigir sobra de reserva vencida",
    description: "Quando uma reserva vence e a Shopify fica com unidades a mais, iguala a Shopify ao saldo da Olist sozinho.",
    confirm:
      "A partir de agora o sistema altera sozinho o disponível na Shopify, sem passar por aprovação, quando a sobra é exatamente a de uma reserva vencida ou cancelada. A Olist não é alterada. Cada correção fica registrada abaixo e pode ser desfeita enquanto ninguém mexer no saldo.",
    action: "Ligar correção automática",
  },
};

const number = (value: number | null | undefined) =>
  value === null || value === undefined ? "—" : new Intl.NumberFormat("pt-BR").format(Number(value));
const dateTime = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
const productName = (title: string | null | undefined, sku: string | null) => title || (sku ? `SKU ${sku}` : "Produto sem nome");

function fail(error: { message: string } | null) {
  if (error) throw new Error(error.message);
}

async function loadSummary() {
  const count = async (statuses: string[], since?: string) => {
    let query = supabase.from("stock_checks").select("shopify_variant_id", { count: "exact", head: true });
    if (statuses.length) query = query.in("status", statuses);
    if (since) query = query.gte("checked_at", since);
    const { count: total, error } = await query;
    fail(error);
    return total ?? 0;
  };
  const settingsResult = await supabase.from("stock_settings")
    .select("read_enabled,cancel_twins_enabled,fix_enabled,balance_field,sweep_started_at,sweep_finished_at,sweep_rounds")
    .limit(1);
  fail(settingsResult.error);
  const settings = (settingsResult.data?.[0] as Settings | undefined) ?? null;
  const sweeping = Boolean(settings?.sweep_started_at && !settings.sweep_finished_at);
  const [ok, diff, registration, waiting, sweepRead, last] = await Promise.all([
    count(["ok"]),
    count(DIFF_STATUSES),
    count(REGISTRATION_STATUSES),
    count(["aguardando"]),
    sweeping ? count([], settings!.sweep_started_at!) : Promise.resolve(0),
    supabase.from("stock_checks").select("checked_at").order("checked_at", { ascending: false }).limit(1),
  ]);
  fail(last.error);
  return { settings, sweeping, ok, diff, registration, waiting, sweepRead, lastCheck: last.data?.[0]?.checked_at ?? null };
}

async function loadChecks(filter: StockFilter, search: string, page: number) {
  const base = (statuses: string[], negate: boolean, head: boolean) => {
    // leitura-limitada: só contagem (head) ou uma página de 20 linhas via .range() logo abaixo
    let query = supabase.from("stock_checks").select(CHECK_COLUMNS, { count: "exact", head });
    if (statuses.length) {
      query = negate ? query.not("status", "in", `(${statuses.join(",")})`) : query.in("status", statuses);
    }
    if (search) query = query.or(`title.ilike.%${search}%,sku.ilike.%${search}%`);
    return query;
  };
  const ordered = (statuses: string[], negate: boolean, range: { from: number; to: number }) =>
    base(statuses, negate, false)
      .order("checked_at", { ascending: false })
      .order("shopify_variant_id", { ascending: true })
      .range(range.from, range.to);

  // "Todas": as diferenças vêm primeiro, depois o restante.
  const firstStatuses = filter === "todas" ? DIFF_STATUSES : FILTER_STATUSES[filter];
  const [firstCountResult, restCountResult] = await Promise.all([
    base(firstStatuses, false, true),
    filter === "todas" ? base(DIFF_STATUSES, true, true) : Promise.resolve({ count: 0, error: null }),
  ]);
  fail(firstCountResult.error);
  fail(restCountResult.error);
  const firstCount = firstCountResult.count ?? 0;
  const total = firstCount + (restCountResult.count ?? 0);
  const split = splitRange(page * PAGE_SIZE, PAGE_SIZE, firstCount);
  const [first, rest] = await Promise.all([
    split.first ? ordered(firstStatuses, false, split.first) : Promise.resolve({ data: [], error: null }),
    split.rest && filter === "todas" ? ordered(DIFF_STATUSES, true, split.rest) : Promise.resolve({ data: [], error: null }),
  ]);
  fail(first.error);
  fail(rest.error);
  return { rows: [...(first.data ?? []), ...(rest.data ?? [])] as unknown as Check[], total };
}

async function loadCorrections() {
  const { data, error } = await supabase.from("stock_corrections")
    .select("id,shopify_variant_id,sku,value_before,value_after,origin,status,reason,approved_by,created_at,done_at")
    .order("created_at", { ascending: false }).limit(50);
  fail(error);
  const rows = (data ?? []) as Correction[];
  const variantIds = [...new Set(rows.map((row) => row.shopify_variant_id))];
  const userIds = [...new Set(rows.map((row) => row.approved_by).filter(Boolean))] as string[];
  const [titles, people] = await Promise.all([
    variantIds.length
      ? supabase.from("stock_checks").select("shopify_variant_id,title").in("shopify_variant_id", variantIds).limit(50)
      : Promise.resolve({ data: [], error: null }),
    userIds.length
      ? supabase.from("profiles").select("user_id,name,email").in("user_id", userIds).limit(50)
      : Promise.resolve({ data: [], error: null }),
  ]);
  // Nome do produto e de quem aprovou são só para leitura: sem eles a lista continua valendo.
  return {
    rows,
    titles: new Map((titles.data ?? []).map((row) => [row.shopify_variant_id, row.title as string | null])),
    people: new Map((people.data ?? []).map((row) => [row.user_id, (row.name || row.email || "Administrador") as string])),
  };
}

export default function StockTab() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [pending, setPending] = useState<Pending | null>(null);

  const filterParam = searchParams.get("situacao");
  const filter: StockFilter = isStockFilter(filterParam) ? filterParam : "todas";
  const searchText = searchParams.get("busca") ?? "";
  const search = cleanSearch(searchText);
  const page = Math.max(0, (Number.parseInt(searchParams.get("pagina") ?? "1", 10) || 1) - 1);

  const setParam = (changes: Record<string, string | null>) =>
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    }, { replace: true });

  const summary = useQuery({
    queryKey: [QUERY_KEY, "summary"],
    queryFn: loadSummary,
    // Durante a varredura os números andam sozinhos.
    refetchInterval: (query) => (query.state.data?.sweeping ? 15_000 : false),
  });
  const checks = useQuery({
    queryKey: [QUERY_KEY, "checks", filter, search, page],
    queryFn: () => loadChecks(filter, search, page),
    placeholderData: keepPreviousData,
  });
  const corrections = useQuery({ queryKey: [QUERY_KEY, "corrections"], queryFn: loadCorrections });

  const action = useMutation({
    mutationFn: async (input: { key: string; body: Record<string, unknown>; done: string }) => {
      const { data, error } = await supabase.functions.invoke("stock-audit", { body: input.body });
      if (error || !data?.ok) throw new Error(data?.error || "Não foi possível concluir. Tente de novo.");
      return { done: input.done, outcome: data.outcome as { status?: string; reason?: string } | undefined, body: input.body };
    },
    onSuccess: ({ done, outcome, body }) => {
      const correcting = body.action === "approve" || body.action === "undo";
      if (correcting && outcome?.status && outcome.status !== "done") {
        toast.warning(`A correção não foi feita: ${outcome.reason || "os valores mudaram"}. Ela ficou registrada abaixo.`);
      } else {
        toast.success(done);
      }
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Não foi possível concluir. Tente de novo."),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [QUERY_KEY] }),
  });
  const busyKey = action.isPending ? action.variables?.key : null;
  const run = (key: string, body: Record<string, unknown>, done: string) => action.mutate({ key, body, done });

  const settings = summary.data?.settings ?? null;
  const sweeping = summary.data?.sweeping ?? false;
  const totalPages = Math.max(1, Math.ceil((checks.data?.total ?? 0) / PAGE_SIZE));

  const toggle = (key: SettingKey, value: boolean) => {
    if (value && SETTING_TEXT[key].confirm) setPending({ kind: "setting", key });
    else run(`setting-${key}`, { action: "settings", [key]: value }, value ? "Ligado." : "Desligado.");
  };

  const confirmPending = () => {
    if (!pending) return;
    if (pending.kind === "setting") {
      run(`setting-${pending.key}`, { action: "settings", [pending.key]: true }, "Ligado.");
    } else if (pending.kind === "fix") {
      run(`fix-${pending.check.shopify_variant_id}`, { action: "approve", variantId: pending.check.shopify_variant_id }, "Shopify corrigida.");
    } else if (pending.kind === "undo") {
      run(`undo-${pending.row.id}`, { action: "undo", id: pending.row.id }, "A Shopify voltou ao saldo anterior.");
    } else {
      run(`refuse-${pending.row.id}`, { action: "refuse", id: pending.row.id }, "Correção recusada. Nada foi alterado.");
    }
    setPending(null);
  };

  if (summary.isLoading) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Carregando estoque">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (summary.isError) {
    return (
      <Card>
        <CardContent className="flex flex-col items-start gap-3 p-6 text-sm">
          <p className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4 text-destructive" />Não foi possível carregar o estoque.</p>
          <p className="text-muted-foreground">Verifique sua conexão e tente de novo.</p>
          <Button size="sm" variant="outline" onClick={() => summary.refetch()}>Tentar de novo</Button>
        </CardContent>
      </Card>
    );
  }

  const data = summary.data!;
  const stats: Array<{ label: string; value: string; filter?: StockFilter }> = [
    { label: "Iguais", value: number(data.ok), filter: "ok" },
    { label: "Com diferença", value: number(data.diff), filter: "diff" },
    { label: "Sem par", value: number(data.registration), filter: "cadastro" },
    { label: "Aguardando", value: number(data.waiting), filter: "aguardando" },
    { label: "Última leitura", value: dateTime(data.lastCheck) },
  ];

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="gap-2 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Estoque: Olist e Shopify</CardTitle>
            <Button
              size="sm"
              variant="outline"
              disabled={!settings?.read_enabled || sweeping || action.isPending}
              onClick={() => run("sweep", { action: "sweep" }, "Leitura completa iniciada. Ela continua sozinha.")}
            >
              {busyKey === "sweep" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1 h-4 w-4" />}
              Ler todos os produtos
            </Button>
          </div>
          <CardDescription>
            A Olist manda no saldo. Aqui o sistema compara o saldo dela com o disponível na Shopify. Nada nesta tela altera o estoque na Olist.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 p-4 pt-0 text-sm">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {stats.map((stat) => stat.filter ? (
              <button
                key={stat.label}
                type="button"
                onClick={() => setParam({ situacao: stat.filter!, pagina: null })}
                className="rounded-md border p-3 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <p className="text-xs text-muted-foreground">{stat.label}</p>
                <p className="text-lg font-bold tabular-nums">{stat.value}</p>
              </button>
            ) : (
              <div key={stat.label} className="rounded-md border p-3">
                <p className="text-xs text-muted-foreground">{stat.label}</p>
                <p className="text-lg font-bold tabular-nums">{stat.value}</p>
              </div>
            ))}
          </div>

          {sweeping && (
            <p className="flex items-center gap-2 rounded-md border bg-muted/50 p-3" role="status">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              <span>
                Leitura completa em andamento: {number(data.sweepRead)} produtos lidos, rodada {settings?.sweep_rounds ?? 0} de
                no máximo {MAX_SWEEP_ROUNDS}. Começou em {dateTime(settings?.sweep_started_at)}.
              </span>
            </p>
          )}
          {!sweeping && settings?.sweep_finished_at && (
            <p className="text-xs text-muted-foreground">Última leitura completa terminou em {dateTime(settings.sweep_finished_at)}.</p>
          )}

          <ul className="divide-y rounded-md border">
            {(Object.keys(SETTING_TEXT) as SettingKey[]).map((key) => {
              const needsField = key === "fix_enabled" && !settings?.balance_field && !settings?.fix_enabled;
              return (
                <li key={key} className="flex items-start justify-between gap-3 p-3">
                  <div className="min-w-0">
                    <p className="font-medium" id={`stock-${key}`}>{SETTING_TEXT[key].title}</p>
                    <p className="text-xs text-muted-foreground">{SETTING_TEXT[key].description}</p>
                    {needsField && <p className="text-xs text-muted-foreground">Escolha abaixo qual número da Olist vale como saldo para poder ligar.</p>}
                  </div>
                  <Switch
                    aria-labelledby={`stock-${key}`}
                    checked={Boolean(settings?.[key])}
                    disabled={!settings || action.isPending || needsField}
                    onCheckedChange={(value) => toggle(key, value)}
                  />
                </li>
              );
            })}
            <li className="flex flex-wrap items-center justify-between gap-3 p-3">
              <div className="min-w-0 flex-1 basis-56">
                <p className="font-medium" id="stock-balance-field">Número da Olist que vale como saldo</p>
                <p className="text-xs text-muted-foreground">
                  É o valor usado ao corrigir a Shopify.
                  {settings?.fix_enabled ? " Desligue a correção automática para trocar." : ""}
                </p>
              </div>
              <Select
                value={settings?.balance_field ?? "nenhum"}
                disabled={!settings || action.isPending || settings.fix_enabled}
                onValueChange={(value) =>
                  run("setting-balance", { action: "settings", balance_field: value === "nenhum" ? null : value }, "Campo de saldo salvo.")}
              >
                <SelectTrigger className="w-full sm:w-64" aria-labelledby="stock-balance-field"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="nenhum">Não definido</SelectItem>
                  <SelectItem value="saldo">Saldo físico</SelectItem>
                  <SelectItem value="disponivel">Disponível (saldo menos reservado)</SelectItem>
                </SelectContent>
              </Select>
            </li>
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="gap-3 p-4">
          <CardTitle className="text-base">Produtos conferidos</CardTitle>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="Buscar produto ou SKU"
                placeholder="Buscar por nome ou SKU"
                className="pl-8"
                value={searchText}
                onChange={(event) => setParam({ busca: event.target.value, pagina: null })}
              />
            </div>
            <Select value={filter} onValueChange={(value) => setParam({ situacao: value === "todas" ? null : value, pagina: null })}>
              <SelectTrigger className="w-full sm:w-48" aria-label="Filtrar por situação"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(FILTER_LABELS) as StockFilter[]).map((key) => (
                  <SelectItem key={key} value={key}>{FILTER_LABELS[key]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 p-4 pt-0 text-sm">
          {checks.isLoading ? (
            <div className="space-y-2" aria-busy="true"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
          ) : checks.isError ? (
            <div className="flex flex-col items-start gap-2">
              <p>Não foi possível carregar a lista.</p>
              <Button size="sm" variant="outline" onClick={() => checks.refetch()}>Tentar de novo</Button>
            </div>
          ) : checks.data!.rows.length === 0 ? (
            <p className="py-6 text-center text-muted-foreground">
              {search || filter !== "todas"
                ? "Nenhum produto encontrado com esse filtro."
                : settings?.read_enabled
                ? "Nenhum produto foi lido ainda. Use “Ler todos os produtos” para começar."
                : "A leitura do estoque está desligada. Ligue a leitura acima para ver os produtos."}
            </p>
          ) : (
            <ul className={`divide-y rounded-md border ${checks.isPlaceholderData ? "opacity-60" : ""}`}>
              {checks.data!.rows.map((row) => {
                const isDiff = DIFF_STATUSES.includes(row.status);
                const target = correctionTarget(row, settings?.balance_field ?? null);
                return (
                  <li key={row.shopify_variant_id} className="flex flex-col gap-3 p-3 lg:flex-row lg:items-center lg:justify-between">
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="break-words font-medium">{productName(row.title, row.sku)}</p>
                      <p className="text-xs text-muted-foreground">
                        {row.sku ? `SKU ${row.sku}` : "Sem SKU"} · Lido em {dateTime(row.checked_at)}
                      </p>
                      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
                        <div><dt className="inline text-muted-foreground">Olist: </dt><dd className="inline font-medium">{number(row.olist_saldo)}</dd></div>
                        <div><dt className="inline text-muted-foreground">Reservado na Olist: </dt><dd className="inline font-medium">{number(row.olist_reservado)}</dd></div>
                        <div><dt className="inline text-muted-foreground">Shopify: </dt><dd className="inline font-medium">{number(row.shopify_available)}</dd></div>
                        <div><dt className="inline text-muted-foreground">Diferença: </dt><dd className="inline font-medium">{row.difference === null ? "—" : `${row.difference > 0 ? "+" : ""}${number(row.difference)}`}</dd></div>
                      </dl>
                      <div className="text-xs">
                        <Badge variant={isDiff ? "destructive" : row.status === "ok" ? "secondary" : "outline"} className="mr-1">
                          {STATUS_LABELS[row.status] ?? row.status}
                        </Badge>
                        {row.reason ?? "Sem motivo registrado"}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={action.isPending || !settings?.read_enabled}
                        onClick={() => run(`check-${row.shopify_variant_id}`, { action: "check_now", variantId: row.shopify_variant_id }, "Leitura atualizada.")}
                      >
                        {busyKey === `check-${row.shopify_variant_id}` ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
                        Conferir de novo
                      </Button>
                      {row.status === "diff" && (
                        <Button
                          size="sm"
                          disabled={action.isPending || target === null || !settings?.read_enabled}
                          title={target === null ? "Defina o número da Olist que vale como saldo, ou o saldo não pode ser gravado" : undefined}
                          onClick={() => target !== null && setPending({ kind: "fix", check: row, target })}
                        >
                          {busyKey === `fix-${row.shopify_variant_id}` ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
                          Corrigir na Shopify
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {(checks.data?.total ?? 0) > 0 && (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{number(checks.data!.total)} produtos · página {Math.min(page + 1, totalPages)} de {totalPages}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={page <= 0} onClick={() => setParam({ pagina: page <= 1 ? null : String(page) })}>
                  <ChevronLeft className="h-4 w-4" /><span className="sr-only sm:not-sr-only">Anterior</span>
                </Button>
                <Button size="sm" variant="outline" disabled={page + 1 >= totalPages} onClick={() => setParam({ pagina: String(page + 2) })}>
                  <span className="sr-only sm:not-sr-only">Próxima</span><ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="gap-1 p-4">
          <CardTitle className="text-base">Correções feitas</CardTitle>
          <CardDescription>As 50 mais recentes. Toda correção altera só o disponível na Shopify.</CardDescription>
        </CardHeader>
        <CardContent className="p-4 pt-0 text-sm">
          {corrections.isLoading ? (
            <Skeleton className="h-16 w-full" />
          ) : corrections.isError ? (
            <div className="flex flex-col items-start gap-2">
              <p>Não foi possível carregar as correções.</p>
              <Button size="sm" variant="outline" onClick={() => corrections.refetch()}>Tentar de novo</Button>
            </div>
          ) : corrections.data!.rows.length === 0 ? (
            <p className="py-4 text-center text-muted-foreground">Nenhuma correção foi feita até agora.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {corrections.data!.rows.map((row) => {
                const status = CORRECTION_STATUS[row.status] ?? { label: row.status, variant: "outline" as const };
                return (
                  <li key={row.id} className="flex flex-col gap-3 p-3 lg:flex-row lg:items-center lg:justify-between">
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="break-words font-medium">{productName(corrections.data!.titles.get(row.shopify_variant_id), row.sku)}</p>
                      <p className="text-xs tabular-nums">
                        Shopify: <span className="font-medium">{number(row.value_before)} → {number(row.value_after)}</span>
                        {row.sku ? ` · SKU ${row.sku}` : ""}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {ORIGIN_LABELS[row.origin] ?? row.origin}
                        {row.approved_by ? ` · por ${corrections.data!.people.get(row.approved_by) ?? "Administrador"}` : ""}
                        {` · ${dateTime(row.done_at ?? row.created_at)}`}
                      </p>
                      <div className="text-xs">
                        <Badge variant={status.variant} className="mr-1">{status.label}</Badge>
                        {row.reason ?? ""}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {canUndo(row, corrections.data!.rows) && (
                        <Button size="sm" variant="outline" disabled={action.isPending} onClick={() => setPending({ kind: "undo", row })}>
                          {busyKey === `undo-${row.id}` ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
                          Voltar ao saldo anterior
                        </Button>
                      )}
                      {canRefuse(row) && (
                        <Button size="sm" variant="outline" disabled={action.isPending} onClick={() => setPending({ kind: "refuse", row })}>
                          Recusar
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          {pending?.kind === "setting" && (
            <AlertDialogHeader>
              <AlertDialogTitle>Ligar “{SETTING_TEXT[pending.key].title}”?</AlertDialogTitle>
              <AlertDialogDescription>{SETTING_TEXT[pending.key].confirm}</AlertDialogDescription>
            </AlertDialogHeader>
          )}
          {pending?.kind === "fix" && (
            <AlertDialogHeader>
              <AlertDialogTitle>Corrigir o estoque na Shopify?</AlertDialogTitle>
              <AlertDialogDescription>
                {productName(pending.check.title, pending.check.sku)}: o disponível na Shopify passa de {number(pending.check.shopify_available)} para {number(pending.target)}, o saldo da Olist.
                A Olist não é alterada. Os dois lados são lidos de novo na hora; se algum valor tiver mudado, nada é gravado e a correção fica em revisão.
              </AlertDialogDescription>
            </AlertDialogHeader>
          )}
          {pending?.kind === "undo" && (
            <AlertDialogHeader>
              <AlertDialogTitle>Voltar ao saldo anterior?</AlertDialogTitle>
              <AlertDialogDescription>
                O disponível na Shopify volta de {number(pending.row.value_after)} para {number(pending.row.value_before)}.
                Só é feito se ninguém mexeu no saldo depois da correção.
              </AlertDialogDescription>
            </AlertDialogHeader>
          )}
          {pending?.kind === "refuse" && (
            <AlertDialogHeader>
              <AlertDialogTitle>Recusar esta correção?</AlertDialogTitle>
              <AlertDialogDescription>
                Nada é alterado na Shopify. Depois de recusar, o produto pode ser conferido e corrigido de novo.
              </AlertDialogDescription>
            </AlertDialogHeader>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={confirmPending}>
              {pending?.kind === "setting" ? SETTING_TEXT[pending.key].action
                : pending?.kind === "fix" ? "Corrigir na Shopify"
                : pending?.kind === "undo" ? "Voltar ao saldo anterior"
                : "Recusar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
