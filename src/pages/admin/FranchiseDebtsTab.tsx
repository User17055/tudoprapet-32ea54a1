import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, Lock, RefreshCw } from "lucide-react";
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
  openCount: number;
  openAmount: number;
  overdueCount: number;
  overdueAmount: number;
  blocked: boolean;
  manuallyBlocked: boolean;
  skipPaymentBlock: boolean;
  /** Avulsas da Olist já somadas? undefined = ainda conferindo. */
  olistChecked?: boolean;
}

export default function FranchiseDebtsTab() {
  const [franchises, setFranchises] = useState<FranchiseDebt[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const runRef = useRef(0);

  const load = useCallback(async () => {
    const run = ++runRef.current;
    setLoading(true);
    setError("");
    const { data, error: requestError } = await supabase.functions.invoke("admin-franchise-debts");
    if (run !== runRef.current) return;
    setLoading(false);
    if (requestError || data?.error) {
      setError(data?.error || "Não foi possível carregar as franquias devedoras.");
      return;
    }
    const list: FranchiseDebt[] = Array.isArray(data?.franchises) ? data.franchises : [];
    setFranchises(list);
    // Uma franquia por vez, para respeitar o limite de chamadas da Olist.
    for (const { userId } of list) {
      const { data: statement, error: statementError } = await supabase.functions.invoke(
        "admin-franchise-receivables",
        { body: { userId, summaryOnly: true } },
      );
      if (run !== runRef.current) return;
      const checked = !statementError && statement?.olistChecked === true;
      setFranchises((current) => current.map((franchise) => franchise.userId !== userId ? franchise : {
        ...franchise,
        ...(checked ? {
          openCount: statement.summary.openCount,
          openAmount: statement.summary.openAmount,
          overdueCount: statement.summary.overdueCount,
          overdueAmount: statement.summary.overdueAmount,
        } : {}),
        olistChecked: checked,
      }));
    }
  }, []);

  useEffect(() => {
    void load();
    return () => { runRef.current++; };
  }, [load]);

  const pendingCheck = franchises.filter((franchise) => franchise.olistChecked === undefined).length;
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
          <p className="text-sm text-muted-foreground">Cobranças em aberto e vencidas por franquia (boletos do site e avulsas da Olist). O bloqueio de compra considera só os boletos do site.</p>
          {pendingCheck > 0 && !loading && <p role="status" className="text-sm text-muted-foreground">Conferindo na Olist: faltam {pendingCheck} de {franchises.length}…</p>}
        </div>
        <Button variant="outline" onClick={() => void load()} disabled={loading} className="shrink-0">
          {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}Atualizar
        </Button>
      </div>

      {!loading && !error && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Tile label="Franquias devendo" value={String(franchises.filter((franchise) => franchise.openCount > 0).length)} />
          <Tile label="Bloqueadas" value={String(blockedCount)} className={blockedCount > 0 ? "border-red-200 bg-red-50" : ""} />
          <Tile label="Total em aberto" value={money(total("openAmount"))} />
          <Tile label="Total vencido" value={money(total("overdueAmount"))} className={total("overdueAmount") > 0 ? "border-red-200 bg-red-50" : ""} />
        </div>
      )}

      {error && (
        <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" /><span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="space-y-3">{[0, 1, 2].map((item) => <div key={item} className="h-24 animate-pulse rounded-xl bg-muted" />)}</div>
      ) : visible.length === 0 && !error && pendingCheck === 0 ? (
        <Card className="border-dashed"><CardContent className="py-12 text-center text-sm text-muted-foreground">Nenhuma franquia com cobrança em aberto. 🎉</CardContent></Card>
      ) : (
        <div className="grid gap-3">
          {visible.map((franchise) => (
            <Card key={franchise.userId}>
              <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="truncate">{franchise.name}</strong>
                    {franchise.blocked && <Badge variant="outline" className="border-red-200 bg-red-50 text-red-700"><Lock className="mr-1 h-3 w-3" />Bloqueada</Badge>}
                    {franchise.skipPaymentBlock && <Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-800">Liberada</Badge>}
                    {franchise.olistChecked === false && <Badge variant="outline" title="Falha na consulta ou sem cadastro na Olist com o mesmo CNPJ/CPF. O total pode estar incompleto.">Avulsas não conferidas</Badge>}
                  </div>
                  {franchise.email && <p className="truncate text-xs text-muted-foreground">{franchise.email}</p>}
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

function Tile({ label, value, className = "" }: { label: string; value: string; className?: string }) {
  return (
    <Card className={className}>
      <CardContent className="p-4">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</span>
        <strong className="mt-1 block text-xl">{value}</strong>
      </CardContent>
    </Card>
  );
}
