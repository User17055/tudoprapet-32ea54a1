import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type FranchisePaymentEntry, summarizeFranchiseStatement } from "./franchise-statement.ts";

function entry(status: string, amount: number): FranchisePaymentEntry {
  return {
    id: crypto.randomUUID(),
    checkoutSessionId: "",
    orderNumber: null,
    invoiceNumber: null,
    invoiceUrl: null,
    invoicePurpose: null,
    paymentTermDays: null,
    paymentScheduleType: "days_after_order",
    paymentDueDay: null,
    amount,
    currency: "BRL",
    status,
    dueDate: null,
    paymentUrl: null,
    providerPaymentId: null,
    receivablePending: false,
    createdAt: new Date().toISOString(),
    source: "site",
    description: null,
  };
}

Deno.test("resume separa pago, em aberto, vencido e ignora cancelado", () => {
  const summary = summarizeFranchiseStatement([
    entry("received", 100),
    entry("pending", 50),
    entry("overdue", 30),
    entry("cancelled", 999),
  ]);
  assertEquals(summary.paidAmount, 100);
  assertEquals(summary.openCount, 2); // pending + overdue
  assertEquals(summary.openAmount, 80);
  assertEquals(summary.overdueCount, 1);
  assertEquals(summary.overdueAmount, 30);
  assertEquals(summary.total, 180); // aberto + pago, sem o cancelado
  assertEquals(summary.upToDate, false);
});

Deno.test("em dia quando não há vencido", () => {
  const summary = summarizeFranchiseStatement([entry("received", 100), entry("pending", 50)]);
  assertEquals(summary.overdueCount, 0);
  assertEquals(summary.upToDate, true);
});
