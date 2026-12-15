import { useState } from "react";
import { AlertCircle, Loader2, ReceiptText } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  FranchisePayment,
  FranchiseStatementSummary,
  FranchiseStatementView,
} from "@/components/franchise/FranchiseStatementView";
import { supabase } from "@/integrations/supabase/client";

// Painel admin: ver (somente leitura) as cobranças de uma franquia — boletos do
// site e avulsas da Olist, com a situação real. Não grava nada.
export function FranchiseReceivablesDialog({ userId, label }: { userId: string; label: string }) {
  const [open, setOpen] = useState(false);
  const [payments, setPayments] = useState<FranchisePayment[]>([]);
  const [summary, setSummary] = useState<FranchiseStatementSummary | undefined>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = async () => {
    setLoading(true);
    setError("");
    const { data, error: requestError } = await supabase.functions.invoke(
      "admin-franchise-receivables",
      { body: { userId } },
    );
    if (requestError || data?.error) {
      setError(data?.error || "Não foi possível carregar as cobranças.");
    } else {
      setPayments(Array.isArray(data?.payments) ? data.payments : []);
      setSummary(data?.summary);
    }
    setLoading(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void load();
      }}
    >
      <Button
        variant="outline"
        size="icon"
        onClick={() => setOpen(true)}
        className="h-7 w-7 shrink-0"
        title="Ver cobranças da franquia"
      >
        <ReceiptText className="h-3.5 w-3.5" />
      </Button>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Cobranças da franquia</DialogTitle>
          <DialogDescription>{label} — boletos do site e contas avulsas da Olist (somente leitura).</DialogDescription>
        </DialogHeader>
        {error && (
          <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" /><span>{error}</span>
          </div>
        )}
        {loading ? (
          <div className="flex items-center justify-center py-14"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
        ) : (
          <FranchiseStatementView
            payments={payments}
            summary={summary}
            readOnly
            emptyHint="Esta franquia ainda não tem cobranças registradas."
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
