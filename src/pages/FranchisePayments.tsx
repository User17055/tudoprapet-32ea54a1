import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertCircle, ArrowLeft, Loader2, RefreshCw } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import {
  FranchisePayment,
  FranchiseStatementSummary,
  FranchiseStatementView,
} from "@/components/franchise/FranchiseStatementView";
import { useAuth } from "@/contexts/AuthContext";
import { useIsFranchisee } from "@/hooks/useIsFranchisee";
import { supabase } from "@/integrations/supabase/client";

export default function FranchisePayments() {
  const { user, loading: authLoading } = useAuth();
  const { isFranchisee, loading: franchiseLoading } = useIsFranchisee();
  const navigate = useNavigate();
  const [payments, setPayments] = useState<FranchisePayment[]>([]);
  const [summary, setSummary] = useState<FranchiseStatementSummary | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [incomplete, setIncomplete] = useState(false);

  const loadPayments = useCallback(async () => {
    if (!user || !isFranchisee) return;
    setLoading(true);
    setError("");
    const { data, error: requestError } = await supabase.functions.invoke("franchise-payments");
    if (requestError || data?.error) {
      setError(data?.error || "Não foi possível carregar seus pagamentos.");
    } else {
      setPayments(Array.isArray(data?.payments) ? data.payments : []);
      setSummary(data?.summary);
      setIncomplete(data?.olistChecked === false);
    }
    setLoading(false);
  }, [isFranchisee, user]);

  useEffect(() => {
    if (authLoading || franchiseLoading) return;
    if (!user) return void navigate("/login", { replace: true });
    if (!isFranchisee) return void navigate("/perfil", { replace: true });
    void loadPayments();
  }, [authLoading, franchiseLoading, isFranchisee, loadPayments, navigate, user]);

  if (authLoading || franchiseLoading) {
    return <div className="flex min-h-screen items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;
  }

  return (
    <div className="flex min-h-screen flex-col bg-muted/30">
      <Header />
      <main className="container mx-auto flex-1 py-6 sm:py-10">
        <div className="mx-auto max-w-5xl">
          <Button variant="ghost" className="mb-4 -ml-3" asChild>
            <Link to="/perfil"><ArrowLeft className="mr-2 h-4 w-4" />Minha conta</Link>
          </Button>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-sm font-bold uppercase tracking-wider text-primary">Franquia</p>
              <h1 className="mt-1 font-display text-3xl font-black text-foreground">Pagamentos</h1>
              <p className="mt-2 text-muted-foreground">Consulte e pague suas cobranças por boleto ou Pix diretamente pelo aplicativo.</p>
            </div>
            <Button variant="outline" onClick={() => void loadPayments()} disabled={loading}>
              {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}Atualizar
            </Button>
          </div>

          {error && (
            <div className="mt-6 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" /><span>{error}</span>
            </div>
          )}

          {incomplete && !loading && (
            <div role="status" className="mt-6 flex items-start gap-3 rounded-xl border bg-card p-4 text-sm text-muted-foreground">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
              <span>Não conseguimos conferir todas as cobranças agora, e o total pode estar incompleto. Toque em Atualizar em instantes.</span>
            </div>
          )}

          {loading && !summary ? (
            <div className="mt-8 space-y-3">{[0, 1, 2].map((item) => <div key={item} className="h-36 animate-pulse rounded-xl bg-muted" />)}</div>
          ) : (
            <div className="mt-8">
              <FranchiseStatementView payments={payments} summary={summary} />
            </div>
          )}
        </div>
      </main>
      <Footer />
    </div>
  );
}
