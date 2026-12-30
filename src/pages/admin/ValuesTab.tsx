import { selectCatalogProduct } from "../../../supabase/functions/_shared/olist-list-values";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronLeft, ChevronRight, Download, History, Loader2, Package, Search, TrendingDown, TrendingUp } from "@/components/icons";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { SubscriberCategoryMarginsCard } from "@/components/admin/SubscriberCategoryMarginsCard";
import { supabase } from "@/integrations/supabase/client";
import { fetchAllRows } from "@/lib/fetchAllRows";
import { fetchAllCustomerPrices } from "@/hooks/useCustomerPrices";
import { formatPercentage, percentageOverCost, priceRisk } from "@/lib/pricePercentages";
import { fetchAllShopifyProducts, invalidateShopifyCatalogCache, type ShopifyProduct } from "@/lib/shopify";
import { isMissingValue, isSaleAtOrBelowCost, isSubscriberPriceNotVisible, matchesMissingValueFilter, type MissingValueFilter } from "@/lib/valueCompleteness";
import { parsePackageWeightKg } from "@/lib/packageWeight";
import { Checkbox } from "@/components/ui/checkbox";
import { OlistCatalogPanel } from "@/components/admin/values/OlistCatalogPanel";
import { OlistPricePushCard } from "@/components/admin/values/OlistPricePushCard";
import { OlistApplyDialog, type ApplyTarget } from "@/components/admin/values/OlistApplyDialog";
import {
  fetchOlistCatalogData,
  fetchPriceDates,
  fetchPriceValueHistory,
  type OlistCatalogData,
  type PriceDates,
  type PriceValueHistoryRow,
} from "@/lib/olistCatalogData";
import {
  categoryWithDescendants,
  changedSince,
  differentPrice,
  isStale,
  listRole,
  matchesOlistFilter,
  olistListPrice,
  olistSalePrice,
  olistSkuKey,
  shortDate,
  shortDateTime,
  type OlistFilter,
  type OlistListException,
  type OlistProduct,
  type RowComparison,
} from "@/lib/olistComparison";
import {
  fetchProductBrandRows,
  fetchProductCategoryRows,
  fetchStoreBrands,
  fetchStoreCategories,
  type StoreCategory,
} from "@/lib/catalogData";

type SubscriberPrice = {
  shopify_variant_id: string;
  subscriber_price: number;
};

type FranchisePrice = {
  shopify_product_id: string;
  shopify_variant_id: string;
  price: number;
};

// Formas cruas do PostgREST: `numeric` chega como string, a conversao e nossa.
type SubscriberPriceRow = Omit<SubscriberPrice, "subscriber_price"> & { subscriber_price: number | string };
type FranchisePriceRow = Omit<FranchisePrice, "price"> & { price: number | string };

type ProductCost = {
  shopify_variant_id: string;
  cost: number;
  previous_cost: number | null;
  cost_changed_at: string | null;
  synced_at: string;
  created_at?: string | null;
};

type ProductCostRow = Omit<ProductCost, "cost" | "previous_cost"> & {
  cost: number | string;
  previous_cost: number | string | null;
};

type CostHistoryRow = {
  id: string;
  old_cost: number | null;
  new_cost: number;
  changed_at: string;
  source: string;
};

type PriceDetails = {
  productTitle: string;
  variantTitle: string;
  sku: string | null;
  shopifyPrice: number | null;
  subscriberPrice: number | null;
  franchisePrice: number | null;
  cost: ProductCost | null;
};

type Draft = Partial<Record<"cost" | "shopify" | "subscriber" | "customer" | "franchise", string>>;

type OlistSyncItem = {
  productId: string;
  variantId: string;
  sku: string;
  weightKg: number | null;
};

type OlistSyncResponse = {
  ok?: boolean;
  error?: string;
  updated?: number;
  notFound?: number;
  failed?: number;
  results?: Array<{ sku?: string; status?: string }>;
};

// Cada item exige uma chamada individual à Olist e a Edge Function respeita o
// limite de 30 chamadas/minuto. Lotes maiores mantinham uma requisição HTTP
// aberta por mais de 50 segundos e podiam ser encerrados pelo gateway.
const OLIST_SYNC_INTERVAL_MS = 2200;

const money = (value: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);

const parsePrice = (value: string) => Number(value.replace(",", "."));
const decimal = (value: number) => value.toFixed(2).replace(".", ",");
const VALUES_PER_PAGE = 25;

const effectivePrice = (draft: string | undefined, current: number | undefined): number | null => {
  if (draft === undefined) return current ?? null;
  if (!draft.trim()) return null;
  const parsed = parsePrice(draft);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

function PriceMetrics({
  value,
  cost,
  normalSale = false,
  referenceMatches = false,
}: {
  value: number | null;
  cost: number | null;
  normalSale?: boolean;
  referenceMatches?: boolean;
}) {
  if (value === null) return <p className="mt-1 text-[11px] text-muted-foreground">Sem valor cadastrado</p>;
  const overCost = percentageOverCost(value, cost);
  if (overCost === null) return <p className="mt-1 text-[11px] text-muted-foreground">Custo ainda não importado</p>;
  if (referenceMatches && overCost >= 0) return <p className="mt-1 text-[11px] text-muted-foreground">{formatPercentage(overCost)} sobre o custo · alinhado à lista</p>;
  const risk = priceRisk(value, cost);
  const tone = risk === "danger" ? "text-red-700" : risk === "warning" ? "text-amber-700" : "text-emerald-700";
  const warning = overCost < 0 ? " · abaixo do custo" : overCost <= 10 ? " · muito próximo do custo" : "";
  if (normalSale && isSaleAtOrBelowCost(value, cost)) {
    return <p className="mt-1 text-[11px] font-semibold text-red-700">{formatPercentage(overCost)} sobre o custo · bloqueado para clientes</p>;
  }
  return (
    <p className={`mt-1 text-[11px] font-medium ${tone}`}>
      {overCost >= 0 ? "+" : ""}{formatPercentage(overCost)} sobre o custo
      {warning}
    </p>
  );
}

/** "alterado" = o valor mudou de verdade; "conferido" = última leitura na Olist. */
function ValueDates({ changedAt, checkedAt }: { changedAt: string | null; checkedAt?: string | null }) {
  if (!changedAt && !checkedAt) return null;
  return (
    <p className="mt-0.5 text-[11px] text-muted-foreground">
      {changedAt ? `alterado em ${shortDate(changedAt)}` : "sem data de alteração"}
      {checkedAt ? ` · atualizado ${shortDateTime(checkedAt)}` : ""}
    </p>
  );
}

/** Valor da Olist ao lado do valor do site; destaca quando são diferentes. */
function OlistReference({ label, value, site, missing = null }: {
  label: string;
  value: number | null;
  site: number | null;
  missing?: string | null;
}) {
  if (value === null) {
    return missing ? <p className="mt-0.5 text-[11px] text-amber-700">{missing}</p> : null;
  }
  const different = differentPrice(site, value) || site === null;
  return (
    <p className={`mt-0.5 text-[11px] ${different ? "font-medium text-amber-700" : "text-muted-foreground"}`}>
      {label}: {money(value)}{different ? " · diferente" : ""}
    </p>
  );
}

const normalizedText = (value: string) => value
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLocaleLowerCase("pt-BR");

// A classificacao usa os metadados da Shopify e, por ultimo, o titulo. Assim a
// operacao em massa funciona agora, mas pode ser tornada exata cadastrando a tag
// ou o tipo de produto "racao" na Shopify.
const isFeedProduct = (product: ShopifyProduct) => {
  const searchable = [product.node.productType || "", ...(product.node.tags || []), product.node.title]
    .map(normalizedText)
    .join(" ");
  return /\bracao\b|\bracoes\b/.test(searchable);
};

export default function ValuesTab() {
  const [products, setProducts] = useState<ShopifyProduct[]>([]);
  const [subscriberPrices, setSubscriberPrices] = useState<SubscriberPrice[]>([]);
  const [franchisePrices, setFranchisePrices] = useState<FranchisePrice[]>([]);
  const [customerPrices, setCustomerPrices] = useState<{ shopify_variant_id: string; price: number }[]>([]);
  const [productCosts, setProductCosts] = useState<ProductCost[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [valueFilter, setValueFilter] = useState<MissingValueFilter>("all");
  const [marginSource, setMarginSource] = useState<"all" | "shopify" | "subscriber" | "franchise">("all");
  const [minMargin, setMinMargin] = useState("");
  const [maxMargin, setMaxMargin] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [syncingOlistId, setSyncingOlistId] = useState<string | null>(null);
  const [bulkSyncingOlist, setBulkSyncingOlist] = useState(false);
  const [olistProgress, setOlistProgress] = useState<{ current: number; total: number; updated: number; failed: number } | null>(null);
  const [details, setDetails] = useState<PriceDetails | null>(null);
  const [costHistory, setCostHistory] = useState<CostHistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [olistData, setOlistData] = useState<OlistCatalogData | null>(null);
  const [olistUnavailable, setOlistUnavailable] = useState(false);
  const [priceDates, setPriceDates] = useState<{ franchise: Map<string, PriceDates>; subscriber: Map<string, PriceDates> }>(
    () => ({ franchise: new Map(), subscriber: new Map() }),
  );
  const [categories, setCategories] = useState<StoreCategory[]>([]);
  const [categoryLinks, setCategoryLinks] = useState<Map<string, string[]>>(() => new Map());
  const [brandByProduct, setBrandByProduct] = useState<Map<string, string>>(() => new Map());
  const [olistFilter, setOlistFilter] = useState<OlistFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [brandFilter, setBrandFilter] = useState("all");
  const [staleDays, setStaleDays] = useState("");
  const [changedFrom, setChangedFrom] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [applyTargets, setApplyTargets] = useState<ApplyTarget[] | null>(null);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [valueHistory, setValueHistory] = useState<PriceValueHistoryRow[]>([]);
  const bulkSyncingRef = useRef(false);
  const reloadTimerRef = useRef<number | null>(null);

  // Retrato da Olist e datas novas: falha aqui (ex.: antes da publicação da
  // migration de 26/11/2026) não derruba a tela, só esconde o que é novo.
  const loadOlist = async () => {
    try {
      setOlistData(await fetchOlistCatalogData());
      setOlistUnavailable(false);
    } catch (error) {
      console.error("[Valores] retrato da Olist:", error);
      setOlistData(null);
      setOlistUnavailable(true);
    }
    try {
      setPriceDates(await fetchPriceDates());
    } catch (error) {
      console.error("[Valores] datas de mudança:", error);
    }
  };

  const loadTaxonomy = async () => {
    try {
      const [storeCategories, links, brands, brandLinks] = await Promise.all([
        fetchStoreCategories(),
        fetchProductCategoryRows(),
        fetchStoreBrands(),
        fetchProductBrandRows(),
      ]);
      setCategories(storeCategories);
      const byProduct = new Map<string, string[]>();
      for (const link of links) byProduct.set(link.shopify_product_id, [...(byProduct.get(link.shopify_product_id) ?? []), link.category_id]);
      setCategoryLinks(byProduct);
      const brandName = new Map(brands.map((brand) => [brand.id, brand.name]));
      setBrandByProduct(new Map(brandLinks
        .filter((link) => link.brand_id && brandName.has(link.brand_id))
        .map((link) => [link.shopify_product_id, brandName.get(link.brand_id!)!])));
    } catch (error) {
      console.error("[Valores] categorias e marcas:", error);
    }
  };

  const setCatalogBusyState = (busy: boolean) => {
    bulkSyncingRef.current = busy;
    setCatalogBusy(busy);
  };

  const load = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      // Leitura paginada nas tres tabelas. Sem isso o PostgREST corta em 1000
      // linhas e esta tela mostra o campo VAZIO para variantes que tem valor
      // cadastrado -- e quem salvasse por cima apagaria o valor achando que
      // estava preenchendo pela primeira vez.
      const [shopify, subscriber, franchise, costs, customer] = await Promise.all([
        fetchAllShopifyProducts(),
        fetchAllRows<SubscriberPriceRow>(
          "subscriber_prices",
          "shopify_variant_id,subscriber_price",
          { orderBy: "shopify_variant_id" },
        ),
        fetchAllRows<FranchisePriceRow>(
          "franchise_prices",
          "shopify_product_id,shopify_variant_id,price",
          { orderBy: "shopify_variant_id" },
        ),
        fetchAllRows<ProductCostRow>(
          "product_costs",
          "shopify_variant_id,cost,previous_cost,cost_changed_at,synced_at,created_at",
          { orderBy: "shopify_variant_id" },
        ),
        fetchAllCustomerPrices(),
      ]);
      setProducts(shopify);
      setSubscriberPrices(subscriber.map((row) => ({ ...row, subscriber_price: Number(row.subscriber_price) })));
      setFranchisePrices(franchise.map((row) => ({ ...row, price: Number(row.price) })));
      setCustomerPrices(customer);
      setProductCosts(costs.map((row) => ({
        ...row,
        cost: Number(row.cost),
        previous_cost: row.previous_cost === null ? null : Number(row.previous_cost),
      })));
    } catch (error) {
      console.error(error);
      if (!silent) toast.error("Não foi possível carregar os valores.");
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    load();
    void loadOlist();
    void loadTaxonomy();
    const scheduleReload = () => {
      if (bulkSyncingRef.current) return;
      if (reloadTimerRef.current !== null) window.clearTimeout(reloadTimerRef.current);
      reloadTimerRef.current = window.setTimeout(() => { void load(true); void loadOlist(); }, 500);
    };
    const channel = supabase
      .channel("admin-values")
      .on("postgres_changes", { event: "*", schema: "public", table: "subscriber_prices" }, scheduleReload)
      .on("postgres_changes", { event: "*", schema: "public", table: "franchise_prices" }, scheduleReload)
      .on("postgres_changes", { event: "*", schema: "public", table: "product_costs" }, scheduleReload)
      .on("postgres_changes", { event: "*", schema: "public", table: "customer_prices" }, scheduleReload)
      .subscribe();
    return () => {
      if (reloadTimerRef.current !== null) window.clearTimeout(reloadTimerRef.current);
      supabase.removeChannel(channel);
    };
  }, []);

  const subscriberMap = useMemo(() => new Map(subscriberPrices.map((row) => [row.shopify_variant_id, row.subscriber_price])), [subscriberPrices]);
  const franchiseMap = useMemo(() => new Map(franchisePrices.map((row) => [row.shopify_variant_id, row])), [franchisePrices]);
  const costMap = useMemo(() => new Map(productCosts.map((row) => [row.shopify_variant_id, row])), [productCosts]);
  const customerMap = useMemo(() => new Map(customerPrices.map((row) => [row.shopify_variant_id, row.price])), [customerPrices]);

  const openDetails = async (value: PriceDetails & { variantId: string }) => {
    const { variantId, ...dialogDetails } = value;
    setDetails(dialogDetails);
    setCostHistory([]);
    setValueHistory([]);
    setHistoryLoading(true);
    fetchPriceValueHistory(variantId)
      .then(setValueHistory)
      .catch((error) => console.error("[Valores] histórico de franquia/assinante:", error));
    const { data, error } = await supabase
      .from("product_cost_history")
      .select("id,old_cost,new_cost,changed_at,source")
      .eq("shopify_variant_id", variantId)
      .order("changed_at", { ascending: false })
      .limit(20);
    setHistoryLoading(false);
    if (error) {
      toast.error("Não foi possível carregar o histórico de custo.");
      return;
    }
    setCostHistory((data || []).map((entry) => ({
      ...entry,
      old_cost: entry.old_cost === null ? null : Number(entry.old_cost),
      new_cost: Number(entry.new_cost),
    })));
  };

  const rows = useMemo(() => products.flatMap((product) =>
    product.node.variants.edges.map(({ node: variant }) => ({
      productId: product.node.id,
      productTitle: product.node.title,
      image: product.node.images.edges[0]?.node,
      isFeed: isFeedProduct(product),
      weightKg: parsePackageWeightKg(
        ...variant.selectedOptions.map((option) => option.value),
        variant.title,
        product.node.title,
      ),
      variant,
    }))), [products]);

  const variantTitles = useMemo(() => new Map(rows.map((row) => [
    row.variant.id,
    `${row.productTitle}${row.variant.title && row.variant.title !== "Default Title" ? ` · ${row.variant.title}` : ""}`,
  ])), [rows]);

  const rowsWithSku = useMemo(
    () => rows.filter((row) => row.variant.sku?.trim()),
    [rows],
  );

  // ---- Comparação com o retrato da Olist (só leitura) ----
  const olistBySku = useMemo(() => {
    const groups = new Map<string, OlistProduct[]>();
    for (const product of olistData?.products ?? []) {
      if (product.skuKey) groups.set(product.skuKey, [...(groups.get(product.skuKey) ?? []), product]);
    }
    return new Map([...groups].map(([key, group]) => [key, selectCatalogProduct(group)]));
  }, [olistData]);

  const olistLists = useMemo(() => {
    const lists = olistData?.lists ?? [];
    const exceptions = new Map<string, OlistListException>();
    for (const entry of olistData?.exceptions ?? []) exceptions.set(`${entry.listId}|${entry.productId}`, entry);
    return {
      franchise: lists.find((list) => listRole(list) === "franchise") ?? null,
      subscriber: lists.find((list) => listRole(list) === "subscriber") ?? null,
      exceptions,
    };
  }, [olistData]);

  const comparisons = useMemo(() => {
    const map = new Map<string, RowComparison>();
    for (const row of rows) {
      const sku = row.variant.sku?.trim() ?? "";
      const olist = sku && olistData ? olistBySku.get(olistSkuKey(sku)) ?? null : null;
      const listPrice = (list: typeof olistLists.franchise) =>
        list && olist ? olistListPrice(list, olist, olistLists.exceptions.get(`${list.id}|${olist.id}`)) : null;
      const shopify = Number(row.variant.price.amount);
      map.set(row.variant.id, {
        hasSku: Boolean(sku),
        ambiguous: olistBySku.has(olistSkuKey(sku)) && !olist,
        olist,
        siteCost: costMap.get(row.variant.id)?.cost ?? null,
        siteSale: customerMap.get(row.variant.id) ?? (isMissingValue(shopify) ? null : shopify),
        siteFranchise: franchiseMap.get(row.variant.id)?.price ?? null,
        siteSubscriber: subscriberMap.get(row.variant.id) ?? null,
        franchiseList: listPrice(olistLists.franchise),
        subscriberList: listPrice(olistLists.subscriber),
      });
    }
    return map;
  }, [rows, olistData, olistBySku, olistLists, costMap, customerMap, franchiseMap, subscriberMap]);

  const olistCounts = useMemo(() => {
    const filters: OlistFilter[] = ["cost_diff", "sale_diff", "franchise_list_diff", "subscriber_list_diff", "not_in_olist", "duplicate_sku", "olist_no_cost", "no_sku"];
    const counts = Object.fromEntries(filters.map((filter) => [filter, 0])) as Record<OlistFilter, number>;
    for (const comparison of comparisons.values()) {
      for (const filter of filters) if (matchesOlistFilter(comparison, filter)) counts[filter] += 1;
    }
    return counts;
  }, [comparisons]);

  const selectedCategoryIds = useMemo(
    () => (categoryFilter === "all" ? null : categoryWithDescendants(categoryFilter, categories)),
    [categoryFilter, categories],
  );

  const categoryOptions = useMemo(() => {
    const byId = new Map(categories.map((category) => [category.id, category]));
    const path = (category: StoreCategory) => {
      const names = [category.name];
      let parent = category.parent_id ? byId.get(category.parent_id) : undefined;
      const seen = new Set<string>([category.id]);
      while (parent && !seen.has(parent.id)) {
        seen.add(parent.id);
        names.unshift(parent.name);
        parent = parent.parent_id ? byId.get(parent.parent_id) : undefined;
      }
      return names.join(" › ");
    };
    return categories.map((category) => ({ id: category.id, label: path(category) }))
      .sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
  }, [categories]);

  const brandOptions = useMemo(() => {
    const names = new Set<string>();
    for (const product of products) {
      const brand = brandByProduct.get(product.node.id) || product.node.vendor?.trim();
      if (brand) names.add(brand);
    }
    return [...names].sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [products, brandByProduct]);

  const vendorByProduct = useMemo(
    () => new Map(products.map((product) => [product.node.id, product.node.vendor?.trim() ?? ""])),
    [products],
  );

  const syncFromOlist = async (items: OlistSyncItem[], bulk = false) => {
    if (items.length === 0) {
      toast.error("Nenhuma ração com SKU foi encontrada na Shopify.");
      return;
    }
    if (bulk) {
      bulkSyncingRef.current = true;
      setBulkSyncingOlist(true);
    }
    else setSyncingOlistId(items[0].variantId);

    let updated = 0;
    let notFound = 0;
    let failed = 0;
    let fatalError = "";
    const issueSkus: string[] = [];
    if (bulk) setOlistProgress({ current: 0, total: items.length, updated: 0, failed: 0 });
    try {
      // Uma requisicao curta por variante; o intervalo abaixo respeita 30 chamadas/minuto.
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        let response: OlistSyncResponse | null = null;
        let requestError: Error | null = null;

        // Uma resposta perdida pode ser repetida com segurança: a função faz
        // upsert e só registra histórico quando o custo realmente mudou.
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const result = await supabase.functions.invoke("admin-olist-cost-sync", {
              body: { items: [item] },
            });
            response = result.data as OlistSyncResponse | null;
            requestError = result.error;
          } catch (error) {
            requestError = error instanceof Error ? error : new Error("Falha de conexão com a função");
          }
          if (!requestError && response?.ok) break;
          if (attempt < 2) await new Promise((resolve) => window.setTimeout(resolve, 800 * (attempt + 1)));
        }

        if (requestError || !response?.ok) {
          failed += 1;
          issueSkus.push(item.sku);
          const transportFailure = /failed to send|fetch|network/i.test(requestError?.message || "");
          fatalError = response?.error
            || (transportFailure ? "A conexão com a função foi interrompida. Tente novamente." : requestError?.message)
            || "A sincronização foi recusada.";
        }
        updated += response?.updated || 0;
        notFound += response?.notFound || 0;
        failed += response?.failed || 0;
        issueSkus.push(...(response?.results || [])
          .filter((result) => result.status !== "updated" && result.sku)
          .map((result) => result.sku!));
        if (bulk) setOlistProgress({ current: index + 1, total: items.length, updated, failed: failed + notFound });
        if (index < items.length - 1) await new Promise((resolve) => window.setTimeout(resolve, OLIST_SYNC_INTERVAL_MS));
      }
      if (notFound || failed) {
        toast.warning(`${updated} atualizado${updated === 1 ? "" : "s"}; ${notFound} SKU${notFound === 1 ? "" : "s"} não encontrado${notFound === 1 ? "" : "s"}; ${failed} erro${failed === 1 ? "" : "s"}.`, {
          description: issueSkus.length ? `Confira: ${issueSkus.join(", ")}${fatalError ? `. Último erro: ${fatalError}` : ""}` : fatalError || undefined,
          duration: 12000,
        });
      } else {
        toast.success(`${updated} produto${updated === 1 ? "" : "s"} atualizado${updated === 1 ? "" : "s"} pela Olist.`);
      }
      if (updated > 0) await load(true);
    } finally {
      bulkSyncingRef.current = false;
      setBulkSyncingOlist(false);
      setSyncingOlistId(null);
    }
  };

  const syncAllCosts = () => syncFromOlist(rowsWithSku.map((row) => ({
    productId: row.productId,
    variantId: row.variant.id,
    sku: row.variant.sku!.trim(),
    weightKg: row.weightKg,
  })), true);

  const franchiseBelowCost = useMemo(() => rows.filter((row) => {
    const cost = costMap.get(row.variant.id)?.cost;
    const franchise = franchiseMap.get(row.variant.id)?.price;
    return cost !== undefined && franchise !== undefined && franchise < cost;
  }), [rows, costMap, franchiseMap]);

  const missingCounts = useMemo(() => rows.reduce((counts, row) => {
    const values = {
      cost: costMap.get(row.variant.id)?.cost,
      shopify: Number(row.variant.price.amount),
      subscriber: subscriberMap.get(row.variant.id),
      franchise: franchiseMap.get(row.variant.id)?.price,
    };
    if (isMissingValue(values.cost)) counts.cost += 1;
    if (isMissingValue(values.shopify)) counts.shopify += 1;
    if (isMissingValue(values.subscriber)) counts.subscriber += 1;
    if (isMissingValue(values.franchise)) counts.franchise += 1;
    if (isSubscriberPriceNotVisible(values.subscriber, customerMap.get(row.variant.id) ?? values.shopify)) counts.subscriberNotVisible += 1;
    if (isSaleAtOrBelowCost(customerMap.get(row.variant.id) ?? values.shopify, values.cost)) counts.saleAtCost += 1;
    if (Object.values(values).some(isMissingValue)) counts.any += 1;
    return counts;
  }, { any: 0, cost: 0, shopify: 0, subscriber: 0, franchise: 0, subscriberNotVisible: 0, saleAtCost: 0 }), [rows, costMap, franchiseMap, subscriberMap, customerMap]);

  const filteredRows = useMemo(() => {
    const normalized = normalizedText(query.trim());
    return rows.filter((row) => {
      const matchesQuery = !normalized || normalizedText(`${row.productTitle} ${row.variant.title} ${row.variant.sku || ""}`)
        .includes(normalized);
      if (!matchesQuery) return false;
      const values = {
        cost: costMap.get(row.variant.id)?.cost,
        shopify: Number(row.variant.price.amount),
        subscriber: subscriberMap.get(row.variant.id),
        franchise: franchiseMap.get(row.variant.id)?.price,
      };
      if (!matchesMissingValueFilter(["sale_at_cost", "subscriber_not_visible"].includes(valueFilter) ? { ...values, shopify: customerMap.get(row.variant.id) ?? values.shopify } : values, valueFilter)) return false;
      const comparison = comparisons.get(row.variant.id);
      if (olistFilter !== "all" && (!comparison || !matchesOlistFilter(comparison, olistFilter))) return false;
      if (selectedCategoryIds && !(categoryLinks.get(row.productId) ?? []).some((id) => selectedCategoryIds.has(id))) return false;
      if (brandFilter !== "all" && (brandByProduct.get(row.productId) || vendorByProduct.get(row.productId)) !== brandFilter) return false;
      const days = Number(staleDays.replace(",", "."));
      if (staleDays.trim() && Number.isFinite(days) && days >= 0 && !isStale(costMap.get(row.variant.id)?.synced_at, days)) return false;
      if (changedFrom) {
        const cost = costMap.get(row.variant.id);
        const franchiseDates = priceDates.franchise.get(row.variant.id);
        const subscriberDates = priceDates.subscriber.get(row.variant.id);
        if (!changedSince([
          cost?.cost_changed_at ?? cost?.created_at,
          franchiseDates?.changedAt ?? franchiseDates?.createdAt,
          subscriberDates?.changedAt ?? subscriberDates?.createdAt,
        ], changedFrom)) return false;
      }
      if (marginSource === "all") return true;
      const margin = percentageOverCost(values[marginSource], values.cost);
      if (margin === null) return false;
      const minimum = minMargin.trim() === "" ? null : Number(minMargin.replace(",", "."));
      const maximum = maxMargin.trim() === "" ? null : Number(maxMargin.replace(",", "."));
      return (minimum === null || !Number.isFinite(minimum) || margin >= minimum)
        && (maximum === null || !Number.isFinite(maximum) || margin <= maximum);
    });
  }, [query, rows, valueFilter, marginSource, minMargin, maxMargin, costMap, franchiseMap, subscriberMap, customerMap,
    comparisons, olistFilter, selectedCategoryIds, categoryLinks, brandFilter, brandByProduct, vendorByProduct,
    staleDays, changedFrom, priceDates]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / VALUES_PER_PAGE));
  const paginatedRows = useMemo(
    () => filteredRows.slice((currentPage - 1) * VALUES_PER_PAGE, currentPage * VALUES_PER_PAGE),
    [currentPage, filteredRows],
  );

  useEffect(() => { setCurrentPage(1); }, [query, valueFilter, marginSource, minMargin, maxMargin,
    olistFilter, categoryFilter, brandFilter, staleDays, changedFrom]);

  // ---- Seleção livre (sobrevive à troca de página e de filtro) ----
  const toggleSelected = (variantIds: string[], checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      for (const id of variantIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };
  const pageIds = paginatedRows.map((row) => row.variant.id);
  const pageSelectedCount = pageIds.filter((id) => selected.has(id)).length;
  const pageCheckState: boolean | "indeterminate" =
    pageIds.length > 0 && pageSelectedCount === pageIds.length ? true : pageSelectedCount > 0 ? "indeterminate" : false;
  const selectedRows = rows.filter((row) => selected.has(row.variant.id));
  const selectedWithoutSku = selectedRows.filter((row) => !row.variant.sku?.trim()).length;

  const toApplyTarget = (row: (typeof rows)[number]): ApplyTarget => {
    const shopify = Number(row.variant.price.amount);
    return {
      productId: row.productId,
      variantId: row.variant.id,
      sku: row.variant.sku!.trim(),
      weightKg: row.weightKg,
      title: `${row.productTitle}${row.variant.title && row.variant.title !== "Default Title" ? ` · ${row.variant.title}` : ""}`,
      shopifyPrice: isMissingValue(shopify) ? null : shopify,
      salePrice: customerMap.get(row.variant.id) ?? (isMissingValue(shopify) ? null : shopify),
    };
  };

  const openApply = () => {
    const targets = selectedRows.filter((row) => row.variant.sku?.trim()).map(toApplyTarget);
    if (!targets.length) {
      toast.error("Selecione produtos com SKU.");
      return;
    }
    if (targets.some(target => drafts[target.variantId])) return toast.error("Salve as edições manuais dos produtos selecionados antes de simular.");
    setApplyTargets(targets);
  };
  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  const setDraft = (variantId: string, field: keyof Draft, value: string) => {
    setDrafts((current) => ({ ...current, [variantId]: { ...current[variantId], [field]: value } }));
  };

  const saveRow = async (row: (typeof rows)[number]) => {
    const draft = drafts[row.variant.id] || {};
    const values: Record<string, number | null> = {};
    for (const [field, raw] of Object.entries(draft)) {
      const price = raw.trim() ? parsePrice(raw) : null;
      if (price === null ? ["shopify", "cost"].includes(field) : !Number.isFinite(price) || price <= 0) {
        return toast.error("Informe um preço positivo para o campo editado.");
      }
      values[field] = price;
    }
    const { shopify, ...local } = values;
    // Valor do Cliente igual ou abaixo do custo: o produto deixa de aparecer
    // na loja para o cliente comum. Avisa antes de salvar.
    const savedCost = values.cost ?? costMap.get(row.variant.id)?.cost;
    if (typeof local.customer === "number" && isSaleAtOrBelowCost(local.customer, savedCost == null ? null : Number(savedCost)) &&
      !confirm(`O Valor do Cliente informado é igual ou menor que o custo de "${row.productTitle}". Se salvar, o produto some da loja para o cliente comum. Salvar mesmo assim?`)) {
      return;
    }
    setSavingId(row.variant.id);
    let shopifySaved = false;
    try {
      if (shopify !== undefined) {
        const { data, error } = await supabase.functions.invoke("admin-variant-price", {
          body: { productId: row.productId, variantId: row.variant.id, price: shopify },
        });
        if (error || !data?.ok) throw new Error(data?.error || error?.message || "Falha ao salvar na Shopify.");
        shopifySaved = true;
        invalidateShopifyCatalogCache();
      }
      if (Object.keys(local).length) {
        const { data, error } = await supabase.functions.invoke("admin-olist-catalog", {
          body: { action: "manual", item: { productId: row.productId, variantId: row.variant.id, sku: row.variant.sku }, values: local },
        });
        if (error || !data?.ok) throw new Error(data?.error || error?.message || "Falha ao salvar os valores locais.");
      }
      setDrafts(current => {
        const next = { ...current };
        delete next[row.variant.id];
        return next;
      });
      toast.success("Valores atualizados.");
    } catch (error) {
      toast.error((shopifySaved ? "Shopify atualizada. " : "") + (error instanceof Error ? error.message : "Falha ao salvar."));
    } finally {
      await load(true);
      setSavingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardContent className="p-4"><p className="text-xs font-medium text-muted-foreground">Variantes</p><p className="mt-1 text-2xl font-bold">{loading ? "–" : rows.length}</p></CardContent></Card>
        <Card><CardContent className="p-4"><p className="text-xs font-medium text-muted-foreground">Custos importados</p><p className="mt-1 text-2xl font-bold">{loading ? "–" : productCosts.length}</p></CardContent></Card>
        <Card><CardContent className="p-4"><p className="text-xs font-medium text-muted-foreground">Preços de assinante</p><p className="mt-1 text-2xl font-bold">{loading ? "–" : subscriberPrices.length}</p></CardContent></Card>
        <Card className={franchiseBelowCost.length > 0 ? "border-red-500/50" : undefined}><CardContent className="p-4"><p className="text-xs font-medium text-muted-foreground">Franquias abaixo do custo</p><p className={`mt-1 text-2xl font-bold ${franchiseBelowCost.length > 0 ? "text-red-700" : "text-emerald-700"}`}>{loading ? "–" : franchiseBelowCost.length}</p></CardContent></Card>
      </div>

      {franchiseBelowCost.length > 0 && (
        <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-4 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
          <div>
            <p className="font-medium text-red-700">
              {franchiseBelowCost.length === 1 ? "1 franquia está" : `${franchiseBelowCost.length} franquias estão`} com valor abaixo do custo.
            </p>
            <p className="mt-1 text-muted-foreground">
              Confira o preço da lista Franqueados e a margem antes de aplicar.
            </p>
          </div>
        </div>
      )}

      <div className="rounded-lg border border-sky-200 bg-sky-50/70 px-4 py-3 text-sm text-sky-950">
        <p className="font-medium">Como os percentuais são calculados</p>
        <p className="mt-0.5 text-xs text-sky-800">
          A venda efetiva usa o Valor do Cliente quando preenchido ou o preço da Shopify. Assinante e franquia são preços especiais. Todos mostram o percentual sobre o custo Olist; até 10% fica vermelho, de 10% a 15% amarelo e acima de 15% verde. Venda normal igual ou abaixo do custo é bloqueada para clientes.
        </p>
      </div>

      <SubscriberCategoryMarginsCard onPricesChanged={() => void load(true)} />

      <OlistCatalogPanel
        data={olistData}
        unavailable={olistUnavailable}
        busy={catalogBusy || bulkSyncingOlist}
        onBusyChange={setCatalogBusyState}
        onReloaded={loadOlist}
      />

      <OlistPricePushCard titles={variantTitles} />

      {olistProgress && (
        <div className="rounded-lg border bg-card p-4">
          <div className="mb-2 flex items-center justify-between gap-3 text-sm">
            <span className="font-medium">Atualizando custos em fila</span>
            <span className="tabular-nums text-muted-foreground">
              {olistProgress.current} processados de {olistProgress.total}
            </span>
          </div>
          <Progress value={olistProgress.total ? (olistProgress.current / olistProgress.total) * 100 : 0} />
          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-md bg-emerald-50 px-2 py-2">
              <p className="text-lg font-bold tabular-nums text-emerald-700">{olistProgress.updated}</p>
              <p className="text-[11px] text-emerald-800">atualizados</p>
            </div>
            <div className="rounded-md bg-sky-50 px-2 py-2">
              <p className="text-lg font-bold tabular-nums text-sky-700">{Math.max(0, olistProgress.total - olistProgress.current)}</p>
              <p className="text-[11px] text-sky-800">faltam</p>
            </div>
            <div className="rounded-md bg-amber-50 px-2 py-2">
              <p className="text-lg font-bold tabular-nums text-amber-700">{olistProgress.failed}</p>
              <p className="text-[11px] text-amber-800">pendências</p>
            </div>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">A fila continua automaticamente mesmo quando um SKU falha.</p>
        </div>
      )}

      <Card>
        {/* Os quatro controles somam ~1000px: abaixo de 2xl o título fica em cima e
            os filtros quebram linha, em vez de espremer o título numa coluna. */}
        <CardHeader className="gap-3 p-4 2xl:flex-row 2xl:items-center 2xl:justify-between">
          <div className="min-w-0">
            <CardTitle className="text-base">Valores por produto</CardTitle>
            <CardDescription>
              {filteredRows.length} de {rows.length} variantes · compare Shopify, assinante, franquia e custo real.
            </CardDescription>
          </div>
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap 2xl:w-auto 2xl:flex-nowrap">
            {/* Caminho antigo (1 consulta por SKU, ~27 min) só enquanto o retrato não existe. */}
            {olistUnavailable && (
              <Button variant="outline" onClick={syncAllCosts} disabled={bulkSyncingOlist || loading}>
                {bulkSyncingOlist ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
                Atualizar todos pela Olist ({rowsWithSku.length})
              </Button>
            )}
            <Select value={valueFilter} onValueChange={(value) => setValueFilter(value as MissingValueFilter)}>
              <SelectTrigger className="w-full sm:w-56" aria-label="Filtrar pendências de valores">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos ({rows.length})</SelectItem>
                <SelectItem value="missing_any">Com alguma pendência ({missingCounts.any})</SelectItem>
                <SelectItem value="missing_cost">Sem custo Olist ({missingCounts.cost})</SelectItem>
                <SelectItem value="missing_shopify">Sem preço Shopify ({missingCounts.shopify})</SelectItem>
                <SelectItem value="missing_subscriber">Sem preço assinante ({missingCounts.subscriber})</SelectItem>
                <SelectItem value="subscriber_not_visible">Assinante não exibido ({missingCounts.subscriberNotVisible})</SelectItem>
                <SelectItem value="sale_at_cost">Venda igual/abaixo do custo ({missingCounts.saleAtCost})</SelectItem>
                <SelectItem value="missing_franchise">Sem preço franquia ({missingCounts.franchise})</SelectItem>
              </SelectContent>
            </Select>
            <Select value={marginSource} onValueChange={(value) => setMarginSource(value as typeof marginSource)}>
              <SelectTrigger className="w-full sm:w-48" aria-label="Filtrar percentual sobre o custo"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todas as margens</SelectItem>
                <SelectItem value="shopify">% venda normal</SelectItem>
                <SelectItem value="subscriber">% assinante</SelectItem>
                <SelectItem value="franchise">% franquia</SelectItem>
              </SelectContent>
            </Select>
            {marginSource !== "all" && <div className="flex gap-2">
              <Input value={minMargin} onChange={(event) => setMinMargin(event.target.value)} type="number" step="0.1" placeholder="Mín. %" aria-label="Percentual mínimo sobre o custo" className="w-24" />
              <Input value={maxMargin} onChange={(event) => setMaxMargin(event.target.value)} type="number" step="0.1" placeholder="Máx. %" aria-label="Percentual máximo sobre o custo" className="w-24" />
            </div>}
            <div className="relative w-full sm:w-80">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar produto, variante ou SKU" className="pl-9" />
            </div>
          </div>
        </CardHeader>
        <div className="flex flex-col gap-2 border-t px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center">
          <Select value={olistFilter} onValueChange={(value) => setOlistFilter(value as OlistFilter)}>
            <SelectTrigger className="w-full sm:w-64" aria-label="Comparar com a Olist"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Comparação com a Olist: todos</SelectItem>
              <SelectItem value="cost_diff" disabled={!olistData}>Custo diferente da Olist ({olistCounts.cost_diff})</SelectItem>
              <SelectItem value="sale_diff" disabled={!olistData}>Venda efetiva ≠ Olist ({olistCounts.sale_diff})</SelectItem>
              <SelectItem value="franchise_list_diff" disabled={!olistLists.franchise}>
                Franquia ≠ lista {olistLists.franchise?.name ?? "da Olist"} ({olistCounts.franchise_list_diff})
              </SelectItem>
              <SelectItem value="subscriber_list_diff" disabled={!olistLists.subscriber}>
                Assinante ≠ lista {olistLists.subscriber?.name ?? "da Olist"} ({olistCounts.subscriber_list_diff})
              </SelectItem>
              <SelectItem value="duplicate_sku">SKU ambíguo na Olist ({olistCounts.duplicate_sku})</SelectItem>
              <SelectItem value="not_in_olist" disabled={!olistData}>SKU fora do catálogo da Olist ({olistCounts.not_in_olist})</SelectItem>
              <SelectItem value="olist_no_cost" disabled={!olistData}>Olist sem preço de custo ({olistCounts.olist_no_cost})</SelectItem>
              <SelectItem value="no_sku">Sem SKU ({olistCounts.no_sku})</SelectItem>
            </SelectContent>
          </Select>
          <Select value={categoryFilter} onValueChange={setCategoryFilter}>
            <SelectTrigger className="w-full sm:w-56" aria-label="Filtrar por categoria"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas as categorias</SelectItem>
              {categoryOptions.map((option) => <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={brandFilter} onValueChange={setBrandFilter}>
            <SelectTrigger className="w-full sm:w-48" aria-label="Filtrar por marca"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas as marcas</SelectItem>
              {brandOptions.map((brand) => <SelectItem key={brand} value={brand}>{brand}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input
            value={staleDays}
            onChange={(event) => setStaleDays(event.target.value)}
            type="number"
            min="0"
            placeholder="Custo atualizado há + dias"
            aria-label="Custo atualizado há mais de quantos dias"
            className="w-full sm:w-48"
          />
          <div className="flex items-center gap-2">
            <span className="whitespace-nowrap text-xs text-muted-foreground">Custo, clube ou franquia alterado desde</span>
            <Input value={changedFrom} onChange={(event) => setChangedFrom(event.target.value)} type="date" aria-label="Valor alterado desde" className="w-40" />
          </div>
        </div>
        <div className="flex flex-col gap-2 border-t bg-muted/30 px-4 py-2 text-sm sm:flex-row sm:flex-wrap sm:items-center">
          <span className="font-medium">{selected.size} selecionado{selected.size === 1 ? "" : "s"}</span>
          {selectedWithoutSku > 0 && <span className="text-xs text-amber-700">({selectedWithoutSku} sem SKU, ficam de fora)</span>}
          <Button size="sm" variant="outline" onClick={() => toggleSelected(filteredRows.map((row) => row.variant.id), true)} disabled={filteredRows.length === 0}>
            Selecionar os {filteredRows.length} filtrados
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())} disabled={selected.size === 0}>Limpar seleção</Button>
          <Button
            size="sm"
            className="sm:ml-auto"
            onClick={openApply}
            disabled={selected.size <= selectedWithoutSku || !olistData?.lastCatalogRun || catalogBusy || bulkSyncingOlist}
            title={!olistData?.lastCatalogRun ? "Leia o catálogo da Olist primeiro" : undefined}
          >
            <Download className="mr-2 h-4 w-4" />
            Simular e atualizar pela Olist ({selected.size - selectedWithoutSku})
          </Button>
        </div>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
          ) : filteredRows.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted-foreground">Nenhum produto encontrado.</p>
          ) : (
            <>
              <div className="overflow-x-auto">
              <Table className="admin-cards-sm">
                <TableHeader className="sticky top-0 z-10 bg-background"><TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      checked={pageCheckState}
                      onCheckedChange={(checked) => toggleSelected(pageIds, checked === true)}
                      aria-label="Selecionar os produtos desta página"
                    />
                  </TableHead>
                  <TableHead className="min-w-[260px]">Produto</TableHead>
                  <TableHead className="min-w-[190px]">Custo Olist</TableHead>
                  <TableHead className="min-w-[190px]">Preço-base (Shopify)</TableHead>
                  <TableHead className="min-w-[220px]">Assinante</TableHead>
                  <TableHead className="min-w-[240px]">Valor do Cliente</TableHead>
                  <TableHead className="min-w-[240px]">Franquia</TableHead>
                  <TableHead className="min-w-[164px]">Ações</TableHead>
                </TableRow></TableHeader>
                <TableBody>{paginatedRows.map((row) => {
                  const subscriber = subscriberMap.get(row.variant.id);
                  const franchise = franchiseMap.get(row.variant.id);
                  const productCost = costMap.get(row.variant.id) ?? null;
                  const costValue = productCost?.cost ?? null;
                  const shopifyPrice = Number(row.variant.price.amount);
                  const displayedCost = isMissingValue(costValue) ? null : costValue;
                  const displayedShopifyPrice = isMissingValue(shopifyPrice) ? null : shopifyPrice;
                  const draft = drafts[row.variant.id];
                  const franchiseValue = effectivePrice(draft?.franchise, franchise?.price);
                  const customerSaved = customerMap.get(row.variant.id);
                  const customerValue = effectivePrice(draft?.customer, customerSaved);
                  const comparison = comparisons.get(row.variant.id);
                  const olistProduct = comparison?.olist ?? null;
                  const olistSale = olistSalePrice(olistProduct);
                  const franchiseDates = priceDates.franchise.get(row.variant.id);
                  const subscriberDates = priceDates.subscriber.get(row.variant.id);
                  return (
                    <TableRow key={row.variant.id} data-state={selected.has(row.variant.id) ? "selected" : undefined}>
                      <TableCell data-label="Selecionar">
                        <Checkbox
                          checked={selected.has(row.variant.id)}
                          onCheckedChange={(checked) => toggleSelected([row.variant.id], checked === true)}
                          aria-label={`Selecionar ${row.productTitle}`}
                        />
                      </TableCell>
                      <TableCell data-label="Produto"><div className="flex items-center gap-3">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
                          {row.image ? <img src={row.image.url} alt="" className="h-full w-full object-cover" /> : <Package className="h-5 w-5 text-muted-foreground" />}
                        </div>
                        <div>
                          <p className="font-medium">{row.productTitle}</p>
                          <p className="text-xs text-muted-foreground">
                            {row.variant.title}{row.variant.sku ? ` · SKU ${row.variant.sku}` : " · sem SKU"}{row.isFeed ? " · ração" : ""}{row.weightKg ? ` · ${row.weightKg.toLocaleString("pt-BR")} kg` : ""}
                          </p>
                          {draft && <Button size="sm" disabled={savingId === row.variant.id} onClick={() => saveRow(row)}>Salvar valores</Button>}
                        </div>
                      </div></TableCell>
                      <TableCell data-label="Custo Olist">
                        <Input inputMode="decimal" aria-label={`Custo de ${row.productTitle}`} placeholder="Sem valor" value={draft?.cost ?? (displayedCost == null ? "" : decimal(displayedCost))} onChange={event => setDraft(row.variant.id, "cost", event.target.value)} className="h-10 tabular-nums" />
                        {productCost?.previous_cost !== null && productCost?.previous_cost !== undefined ? (
                          <p className={`mt-1 flex items-center gap-1 text-[11px] font-medium ${productCost.cost > productCost.previous_cost ? "text-red-700" : "text-emerald-700"}`}>
                            {productCost.cost > productCost.previous_cost ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                            {productCost.cost > productCost.previous_cost ? "Histórico: subiu" : "Histórico: baixou"} {formatPercentage(Math.abs((productCost.cost / productCost.previous_cost - 1) * 100))}
                          </p>
                        ) : <p className="mt-1 text-[11px] text-muted-foreground">Sem alteração registrada</p>}
                        <ValueDates
                          changedAt={productCost?.cost_changed_at ?? productCost?.created_at ?? null}
                          checkedAt={productCost?.synced_at ?? null}
                        />
                        <OlistReference label="Olist" value={olistProduct?.cost ?? null} site={displayedCost} missing={olistData && row.variant.sku?.trim() ? (olistProduct ? "Olist sem custo" : comparison?.ambiguous ? "SKU ambíguo na Olist" : "Fora do catálogo da Olist") : null} />
                      </TableCell>
                      <TableCell data-label="Preço-base (Shopify)">
                        <Input inputMode="decimal" aria-label={`Venda Shopify de ${row.productTitle}`} placeholder="Sem valor" value={draft?.shopify ?? (displayedShopifyPrice == null ? "" : decimal(displayedShopifyPrice))} onChange={event => setDraft(row.variant.id, "shopify", event.target.value)} className="h-10 tabular-nums" />
                        <PriceMetrics value={displayedShopifyPrice} cost={displayedCost} />
                        <p className="text-xs text-muted-foreground">Preço-base da Shopify</p>
                      </TableCell>
                      <TableCell data-label="Assinante">
                        <Input inputMode="decimal" aria-label={`Clube de ${row.productTitle}`} placeholder="Sem valor" value={draft?.subscriber ?? (subscriber == null ? "" : decimal(subscriber))} onChange={event => setDraft(row.variant.id, "subscriber", event.target.value)} className="h-10 tabular-nums" />
                        <PriceMetrics value={subscriber ?? null} cost={displayedCost} referenceMatches={subscriber != null && subscriber === comparison?.subscriberList} />
                        <ValueDates changedAt={subscriberDates?.changedAt ?? subscriberDates?.createdAt ?? null} />
                        {olistLists.subscriber && <OlistReference label={`Lista ${olistLists.subscriber.name}`} value={comparison?.subscriberList ?? null} site={subscriber ?? null} />}
                      </TableCell>
                      <TableCell data-label="Valor do Cliente">
                        <div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-medium text-muted-foreground">R$</span><Input type="text" inputMode="decimal" className="h-10 pl-10 pr-9 font-medium tabular-nums" placeholder="Usa o preço da Shopify" value={draft?.customer ?? (customerSaved !== undefined ? decimal(customerSaved) : "")} onFocus={(event) => event.currentTarget.select()} onChange={(event) => setDraft(row.variant.id, "customer", event.target.value)} aria-label={`Valor do Cliente de ${row.productTitle}`} /></div>
                        <PriceMetrics value={customerValue ?? displayedShopifyPrice} cost={displayedCost} normalSale />
                        <OlistReference label="Venda Olist" value={olistSale} site={customerSaved ?? displayedShopifyPrice} />
                        {customerSaved !== undefined && <p className="mt-1 text-[11px] text-muted-foreground">Substitui o preço da Shopify. Apague o campo para voltar ao preço da loja.</p>}
                      </TableCell>
                      <TableCell data-label="Franquia">
                        <div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-medium text-muted-foreground">R$</span><Input type="text" inputMode="decimal" className="h-10 pl-10 pr-9 font-medium tabular-nums" placeholder="Digite o valor" value={draft?.franchise ?? (franchise ? decimal(franchise.price) : "")} onFocus={(event) => event.currentTarget.select()} onChange={(event) => setDraft(row.variant.id, "franchise", event.target.value)} aria-label={`Valor da Franquia de ${row.productTitle}`} /></div>
                        <PriceMetrics value={franchiseValue} cost={displayedCost} referenceMatches={franchiseValue != null && franchiseValue === comparison?.franchiseList} />
                        <ValueDates changedAt={franchiseDates?.changedAt ?? franchiseDates?.createdAt ?? null} />
                        {olistLists.franchise && <OlistReference label={`Lista ${olistLists.franchise.name}`} value={comparison?.franchiseList ?? null} site={franchise?.price ?? null} />}
                      </TableCell>
                      <TableCell data-label="Ações"><div className="flex gap-2">
                        <Button
                          size="icon"
                          variant="ghost"
                          title="Ver detalhes e histórico"
                          aria-label={`Ver detalhes e histórico de ${row.productTitle}`}
                          onClick={() => openDetails({
                            variantId: row.variant.id,
                            productTitle: row.productTitle,
                            variantTitle: row.variant.title,
                            sku: row.variant.sku ?? null,
                            shopifyPrice: displayedShopifyPrice,
                            subscriberPrice: subscriber ?? null,
                            franchisePrice: franchiseValue,
                            cost: productCost,
                          })}
                        >
                          <History className="h-4 w-4" />
                        </Button>
                        <Button
                          size="icon"
                          variant="outline"
                          disabled={!row.variant.sku?.trim() || syncingOlistId === row.variant.id || bulkSyncingOlist}
                          title={row.variant.sku ? "Buscar custo deste SKU na Olist" : "Cadastre o SKU na Shopify primeiro"}
                          aria-label={`Buscar custo de ${row.productTitle} na Olist`}
                          onClick={() => syncFromOlist([{
                            productId: row.productId,
                            variantId: row.variant.id,
                            sku: row.variant.sku!.trim(),
                            weightKg: row.weightKg,
                          }])}
                        >
                          {syncingOlistId === row.variant.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                        </Button>
                        <Button size="icon" onClick={() => saveRow(row)} disabled={!draft || savingId === row.variant.id} aria-label={`Salvar valores de ${row.productTitle}`}>{savingId === row.variant.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}</Button>
                      </div></TableCell>
                    </TableRow>
                  );
                })}</TableBody>
              </Table>
              </div>
              {totalPages > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
                <p className="text-xs text-muted-foreground">
                  Página {currentPage} de {totalPages} · {filteredRows.length} variantes
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                    disabled={currentPage === 1}
                  >
                    <ChevronLeft className="mr-1 h-4 w-4" />Anterior
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}
                    disabled={currentPage === totalPages}
                  >
                    Próxima<ChevronRight className="ml-1 h-4 w-4" />
                  </Button>
                </div>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Dialog open={details !== null} onOpenChange={(open) => { if (!open) setDetails(null); }}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Detalhes dos valores</DialogTitle>
            <DialogDescription>
              {details?.productTitle}{details?.variantTitle && details.variantTitle !== "Default Title" ? ` · ${details.variantTitle}` : ""}{details?.sku ? ` · SKU ${details.sku}` : ""}
            </DialogDescription>
          </DialogHeader>

          {details && (
            <div className="space-y-5">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {[
                  { label: "Custo Olist", value: details.cost?.cost ?? null },
                  { label: "Venda normal (Shopify)", value: details.shopifyPrice },
                  { label: "Assinante", value: details.subscriberPrice },
                  { label: "Franquia", value: details.franchisePrice },
                ].map((item) => (
                  <div key={item.label} className="rounded-lg border bg-muted/20 p-3">
                    <p className="text-xs text-muted-foreground">{item.label}</p>
                    <p className="mt-1 text-lg font-bold tabular-nums">{item.value === null ? "Não cadastrado" : money(item.value)}</p>
                    {item.label !== "Custo Olist" && <PriceMetrics value={item.value} cost={details.cost?.cost ?? null} normalSale={item.label === "Venda normal (Shopify)"} />}
                  </div>
                ))}
              </div>

              {details.cost?.previous_cost !== null && details.cost?.previous_cost !== undefined && (
                <div className={`rounded-lg border p-4 ${details.cost.cost > details.cost.previous_cost ? "border-red-200 bg-red-50" : "border-emerald-200 bg-emerald-50"}`}>
                  <div className="flex items-center gap-2 font-medium">
                    {details.cost.cost > details.cost.previous_cost ? <TrendingUp className="h-4 w-4 text-red-700" /> : <TrendingDown className="h-4 w-4 text-emerald-700" />}
                    Custo {details.cost.cost > details.cost.previous_cost ? "aumentou" : "diminuiu"}
                  </div>
                  <p className="mt-1 text-sm">
                    De {money(details.cost.previous_cost)} para {money(details.cost.cost)} ({details.cost.cost > details.cost.previous_cost ? "+" : ""}{formatPercentage((details.cost.cost / details.cost.previous_cost - 1) * 100)}).
                  </p>
                  {details.cost.cost_changed_at && <p className="mt-1 text-xs text-muted-foreground">Detectado em {new Date(details.cost.cost_changed_at).toLocaleString("pt-BR")}.</p>}
                </div>
              )}

              <div>
                <h3 className="text-sm font-semibold">Histórico do custo</h3>
                {historyLoading ? (
                  <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
                ) : costHistory.length === 0 ? (
                  <p className="mt-2 rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Nenhuma alteração de custo registrada ainda. O histórico começa na próxima sincronização com a Olist.</p>
                ) : (
                  <div className="mt-2 overflow-hidden rounded-lg border">
                    <Table className="admin-cards-sm">
                      <TableHeader><TableRow><TableHead>Data</TableHead><TableHead>Anterior</TableHead><TableHead>Novo custo</TableHead><TableHead>Variação</TableHead></TableRow></TableHeader>
                      <TableBody>{costHistory.map((entry) => {
                        const change = entry.old_cost && entry.old_cost > 0 ? (entry.new_cost / entry.old_cost - 1) * 100 : null;
                        return (
                          <TableRow key={entry.id}>
                            <TableCell data-label="Data" className="whitespace-nowrap text-xs">{new Date(entry.changed_at).toLocaleString("pt-BR")}</TableCell>
                            <TableCell data-label="Anterior">{entry.old_cost === null ? "Primeiro registro" : money(entry.old_cost)}</TableCell>
                            <TableCell data-label="Novo custo" className="font-medium">{money(entry.new_cost)}</TableCell>
                            <TableCell data-label="Variação" className={change !== null && change > 0 ? "font-medium text-red-700" : "font-medium text-emerald-700"}>
                              {change === null ? "—" : `${change > 0 ? "+" : ""}${formatPercentage(change)}`}
                            </TableCell>
                          </TableRow>
                        );
                      })}</TableBody>
                    </Table>
                  </div>
                )}
              </div>

              <div>
                <h3 className="text-sm font-semibold">Histórico de franquia, assinante e Valor do Cliente</h3>
                {valueHistory.length === 0 ? (
                  <p className="mt-2 rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Nenhuma mudança registrada. O registro começa com a publicação de 26/11/2026.</p>
                ) : (
                  <div className="mt-2 overflow-hidden rounded-lg border">
                    <Table className="admin-cards-sm">
                      <TableHeader><TableRow><TableHead>Data</TableHead><TableHead>Valor</TableHead><TableHead>Anterior</TableHead><TableHead>Novo</TableHead></TableRow></TableHeader>
                      <TableBody>{valueHistory.map((entry) => (
                        <TableRow key={entry.id}>
                          <TableCell data-label="Data" className="whitespace-nowrap text-xs">{new Date(entry.changed_at).toLocaleString("pt-BR")}</TableCell>
                          <TableCell data-label="Valor" className="text-xs">{entry.kind === "franchise" ? "Franquia" : entry.kind === "subscriber" ? "Assinante" : "Valor do Cliente"}</TableCell>
                          <TableCell data-label="Anterior">{entry.old_value === null ? "—" : money(entry.old_value)}</TableCell>
                          <TableCell data-label="Novo" className="font-medium">{entry.new_value === null ? "Removido" : money(entry.new_value)}</TableCell>
                        </TableRow>
                      ))}</TableBody>
                    </Table>
                  </div>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {applyTargets && (
        <OlistApplyDialog
          open
          targets={applyTargets}
          catalogId={olistData?.lastCatalogRun?.id}
          catalogDate={shortDateTime(olistData?.lastCatalogRun?.finishedAt)}
          onClose={() => setApplyTargets(null)}
          onBusyChange={setCatalogBusyState}
          onApplied={async () => { await load(true); await loadOlist(); }}
          onFallback={(targets) => {
            void syncFromOlist(targets.map(({ productId, variantId, sku, weightKg }) => ({ productId, variantId, sku, weightKg })), true);
          }}
        />
      )}
    </div>
  );
}
