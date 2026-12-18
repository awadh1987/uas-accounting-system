"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import {
  ArrowRight,
  Award,
  Boxes,
  Calendar,
  Globe2,
  Grid2x2,
  Grid3x3,
  Image as ImageIcon,
  LayoutGrid,
  List,
  MapPin,
  PackageCheck,
  Palette,
  RefreshCw,
  RotateCcw,
  ShoppingCart,
  Sparkles,
} from "lucide-react";
import ItemMediaControl from "@/components/ItemMediaControl";
import { computeSaleTotals, fmtNum } from "@/lib/formulas";
import type {
  ClientCatalogBoardItemView,
  ClientCatalogBoardStats,
} from "@/lib/clientPortal/portalTypes";
import {
  AGRICULTURE_SECTOR_CODES,
  AGRICULTURE_SECTOR_PROFILES,
  isAgricultureSectorCode,
  MARKETPLACE_PARTICIPANT_ROLE_LABELS,
  type AgricultureSectorCode,
  type ClientPortalOfferItem,
  type MarketplaceParticipantRole,
} from "@/lib/agriculture/agriSectorEngine";
import { parseCatalogOfferValidityNote } from "@/lib/agriculture/agriPhase3Engine";
import { resolveApiBaseUrl } from "@/lib/apiClient";
import { formatMoney } from "@/lib/uiFormatters";

export type PortalCatalogViewMode =
  | "list"
  | "card"
  | "small_icons"
  | "medium_icons"
  | "large_icons";

export type PortalCatalogThemeId =
  | "slate_dark"
  | "light_crisp"
  | "agri_emerald"
  | "warm_sand";

const VIEW_STORAGE_KEY = "uas_portal_catalog_view_v1";
const THEME_STORAGE_KEY = "uas_portal_catalog_theme_v1";

const VIEW_MODE_OPTIONS: Array<{
  id: PortalCatalogViewMode;
  labelAr: string;
  titleAr: string;
  Icon: typeof List;
}> = [
  { id: "list", labelAr: "قائمة", titleAr: "عرض القائمة الأفقية المضغوطة", Icon: List },
  { id: "card", labelAr: "بطاقات", titleAr: "عرض البطاقات القياسي المتوازن", Icon: LayoutGrid },
  { id: "small_icons", labelAr: "صغيرة", titleAr: "شبكة أيقونات صغيرة كثيفة", Icon: Grid3x3 },
  { id: "medium_icons", labelAr: "متوسطة", titleAr: "بلاطات مرئية متوسطة مع تكبير", Icon: Grid2x2 },
  { id: "large_icons", labelAr: "كبيرة", titleAr: "عرض تصويري كبير للأصناف", Icon: ImageIcon },
];

interface CatalogThemeTokens {
  id: PortalCatalogThemeId;
  labelAr: string;
  swatchClass: string;
  boardShell: string;
  itemCard: string;
  itemCardOut: string;
  headingText: string;
  mutedText: string;
  priceText: string;
  dividerBorder: string;
  inputClass: string;
  chipNeutral: string;
  chipGrade: string;
  chipOrigin: string;
  chipUnit: string;
  ctaButton: string;
}

const CATALOG_THEMES: Record<PortalCatalogThemeId, CatalogThemeTokens> = {
  slate_dark: {
    id: "slate_dark",
    labelAr: "داكن صخري",
    swatchClass: "bg-slate-900 border-slate-500",
    boardShell: "bg-slate-950 text-slate-100 border border-slate-800 shadow-lg",
    itemCard:
      "bg-slate-900/95 text-slate-100 border-slate-700/90 hover:border-emerald-400/80 shadow-sm",
    itemCardOut: "bg-slate-900/50 text-slate-400 border-slate-800 opacity-75",
    headingText: "text-white",
    mutedText: "text-slate-300",
    priceText: "text-emerald-400",
    dividerBorder: "border-slate-800",
    inputClass: "bg-slate-900 text-slate-100 border-slate-700 placeholder:text-slate-400",
    chipNeutral: "bg-slate-800 text-slate-200 border border-slate-700",
    chipGrade: "bg-indigo-950/90 text-indigo-200 border border-indigo-800/70",
    chipOrigin: "bg-amber-950/80 text-amber-200 border border-amber-800/70",
    chipUnit: "bg-cyan-950/80 text-cyan-200 border border-cyan-800/70",
    ctaButton: "bg-emerald-600 hover:bg-emerald-500 text-white",
  },
  light_crisp: {
    id: "light_crisp",
    labelAr: "فاتح نقي",
    swatchClass: "bg-white border-slate-400",
    boardShell: "bg-white text-slate-900 border border-slate-200 shadow-xs",
    itemCard:
      "bg-white text-slate-900 border-slate-200 hover:border-emerald-500 hover:shadow-md",
    itemCardOut: "bg-slate-50 text-slate-500 border-slate-200 opacity-75",
    headingText: "text-slate-900",
    mutedText: "text-slate-600",
    priceText: "text-emerald-700",
    dividerBorder: "border-slate-100",
    inputClass: "bg-white text-slate-900 border-slate-300 placeholder:text-slate-400",
    chipNeutral: "bg-slate-100 text-slate-700 border border-slate-200",
    chipGrade: "bg-indigo-50 text-indigo-800 border border-indigo-200",
    chipOrigin: "bg-amber-50 text-amber-900 border border-amber-200",
    chipUnit: "bg-sky-50 text-sky-800 border border-sky-200",
    ctaButton: "bg-slate-900 hover:bg-emerald-700 text-white",
  },
  agri_emerald: {
    id: "agri_emerald",
    labelAr: "زمردي زراعي",
    swatchClass: "bg-emerald-600 border-emerald-300",
    boardShell:
      "bg-gradient-to-br from-emerald-50/90 via-white to-teal-50/60 dark:from-emerald-950/45 dark:via-slate-900 dark:to-slate-950 text-slate-900 dark:text-emerald-50 border border-emerald-200/90 dark:border-emerald-800/70",
    itemCard:
      "bg-white/95 dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 border-emerald-200/90 dark:border-emerald-800/70 hover:border-emerald-500 shadow-xs",
    itemCardOut:
      "bg-slate-50/80 dark:bg-slate-900/50 text-slate-500 border-slate-200 dark:border-slate-800 opacity-75",
    headingText: "text-emerald-950 dark:text-emerald-50",
    mutedText: "text-slate-600 dark:text-slate-300",
    priceText: "text-emerald-700 dark:text-emerald-300",
    dividerBorder: "border-emerald-100 dark:border-emerald-900/50",
    inputClass:
      "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-emerald-300 dark:border-emerald-800",
    chipNeutral:
      "bg-emerald-50 dark:bg-emerald-950/70 text-emerald-900 dark:text-emerald-200 border border-emerald-200/80 dark:border-emerald-800/60",
    chipGrade:
      "bg-teal-50 dark:bg-teal-950/70 text-teal-900 dark:text-teal-200 border border-teal-200 dark:border-teal-800",
    chipOrigin:
      "bg-amber-50 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border border-amber-200 dark:border-amber-800/60",
    chipUnit:
      "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800/60",
    ctaButton: "bg-emerald-600 hover:bg-emerald-700 text-white",
  },
  warm_sand: {
    id: "warm_sand",
    labelAr: "رملي دافئ",
    swatchClass: "bg-amber-200 border-amber-600",
    boardShell:
      "bg-gradient-to-br from-amber-50/90 via-orange-50/40 to-stone-100/90 text-stone-900 border border-amber-200/90 shadow-xs",
    itemCard:
      "bg-[#fffdf8] text-stone-900 border-amber-200/90 hover:border-amber-500 shadow-xs",
    itemCardOut: "bg-stone-100/80 text-stone-500 border-stone-200 opacity-75",
    headingText: "text-stone-900",
    mutedText: "text-stone-600",
    priceText: "text-emerald-800",
    dividerBorder: "border-amber-200/70",
    inputClass: "bg-white text-stone-900 border-amber-300 placeholder:text-stone-400",
    chipNeutral: "bg-stone-100 text-stone-800 border border-stone-200",
    chipGrade: "bg-amber-100/80 text-amber-950 border border-amber-300",
    chipOrigin: "bg-orange-100/70 text-orange-950 border border-orange-300",
    chipUnit: "bg-emerald-100/75 text-emerald-950 border border-emerald-300",
    ctaButton: "bg-amber-700 hover:bg-amber-800 text-white",
  },
};

function resolveSaleModeBadge(saleMode?: string | null, partialLabel?: string | null): string {
  const norm = String(saleMode || "BOTH").toUpperCase();
  if (norm === "BULK") return "جملة فقط";
  if (norm === "PARTIAL") return partialLabel ? `تجزئة (${partialLabel})` : "تجزئة";
  return partialLabel ? `جملة + ${partialLabel}` : "جملة + تجزئة";
}

function resolveAvailabilityBadgeClass(status: string): string {
  const s = String(status || "AVAILABLE").toUpperCase();
  if (s === "AVAILABLE") {
    return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30";
  }
  if (s === "LIMITED") {
    return "bg-amber-500/20 text-amber-800 dark:text-amber-200 border border-amber-500/35";
  }
  return "bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30";
}

interface DraftOrderSummaryLine {
  itemTitle: string;
  requestedQty: string;
  unitPrice: string;
}

interface ClientCatalogPricingBoardProps {
  boardItems: ClientCatalogBoardItemView[];
  boardStats: ClientCatalogBoardStats | null;
  draftLines: DraftOrderSummaryLine[];
  loading: boolean;
  enabledSectors?: AgricultureSectorCode[];
  tenantSlug?: string;
  onRefresh: () => void;
  onAddToOrder: (item: ClientCatalogBoardItemView, qty: number) => void;
  onGoToOrder: () => void;
}

const PREFS_SYNC_EVENT = "uas-portal-catalog-prefs";
const VALID_VIEW_MODES: readonly PortalCatalogViewMode[] = [
  "list",
  "card",
  "small_icons",
  "medium_icons",
  "large_icons",
];
const catalogPrefsCache: {
  viewMode: PortalCatalogViewMode | null;
  themeId: PortalCatalogThemeId | null;
} = {
  viewMode: null,
  themeId: null,
};

function subscribeCatalogPrefs(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(PREFS_SYNC_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(PREFS_SYNC_EVENT, onStoreChange);
  };
}

function getSavedViewModeSnapshot(): PortalCatalogViewMode {
  if (catalogPrefsCache.viewMode) return catalogPrefsCache.viewMode;
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(VIEW_STORAGE_KEY) as PortalCatalogViewMode | null;
      if (saved && VALID_VIEW_MODES.includes(saved)) return saved;
    } catch {
      // Ignore storage errors in restricted browsing contexts
    }
  }
  return "card";
}

function getSavedThemeIdSnapshot(): PortalCatalogThemeId {
  if (catalogPrefsCache.themeId) return catalogPrefsCache.themeId;
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY) as PortalCatalogThemeId | null;
      if (saved && saved in CATALOG_THEMES) return saved;
    } catch {
      // Ignore storage errors in restricted browsing contexts
    }
  }
  return "agri_emerald";
}

function persistCatalogViewMode(next: PortalCatalogViewMode): void {
  catalogPrefsCache.viewMode = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // Ignore
    }
    window.dispatchEvent(new Event(PREFS_SYNC_EVENT));
  }
}

function persistCatalogThemeId(next: PortalCatalogThemeId): void {
  catalogPrefsCache.themeId = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore
    }
    window.dispatchEvent(new Event(PREFS_SYNC_EVENT));
  }
}

export function ClientCatalogPricingBoard({
  boardItems,
  boardStats,
  draftLines,
  loading,
  enabledSectors,
  tenantSlug,
  onRefresh,
  onAddToOrder,
  onGoToOrder,
}: ClientCatalogPricingBoardProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [gradeFilter, setGradeFilter] = useState("ALL");
  const [unitFilter, setUnitFilter] = useState("ALL");
  const [availFilter, setAvailFilter] = useState("ALL");
  const [agriSectorFilter, setAgriSectorFilter] = useState<"ALL" | AgricultureSectorCode>("ALL");
  const [saleModeFilter, setSaleModeFilter] = useState<"ALL" | "PARTIAL_OK">("ALL");
  const [qtyByItem, setQtyByItem] = useState<Record<string, string>>({});
  const [browseMode, setBrowseMode] = useState<"TENANT" | "CROSS_SECTOR_MARKETPLACE">("TENANT");
  const [marketplaceOffers, setMarketplaceOffers] = useState<ClientPortalOfferItem[]>([]);
  const [marketplaceLoading, setMarketplaceLoading] = useState(false);
  const [sellerRoleFilter, setSellerRoleFilter] = useState<"ALL" | MarketplaceParticipantRole>("ALL");

  // Persisted Multi-View & Multi-Theme states (SSR-safe via useSyncExternalStore)
  const viewMode = useSyncExternalStore(
    subscribeCatalogPrefs,
    getSavedViewModeSnapshot,
    () => "card" as PortalCatalogViewMode
  );
  const themeId = useSyncExternalStore(
    subscribeCatalogPrefs,
    getSavedThemeIdSnapshot,
    () => "agri_emerald" as PortalCatalogThemeId
  );

  const handleSelectView = (next: PortalCatalogViewMode) => {
    persistCatalogViewMode(next);
  };

  const handleSelectTheme = (next: PortalCatalogThemeId) => {
    persistCatalogThemeId(next);
  };

  const theme = CATALOG_THEMES[themeId] || CATALOG_THEMES.agri_emerald;

  const tenantVisibleSectors = useMemo(
    () => (enabledSectors && enabledSectors.length > 0 ? enabledSectors : [...AGRICULTURE_SECTOR_CODES]),
    [enabledSectors]
  );

  async function loadMarketplaceOffers(
    sector?: "ALL" | AgricultureSectorCode,
    role?: "ALL" | MarketplaceParticipantRole
  ) {
    setMarketplaceLoading(true);
    try {
      const base = resolveApiBaseUrl().replace(/\/+$/, "");
      const qs = new URLSearchParams({ crossTenant: "true" });
      if (sector && sector !== "ALL") qs.set("sectorCode", sector);
      if (role && role !== "ALL") qs.set("sellerRole", role);
      const res = await fetch(`${base}/api/client-portal/marketplace?${qs.toString()}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as { offers?: ClientPortalOfferItem[] };
        if (Array.isArray(data.offers)) setMarketplaceOffers(data.offers);
      }
    } finally {
      setMarketplaceLoading(false);
    }
  }

  const grades = useMemo(
    () =>
      boardStats?.grades?.length
        ? boardStats.grades
        : Array.from(new Set(boardItems.map((i) => i.gradeLabel).filter(Boolean))),
    [boardItems, boardStats]
  );

  const units = useMemo(() => {
    if (boardStats?.units?.length) return boardStats.units;
    const map = new Map<string, string>();
    for (const i of boardItems) {
      if (!map.has(i.unitCode)) map.set(i.unitCode, i.displayUnitLabel);
    }
    return Array.from(map.entries()).map(([unitCode, displayUnitLabel]) => ({
      unitCode,
      displayUnitLabel,
    }));
  }, [boardItems, boardStats]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return boardItems.filter((it) => {
      const secUpper = String(it.sectorType || "HARVEST").toUpperCase();
      if (agriSectorFilter !== "ALL" && secUpper !== agriSectorFilter) return false;
      if (saleModeFilter === "PARTIAL_OK" && String(it.saleMode || "BOTH").toUpperCase() === "BULK") {
        return false;
      }
      if (gradeFilter !== "ALL" && it.gradeLabel !== gradeFilter) return false;
      if (unitFilter !== "ALL" && it.unitCode !== unitFilter) return false;
      if (availFilter !== "ALL" && it.availabilityStatus !== availFilter) return false;
      if (q) {
        const hit =
          it.titleAr.toLowerCase().includes(q) ||
          (it.titleEn || "").toLowerCase().includes(q) ||
          (it.sku || "").toLowerCase().includes(q) ||
          it.gradeLabel.toLowerCase().includes(q) ||
          (it.countryOfOrigin || "").toLowerCase().includes(q) ||
          (it.producerCompany || "").toLowerCase().includes(q) ||
          (it.pickupLocation || "").toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [
    boardItems,
    searchQuery,
    gradeFilter,
    unitFilter,
    availFilter,
    agriSectorFilter,
    saleModeFilter,
  ]);

  const activeOrderLines = draftLines.filter((l) => l.itemTitle.trim() !== "");
  const activeOrderEstimatedTotal = activeOrderLines.reduce((sum, l) => {
    const q = Math.max(0, Number(l.requestedQty) || 0);
    const p = Math.max(0, Number(l.unitPrice) || 0);
    return sum + computeSaleTotals(q, p, 0).totalAmount;
  }, 0);

  const availableCount =
    boardStats?.availableCount ??
    boardItems.filter((i) => i.availabilityStatus === "AVAILABLE").length;
  const limitedCount =
    boardStats?.limitedCount ??
    boardItems.filter((i) => i.availabilityStatus === "LIMITED").length;

  const gridContainerClass =
    viewMode === "list"
      ? "flex flex-col gap-2.5"
      : viewMode === "small_icons"
      ? "grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5"
      : viewMode === "medium_icons"
      ? "grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3"
      : viewMode === "large_icons"
      ? "grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4"
      : "grid grid-cols-1 md:grid-cols-2 gap-3.5";

  const renderTenantCatalogItem = (it: ClientCatalogBoardItemView) => {
    const qtyVal = Math.max(0.5, Number(qtyByItem[it.id] ?? "1") || 1);
    const { totalAmount: estTotal } = computeSaleTotals(qtyVal, it.unitPrice, 0);
    const isOut = it.availabilityStatus === "UNAVAILABLE";
    const parsedOffer = parseCatalogOfferValidityNote(it.validityNote);
    const offerMeta = parsedOffer.offerMeta;
    const priceFormatted =
      it.unitPrice > 0 ? formatMoney(it.unitPrice, it.currency) : "حسب المراجعة";
    const originRegion = it.countryOfOrigin || it.pickupLocation || null;
    const stockSummary =
      it.remainingQty !== null && it.remainingQty !== undefined
        ? `المتاح: ${fmtNum(it.remainingQty)} ${it.displayUnitLabel}`
        : it.availabilityLabelAr;
    const packagingLabel = resolveSaleModeBadge(it.saleMode, it.partialUnitLabel);

    const cardSurfaceClass = isOut ? theme.itemCardOut : theme.itemCard;

    // 1. Small Icons View (dense visual grid)
    if (viewMode === "small_icons") {
      return (
        <div
          key={it.id}
          data-testid={`portal-catalog-item-${it.id}`}
          className={`p-2.5 rounded-2xl border flex flex-col justify-between gap-2 transition ${cardSurfaceClass}`}
        >
          <div className="space-y-1.5">
            <div className="relative">
              <ItemMediaControl
                size="tile_sm"
                canUpload={false}
                imageUrl={it.imageUrl}
                mediaGallery={it.mediaGallery}
                shortVideoUrl={it.shortVideoUrl}
                videoPosterUrl={it.videoPosterUrl}
                videoDurationSec={it.videoDurationSec}
                publicOnly
                sku={it.sku}
                itemName={it.titleAr}
                unitLabel={it.displayUnitLabel}
                priceLabel={`${priceFormatted} / ${it.displayUnitLabel}`}
                stockLabel={stockSummary}
                originLabel={originRegion}
                gradeLabel={it.gradeLabel}
              />
              <span
                className={`absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-full text-[9px] font-black backdrop-blur-xs ${resolveAvailabilityBadgeClass(
                  it.availabilityStatus
                )}`}
              >
                {it.availabilityLabelAr}
              </span>
            </div>
            <div className={`font-black text-xs leading-snug line-clamp-2 ${theme.headingText}`}>
              {it.titleAr}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold truncate ${theme.chipGrade}`}>
                {it.gradeLabel}
              </span>
              {originRegion && (
                <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold truncate ${theme.chipOrigin}`}>
                  {originRegion}
                </span>
              )}
            </div>
          </div>

          <div className={`pt-1.5 border-t ${theme.dividerBorder} space-y-1.5`}>
            <div className="flex items-baseline justify-between gap-1">
              <span className={`font-black text-xs tabular-nums ${theme.priceText}`}>
                {priceFormatted}
              </span>
              <span className={`text-[9px] truncate ${theme.mutedText}`}>/{it.displayUnitLabel}</span>
            </div>
            <button
              type="button"
              disabled={isOut}
              data-testid={`portal-catalog-add-${it.id}`}
              onClick={() => onAddToOrder(it, qtyVal)}
              className={`w-full py-1.5 px-2 rounded-xl text-[11px] font-extrabold inline-flex items-center justify-center gap-1 transition disabled:opacity-40 ${theme.ctaButton}`}
            >
              <ShoppingCart className="w-3 h-3" />
              <span>{isOut ? "غير متوفر" : "أضف"}</span>
            </button>
          </div>
        </div>
      );
    }

    // 2. List View (compact horizontal row)
    if (viewMode === "list") {
      return (
        <div
          key={it.id}
          data-testid={`portal-catalog-item-${it.id}`}
          className={`p-3 rounded-2xl border flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 transition ${cardSurfaceClass}`}
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <ItemMediaControl
              size="md"
              canUpload={false}
              imageUrl={it.imageUrl}
              mediaGallery={it.mediaGallery}
              shortVideoUrl={it.shortVideoUrl}
              videoPosterUrl={it.videoPosterUrl}
              videoDurationSec={it.videoDurationSec}
              publicOnly
              sku={it.sku}
              itemName={it.titleAr}
              unitLabel={it.displayUnitLabel}
              priceLabel={`${priceFormatted} / ${it.displayUnitLabel}`}
              stockLabel={stockSummary}
              originLabel={originRegion}
              gradeLabel={it.gradeLabel}
            />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`font-black text-sm ${theme.headingText}`}>{it.titleAr}</span>
                {it.sku && (
                  <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded ${theme.chipNeutral}`} dir="ltr">
                    {it.sku}
                  </span>
                )}
                {offerMeta && (
                  <span
                    data-testid={`portal-special-offer-${it.id}`}
                    className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-300 font-black text-[10px]"
                  >
                    🔥 {offerMeta.clearanceLabelAr || `-${offerMeta.discountPct}%`}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                <span className={`px-2 py-0.5 rounded-full ${theme.chipGrade}`}>
                  {it.gradeLabel}
                </span>
                <span className={`px-2 py-0.5 rounded-full ${theme.chipUnit}`}>
                  {it.displayUnitLabel} · {packagingLabel}
                </span>
                {originRegion && (
                  <span className={`px-2 py-0.5 rounded-full inline-flex items-center gap-0.5 ${theme.chipOrigin}`}>
                    <MapPin className="w-2.5 h-2.5" />
                    <span>{originRegion}</span>
                  </span>
                )}
                <span className={`px-2 py-0.5 rounded-full ${resolveAvailabilityBadgeClass(it.availabilityStatus)}`}>
                  {stockSummary}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 w-full sm:w-auto justify-between sm:justify-end">
            <div className="text-left">
              <div className={`text-sm font-black tabular-nums ${theme.priceText}`}>
                {priceFormatted}
              </div>
              <div className={`text-[10px] ${theme.mutedText}`}>لكل {it.displayUnitLabel}</div>
            </div>

            <div className="flex items-center gap-1.5">
              <input
                type="number"
                step="any"
                min="0.5"
                disabled={isOut}
                aria-label="الكمية"
                value={qtyByItem[it.id] ?? "1"}
                onChange={(e) =>
                  setQtyByItem((prev) => ({ ...prev, [it.id]: e.target.value }))
                }
                className={`w-16 rounded-xl border px-2 py-1.5 font-mono font-bold text-center ${theme.inputClass}`}
              />
              <button
                type="button"
                disabled={isOut}
                data-testid={`portal-catalog-add-${it.id}`}
                onClick={() => onAddToOrder(it, qtyVal)}
                className={`px-3 py-1.5 rounded-xl font-extrabold inline-flex items-center gap-1 transition disabled:opacity-40 ${theme.ctaButton}`}
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                <span>{isOut ? "غير متوفر" : "طلب"}</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    // 3. Medium Icons & Large Icons Views (visual showcase tiles)
    if (viewMode === "medium_icons" || viewMode === "large_icons") {
      const isLarge = viewMode === "large_icons";
      return (
        <div
          key={it.id}
          data-testid={`portal-catalog-item-${it.id}`}
          className={`p-3.5 rounded-3xl border flex flex-col justify-between gap-3 transition ${cardSurfaceClass}`}
        >
          <div className="space-y-2.5">
            <div className="relative">
              <ItemMediaControl
                size={isLarge ? "card_banner" : "tile_md"}
                canUpload={false}
                imageUrl={it.imageUrl}
                mediaGallery={it.mediaGallery}
                shortVideoUrl={it.shortVideoUrl}
                videoPosterUrl={it.videoPosterUrl}
                videoDurationSec={it.videoDurationSec}
                publicOnly
                sku={it.sku}
                itemName={it.titleAr}
                unitLabel={it.displayUnitLabel}
                priceLabel={`${priceFormatted} / ${it.displayUnitLabel}`}
                stockLabel={stockSummary}
                originLabel={originRegion}
                gradeLabel={it.gradeLabel}
              />
              <div className="absolute top-2 right-2 flex flex-wrap gap-1 pointer-events-none">
                {isAgricultureSectorCode(it.sectorType) && (
                  <span className="px-2 py-0.5 rounded-full bg-slate-950/75 text-white font-extrabold text-[10px] backdrop-blur-xs">
                    {AGRICULTURE_SECTOR_PROFILES[it.sectorType].arName}
                  </span>
                )}
                {offerMeta && (
                  <span
                    data-testid={`portal-special-offer-${it.id}`}
                    className="px-2 py-0.5 rounded-full bg-rose-600 text-white font-black text-[10px] shadow-xs"
                  >
                    🔥 {offerMeta.clearanceLabelAr || `-${offerMeta.discountPct}%`}
                  </span>
                )}
              </div>
              <span
                className={`absolute top-2 left-2 px-2 py-0.5 rounded-full text-[10px] font-extrabold backdrop-blur-xs ${resolveAvailabilityBadgeClass(
                  it.availabilityStatus
                )}`}
              >
                {it.availabilityLabelAr}
              </span>
            </div>

            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className={`font-black ${isLarge ? "text-base" : "text-sm"} leading-snug ${theme.headingText}`}>
                  {it.titleAr}
                </h3>
                {it.sku && (
                  <div className={`text-[10px] font-mono mt-0.5 ${theme.mutedText}`} dir="ltr">
                    {it.sku}
                  </div>
                )}
              </div>
              <div className="text-left shrink-0">
                <div className={`${isLarge ? "text-lg" : "text-sm"} font-black tabular-nums ${theme.priceText}`}>
                  {priceFormatted}
                </div>
                <div className={`text-[10px] ${theme.mutedText}`}>لكل {it.displayUnitLabel}</div>
              </div>
            </div>

            {/* Agricultural & Trading Metadata Badges */}
            <div className="flex flex-wrap gap-1.5 text-[10px] font-bold">
              <span className={`px-2 py-0.5 rounded-full inline-flex items-center gap-1 ${theme.chipGrade}`}>
                <Award className="w-3 h-3" />
                <span>{it.gradeLabel}</span>
              </span>
              <span className={`px-2 py-0.5 rounded-full inline-flex items-center gap-1 ${theme.chipUnit}`}>
                <Boxes className="w-3 h-3" />
                <span>{packagingLabel}</span>
              </span>
              {originRegion && (
                <span className={`px-2 py-0.5 rounded-full inline-flex items-center gap-1 ${theme.chipOrigin}`}>
                  <Globe2 className="w-3 h-3" />
                  <span>{originRegion}</span>
                </span>
              )}
              {it.remainingQty !== null && it.remainingQty !== undefined && (
                <span className={`px-2 py-0.5 rounded-full font-mono ${theme.chipNeutral}`}>
                  المخزون: <bdi dir="ltr">{fmtNum(it.remainingQty)}</bdi>
                </span>
              )}
            </div>

            {isLarge && (
              <div className={`flex flex-wrap gap-2 text-[11px] ${theme.mutedText}`}>
                <span>• {it.freshnessLabel}</span>
                {it.producerCompany && <span>• المنتج: {it.producerCompany}</span>}
                {Number(it.partialUnitPrice || 0) > 0 && (
                  <span className="font-bold">
                    • تجزئة ({it.partialUnitLabel || "مفرّق"}):{" "}
                    {formatMoney(Number(it.partialUnitPrice), it.currency)}
                  </span>
                )}
                {parsedOffer.cleanNote && <span>• {parsedOffer.cleanNote}</span>}
              </div>
            )}
          </div>

          <div className={`flex items-center justify-between gap-2 pt-2.5 border-t ${theme.dividerBorder}`}>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                step="any"
                min="0.5"
                disabled={isOut}
                aria-label="الكمية"
                value={qtyByItem[it.id] ?? "1"}
                onChange={(e) =>
                  setQtyByItem((prev) => ({ ...prev, [it.id]: e.target.value }))
                }
                className={`w-16 rounded-xl border px-2 py-1.5 font-mono font-bold text-center ${theme.inputClass}`}
              />
              {it.unitPrice > 0 && (
                <span className={`text-[11px] font-mono font-bold ${theme.priceText}`}>
                  = {fmtNum(estTotal)}
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={isOut}
              data-testid={`portal-catalog-add-${it.id}`}
              onClick={() => onAddToOrder(it, qtyVal)}
              className={`px-3.5 py-1.5 rounded-xl font-extrabold inline-flex items-center gap-1 transition disabled:opacity-40 ${theme.ctaButton}`}
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>{isOut ? "غير متوفر" : "إضافة للطلب"}</span>
            </button>
          </div>
        </div>
      );
    }

    // 4. Balanced Standard Card View (default)
    return (
      <div
        key={it.id}
        data-testid={`portal-catalog-item-${it.id}`}
        className={`p-4 rounded-2xl border space-y-3 transition ${cardSurfaceClass}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <ItemMediaControl
              size="lg"
              canUpload={false}
              imageUrl={it.imageUrl}
              mediaGallery={it.mediaGallery}
              shortVideoUrl={it.shortVideoUrl}
              videoPosterUrl={it.videoPosterUrl}
              videoDurationSec={it.videoDurationSec}
              publicOnly
              sku={it.sku}
              itemName={it.titleAr}
              unitLabel={it.displayUnitLabel}
              priceLabel={`${priceFormatted} / ${it.displayUnitLabel}`}
              stockLabel={stockSummary}
              originLabel={originRegion}
              gradeLabel={it.gradeLabel}
            />
            <div className="space-y-1.5 min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`font-black text-sm ${theme.headingText}`}>{it.titleAr}</span>
                {it.sku && (
                  <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded ${theme.chipNeutral}`} dir="ltr">
                    {it.sku}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {isAgricultureSectorCode(it.sectorType) && (
                  <span className={`px-2 py-0.5 rounded-full font-extrabold text-[10px] ${theme.chipNeutral}`}>
                    {AGRICULTURE_SECTOR_PROFILES[it.sectorType].arName}
                  </span>
                )}
                <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] inline-flex items-center gap-0.5 ${theme.chipGrade}`}>
                  <Award className="w-2.5 h-2.5" />
                  <span>{it.gradeLabel}</span>
                </span>
                <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${theme.chipUnit}`}>
                  {packagingLabel}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full font-extrabold text-[10px] ${resolveAvailabilityBadgeClass(
                    it.availabilityStatus
                  )}`}
                >
                  {it.availabilityLabelAr}
                </span>
                {originRegion && (
                  <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] inline-flex items-center gap-0.5 ${theme.chipOrigin}`}>
                    <Globe2 className="w-2.5 h-2.5" />
                    <span>{originRegion}</span>
                  </span>
                )}
                {offerMeta && (
                  <span
                    data-testid={`portal-special-offer-${it.id}`}
                    className="px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-200 font-black text-[10px]"
                  >
                    🔥 {offerMeta.clearanceLabelAr || `عرض خاص -${offerMeta.discountPct}%`}
                  </span>
                )}
                {it.remainingQty !== null && it.remainingQty !== undefined && (
                  <span className={`px-2 py-0.5 rounded-full font-mono font-bold text-[10px] ${theme.chipNeutral}`}>
                    المتاح بالمخزون: <bdi dir="ltr">{fmtNum(it.remainingQty)}</bdi>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="text-left shrink-0">
            {offerMeta && Number(offerMeta.originalUnitPrice) > it.unitPrice && (
              <div className="flex items-center justify-end gap-1.5 text-[10px] tabular-nums">
                <span className="line-through opacity-60">
                  {formatMoney(Number(offerMeta.originalUnitPrice), it.currency)}
                </span>
                <span className="px-1.5 py-0.2 rounded bg-rose-500/15 text-rose-600 font-extrabold">
                  -{offerMeta.discountPct}%
                </span>
              </div>
            )}
            <div className={`text-base font-black tabular-nums ${theme.priceText}`}>
              {priceFormatted}
            </div>
            <div className={`text-[10px] ${theme.mutedText}`}>لكل {it.displayUnitLabel}</div>
            {offerMeta && Number(offerMeta.bulkTierPrice || 0) > 0 && (
              <div className="text-[10px] font-bold text-amber-600 dark:text-amber-300 mt-0.5 tabular-nums">
                جملة (≥ {fmtNum(Number(offerMeta.bulkMinQty || 10))}):{" "}
                {formatMoney(Number(offerMeta.bulkTierPrice), it.currency)}
              </div>
            )}
            {Number(it.partialUnitPrice || 0) > 0 && (
              <div className="text-[10px] font-bold text-indigo-600 dark:text-indigo-300 mt-0.5 tabular-nums">
                تجزئة ({it.partialUnitLabel || "مفرّق"}):{" "}
                {formatMoney(Number(it.partialUnitPrice), it.currency)}
              </div>
            )}
          </div>
        </div>

        <div className={`flex flex-wrap gap-3 text-[11px] ${theme.mutedText}`}>
          <span className="font-bold">{it.freshnessLabel}</span>
          {it.producerCompany && (
            <span>
              المنتج: <strong className={theme.headingText}>{it.producerCompany}</strong>
            </span>
          )}
          {it.countryOfOrigin && (
            <span>
              بلد المنشأ: <strong className={theme.headingText}>{it.countryOfOrigin}</strong>
            </span>
          )}
          {it.productionDate && (
            <span>
              تاريخ الإنتاج:{" "}
              <bdi dir="ltr" className="font-mono">
                {String(it.productionDate).replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3 / $2 / $1")}
              </bdi>
            </span>
          )}
          {it.expiryDate && (
            <span>
              تاريخ الانتهاء:{" "}
              <bdi dir="ltr" className="font-mono text-rose-500 font-bold">
                {String(it.expiryDate).replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3 / $2 / $1")}
              </bdi>
            </span>
          )}
          {Number(it.taxRate || 0) > 0 && (
            <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] ${theme.chipNeutral}`}>
              الضريبة: {it.taxRate}%
            </span>
          )}
          {it.effectiveDateDmy && (
            <span>
              تاريخ القائمة: <bdi dir="ltr" className="font-mono">{it.effectiveDateDmy}</bdi>
            </span>
          )}
          {it.pickupLocation && (
            <span className="inline-flex items-center gap-1">
              <MapPin className="w-3 h-3 text-emerald-500" />
              استلام من: <strong className={theme.headingText}>{it.pickupLocation}</strong>
            </span>
          )}
          {parsedOffer.cleanNote && <span>• {parsedOffer.cleanNote}</span>}
        </div>

        <div className={`flex flex-wrap items-center justify-between gap-2 pt-2 border-t ${theme.dividerBorder}`}>
          <div className="flex items-center gap-2">
            <label className={`text-[11px] font-bold ${theme.mutedText}`}>الكمية:</label>
            <input
              type="number"
              step="any"
              min="0.5"
              disabled={isOut}
              value={qtyByItem[it.id] ?? "1"}
              onChange={(e) =>
                setQtyByItem((prev) => ({ ...prev, [it.id]: e.target.value }))
              }
              className={`w-20 rounded-xl border px-2.5 py-1.5 font-mono font-bold ${theme.inputClass}`}
            />
            <span className={`text-[11px] font-mono font-bold ${theme.priceText}`}>
              {it.unitPrice > 0 ? `= ${formatMoney(estTotal, it.currency)}` : ""}
            </span>
          </div>

          <button
            type="button"
            disabled={isOut}
            data-testid={`portal-catalog-add-${it.id}`}
            onClick={() => onAddToOrder(it, qtyVal)}
            className={`px-3.5 py-1.5 rounded-xl font-extrabold inline-flex items-center gap-1 transition disabled:opacity-40 ${theme.ctaButton}`}
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            <span>{isOut ? "غير متوفر" : "إضافة إلى الطلب"}</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4 text-xs" data-testid="client-catalog-pricing-board">
      {/* Statistics KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="card-surface rounded-2xl p-4">
          <div className="text-slate-500 font-bold">الأصناف المتوفرة اليوم</div>
          <div className="text-xl font-black text-emerald-600 mt-1 tabular-nums">
            {availableCount}
            {limitedCount > 0 && (
              <span className="text-xs font-bold text-amber-600 mr-2">
                (+ {limitedCount} محدود)
              </span>
            )}
          </div>
        </div>
        <div className="card-surface rounded-2xl p-4">
          <div className="text-slate-500 font-bold">الدرجات وأنواع الفرز</div>
          <div className="text-xl font-black text-indigo-600 mt-1 tabular-nums">
            {grades.length}
          </div>
        </div>
        <div className="card-surface rounded-2xl p-4">
          <div className="text-slate-500 font-bold">الأصناف المحددة لطلبك</div>
          <div className="text-xl font-black mt-1 tabular-nums">{activeOrderLines.length}</div>
        </div>
        <div className="card-surface rounded-2xl p-4">
          <div className="text-slate-500 font-bold">الإجمالي التقديري (= P × Q)</div>
          <div className="text-lg font-black text-emerald-700 dark:text-emerald-300 mt-1 tabular-nums">
            {activeOrderEstimatedTotal > 0 ? formatMoney(activeOrderEstimatedTotal) : "0 ريال"}
          </div>
        </div>
      </div>

      {/* Themed Multi-View Catalog Container */}
      <div className={`rounded-3xl p-4 sm:p-5 space-y-4 transition-colors ${theme.boardShell}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className={`text-base font-black flex items-center gap-1.5 ${theme.headingText}`}>
                <Sparkles className="w-4 h-4 text-emerald-500" />
                <span>قائمة الأصناف والفرز والأسعار المنشورة</span>
              </h2>
              <span className={`px-2.5 py-0.5 rounded-full font-extrabold text-[11px] ${theme.chipNeutral}`}>
                {boardStats?.latestFreshnessLabel || "قائمة أسعار اليوم"}
              </span>
              {boardStats?.latestEffectiveDateDmy && (
                <span className={`px-2 py-0.5 rounded-lg font-mono text-[11px] inline-flex items-center gap-1 ${theme.chipNeutral}`}>
                  <Calendar className="w-3 h-3 opacity-70" />
                  <bdi dir="ltr">{boardStats.latestEffectiveDateDmy}</bdi>
                </span>
              )}
            </div>
            {boardStats?.latestValidityNote && (
              <p className={`text-[11px] mt-1 ${theme.mutedText}`}>{boardStats.latestValidityNote}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="portal-cross-sector-marketplace-toggle"
              onClick={() => {
                if (browseMode === "TENANT") {
                  setBrowseMode("CROSS_SECTOR_MARKETPLACE");
                  void loadMarketplaceOffers(agriSectorFilter, sellerRoleFilter);
                } else {
                  setBrowseMode("TENANT");
                  if (
                    agriSectorFilter !== "ALL" &&
                    !tenantVisibleSectors.includes(agriSectorFilter)
                  ) {
                    setAgriSectorFilter("ALL");
                  }
                }
              }}
              className={`px-3 py-1.5 rounded-xl border font-extrabold inline-flex items-center gap-1 transition ${
                browseMode === "CROSS_SECTOR_MARKETPLACE"
                  ? "border-amber-600 bg-amber-600 text-white"
                  : theme.chipNeutral
              }`}
            >
              <span>
                {browseMode === "CROSS_SECTOR_MARKETPLACE"
                  ? "عرض أصناف المنشأة الحالية فقط"
                  : "تصفح السوق المفتوح لكل القطاعات والبائعين"}
              </span>
            </button>
            <button
              type="button"
              disabled={loading || marketplaceLoading}
              onClick={() => {
                if (browseMode === "CROSS_SECTOR_MARKETPLACE") {
                  void loadMarketplaceOffers(agriSectorFilter, sellerRoleFilter);
                } else {
                  onRefresh();
                }
              }}
              className={`px-3 py-1.5 rounded-xl border font-bold inline-flex items-center gap-1 ${theme.inputClass}`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading || marketplaceLoading ? "animate-spin" : ""}`} />
              <span>تحديث القائمة</span>
            </button>
            <button
              type="button"
              data-testid="portal-catalog-go-order-btn"
              onClick={onGoToOrder}
              className={`px-3.5 py-1.5 rounded-xl font-extrabold inline-flex items-center gap-1.5 shadow-sm ${theme.ctaButton}`}
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>استكمال تسجيل طلب ({activeOrderLines.length})</span>
              <ArrowRight className="w-3.5 h-3.5 rotate-180" />
            </button>
          </div>
        </div>

        {/* Multi-View & Multi-Theme Toolbar */}
        <div
          data-testid="portal-catalog-view-theme-bar"
          className={`flex flex-wrap items-center justify-between gap-2.5 p-2.5 rounded-2xl border ${theme.dividerBorder}`}
        >
          {/* 5-Mode View Switcher */}
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="نمط عرض الأصناف">
            <span className={`text-[11px] font-bold ml-1 ${theme.mutedText}`}>طريقة العرض:</span>
            {VIEW_MODE_OPTIONS.map(({ id, labelAr, titleAr, Icon }) => {
              const active = viewMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`portal-view-mode-${id}`}
                  title={titleAr}
                  onClick={() => handleSelectView(id)}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold inline-flex items-center gap-1 transition ${
                    active ? theme.ctaButton : theme.chipNeutral
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{labelAr}</span>
                </button>
              );
            })}
          </div>

          {/* 4-Palette Theme Switcher */}
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="سمة البطاقات">
            <span className={`text-[11px] font-bold inline-flex items-center gap-1 ml-1 ${theme.mutedText}`}>
              <Palette className="w-3.5 h-3.5" />
              <span>السمة:</span>
            </span>
            {(Object.keys(CATALOG_THEMES) as PortalCatalogThemeId[]).map((tKey) => {
              const tDef = CATALOG_THEMES[tKey];
              const active = themeId === tKey;
              return (
                <button
                  key={tKey}
                  type="button"
                  data-testid={`portal-theme-${tKey}`}
                  onClick={() => handleSelectTheme(tKey)}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-extrabold inline-flex items-center gap-1.5 border transition ${
                    active
                      ? "ring-2 ring-emerald-500 border-emerald-500 font-black " + theme.chipNeutral
                      : "opacity-80 hover:opacity-100 " + theme.chipNeutral
                  }`}
                >
                  <span className={`w-3 h-3 rounded-full border ${tDef.swatchClass}`} />
                  <span>{tDef.labelAr}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Cross-Sector Agricultural Browsing Filter Bar */}
        <div className="flex flex-wrap items-center gap-1.5" data-testid="portal-agri-sector-filters">
          <button
            type="button"
            onClick={() => setAgriSectorFilter("ALL")}
            className={`px-2.5 py-1 rounded-lg border text-[11px] font-extrabold transition ${
              agriSectorFilter === "ALL"
                ? "border-emerald-600 bg-emerald-600 text-white"
                : theme.chipNeutral
            }`}
          >
            {browseMode === "CROSS_SECTOR_MARKETPLACE" ? "كل القطاعات الزراعية (7)" : "كل قطاعات المنشأة"}
          </button>
          {(browseMode === "CROSS_SECTOR_MARKETPLACE"
            ? AGRICULTURE_SECTOR_CODES
            : tenantVisibleSectors
          ).map((sec) => (
            <button
              key={sec}
              type="button"
              onClick={() => setAgriSectorFilter(sec)}
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-extrabold transition ${
                agriSectorFilter === sec
                  ? "border-emerald-600 bg-emerald-600 text-white"
                  : theme.chipNeutral
              }`}
            >
              {AGRICULTURE_SECTOR_PROFILES[sec].arName}
            </button>
          ))}
          <button
            type="button"
            onClick={() =>
              setSaleModeFilter((prev) => (prev === "PARTIAL_OK" ? "ALL" : "PARTIAL_OK"))
            }
            className={`px-2.5 py-1 rounded-lg border text-[11px] font-extrabold transition ${
              saleModeFilter === "PARTIAL_OK"
                ? "border-indigo-600 bg-indigo-600 text-white"
                : theme.chipNeutral
            }`}
          >
            يدعم التجزئة
          </button>
          {browseMode === "CROSS_SECTOR_MARKETPLACE" && (
            <select
              value={sellerRoleFilter}
              onChange={(e) =>
                setSellerRoleFilter(e.target.value as "ALL" | MarketplaceParticipantRole)
              }
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold ${theme.inputClass}`}
            >
              <option value="ALL">كل البائعين والوكلاء</option>
              {(["BROKER", "TRADER", "PRODUCER", "TENANT"] as MarketplaceParticipantRole[]).map(
                (r) => (
                  <option key={r} value={r}>
                    {MARKETPLACE_PARTICIPANT_ROLE_LABELS[r].ar}
                  </option>
                )
              )}
            </select>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="بحث باسم الصنف، الرمز، المنشأ، أو الفرز..."
            className={`rounded-xl border px-3 py-2 ${theme.inputClass}`}
          />
          <select
            value={gradeFilter}
            onChange={(e) => setGradeFilter(e.target.value)}
            className={`rounded-xl border px-3 py-2 font-bold ${theme.inputClass}`}
          >
            <option value="ALL">جميع الدرجات والفرز ({grades.length})</option>
            {grades.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
          <select
            value={unitFilter}
            onChange={(e) => setUnitFilter(e.target.value)}
            className={`rounded-xl border px-3 py-2 font-bold ${theme.inputClass}`}
          >
            <option value="ALL">جميع الوحدات</option>
            {units.map((u) => (
              <option key={u.unitCode} value={u.unitCode}>
                {u.displayUnitLabel}
              </option>
            ))}
          </select>
          <select
            value={availFilter}
            onChange={(e) => setAvailFilter(e.target.value)}
            className={`rounded-xl border px-3 py-2 font-bold ${theme.inputClass}`}
          >
            <option value="ALL">كل حالات التوفر</option>
            <option value="AVAILABLE">متوفر الآن</option>
            <option value="LIMITED">كمية محدودة</option>
            <option value="UNAVAILABLE">غير متوفر</option>
          </select>
        </div>

        {browseMode === "CROSS_SECTOR_MARKETPLACE" ? (
          (() => {
            const qLower = searchQuery.trim().toLowerCase();
            const filteredMarketplace = marketplaceOffers.filter((o) => {
              if (agriSectorFilter !== "ALL" && o.sectorCode !== agriSectorFilter) return false;
              if (sellerRoleFilter !== "ALL" && o.sellerRole !== sellerRoleFilter) return false;
              if (saleModeFilter === "PARTIAL_OK" && !o.allowsPartial) return false;
              if (availFilter !== "ALL" && o.availabilityStatus !== availFilter) return false;
              if (qLower) {
                const hit =
                  o.itemNameAr.toLowerCase().includes(qLower) ||
                  o.sellerDisplayName.toLowerCase().includes(qLower) ||
                  (o.countryOfOrigin || "").toLowerCase().includes(qLower) ||
                  (o.pickupLocation || "").toLowerCase().includes(qLower);
                if (!hit) return false;
              }
              return true;
            });

            if (marketplaceLoading) {
              return (
                <div className={`p-8 text-center font-bold ${theme.mutedText}`}>
                  جاري تحميل عروض البائعين والوكلاء عبر جميع القطاعات الزراعية...
                </div>
              );
            }

            if (filteredMarketplace.length === 0) {
              return (
                <div className={`p-8 rounded-2xl border border-dashed ${theme.dividerBorder} text-center space-y-2`}>
                  <PackageCheck className="w-8 h-8 opacity-50 mx-auto" />
                  <div className={`font-bold ${theme.mutedText}`}>
                    لا توجد عروض منشورة مطابقة في السوق المفتوح حالياً.
                  </div>
                </div>
              );
            }

            return (
              <div className={gridContainerClass} data-testid="portal-cross-sector-offers-grid">
                {filteredMarketplace.map((offer) => {
                  const prof = AGRICULTURE_SECTOR_PROFILES[offer.sectorCode];
                  const isCurrentSeller =
                    Boolean(tenantSlug) &&
                    (offer.sellerTenantSlug === tenantSlug || offer.sellerTenantId === tenantSlug);
                  const matchedLocalBoardItem = isCurrentSeller
                    ? boardItems.find((b) => b.id === offer.offerId)
                    : undefined;
                  const targetPortalHref =
                    offer.tenantUrl
                      ? `${offer.tenantUrl.replace(/\/+$/, "")}/client/portal`
                      : offer.sellerTenantSlug && offer.sellerTenantSlug !== "default"
                      ? `/client/portal?slug=${encodeURIComponent(offer.sellerTenantSlug)}`
                      : "/client/portal";
                  const priceLabel =
                    offer.unitPrice > 0
                      ? formatMoney(offer.unitPrice, offer.currency)
                      : "حسب الاتفاق";
                  const mediaSize =
                    viewMode === "small_icons"
                      ? "tile_sm"
                      : viewMode === "medium_icons"
                      ? "tile_md"
                      : viewMode === "large_icons"
                      ? "card_banner"
                      : "md";
                  const isVerticalTile =
                    viewMode === "small_icons" ||
                    viewMode === "medium_icons" ||
                    viewMode === "large_icons";

                  return (
                    <div
                      key={`${offer.sellerTenantId}:${offer.offerId}`}
                      className={`p-3.5 rounded-2xl border transition flex flex-col justify-between gap-2.5 ${theme.itemCard}`}
                    >
                      <div className={isVerticalTile ? "space-y-2" : "flex items-start justify-between gap-3"}>
                        <div className={isVerticalTile ? "space-y-2" : "flex items-start gap-3 min-w-0 flex-1"}>
                          <ItemMediaControl
                            size={mediaSize}
                            canUpload={false}
                            imageUrl={offer.imageUrl}
                            mediaGallery={offer.mediaGallery}
                            shortVideoUrl={offer.shortVideoUrl}
                            videoPosterUrl={offer.videoPosterUrl}
                            videoDurationSec={offer.videoDurationSec}
                            publicOnly
                            sku={offer.sku}
                            itemName={offer.itemNameAr}
                            unitLabel={offer.unitLabelAr}
                            priceLabel={`${priceLabel} / ${offer.unitLabelAr}`}
                            originLabel={offer.countryOfOrigin || offer.pickupLocation}
                            gradeLabel={offer.gradeLabel}
                          />
                          <div className="space-y-1 min-w-0">
                            <div className={`font-black text-sm ${theme.headingText}`}>
                              {offer.itemNameAr}
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                              <span className={`px-2 py-0.5 rounded-full font-extrabold text-[10px] ${theme.chipNeutral}`}>
                                {prof?.arName || offer.sectorCode}
                              </span>
                              <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${theme.chipOrigin}`}>
                                {offer.sellerDisplayName} ·{" "}
                                {MARKETPLACE_PARTICIPANT_ROLE_LABELS[offer.sellerRole]?.ar ||
                                  offer.sellerRole}
                              </span>
                              {offer.gradeLabel && (
                                <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${theme.chipGrade}`}>
                                  {offer.gradeLabel}
                                </span>
                              )}
                              {offer.allowsPartial && (
                                <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${theme.chipUnit}`}>
                                  جملة + تجزئة
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        <div className="text-left shrink-0">
                          <div className={`text-sm font-black tabular-nums ${theme.priceText}`}>
                            {priceLabel}
                          </div>
                          <div className={`text-[10px] ${theme.mutedText}`}>لكل {offer.unitLabelAr}</div>
                        </div>
                      </div>

                      <div className={`flex items-center justify-between gap-2 pt-2 border-t ${theme.dividerBorder} text-[11px]`}>
                        <span className={`truncate ${theme.mutedText}`}>
                          {offer.countryOfOrigin || offer.pickupLocation
                            ? `المنشأ/الاستلام: ${offer.countryOfOrigin || offer.pickupLocation}`
                            : `الحالة: ${offer.availabilityStatus}`}
                        </span>
                        {matchedLocalBoardItem ? (
                          <button
                            type="button"
                            onClick={() => onAddToOrder(matchedLocalBoardItem, 1)}
                            className={`px-3 py-1 rounded-xl font-extrabold inline-flex items-center gap-1 shrink-0 ${theme.ctaButton}`}
                          >
                            <ShoppingCart className="w-3 h-3" />
                            <span>إضافة للطلب</span>
                          </button>
                        ) : (
                          <a
                            href={targetPortalHref}
                            className={`px-3 py-1 rounded-xl font-extrabold inline-flex items-center gap-1 shrink-0 ${theme.chipNeutral}`}
                          >
                            <span>فتح بوابة البائع</span>
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()
        ) : filteredItems.length === 0 ? (
          <div className={`p-8 rounded-2xl border border-dashed ${theme.dividerBorder} text-center space-y-3`}>
            <PackageCheck className="w-8 h-8 opacity-50 mx-auto" />
            <div className={`font-bold ${theme.mutedText}`}>
              {boardItems.length === 0
                ? "لم تقم المنشأة بنشر أصناف تسعيرة عامة حالياً."
                : "لا توجد أصناف مطابقة للفلاتر المحددة."}
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {boardItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setGradeFilter("ALL");
                    setUnitFilter("ALL");
                    setAvailFilter("ALL");
                    setAgriSectorFilter("ALL");
                    setSaleModeFilter("ALL");
                  }}
                  className={`px-3 py-1.5 rounded-xl border font-bold inline-flex items-center gap-1 ${theme.inputClass}`}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>إعادة ضبط الفلاتر</span>
                </button>
              )}
              <button
                type="button"
                onClick={onGoToOrder}
                className={`px-4 py-1.5 rounded-xl font-extrabold ${theme.ctaButton}`}
              >
                تسجيل طلب حر مباشرة
              </button>
            </div>
          </div>
        ) : (
          <div className={gridContainerClass}>
            {filteredItems.map((it) => renderTenantCatalogItem(it))}
          </div>
        )}
      </div>
    </div>
  );
}
