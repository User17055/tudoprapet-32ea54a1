import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";

// "Preço para a Olist": a única coisa que o site grava na Olist é o preço de
// venda do cliente comum, por uma fila. Esta tela só mostra o estado e deixa o
// admin decidir os casos que a fila não envia sozinha.

type PushRow = {
  id: string;
  shopify_variant_id: string;
  sku: string | null;
  site_price: number | null;
  olist_price_before: number | null;
  olist_price_after: number | null;
  status: string;
  reason: string | null;
  origin: string;
  created_at: string;
  done_at: string | null;
};

type AuditRow = {
  shopify_variant_id: string;
  sku: string | null;
  site_price: number | null;
  olist_price: number | null;
  reason: string;
  checked_at: string;
};

type Settings = { auto_enabled: boolean; audit_enabled: boolean; max_auto_change_percent: number };

const LIST_LIMIT = 50;

const money = (value: number | null | undefined) =>
  value === null || value === undefined
    ? "—"
    : new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(value));

interface Props {
  /** Nome do produto por variante, para a lista ficar legível. */
  titles: Map<string, string>;
}

export function OlistPricePushCard({ titles }: Props) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [rows, setRows] = useState<PushRow[]>([]);
  const [differences, setDifferences] = useState<AuditRow[]>([]);
  const [available, setAvailable] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [settingsResult, pushResult, auditResult] = await Promise.all([
        supabase.from("olist_price_settings").select("auto_enabled,audit_enabled,max_auto_change_percent").limit(1),
        supabase.from("olist_price_push")
          .select("id,shopify_variant_id,sku,site_price,olist_price_before,olist_price_after,status,reason,origin,created_at,done_at")
          .in("status", ["review", "error", "done"]).order("created_at", { ascending: false }).limit(LIST_LIMIT),
        supabase.from("olist_price_audit")
          .select("shopify_variant_id,sku,site_price,olist_price,reason,checked_at")
          .eq("status", "diff").order("checked_at", { ascending: false }).limit(LIST_LIMIT),
      ]);
      if (settingsResult.error || pushResult.error || auditResult.error) {
        setAvailable(false);
        return;
      }
      setAvailable(true);
      setSettings((settingsResult.data?.[0] as Settings | undefined) ?? null);
      setRows((pushResult.data ?? []) as PushRow[]);
      setDifferences((auditResult.data ?? []) as AuditRow[]);
    } catch {
      setAvailable(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const act = async (key: string, body: Record<string, unknown>, done: string) => {
    setBusy(key);
    try {
      const { data, error } = await supabase.functions.invoke("olist-price-push", { body });
      if (error || !data?.ok) throw new Error(data?.error || "Não foi possível concluir.");
      toast.success(done);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível concluir.");
    } finally {
      setBusy(null);
      await load();
    }
  };

  const waiting = useMemo(() => rows.filter((row) => row.status === "review" || row.status === "error"), [rows]);
  // Só o envio mais recente de cada produto pode voltar ao preço anterior.
  const sent = useMemo(() => {
    const seen = new Set<string>();
    return rows.filter((row) => {
      if (row.status !== "done") return false;
      if (seen.has(row.shopify_variant_id)) return false;
      seen.add(row.shopify_variant_id);
      return row.origin !== "revert" && row.olist_price_before !== null && row.olist_price_after !== null &&
        Math.abs(Number(row.olist_price_before) - Number(row.olist_price_after)) >= 0.005;
    }).slice(0, 10);
  }, [rows]);

  const name = (variantId: string, sku: string | null) =>
    titles.get(variantId) ?? (sku ? `SKU ${sku}` : "Produto sem nome");
  const reviewCount = waiting.filter((row) => row.status === "review").length;
  const errorCount = waiting.length - reviewCount;

  if (!available) return null;

  return (
    <Card>
      <CardHeader className="gap-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">Preço para a Olist</CardTitle>
          <Badge variant={settings?.auto_enabled ? "default" : "secondary"}>
            Envio automático {settings?.auto_enabled ? "ligado" : "desligado"}
          </Badge>
          <Badge variant={settings?.audit_enabled ? "default" : "secondary"}>
            Conferência periódica {settings?.audit_enabled ? "ligada" : "desligada"}
          </Badge>
        </div>
        <CardDescription>
          O preço de venda do cliente comum no site é enviado para a Olist; nada mais é alterado lá.
          {settings?.auto_enabled
            ? ` Mudanças de até ${String(settings.max_auto_change_percent).replace(".", ",")}% saem sozinhas; as demais esperam aprovação aqui.`
            : " Com o envio automático desligado, nenhum preço sai sozinho: só o que for aprovado aqui."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 p-4 pt-0 text-sm">
        <div className="grid gap-2 sm:grid-cols-3">
          <div className="rounded-md border p-3"><p className="text-xs text-muted-foreground">Aguardando revisão</p><p className="text-lg font-bold tabular-nums">{reviewCount}</p></div>
          <div className="rounded-md border p-3"><p className="text-xs text-muted-foreground">Com erro</p><p className="text-lg font-bold tabular-nums">{errorCount}</p></div>
          <div className="rounded-md border p-3"><p className="text-xs text-muted-foreground">Diferenças encontradas</p><p className="text-lg font-bold tabular-nums">{differences.length}</p></div>
        </div>

        {waiting.length === 0 && differences.length === 0 && sent.length === 0 && (
          <p className="text-xs text-muted-foreground">Nada aguardando decisão.</p>
        )}

        {waiting.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Aguardando decisão</h3>
            <ul className="divide-y rounded-md border">
              {waiting.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{name(row.shopify_variant_id, row.sku)}</p>
                    <p className="text-xs text-muted-foreground">
                      {row.origin === "revert" ? "Voltar para" : "Site"} {money(row.site_price)} · Olist {money(row.olist_price_before)}
                      {row.sku ? ` · SKU ${row.sku}` : ""}
                    </p>
                    <p className="text-xs">
                      <Badge variant={row.status === "error" ? "destructive" : "outline"} className="mr-1">{row.status === "error" ? "Erro" : "Revisão"}</Badge>
                      {row.reason ?? "Sem motivo registrado"}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" disabled={busy !== null} onClick={() => act(`approve-${row.id}`, { action: "approve", id: row.id }, "Aprovado. Sai na próxima rodada.")}>
                      {busy === `approve-${row.id}` ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}Aprovar
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => act(`refuse-${row.id}`, { action: "refuse", id: row.id }, "Recusado. Nada foi enviado.")}>
                      Recusar
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {differences.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Diferenças encontradas na conferência</h3>
            <ul className="divide-y rounded-md border">
              {differences.map((row) => (
                <li key={row.shopify_variant_id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{name(row.shopify_variant_id, row.sku)}</p>
                    <p className="text-xs text-muted-foreground">
                      Site {money(row.site_price)} · Olist {money(row.olist_price)}{row.sku ? ` · SKU ${row.sku}` : ""} · {row.reason}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    {row.reason === "diferente" && (
                      <Button size="sm" disabled={busy !== null} onClick={() => act(`diff-${row.shopify_variant_id}`, { action: "approve_difference", variantId: row.shopify_variant_id }, "Aprovado. O preço do site sai na próxima rodada.")}>
                        Aprovar
                      </Button>
                    )}
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => act(`dismiss-${row.shopify_variant_id}`, { action: "dismiss_difference", variantId: row.shopify_variant_id }, "Diferença recusada. Nada foi enviado.")}>
                      Recusar
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {sent.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Últimos enviados</h3>
            <ul className="divide-y rounded-md border">
              {sent.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{name(row.shopify_variant_id, row.sku)}</p>
                    <p className="text-xs text-muted-foreground">
                      Olist: {money(row.olist_price_before)} → {money(row.olist_price_after)}{row.sku ? ` · SKU ${row.sku}` : ""}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => {
                    if (!confirm(`Voltar a Olist para ${money(row.olist_price_before)}? O preço do site não muda, e a Olist fica com o preço anterior até o preço do site mudar de novo.`)) return;
                    void act(`revert-${row.id}`, { action: "revert", id: row.id }, "Volta ao preço anterior aprovada. Sai na próxima rodada.");
                  }}>
                    Voltar ao preço anterior
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </CardContent>
    </Card>
  );
}
