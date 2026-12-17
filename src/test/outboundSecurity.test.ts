import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const functionSource = (name: string) =>
  readFileSync(join(process.cwd(), "supabase/functions", name, "index.ts"), "utf8");

describe("pickup-test-send", () => {
  it("não aceita destinatário nem conteúdo fornecidos pelo chamador", () => {
    const source = functionSource("pickup-test-send");

    expect(source).not.toContain("req.json()");
    expect(source).not.toContain("overrides");
    expect(source).toContain('Deno.env.get("PICKUP_TEST_PHONE")');
  });
});

describe("partner-sao-francisco", () => {
  it("cria contas sem disparar convites para endereços fornecidos pelo parceiro", () => {
    const source = functionSource("partner-sao-francisco");

    expect(source).not.toContain("inviteUserByEmail");
    expect(source).toContain("admin.auth.admin.createUser");
    expect(source).toContain("email_confirm: true");
  });
});
