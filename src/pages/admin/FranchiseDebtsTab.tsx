import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, Lock, RefreshCw } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FranchiseReceivablesDialog } from "@/components/admin/FranchiseReceivablesDialog";
import { money } from "@/components/franchise/FranchiseStatementView";
import { supabase } from "@/integrations/supabase/client";

interface FranchiseDebt {
  userId: string;
  name: string;
  email: string | null;
  company?: string | null;
  openCount: number;
  openAmount: number;
  overdueCount: number;
  overdueAmount: number;
  blocked: boolean;
  manuallyBlocked: boolean;
  skipPaymentBlock: boolean;
  blockOnAnyOpenInvoice?: boolean;
  /** false = não deu para somar as avulsas da Olist. */
  olistChecked?: boolean;
}

// Última conferência completa: ao voltar para a aba os valores já aparecem.
let lastChecked: FranchiseDebt[] = [];

export default function FranchiseDebtsTab() {
  const [franchises, setFranchises] = useState<FranchiseDebt[]>(lastChecked);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const runRef = useRef(0);

  const load = useCallback(async () => {
    const run = ++runRef.current;
    setLoading(true);
    setError("");
    const { data, error: requestError } = await supabase.functions.invoke("admin-franchise-debts");
    if (run !== runRef.current) return;
    if (requestError || data?.error) {
      setLoading(false);
      setError(data?.error || "Não foi possível carregar as franquias devedoras.");
      return;
    }
    const list: FranchiseDebt[] = Array.isArray(data?.franchises) ? data.franchises : [];
    // Os valores só aparecem com todas conferidas: total parcial parece dívida menor.
    // Uma franquia por vez, para respeitar o limite de chamadas da Olist.
    const checkedList: FranchiseDebt[] = [];
    for (const franchise of list) {
      const { userId } = franchise;
      setProgress({ done: checkedList.length, total: list.length });
      const { data: statement, error: statementError } = await supabase.functions.invoke(
        "admin-franchise-receivables",
        { body: { userId, summaryOnly: true } },
      );
      if (run !== runRef.current) return;
      const checked = !statementError && statement?.olistChecked === true;
      checkedList.push({
        ...franchise,
        ...(checked ? {
          openCount: statement.summary.openCount,
          openAmount: statement.summary.openAmount,
          overdueCount: statement.summary.overdueCount,
          overdueAmount: statement.summary.overdueAmount,
          // Mesma regra do servidor (_shared/franchise-block.ts), já com as avulsas.
          blocked: franchise.manuallyBlocked || (!franchise.skipPaymentBlock &&
            (franchise.blockOnAnyOpenInvoice ? statement.summary.openCount : statement.summary.overdueCount) > 0),
        } : {}),
        olistChecked: checked,
      });
    }
    lastChecked = checkedList;
    setFranchises(checkedList);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    const run = runRef;
    return () => { run.current++; };
  }, [load]);

  const firstLoad = loading && franchises.length === 0;
  // Sem dívida e já conferida some da lista; a não conferida fica, para não parecer em dia.
  const visible = franchises
    .filter((franchise) => franchise.openCount > 0 || franchise.blocked || franchise.olistChecked === false)
    .sort((a, b) => b.overdueAmount - a.overdueAmount || b.openAmount - a.openAmount);
  const total = (key: "openAmount" | "overdueAmount") => franchises.reduce((sum, franchise) => sum + franchise[key], 0);
  const blockedCount = franchises.filter((franchise) => franchise.blocked).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-xl font-bold">Franquias devendo</h2>
          <p className="text-sm text-muted-foreground">Cobranças em aberto e vencidas por franquia (boletos do site e avulsas da Olist). Cobrança vencida bloqueia novas compras, exceto nas franquias marcadas como Liberada.</p>
          <p role="status" className="min-h-5 text-sm text-muted-foreground">
            {loading && progress.total > 0 && `Conferindo na Olist: ${progress.done} de ${progress.total}…`}
          </p>
        </div>
        <Button variant="outline" onClick={() => void load()} disabled={loading} className="shrink-0">
          {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}Atualizar
        </Button>
      </div>

      {!firstLoad && !(error && !franchises.length) && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Tile label="Franquias devendo" value={String(franchises.filter((franchise) => franchise.openCount > 0).length)} />
          <Tile label="Bloqueadas" value={String(blockedCount)} alert={blockedCount > 0} />
          <Tile label="Total em aberto" value={money(total("openAmount"))} />
          <Tile label="Total vencido" value={money(total("overdueAmount"))} alert={total("overdueAmount") > 0} />
        </div>
      )}

      {error && (
        <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" /><span>{error}</span>
        </div>
      )}

      {firstLoad ? (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((item) => <div key={item} className="h-[82px] animate-pulse rounded-xl bg-muted" />)}</div>
          {[0, 1, 2].map((item) => <div key={item} className="h-24 animate-pulse rounded-xl bg-muted" />)}
        </div>
      ) : visible.length === 0 ? error ? null : (
        <Card className="border-dashed"><CardContent className="py-12 text-center text-sm text-muted-foreground">Nenhuma franquia com cobrança em aberto. 🎉</CardContent></Card>
      ) : (
        <div className="grid gap-3">
          {visible.map((franchise) => (
            <Card key={franchise.userId}>
              <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="truncate">{franchise.company || franchise.name}</strong>
                    {franchise.blocked && <Badge variant="outline" className="border-red-200 bg-red-50 text-red-700"><Lock className="mr-1 h-3 w-3" />Bloqueada</Badge>}
                    {franchise.skipPaymentBlock && <Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-800">Liberada</Badge>}
                    {franchise.olistChecked === false && <Badge variant="outline" title="Falha na consulta ou sem cadastro na Olist com o mesmo CNPJ/CPF. O total pode estar incompleto.">Avulsas não conferidas</Badge>}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {[franchise.company && franchise.name, franchise.email].filter(Boolean).join(" · ")}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                    <span><span className="text-muted-foreground">Em aberto: </span><strong>{money(franchise.openAmount)}</strong> <span className="text-muted-foreground">({franchise.openCount})</span></span>
                    <span className={franchise.overdueAmount > 0 ? "text-red-700" : ""}><span className="text-muted-foreground">Vencido: </span><strong>{money(franchise.overdueAmount)}</strong> <span className="text-muted-foreground">({franchise.overdueCount})</span></span>
                  </div>
                </div>
                <div className="shrink-0">
                  <FranchiseReceivablesDialog userId={franchise.userId} label={franchise.name} />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

function Tile({ label, value, alert = false }: { label: string; value: string; alert?: boolean }) {
  return (
    <Card>
      <CardContent className="p-4">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</span>
        <strong className={`mt-1 block text-xl ${alert ? "text-red-700" : ""}`}>{value}</strong>
      </CardContent>
    </Card>
  );
}
