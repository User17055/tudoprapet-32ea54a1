import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { blockingStatuses, franchisePurchaseBlock } from "./franchise-block.ts";

Deno.test("trava: vencida bloqueia, liberada não, e a opção rígida pega tudo em aberto", () => {
  assertEquals(blockingStatuses(null), ["overdue"]);
  assertEquals(blockingStatuses({ skip_payment_block: true, block_on_any_open_invoice: true }), []);
  assertEquals(blockingStatuses({ block_on_any_open_invoice: true }).includes("pending"), true);
});

Deno.test("trava: bloqueio manual vale mesmo com a franquia liberada; liberada não consulta nada", async () => {
  // deno-lint-ignore no-explicit-any
  const noDatabase = null as any;
  assertEquals(
    await franchisePurchaseBlock(noDatabase, "u", { manually_blocked: true, skip_payment_block: true, blocked_reason: "Motivo" }, ""),
    "Motivo",
  );
  assertEquals(await franchisePurchaseBlock(noDatabase, "u", { skip_payment_block: true }, ""), null);
});
