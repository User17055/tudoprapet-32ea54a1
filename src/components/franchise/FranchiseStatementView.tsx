import { CalendarDays, ExternalLink, FileText, ReceiptText, Store, WalletCards } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { pendingPaymentLabel } from "@/lib/franchisePayments";

export interface FranchisePayment {
  id: string;
  checkoutSessionId: string;
  orderNumber: string | null;
  invoiceNumber: string | null;
  invoiceUrl: string | null;
  invoicePurpose: "resale" | "final_consumption" | null;
  paymentTermDays: number | null;
  paymentScheduleType: "days_after_order" | "fixed_day_next_month";
  paymentDueDay: number | null;
  amount: number;
  currency: string;
  status: string;
  dueDate: string | null;
  paymentUrl: string | null;
  providerPaymentId: string | null;
  receivablePending?: boolean;
  createdAt: string;
  source?: string;
  description?: string | null;
}

export interface FranchiseStatementSummary {
  openCount: number;
  openAmount: number;
  overdueCount: number;
  overdueAmount: number;
  paidAmount: number;
  total: number;
  upToDate: boolean;
}

const STATUS: Record<string, { label: string; className: string }> = {
  received: { label: "Pago", className: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  paid: { label: "Pago", className: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  pending: { label: "Em aberto", className: "border-amber-200 bg-amber-50 text-amber-800" },
  processing: { label: "Em processamento", className: "border-blue-200 bg-blue-50 text-blue-700" },
  confirmed: { label: "Em processamento", className: "border-blue-200 bg-blue-50 text-blue-700" },
  overdue: { label: "Vencido", className: "border-red-200 bg-red-50 text-red-700" },
  cancelled: { label: "Cancelado", className: "border-slate-200 bg-slate-100 text-slate-600" },
};

// Vencido e em aberto primeiro (o que exige ação), depois processando, pago e cancelado.
const ORDER: Record<string, number> = {
  overdue: 0, pending: 1, processing: 2, confirmed: 2, received: 3, paid: 3, cancelled: 4,
};

export const money = (value: number, currency = "BRL") =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(value || 0);

const formatDate = (value: string | null) => value
  ? new Intl.DateTimeFormat("pt-BR").format(new Date(`${value}T12:00:00-03:00`))
  : "Aguardando geração";

function SummaryCards({ summary }: { summary: FranchiseStatementSummary }) {
  const tiles = [
    { label: "Em aberto", value: money(summary.openAmount), hint: `${summary.openCount} cobrança(s)`, className: "" },
    { label: "Vencido", value: money(summary.overdueAmount), hint: `${summary.overdueCount} cobrança(s)`, className: summary.overdueAmount > 0 ? "border-red-200 bg-red-50" : "" },
    { label: "Pago", value: money(summary.paidAmount), hint: "no período", className: "border-emerald-200 bg-emerald-50" },
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {tiles.map((tile) => (
        <Card key={tile.label} className={tile.className}>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{tile.label}</span>
              {tile.label === "Vencido" && (
                <Badge variant="outline" className={summary.upToDate ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-red-200 bg-red-50 text-red-700"}>
                  {summary.upToDate ? "Em dia" : "Atrasado"}
                </Badge>
              )}
            </div>
            <strong className="mt-1 block text-xl">{tile.value}</strong>
            <span className="text-xs text-muted-foreground">{tile.hint}</span>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export function FranchiseStatementView({
  payments,
  summary,
  readOnly = false,
  emptyHint = "As cobranças dos seus próximos pedidos de franquia aparecerão aqui.",
}: {
  payments: FranchisePayment[];
  summary?: FranchiseStatementSummary;
  readOnly?: boolean;
  emptyHint?: string;
}) {
  if (!payments.length) {
    return (
      <Card className="border-dashed">
        <CardContent className="flex flex-col items-center py-14 text-center">
          <WalletCards className="h-12 w-12 text-muted-foreground" />
          <h2 className="mt-4 text-lg font-bold">Nenhuma cobrança encontrada</h2>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">{emptyHint}</p>
        </CardContent>
      </Card>
    );
  }

  const sorted = [...payments].sort((a, b) => {
    const order = (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9);
    if (order !== 0) return order;
    return (b.dueDate || b.createdAt).localeCompare(a.dueDate || a.createdAt);
  });

  return (
    <div className="space-y-5">
      {summary && <SummaryCards summary={summary} />}
      <div className="grid gap-4">
        {sorted.map((payment) => {
          const status = STATUS[payment.status] || { label: payment.status || "Em aberto", className: "" };
          const isAvulsa = payment.source === "olist-avulsa";
          const canPay = !readOnly && Boolean(payment.paymentUrl) && !["received", "paid", "cancelled"].includes(payment.status);
          return (
            <Card key={payment.id} className="overflow-hidden">
              <CardContent className="p-0">
                <div className="grid gap-5 p-5 md:grid-cols-[1fr_auto] md:items-center md:p-6">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {isAvulsa ? <Store className="h-5 w-5 text-primary" /> : <ReceiptText className="h-5 w-5 text-primary" />}
                      <h2 className="font-display text-lg font-bold">
                        {isAvulsa
                          ? `Cobrança avulsa${payment.invoiceNumber ? ` ${payment.invoiceNumber}` : ""}`
                          : `Pedido Olist ${payment.orderNumber ? `#${payment.orderNumber}` : "em processamento"}`}
                      </h2>
                      <Badge variant="outline" className={status.className}>{status.label}</Badge>
                    </div>
                    {isAvulsa && payment.description && (
                      <p className="mt-1 text-sm text-muted-foreground">{payment.description}</p>
                    )}
                    <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                      <div><span className="block text-xs text-muted-foreground">Valor</span><strong className="text-base">{money(payment.amount, payment.currency)}</strong></div>
                      <div><span className="block text-xs text-muted-foreground">Vencimento</span><strong className="flex items-center gap-1.5"><CalendarDays className="h-4 w-4" />{formatDate(payment.dueDate)}</strong></div>
                      {!isAvulsa && (
                        <div>
                          <span className="block text-xs text-muted-foreground">Finalidade da NF-e</span>
                          <strong>{payment.invoicePurpose === "final_consumption" ? "Consumo final" : payment.invoicePurpose === "resale" ? "Revenda" : "Não informada"}</strong>
                          {payment.paymentScheduleType === "fixed_day_next_month" && payment.paymentDueDay ? <span className="block text-xs text-muted-foreground">Vence todo dia {payment.paymentDueDay} do mês seguinte</span> : payment.paymentTermDays ? <span className="block text-xs text-muted-foreground">Prazo de {payment.paymentTermDays} dias</span> : null}
                        </div>
                      )}
                      <div>
                        <span className="block text-xs text-muted-foreground">{isAvulsa ? "Documento" : "Nota fiscal"}</span>
                        <strong className="flex items-center gap-1.5"><FileText className="h-4 w-4" />{payment.invoiceNumber ? (isAvulsa ? payment.invoiceNumber : `NF-e ${payment.invoiceNumber}`) : "Em emissão"}</strong>
                        {payment.invoiceUrl && (
                          <a className="mt-1 inline-flex items-center gap-1 font-semibold text-primary hover:underline" href={payment.invoiceUrl} target="_blank" rel="noreferrer">
                            <ExternalLink className="h-3.5 w-3.5" />Ver NF-e
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="md:min-w-56">
                    {canPay ? (
                      <Button className="w-full" asChild>
                        <a href={payment.paymentUrl!} target="_blank" rel="noreferrer"><ExternalLink className="mr-2 h-4 w-4" />Pagar boleto ou Pix</a>
                      </Button>
                    ) : payment.paymentUrl ? (
                      <Button variant="outline" className="w-full" asChild>
                        <a href={payment.paymentUrl} target="_blank" rel="noreferrer"><ExternalLink className="mr-2 h-4 w-4" />Ver cobrança</a>
                      </Button>
                    ) : isAvulsa ? (
                      <p className="text-center text-xs text-muted-foreground md:text-right">Lançada na Olist</p>
                    ) : readOnly ? null : (
                      <Button variant="outline" className="w-full" disabled>{pendingPaymentLabel(payment)}</Button>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
