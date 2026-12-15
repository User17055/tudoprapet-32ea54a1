import { useCallback, useEffect, useState } from "react";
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
}

interface DebtsSummary {
  franchisesOwing: number;
  blockedCount: number;
  openAmount: number;
  overdueAmount: number;
}

export default function FranchiseDebtsTab() {
  const [franchises, setFranchises] = useState<FranchiseDebt[]>([]);
  const [summary, setSummary] = useState<DebtsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const { data, error: requestError } = await supabase.functions.invoke("admin-franchise-debts");
    if (requestError || data?.error) {
      setError(data?.error || "Não foi possível carregar as franquias devedoras.");
    } else {
      setFranchises(Array.isArray(data?.franchises) ? data.franchises : []);
      setSummary(data?.summary ?? null);
    }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-xl font-bold">Franquias devendo</h2>
          <p className="text-sm text-muted-foreground">Cobranças em aberto e vencidas por franquia (boletos do site). Abra o detalhe para ver as avulsas da Olist.</p>
        </div>
        <Button variant="outline" onClick={() => void load()} disabled={loading} className="shrink-0">
          {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}Atualizar
        </Button>
      </div>

      {summary && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Tile label="Franquias devendo" value={String(summary.franchisesOwing)} />
          <Tile label="Bloqueadas" value={String(summary.blockedCount)} className={summary.blockedCount > 0 ? "border-red-200 bg-red-50" : ""} />
          <Tile label="Total em aberto" value={money(summary.openAmount)} />
          <Tile label="Total vencido" value={money(summary.overdueAmount)} className={summary.overdueAmount > 0 ? "border-red-200 bg-red-50" : ""} />
        </div>
      )}

      {error && (
        <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" /><span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="space-y-3">{[0, 1, 2].map((item) => <div key={item} className="h-24 animate-pulse rounded-xl bg-muted" />)}</div>
      ) : franchises.length === 0 && !error ? (
        <Card className="border-dashed"><CardContent className="py-12 text-center text-sm text-muted-foreground">Nenhuma franquia com cobrança em aberto. 🎉</CardContent></Card>
      ) : (
        <div className="grid gap-3">
          {franchises.map((franchise) => (
            <Card key={franchise.userId}>
              <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="truncate">{franchise.name}</strong>
                    {franchise.blocked && <Badge variant="outline" className="border-red-200 bg-red-50 text-red-700"><Lock className="mr-1 h-3 w-3" />Bloqueada</Badge>}
                    {franchise.skipPaymentBlock && <Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-800">Liberada</Badge>}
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
