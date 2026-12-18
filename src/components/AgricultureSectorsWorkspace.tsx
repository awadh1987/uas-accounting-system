"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bell,
  Bot,
  Boxes,
  Calculator,
  CheckCircle2,
  Droplets,
  Leaf,
  Lock,
  Plus,
  ReceiptText,
  RefreshCw,
  ScanText,
  Send,
  ShieldCheck,
  Sprout,
  Tag,
  ThermometerSnowflake,
  Truck,
  Unlock,
  Users,
  Wallet,
  Warehouse,
} from "lucide-react";
import ItemMediaControl from "@/components/ItemMediaControl";
import { parseMediaGalleryJson } from "@/lib/itemMediaTypes";
import { safeFetchJson } from "@/lib/apiClient";
import { fmtNum } from "@/lib/formulas";
import {
  AGRICULTURE_SECTOR_PROFILES,
  DAIRY_STAGE_LABELS,
  LIVESTOCK_SPECIES_LABELS,
  STORAGE_CLIMATE_LABELS,
  TENANT_BUSINESS_TYPE_LABELS,
  YEMENI_AGRI_UNITS,
  type AgricultureSectorCode,
  type LivestockSpecies,
  type SectorProfileDefinition,
  type StorageClimateType,
  type TenantBusinessType,
} from "@/lib/agriculture/agriSectorEngine";
import {
  DISPATCH_STATUS_LABELS,
  FACILITY_KIND_LABELS,
  PRODUCER_ROLE_LABELS,
  SECTOR_ALLOWED_PRODUCER_ROLES,
  SECTOR_DEFAULT_FACILITY_KIND,
  SUBUNIT_KIND_LABELS,
  type DispatchManifestStatus,
  type DispatchOriginKind,
  type ProducerRole,
  type ProductionFacilityKind,
  type ProductionSubUnitKind,
} from "@/lib/agriculture/agriPhase2Engine";
import type {
  ClaimDisposition,
  ClaimType,
  PricingTierRule,
  SectorOperationalAlert,
  SpecialOfferKind,
  TieredPriceEvaluation,
} from "@/lib/agriculture/agriPhase3Engine";
import type { AgriOcrExtractionResult } from "@/lib/agriculture/agriCopilotOcrEngine";

type WorkspaceSubTab =
  | "lots"
  | "producers"
  | "advances"
  | "trading_dispatch"
  | "pricing_claims"
  | "alerts_copilot_ocr";

interface SectorOperationsPayload {
  sectorCode: AgricultureSectorCode;
  profile: SectorProfileDefinition;
  ledgerScope: { costCenterId: string | null; costCenterCode: string; glScope: string };
  warehouses: Array<{
    id: string;
    code: string;
    nameAr: string;
    meta: { climateType: StorageClimateType; warehouseTier: string };
  }>;
  items: Array<{
    id: string;
    sku: string;
    imageUrl?: string | null;
    mediaGalleryJson?: string | null;
    shortVideoUrl?: string | null;
    videoPosterUrl?: string | null;
    videoDurationSec?: number | null;
    grade?: string | null;
    origin?: string | null;
    nameAr: string;
    wholesalePrice: number;
    totalBaseQty: number;
    baseUnit?: { code: string; nameAr: string };
  }>;
  lots: Array<{
    id: string;
    lotNumber: string;
    itemId: string | null;
    warehouseId: string | null;
    gradeLabel: string;
    initialQuantity: number;
    currentQuantity: number;
    shrinkageCount: number;
    unitCost: number;
    receivedDate: string;
    meta: {
      climateType?: StorageClimateType;
      unitCode?: string;
      expiresAt?: string | null;
      species?: LivestockSpecies;
      headCount?: number;
      liveWeightKg?: number;
      quarantinedHeads?: number;
      dairyStage?: string;
      chillerTempC?: number;
    };
  }>;
}

interface ProducerView {
  id: string;
  code: string;
  nameAr: string;
  phone: string;
  producerRole: ProducerRole;
  regionAr: string;
  commissionPct: number;
  facilitiesCount: number;
  openAdvancesTotal: number;
}

interface FacilityView {
  id: string;
  code: string;
  nameAr: string;
  facilityKind: ProductionFacilityKind;
  ownerProducerNameAr: string | null;
  regionAr: string;
  subUnits: Array<{
    id: string;
    code: string;
    nameAr: string;
    subUnitKind: ProductionSubUnitKind;
  }>;
  cycles: Array<{
    id: string;
    cycleNumber: number;
    name: string;
    isLocked: boolean;
  }>;
}

interface AdvanceView {
  id: string;
  advanceNumber: string;
  producerId: string;
  producerNameAr: string;
  harvestName: string | null;
  advanceKind: "CASH" | "INKIND_INPUTS";
  amount: number;
  settledAmount: number;
  remainingAmount: number;
  status: string;
  createdAt: string;
}

interface SettlementView {
  id: string;
  settlementNumber: string;
  producerNameAr: string;
  harvestName: string | null;
  grossAmount: number;
  commissionAmount: number;
  advancesDeducted: number;
  finalNetPayout: number;
  createdAt: string;
}

interface DispatchManifestView {
  id: string;
  dispatchNumber: string;
  driverName: string | null;
  vehicleInfo: string | null;
  tripStatus: DispatchManifestStatus;
  manifest: {
    originKind: DispatchOriginKind;
    destinationMarketAr: string;
    harvestCycleId?: string | null;
    harvestName?: string | null;
    lines: Array<{ itemNameAr: string; quantity: number; unitCode: string }>;
  } | null;
}

interface BuyerTradeView {
  id: string;
  invoiceNumber: string;
  customerNameAr: string;
  totalAmount: number;
  status: string;
}

interface SpecialOfferView {
  id: string;
  offerCode: string;
  offerKind: SpecialOfferKind;
  titleAr: string;
  unitCode: string;
  originalUnitPrice: number;
  discountPct: number;
  offerUnitPrice: number;
  bulkTierPrice: number;
  bulkMinQty: number;
  partialUnitPrice: number;
  expiresAt: string | null;
}

interface StoredClaimView {
  id: string;
  claimNumber: string;
  claimType: ClaimType;
  counterpartyKind: "BUYER" | "PRODUCER";
  counterpartyNameAr: string;
  claimedQty: number;
  unitCode: string;
  approvedAmount: number;
  disposition: ClaimDisposition;
  documentNumber: string | null;
  reasonAr: string;
  createdAt: string;
}

interface CopilotReplyView {
  allowed: boolean;
  lang: "ar" | "en";
  answer: string;
  metricsSummary: Array<{ label: string; value: string }>;
  suggestedActions: string[];
}

interface AgricultureSectorsWorkspaceProps {
  externalSector?: AgricultureSectorCode;
  readOnly?: boolean;
  onRefreshState?: () => Promise<void>;
  onToast?: (msg: string) => void;
}

export function AgricultureSectorsWorkspace({
  externalSector,
  readOnly = false,
  onRefreshState,
  onToast,
}: AgricultureSectorsWorkspaceProps) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadingStarterCatalog, setLoadingStarterCatalog] = useState(false);
  const [subTab, setSubTab] = useState<WorkspaceSubTab>("lots");
  const [enabledSectors, setEnabledSectors] = useState<AgricultureSectorCode[]>([]);
  const [activeSector, setActiveSector] = useState<AgricultureSectorCode>("QAT");
  const [tenantType, setTenantType] = useState<TenantBusinessType>("INTEGRATED_AGRI_ENTERPRISE");
  const [isSpecializedSingle, setIsSpecializedSingle] = useState(false);
  const [statsBySector, setStatsBySector] = useState<
    Record<
      string,
      {
        warehousesCount: number;
        itemsCount: number;
        openLotsCount: number;
        totalBaseStock: number;
        livestockHeads: number;
        dairyLiters: number;
        ledgerCostCenterCode: string;
      }
    >
  >({});
  const [opsData, setOpsData] = useState<SectorOperationsPayload | null>(null);

  // Phase 2 State
  const [producers, setProducers] = useState<ProducerView[]>([]);
  const [facilities, setFacilities] = useState<FacilityView[]>([]);
  const [treasuries, setTreasuries] = useState<Array<{ id: string; code: string; nameAr: string; balance: number }>>([]);
  const [advances, setAdvances] = useState<AdvanceView[]>([]);
  const [settlements, setSettlements] = useState<SettlementView[]>([]);
  const [manifests, setManifests] = useState<DispatchManifestView[]>([]);
  const [trades, setTrades] = useState<BuyerTradeView[]>([]);

  // Phase 3 State: Pricing Tiers, Special Offers, Claims/Returns, Alerts, Copilot & OCR
  const [pricingTiers, setPricingTiers] = useState<PricingTierRule[]>([]);
  const [specialOffers, setSpecialOffers] = useState<SpecialOfferView[]>([]);
  const [quoteMode, setQuoteMode] = useState<"BULK" | "PARTIAL">("BULK");
  const [quoteQty, setQuoteQty] = useState("25");
  const [quoteUnitCode, setQuoteUnitCode] = useState("ALAQIYAH");
  const [quoteItemId, setQuoteItemId] = useState("");
  const [quoteResult, setQuoteResult] = useState<TieredPriceEvaluation | null>(null);
  const [offerTitleAr, setOfferTitleAr] = useState("");
  const [offerLotId, setOfferLotId] = useState("");
  const [offerKind, setOfferKind] = useState<SpecialOfferKind>("SAME_DAY_QAT_CLEARANCE");
  const [offerDiscountPct, setOfferDiscountPct] = useState("20");
  const [claims, setClaims] = useState<StoredClaimView[]>([]);
  const [claimsSummary, setClaimsSummary] = useState({
    totalBuyerRefundsAndCredits: 0,
    totalProducerDeductions: 0,
  });
  const [claimPartyKind, setClaimPartyKind] = useState<"BUYER" | "PRODUCER">("BUYER");
  const [claimType, setClaimType] = useState<ClaimType>("QUALITY_SPOILAGE_CLAIM");
  const [claimDisposition, setClaimDisposition] = useState<ClaimDisposition>("FINANCIAL_ONLY");
  const [claimCounterpartyName, setClaimCounterpartyName] = useState("مشتري السوق");
  const [claimProducerId, setClaimProducerId] = useState("");
  const [claimLotId, setClaimLotId] = useState("");
  const [claimQty, setClaimQty] = useState("2");
  const [claimAmount, setClaimAmount] = useState("15000");
  const [claimReasonAr, setClaimReasonAr] = useState("تلف أو نقص في الوزن عند الفحص");
  const [sectorAlerts, setSectorAlerts] = useState<SectorOperationalAlert[]>([]);
  const [copilotLang, setCopilotLang] = useState<"ar" | "en">("ar");
  const [copilotPrompt, setCopilotPrompt] = useState("");
  const [copilotReply, setCopilotReply] = useState<CopilotReplyView | null>(null);
  const [ocrTextInput, setOcrTextInput] = useState(
    "تذكرة وزن رقم WB-704 | قات صوطي | الوزن القائم 120 كجم | الفارغ 10 كجم | صافي الوزن 110 كجم | سعر الكيلو 4500 ريال"
  );
  const [ocrExtraction, setOcrExtraction] = useState<AgriOcrExtractionResult | null>(null);
  const [ocrCycleId, setOcrCycleId] = useState("");

  // Lot Intake Form State
  const [itemNameAr, setItemNameAr] = useState("");
  const [unitCode, setUnitCode] = useState("ALAQIYAH");
  const [quantity, setQuantity] = useState("10");
  const [unitPrice, setUnitPrice] = useState("5000");
  const [climateType, setClimateType] = useState<StorageClimateType>("SHADED_VENTILATED");
  const [expiresAt, setExpiresAt] = useState("");
  const [partialMarkupPct, setPartialMarkupPct] = useState("5");

  // Livestock Intake State
  const [species, setSpecies] = useState<LivestockSpecies>("SHEEP");
  const [headCount, setHeadCount] = useState("20");
  const [liveWeightKg, setLiveWeightKg] = useState("900");
  const [mortalityHeads, setMortalityHeads] = useState("0");
  const [quarantinedHeads, setQuarantinedHeads] = useState("0");

  // Dairy Intake & Conversion State
  const [milkLiters, setMilkLiters] = useState("500");
  const [chillerTempC, setChillerTempC] = useState("4.0");
  const [yieldRatio, setYieldRatio] = useState("0.45");
  const [spoilageLiters, setSpoilageLiters] = useState("0");

  // FEFO & Shrinkage State
  const [fefoItemId, setFefoItemId] = useState("");
  const [fefoQty, setFefoQty] = useState("5");
  const [selectedLotId, setSelectedLotId] = useState("");
  const [shrinkageKg, setShrinkageKg] = useState("1");

  // Producer & Facility Forms State
  const [prodNameAr, setProdNameAr] = useState("");
  const [prodPhone, setProdPhone] = useState("777000111");
  const [prodRegion, setProdRegion] = useState("");
  const [prodCommPct, setProdCommPct] = useState("5");
  const [prodRole, setProdRole] = useState<ProducerRole>("QAT_FARMER");
  const [facNameAr, setFacNameAr] = useState("");
  const [facProducerId, setFacProducerId] = useState("");
  const [facKind, setFacKind] = useState<ProductionFacilityKind>("QAT_FARM");
  const [subFacilityId, setSubFacilityId] = useState("");
  const [subUnitKind, setSubUnitKind] = useState<ProductionSubUnitKind>("PLOT");
  const [subUnitNameAr, setSubUnitNameAr] = useState("");

  // Advances & Settlements Form State
  const [finProducerId, setFinProducerId] = useState("");
  const [finCycleId, setFinCycleId] = useState("");
  const [finTreasuryId, setFinTreasuryId] = useState("");
  const [advAmount, setAdvAmount] = useState("50000");
  const [advKind, setAdvKind] = useState<"CASH" | "INKIND_INPUTS">("CASH");
  const [stlGrossAmount, setStlGrossAmount] = useState("250000");
  const [stlCommPct, setStlCommPct] = useState("5");
  const [stlTransport, setStlTransport] = useState("5000");
  const [stlLoss, setStlLoss] = useState("0");
  const [stlPayoutNow, setStlPayoutNow] = useState(true);

  // Buyer Trading & Dispatch Manifest Form State
  const [tradeItemId, setTradeItemId] = useState("");
  const [tradeMode, setTradeMode] = useState<"BULK" | "PARTIAL">("BULK");
  const [tradeUnitCode, setTradeUnitCode] = useState("ALAQIYAH");
  const [tradeQty, setTradeQty] = useState("10");
  const [tradeBuyerName, setTradeBuyerName] = useState("تاجر سوق الجملة");
  const [tradeBuyerPhone, setTradeBuyerPhone] = useState("771112233");
  const [dspOriginKind, setDspOriginKind] = useState<DispatchOriginKind>("FIELD_PLOT");
  const [dspMarketAr, setDspMarketAr] = useState("سوق القات المركزي");
  const [dspDriverName, setDspDriverName] = useState("سائق التوصيل");
  const [dspVehicleInfo, setDspVehicleInfo] = useState("هايلكس مبرد");
  const [dspItemNameAr, setDspItemNameAr] = useState("");
  const [dspQty, setDspQty] = useState("20");
  const [dspCycleId, setDspCycleId] = useState("");

  const notify = useCallback((m: string) => onToast?.(m), [onToast]);

  const syncSectorFormDefaults = useCallback((sector: AgricultureSectorCode) => {
    const prof = AGRICULTURE_SECTOR_PROFILES[sector];
    setUnitCode(prof.defaultUnits[0] || "KG");
    setTradeUnitCode(prof.defaultUnits[0] || "KG");
    setClimateType(prof.allowedStorageClimates[0] || "SHADED_VENTILATED");
    setProdRole(SECTOR_ALLOWED_PRODUCER_ROLES[sector][0]);
    setFacKind(SECTOR_DEFAULT_FACILITY_KIND[sector]);
    setSubUnitKind(
      sector === "LIVESTOCK"
        ? "LIVESTOCK_PEN"
        : sector === "DAIRY"
          ? "MILK_CHILLER_TANK"
          : "PLOT"
    );
    setDspOriginKind(
      sector === "LIVESTOCK"
        ? "LIVESTOCK_PEN"
        : sector === "DAIRY"
          ? "MILK_INTAKE_TANK"
          : "FIELD_PLOT"
    );
    setQuoteUnitCode(prof.defaultUnits[0] || "KG");
    setOfferKind(sector === "QAT" ? "SAME_DAY_QAT_CLEARANCE" : "FRESH_HARVEST_PROMO");
    setQuoteResult(null);
    setOcrExtraction(null);
  }, []);

  const loadSectorOps = useCallback(async (sector: AgricultureSectorCode) => {
    const enc = encodeURIComponent(sector);
    const [opsRes, prodRes, advRes, tdRes, priceRes, claimRes, alertRes, copRes] = await Promise.all([
      safeFetchJson<{ success?: boolean } & SectorOperationsPayload>(
        `/api/agriculture/operations?sector=${enc}`,
        { cache: "no-store" }
      ),
      safeFetchJson<{
        success?: boolean;
        producers?: ProducerView[];
        facilities?: FacilityView[];
        treasuries?: Array<{ id: string; code: string; nameAr: string; balance: number }>;
      }>(`/api/agriculture/producers?sector=${enc}`, { cache: "no-store" }),
      safeFetchJson<{
        success?: boolean;
        advances?: AdvanceView[];
        settlements?: SettlementView[];
      }>(`/api/agriculture/advances-settlements?sector=${enc}`, { cache: "no-store" }),
      safeFetchJson<{
        success?: boolean;
        manifests?: DispatchManifestView[];
        trades?: BuyerTradeView[];
      }>(`/api/agriculture/trading-dispatch?sector=${enc}`, { cache: "no-store" }),
      safeFetchJson<{
        success?: boolean;
        tiers?: PricingTierRule[];
        specialOffers?: SpecialOfferView[];
      }>(`/api/agriculture/pricing-offers?sector=${enc}`, { cache: "no-store" }),
      safeFetchJson<{
        success?: boolean;
        claims?: StoredClaimView[];
        summary?: { totalBuyerRefundsAndCredits: number; totalProducerDeductions: number };
      }>(`/api/agriculture/claims-returns?sector=${enc}`, { cache: "no-store" }),
      safeFetchJson<{
        success?: boolean;
        alerts?: SectorOperationalAlert[];
      }>(`/api/agriculture/alerts?sector=${enc}`, { cache: "no-store" }),
      safeFetchJson<{ success?: boolean } & CopilotReplyView>(
        `/api/agriculture/copilot?sector=${enc}&lang=ar`,
        { cache: "no-store" }
      ),
    ]);

    if (opsRes.ok && opsRes.data?.success) {
      setOpsData(opsRes.data);
      if (opsRes.data.items.length > 0) {
        setFefoItemId(opsRes.data.items[0].id);
        setTradeItemId(opsRes.data.items[0].id);
        setQuoteItemId(opsRes.data.items[0].id);
      }
      if (opsRes.data.lots.length > 0) {
        setSelectedLotId(opsRes.data.lots[0].id);
        setOfferLotId(opsRes.data.lots[0].id);
        setClaimLotId(opsRes.data.lots[0].id);
      }
    }
    if (prodRes.ok && prodRes.data?.success) {
      const pList = prodRes.data.producers || [];
      const fList = prodRes.data.facilities || [];
      const tList = prodRes.data.treasuries || [];
      setProducers(pList);
      setFacilities(fList);
      setTreasuries(tList);
      if (pList.length > 0) {
        setFacProducerId((prev) => prev || pList[0].id);
        setFinProducerId((prev) => prev || pList[0].id);
        setClaimProducerId((prev) => prev || pList[0].id);
      }
      if (fList.length > 0) {
        setSubFacilityId((prev) => prev || fList[0].id);
        if (fList[0].cycles.length > 0) {
          setFinCycleId((prev) => prev || fList[0].cycles[0].id);
          setDspCycleId((prev) => prev || fList[0].cycles[0].id);
          setOcrCycleId((prev) => prev || fList[0].cycles[0].id);
        }
      }
      if (tList.length > 0) {
        setFinTreasuryId((prev) => prev || tList[0].id);
      }
    }
    if (advRes.ok && advRes.data?.success) {
      setAdvances(advRes.data.advances || []);
      setSettlements(advRes.data.settlements || []);
    }
    if (tdRes.ok && tdRes.data?.success) {
      setManifests(tdRes.data.manifests || []);
      setTrades(tdRes.data.trades || []);
    }
    if (priceRes.ok && priceRes.data?.success) {
      setPricingTiers(priceRes.data.tiers || []);
      setSpecialOffers(priceRes.data.specialOffers || []);
    }
    if (claimRes.ok && claimRes.data?.success) {
      setClaims(claimRes.data.claims || []);
      if (claimRes.data.summary) setClaimsSummary(claimRes.data.summary);
    }
    if (alertRes.ok && alertRes.data?.success) {
      setSectorAlerts(alertRes.data.alerts || []);
    }
    if (copRes.ok && copRes.data?.success) {
      setCopilotReply(copRes.data);
    }
  }, []);

  const loadSectors = useCallback(
    async (preferredSector?: AgricultureSectorCode) => {
      setLoading(true);
      try {
        const res = await safeFetchJson<{
          success?: boolean;
          scope?: {
            businessType: TenantBusinessType;
            isSpecializedSingleSector: boolean;
            allowedSectors: AgricultureSectorCode[];
          };
          statsBySector?: typeof statsBySector;
        }>("/api/agriculture/sectors", { cache: "no-store" });
        if (res.ok && res.data?.scope) {
          const allowed = res.data.scope.allowedSectors;
          setEnabledSectors(allowed);
          setTenantType(res.data.scope.businessType);
          setIsSpecializedSingle(res.data.scope.isSpecializedSingleSector);
          if (res.data.statsBySector) setStatsBySector(res.data.statsBySector);
          const nextSec =
            preferredSector && allowed.includes(preferredSector)
              ? preferredSector
              : allowed[0] || "QAT";
          setActiveSector(nextSec);
          syncSectorFormDefaults(nextSec);
          await loadSectorOps(nextSec);
        }
      } finally {
        setLoading(false);
      }
    },
    [loadSectorOps, syncSectorFormDefaults]
  );

  const externalSectorRef = useRef(externalSector);
  const prevExternalSectorRef = useRef<AgricultureSectorCode | undefined>(externalSector);

  useEffect(() => {
    externalSectorRef.current = externalSector;
  }, [externalSector]);

  useEffect(() => {
    let active = true;
    safeFetchJson<{
      success?: boolean;
      scope?: {
        businessType: TenantBusinessType;
        isSpecializedSingleSector: boolean;
        allowedSectors: AgricultureSectorCode[];
      };
      statsBySector?: typeof statsBySector;
    }>("/api/agriculture/sectors", { cache: "no-store" })
      .then((res) => {
        if (!active || !res.ok || !res.data?.scope) return;
        const allowed = res.data.scope.allowedSectors;
        setEnabledSectors(allowed);
        setTenantType(res.data.scope.businessType);
        setIsSpecializedSingle(res.data.scope.isSpecializedSingleSector);
        if (res.data.statsBySector) setStatsBySector(res.data.statsBySector);
        const preferred = externalSectorRef.current;
        const nextSec =
          preferred && allowed.includes(preferred)
            ? preferred
            : allowed[0] || "QAT";
        setActiveSector(nextSec);
        syncSectorFormDefaults(nextSec);
        return loadSectorOps(nextSec);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [loadSectorOps, syncSectorFormDefaults]);

  const handleSelectSector = useCallback(
    async (sector: AgricultureSectorCode) => {
      setActiveSector(sector);
      setFacProducerId("");
      setFinProducerId("");
      setFinCycleId("");
      setSubFacilityId("");
      setDspCycleId("");
      setOfferLotId("");
      setClaimLotId("");
      setClaimProducerId("");
      setOcrCycleId("");
      syncSectorFormDefaults(sector);
      await loadSectorOps(sector);
    },
    [loadSectorOps, syncSectorFormDefaults]
  );

  useEffect(() => {
    if (!externalSector || enabledSectors.length === 0) return;
    if (!enabledSectors.includes(externalSector)) return;
    if (prevExternalSectorRef.current === externalSector) return;
    prevExternalSectorRef.current = externalSector;
    let active = true;
    Promise.resolve().then(() => {
      if (active) void handleSelectSector(externalSector);
    });
    return () => {
      active = false;
    };
  }, [externalSector, enabledSectors, handleSelectSector]);

  async function runQuoteTieredPrice() {
    setBusy(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        quote?: TieredPriceEvaluation;
        error?: string;
      }>("/api/agriculture/pricing-offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "QUOTE_TIERED_PRICE",
          sectorCode: activeSector,
          saleMode: quoteMode,
          quantity: Number(quoteQty),
          unitCode: quoteUnitCode,
          itemId: quoteItemId || undefined,
          baseUnitPricePerBase: quoteItemId ? undefined : 5000,
        }),
      });
      if (!res.ok || !res.data?.success || !res.data.quote) {
        notify(res.data?.error || "تعذر احتساب شريحة التسعير");
        return;
      }
      setQuoteResult(res.data.quote);
    } finally {
      setBusy(false);
    }
  }

  async function runCopilotQuery() {
    setBusy(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; error?: string } & CopilotReplyView>(
        "/api/agriculture/copilot",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sectorCode: activeSector,
            lang: copilotLang,
            prompt: copilotPrompt.trim() || (copilotLang === "en" ? "sector summary" : "ملخص القطاع"),
          }),
        }
      );
      if (!res.ok || !res.data?.success) {
        notify(res.data?.error || "تعذر الاستعلام من المساعد الذكي");
        return;
      }
      setCopilotReply(res.data);
    } finally {
      setBusy(false);
    }
  }

  async function runOcrExtract() {
    if (!ocrTextInput.trim()) return;
    setBusy(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        extraction?: AgriOcrExtractionResult;
        error?: string;
      }>("/api/agriculture/ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "EXTRACT",
          sectorCode: activeSector,
          ocrText: ocrTextInput,
          harvestCycleId: ocrCycleId || undefined,
        }),
      });
      if (!res.ok || !res.data?.success || !res.data.extraction) {
        notify(res.data?.error || "تعذر استخراج بيانات التذكرة");
        return;
      }
      setOcrExtraction(res.data.extraction);
      notify("✅ تم استخراج بيانات تذكرة الميزان للمراجعة قبل الترحيل");
    } finally {
      setBusy(false);
    }
  }

  // Sector switch handler is defined above via useCallback

  async function runApiPost(
    endpoint: string,
    payload: Record<string, unknown>,
    successMsg: string,
    method: "POST" | "PATCH" = "POST"
  ) {
    if (readOnly) return;
    setBusy(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; error?: string; code?: string }>(
        endpoint,
        {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sectorCode: activeSector, ...payload }),
        }
      );
      if (!res.ok || !res.data?.success) {
        notify(res.data?.error || "تعذر تنفيذ العملية في القطاع");
        return;
      }
      notify(successMsg);
      await Promise.all([loadSectors(activeSector), onRefreshState?.()]);
    } finally {
      setBusy(false);
    }
  }

  async function handleLoadStarterCatalog() {
    if (readOnly) return;
    setLoadingStarterCatalog(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        createdCount?: number;
        skippedCount?: number;
        error?: string;
      }>("/api/tenant/sectors/starter-catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sector: activeSector }),
      });
      if (!res.ok || !res.data?.success) {
        notify(res.data?.error || res.error || "تعذر تحميل كتالوج القطاع الجاهز");
        return;
      }
      const created = Number(res.data.createdCount ?? 0);
      const skipped = Number(res.data.skippedCount ?? 0);
      const sectorLabel = AGRICULTURE_SECTOR_PROFILES[activeSector]?.arName || activeSector;
      notify(
        created > 0
          ? `✅ تم تحميل ${created} أصناف جاهزة لقطاع (${sectorLabel}) وتخطي ${skipped} موجودة مسبقاً`
          : `ℹ️ كتالوج قطاع (${sectorLabel}) محمّل بالفعل (${skipped} أصناف جاهزة)`
      );
      await Promise.all([loadSectors(activeSector), onRefreshState?.()]);
    } finally {
      setLoadingStarterCatalog(false);
    }
  }

  if (loading && enabledSectors.length === 0) {
    return (
      <div className="card-surface rounded-2xl p-4 text-xs text-slate-500">
        جاري تحميل محرك القطاعات الزراعية المعزولة...
      </div>
    );
  }

  if (enabledSectors.length === 0) return null;

  const activeProfile = AGRICULTURE_SECTOR_PROFILES[activeSector];
  const activeStats = statsBySector[activeSector];
  const allSectorCycles = facilities.flatMap((f) =>
    f.cycles.map((c) => ({ ...c, facilityName: f.nameAr, projectId: f.id }))
  );

  return (
    <div
      data-testid="agriculture-sectors-workspace"
      className="card-surface rounded-2xl p-4 sm:p-5 border border-slate-200 dark:border-slate-700/80 space-y-4 text-xs"
    >
      {/* Header & Strict Isolation Indicator */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-700 pb-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-black text-sm text-slate-900 dark:text-slate-100">
            <Sprout className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>منظومة القطاعات الزراعية والحيوانية المستقلة</span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold gold-badge">
              {TENANT_BUSINESS_TYPE_LABELS[tenantType]?.ar || tenantType}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {isSpecializedSingle
              ? `حساب متخصص معزول داخلياً لقطاع (${activeProfile.arName}) فقط — مع عرض المنتجات المنشورة للمشترين عبر بوابة العملاء.`
              : "كل قطاع يمتلك مستودعاته ودفعاته ونطاقه المحاسبي وملفات منتجيه المستقلة دون أي خلط بين القطاعات."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!readOnly && (
            <button
              type="button"
              data-testid="load-starter-sector-catalog-btn"
              disabled={loadingStarterCatalog || busy}
              onClick={() => void handleLoadStarterCatalog()}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-extrabold inline-flex items-center gap-1.5 shadow-xs"
            >
              <Boxes className={`w-3.5 h-3.5 ${loadingStarterCatalog ? "animate-pulse" : ""}`} />
              <span>
                {loadingStarterCatalog ? "جاري تحميل الكتالوج..." : "تحميل كتالوج القطاع الجاهز"}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadSectors(activeSector)}
            className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>تحديث القطاعات</span>
          </button>
        </div>
      </div>

      {/* Strictly Scoped Sector Tabs (Only Enabled Sectors Rendered) */}
      <div className="flex flex-wrap gap-2" data-testid="agriculture-sector-tabs">
        {enabledSectors.map((sec) => {
          const prof = AGRICULTURE_SECTOR_PROFILES[sec];
          const isActive = sec === activeSector;
          const st = statsBySector[sec];
          return (
            <button
              key={sec}
              type="button"
              data-testid={`agri-sector-tab-${sec.toLowerCase()}`}
              onClick={() => void handleSelectSector(sec)}
              className={`px-3 py-2 rounded-xl border font-extrabold transition inline-flex items-center gap-2 ${isActive
                ? "accent-bg border-transparent shadow-xs"
                : "border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/60 text-slate-700 dark:text-slate-200 hover:border-emerald-500/50"
                }`}
            >
              <Leaf className="w-3.5 h-3.5 shrink-0" />
              <span>{prof.arName}</span>
              {st && (
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono ${isActive ? "bg-white/20 text-white" : "bg-slate-100 dark:bg-slate-800 text-slate-600"
                    }`}
                >
                  {st.openLotsCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Active Sector Isolation Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 bg-slate-50/70 dark:bg-slate-900/40">
          <div className="text-[10px] text-slate-500 flex items-center gap-1">
            <Warehouse className="w-3 h-3 text-emerald-600" />
            <span>مستودع القطاع المعزول</span>
          </div>
          <div className="font-black mt-1 truncate">
            {opsData?.warehouses[0]?.nameAr || `مستودع ${activeProfile.arName}`}
          </div>
          <div className="text-[10px] font-mono text-emerald-700 dark:text-emerald-300 mt-0.5" dir="ltr">
            wh:{activeSector.toLowerCase()}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 bg-slate-50/70 dark:bg-slate-900/40">
          <div className="text-[10px] text-slate-500 flex items-center gap-1">
            <ShieldCheck className="w-3 h-3 text-indigo-600" />
            <span>النطاق المحاسبي (Ledger)</span>
          </div>
          <div className="font-black font-mono mt-1" dir="ltr">
            {opsData?.ledgerScope?.costCenterCode || activeStats?.ledgerCostCenterCode || `CC-SEC-${activeSector}`}
          </div>
          <div className="text-[10px] font-mono text-slate-500 mt-0.5" dir="ltr">
            gl:{activeSector.toLowerCase()}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 bg-slate-50/70 dark:bg-slate-900/40">
          <div className="text-[10px] text-slate-500 flex items-center gap-1">
            <Boxes className="w-3 h-3 text-amber-600" />
            <span>الدفعات المفتوحة / المنتجين</span>
          </div>
          <div className="font-black mt-1 tabular-nums">
            {activeStats?.openLotsCount ?? opsData?.lots.length ?? 0} دفعة · {producers.length} منتج
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 bg-slate-50/70 dark:bg-slate-900/40">
          <div className="text-[10px] text-slate-500 flex items-center gap-1">
            <ThermometerSnowflake className="w-3 h-3 text-sky-600" />
            <span>بيئات التخزين المسموحة</span>
          </div>
          <div className="font-bold text-[11px] mt-1">
            {activeProfile.allowedStorageClimates
              .map((c) => STORAGE_CLIMATE_LABELS[c]?.ar || c)
              .join(" · ")}
          </div>
        </div>
      </div>

      {/* Phase 2 Sub-Navigation inside Active Isolated Sector */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-700 pb-2.5" data-testid="agri-sector-subnav">
        {(
          [
            { id: "lots", label: "المخزون والدفعات وFEFO", icon: Boxes },
            { id: "producers", label: `المنتجون والمزارع والدورات (${producers.length})`, icon: Users },
            { id: "advances", label: `السلف والتسويات (${advances.length}/${settlements.length})`, icon: Wallet },
            { id: "trading_dispatch", label: `التداول والترحيل للسوق (${manifests.length})`, icon: Truck },
            { id: "pricing_claims", label: `الشرائح والعروض والمرتجعات (${specialOffers.length}/${claims.length})`, icon: Tag },
            { id: "alerts_copilot_ocr", label: `التنبيهات والمحاسب الذكي وOCR (${sectorAlerts.length})`, icon: ScanText },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`agri-subtab-${tab.id}`}
              onClick={() => setSubTab(tab.id)}
              className={`px-3 py-1.5 rounded-xl border font-extrabold inline-flex items-center gap-1.5 transition ${active
                ? "border-amber-500/60 bg-amber-500/15 text-amber-900 dark:text-amber-200"
                : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-amber-500/50"
                }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* =================================================================== */}
      {/* SUB-VIEW 1: LOTS, FEFO, SHRINKAGE, LIVESTOCK & DAIRY */}
      {/* =================================================================== */}
      {subTab === "lots" && (
        <div className="space-y-4">
          {!readOnly && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {activeSector === "LIVESTOCK" ? (
                <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/20 p-3.5 space-y-2.5">
                  <div className="font-black text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                    <Plus className="w-4 h-4" />
                    <span>إدخال قطيع مواشي (أغنام / ماعز / أبقار)</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <select
                      value={species}
                      onChange={(e) => setSpecies(e.target.value as LivestockSpecies)}
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                    >
                      {(["SHEEP", "GOATS", "CATTLE"] as LivestockSpecies[]).map((sp) => (
                        <option key={sp} value={sp}>
                          {LIVESTOCK_SPECIES_LABELS[sp].ar}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      value={headCount}
                      onChange={(e) => setHeadCount(e.target.value)}
                      placeholder="عدد الرؤوس"
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                    />
                    <input
                      type="number"
                      value={liveWeightKg}
                      onChange={(e) => setLiveWeightKg(e.target.value)}
                      placeholder="الوزن الحي (كجم)"
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runApiPost(
                          "/api/agriculture/operations",
                          {
                            action: "LIVESTOCK_INTAKE",
                            species,
                            headCount: Number(headCount),
                            liveWeightKg: Number(liveWeightKg),
                            unitPricePerLiveKg: Number(unitPrice || 2500),
                          },
                          "✅ تم إدخال قطيع المواشي إلى الحظيرة المستقلة"
                        )
                      }
                      className="rounded-xl bg-amber-600 text-white font-black px-3 py-1.5 disabled:opacity-50"
                    >
                      إدخال القطيع
                    </button>
                  </div>
                  {opsData && opsData.lots.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-amber-200/60">
                      <select
                        value={selectedLotId}
                        onChange={(e) => setSelectedLotId(e.target.value)}
                        className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                      >
                        {opsData.lots.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.lotNumber} ({l.meta.headCount || 0} رأس)
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min="0"
                        value={mortalityHeads}
                        onChange={(e) => setMortalityHeads(e.target.value)}
                        placeholder="نافق (رأس)"
                        className="w-24 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5"
                      />
                      <input
                        type="number"
                        min="0"
                        value={quarantinedHeads}
                        onChange={(e) => setQuarantinedHeads(e.target.value)}
                        placeholder="عزل صحي"
                        className="w-24 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5"
                      />
                      <button
                        type="button"
                        disabled={busy || !selectedLotId}
                        onClick={() =>
                          void runApiPost(
                            "/api/agriculture/operations",
                            {
                              action: "LIVESTOCK_MORTALITY_HEALTH",
                              lotId: selectedLotId,
                              mortalityHeads: Number(mortalityHeads),
                              quarantinedHeads: Number(quarantinedHeads),
                            },
                            "✅ تم تحديث سجل النفوق والعزل الصحي للقطيع"
                          )
                        }
                        className="rounded-xl border border-rose-500 text-rose-700 dark:text-rose-300 font-bold px-3 py-1.5"
                      >
                        تسجيل نافق / عزل صحي
                      </button>
                    </div>
                  )}
                </div>
              ) : activeSector === "DAIRY" ? (
                <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/40 dark:bg-sky-950/20 p-3.5 space-y-2.5">
                  <div className="font-black text-sky-800 dark:text-sky-300 flex items-center gap-1.5">
                    <Droplets className="w-4 h-4" />
                    <span>استلام حليب مبرد وتصنيع الألبان (لتر / تبريد)</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <input
                      type="number"
                      value={milkLiters}
                      onChange={(e) => setMilkLiters(e.target.value)}
                      placeholder="الكمية (لتر)"
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                    />
                    <input
                      type="number"
                      step="0.1"
                      value={chillerTempC}
                      onChange={(e) => setChillerTempC(e.target.value)}
                      placeholder="حرارة التبريد °C"
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                    />
                    <input
                      type="number"
                      value={unitPrice}
                      onChange={(e) => setUnitPrice(e.target.value)}
                      placeholder="سعر اللتر"
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runApiPost(
                          "/api/agriculture/operations",
                          {
                            action: "DAIRY_MILK_INTAKE",
                            liters: Number(milkLiters),
                            chillerTempC: Number(chillerTempC),
                            unitPricePerLiter: Number(unitPrice || 800),
                          },
                          "✅ تم توريد الحليب إلى خزان التبريد المستقل"
                        )
                      }
                      className="rounded-xl bg-sky-600 text-white font-black px-3 py-1.5 disabled:opacity-50"
                    >
                      استلام حليب
                    </button>
                  </div>
                  {opsData && opsData.lots.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-sky-200/60">
                      <select
                        value={selectedLotId}
                        onChange={(e) => setSelectedLotId(e.target.value)}
                        className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                      >
                        {opsData.lots.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.lotNumber} ({fmtNum(l.currentQuantity)} لتر/كجم)
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        step="0.05"
                        value={yieldRatio}
                        onChange={(e) => setYieldRatio(e.target.value)}
                        placeholder="نسبة التحويل"
                        className="w-24 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5"
                      />
                      <input
                        type="number"
                        step="0.5"
                        value={spoilageLiters}
                        onChange={(e) => setSpoilageLiters(e.target.value)}
                        placeholder="فاقد تبريد"
                        className="w-24 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5"
                      />
                      <button
                        type="button"
                        disabled={busy || !selectedLotId}
                        onClick={() =>
                          void runApiPost(
                            "/api/agriculture/operations",
                            {
                              action: "DAIRY_PROCESS_CONVERSION",
                              lotId: selectedLotId,
                              yieldRatio: Number(yieldRatio),
                              spoilageLiters: Number(spoilageLiters),
                            },
                            "✅ تم تحويل دفعة الحليب إلى منتجات ألبان مبردة"
                          )
                        }
                        className="rounded-xl border border-sky-600 text-sky-700 dark:text-sky-300 font-bold px-3 py-1.5"
                      >
                        تحويل / تصنيع
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-3.5 space-y-2.5">
                  <div className="font-black text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                    <Plus className="w-4 h-4" />
                    <span>توريد دفعة جديدة — {activeProfile.arName}</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={itemNameAr}
                      onChange={(e) => setItemNameAr(e.target.value)}
                      placeholder={`اسم الصنف (${activeProfile.arName})`}
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                    />
                    <select
                      value={unitCode}
                      onChange={(e) => setUnitCode(e.target.value)}
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                    >
                      {Object.values(YEMENI_AGRI_UNITS).map((u) => (
                        <option key={u.code} value={u.code}>
                          {u.arLabel} ({u.code})
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="any"
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                      placeholder="الكمية"
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                    />
                    <select
                      value={climateType}
                      onChange={(e) => setClimateType(e.target.value as StorageClimateType)}
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                    >
                      {activeProfile.allowedStorageClimates.map((cl) => (
                        <option key={cl} value={cl}>
                          {STORAGE_CLIMATE_LABELS[cl]?.ar || cl}
                        </option>
                      ))}
                    </select>
                    <input
                      type="date"
                      value={expiresAt}
                      onChange={(e) => setExpiresAt(e.target.value)}
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                      title="تاريخ الانتهاء / الصلاحية (FEFO)"
                    />
                    <input
                      type="number"
                      value={partialMarkupPct}
                      onChange={(e) => setPartialMarkupPct(e.target.value)}
                      placeholder="هامش التجزئة %"
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="number"
                      value={unitPrice}
                      onChange={(e) => setUnitPrice(e.target.value)}
                      placeholder="السعر / كجم"
                      className="w-32 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runApiPost(
                          "/api/agriculture/operations",
                          {
                            action: "RECEIVE_LOT",
                            itemNameAr: itemNameAr.trim() || `${activeProfile.arName} — دفعة`,
                            unitCode,
                            quantity: Number(quantity),
                            unitPricePerKg: Number(unitPrice || 0),
                            climateType,
                            expiresAt: expiresAt || null,
                            partialMarkupPct: Number(partialMarkupPct || 0),
                          },
                          `✅ تم تسجيل الدفعة في مستودع ${activeProfile.arName}`
                        )
                      }
                      className="rounded-xl accent-bg font-black px-4 py-1.5 disabled:opacity-50"
                    >
                      حفظ واستلام الدفعة
                    </button>
                  </div>
                </div>
              )}

              {/* Right Panel: FEFO Dispatch, Shrinkage & Portal Publishing */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3 bg-slate-50/40 dark:bg-slate-900/30">
                <div className="font-black flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>صرف FEFO، تسجيل الفاقد، والنشر لبوابة العملاء</span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={fefoItemId}
                    onChange={(e) => setFefoItemId(e.target.value)}
                    className="flex-1 min-w-[160px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    <option value="">اختر الصنف للصرف أو النشر...</option>
                    {(opsData?.items || []).map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.nameAr} (متاح: {fmtNum(it.totalBaseQty)})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    step="any"
                    value={fefoQty}
                    onChange={(e) => setFefoQty(e.target.value)}
                    className="w-20 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5"
                  />
                  <button
                    type="button"
                    disabled={busy || !fefoItemId}
                    onClick={() =>
                      void runApiPost(
                        "/api/agriculture/operations",
                        {
                          action: "ALLOCATE_FEFO",
                          itemId: fefoItemId,
                          quantity: Number(fefoQty),
                          unitCode: "KG",
                        },
                        "✅ تم الصرف بنظام الأقدم انتهاءً (FEFO) داخل القطاع"
                      )
                    }
                    className="rounded-xl border border-emerald-600 text-emerald-700 dark:text-emerald-300 font-extrabold px-3 py-1.5 disabled:opacity-50"
                  >
                    صرف FEFO
                  </button>
                  <button
                    type="button"
                    disabled={busy || !fefoItemId}
                    onClick={() =>
                      void runApiPost(
                        "/api/agriculture/operations",
                        {
                          action: "PUBLISH_OFFER_TO_PORTAL",
                          itemId: fefoItemId,
                          unitCode,
                          unitPrice: Number(unitPrice || 1000),
                          allowsPartial: true,
                        },
                        "✅ تم نشر الصنف في بوابة العملاء (/client/portal)"
                      )
                    }
                    className="rounded-xl bg-indigo-600 text-white font-extrabold px-3 py-1.5 inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <Send className="w-3 h-3" />
                    <span>نشر للبوابة</span>
                  </button>
                </div>

                {opsData && opsData.lots.length > 0 && activeSector !== "LIVESTOCK" && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
                    <select
                      value={selectedLotId}
                      onChange={(e) => setSelectedLotId(e.target.value)}
                      className="flex-1 min-w-[150px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                    >
                      {opsData.lots.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.lotNumber} ({fmtNum(l.currentQuantity)} كجم)
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="any"
                      value={shrinkageKg}
                      onChange={(e) => setShrinkageKg(e.target.value)}
                      placeholder="الفاقد (كجم)"
                      className="w-24 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={busy || !selectedLotId}
                      onClick={() =>
                        void runApiPost(
                          "/api/agriculture/operations",
                          {
                            action: "RECORD_SHRINKAGE",
                            lotId: selectedLotId,
                            shrinkageKg: Number(shrinkageKg),
                            reasonAr: activeProfile.lossTerminologyAr[0] || "فاقد",
                          },
                          "✅ تم تسجيل الفاقد/التلف وتحديث الرصيد والقيد"
                        )
                      }
                      className="rounded-xl border border-rose-500 text-rose-700 dark:text-rose-300 font-bold px-3 py-1.5 inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <AlertTriangle className="w-3 h-3" />
                      <span>تسجيل {activeProfile.lossTerminologyAr[0] || "فاقد"}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {opsData && opsData.items.length > 0 && (
            <div
              data-testid="agri-sector-warehouse-items"
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/30 p-3.5 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="font-black inline-flex items-center gap-1.5">
                  <Warehouse className="w-4 h-4 text-emerald-600" />
                  <span>
                    أصناف مستودع القطاع ({opsData.warehouses[0]?.nameAr || activeProfile.arName})
                  </span>
                </div>
                <span className="text-[11px] text-slate-500">
                  مرر المؤشر للتكبير، أو انقر لعرض/تنزيل/تحديث صورة الصنف
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {opsData.items.slice(0, 9).map((it) => (
                  <div
                    key={it.id}
                    onClick={() => setFefoItemId(it.id)}
                    className={`rounded-xl border p-2.5 flex items-center gap-3 cursor-pointer transition ${
                      fefoItemId === it.id
                        ? "border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/30"
                        : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-emerald-400/60"
                    }`}
                  >
                    <ItemMediaControl
                      size="sm"
                      canUpload={!readOnly}
                      inventoryItemId={it.id}
                      imageUrl={it.imageUrl}
                      mediaGallery={parseMediaGalleryJson(it.mediaGalleryJson)}
                      shortVideoUrl={it.shortVideoUrl}
                      videoPosterUrl={it.videoPosterUrl}
                      videoDurationSec={it.videoDurationSec}
                      sku={it.sku}
                      itemName={it.nameAr}
                      unitLabel={it.baseUnit?.nameAr}
                      stockLabel={`متاح: ${fmtNum(it.totalBaseQty)} ${it.baseUnit?.nameAr || ""}`}
                      priceLabel={
                        it.wholesalePrice > 0
                          ? `${fmtNum(it.wholesalePrice)} ريال`
                          : undefined
                      }
                      gradeLabel={it.grade}
                      originLabel={it.origin}
                      onImageChange={(nextUrl) =>
                        setOpsData((prev) =>
                          prev
                            ? {
                                ...prev,
                                items: prev.items.map((x) =>
                                  x.id === it.id ? { ...x, imageUrl: nextUrl } : x
                                ),
                              }
                            : prev
                        )
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-extrabold text-xs truncate">{it.nameAr}</div>
                      <div className="text-[10px] font-mono text-slate-500" dir="ltr">
                        {it.sku}
                      </div>
                      <div className="text-[11px] font-black text-emerald-700 dark:text-emerald-300 font-mono">
                        متاح: {fmtNum(it.totalBaseQty)} {it.baseUnit?.nameAr || ""}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {opsData && opsData.lots.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
              <table className="w-full text-right text-[11px]">
                <thead className="bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="p-2">رقم الدفعة (Lot)</th>
                    <th className="p-2">التصنيف / النوع</th>
                    <th className="p-2">البيئة / المرحلة</th>
                    <th className="p-2">المتبقي</th>
                    <th className="p-2">الفاقد / النفوق</th>
                    <th className="p-2">الصلاحية (FEFO)</th>
                  </tr>
                </thead>
                <tbody>
                  {opsData.lots.slice(0, 12).map((lot) => {
                    const linkedItem = opsData.items.find((x) => x.id === lot.itemId);
                    return (
                    <tr key={lot.id} className="border-t border-slate-200 dark:border-slate-800">
                      <td className="p-2">
                        <div className="flex items-center gap-2">
                          <ItemMediaControl
                            size="xs"
                            canUpload={!readOnly && Boolean(linkedItem)}
                            inventoryItemId={linkedItem?.id}
                            imageUrl={linkedItem?.imageUrl}
                            mediaGallery={parseMediaGalleryJson(linkedItem?.mediaGalleryJson)}
                            shortVideoUrl={linkedItem?.shortVideoUrl}
                            videoPosterUrl={linkedItem?.videoPosterUrl}
                            videoDurationSec={linkedItem?.videoDurationSec}
                            sku={linkedItem?.sku || lot.lotNumber}
                            itemName={linkedItem?.nameAr || lot.gradeLabel}
                            stockLabel={`${fmtNum(lot.currentQuantity)} متبقي`}
                            gradeLabel={lot.gradeLabel}
                            onImageChange={(nextUrl) => {
                              if (!linkedItem) return;
                              setOpsData((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      items: prev.items.map((x) =>
                                        x.id === linkedItem.id ? { ...x, imageUrl: nextUrl } : x
                                      ),
                                    }
                                  : prev
                              );
                            }}
                          />
                          <span className="font-mono font-bold" dir="ltr">
                            {lot.lotNumber}
                          </span>
                        </div>
                      </td>
                      <td className="p-2 font-bold">
                        {lot.meta.species
                          ? `${LIVESTOCK_SPECIES_LABELS[lot.meta.species]?.ar || lot.meta.species} (${lot.meta.headCount || 0} رأس)`
                          : lot.gradeLabel}
                      </td>
                      <td className="p-2">
                        {lot.meta.dairyStage
                          ? `${DAIRY_STAGE_LABELS[lot.meta.dairyStage as keyof typeof DAIRY_STAGE_LABELS]?.ar || lot.meta.dairyStage} (${lot.meta.chillerTempC ?? 4}°C)`
                          : lot.meta.climateType
                            ? STORAGE_CLIMATE_LABELS[lot.meta.climateType]?.ar || lot.meta.climateType
                            : "—"}
                      </td>
                      <td className="p-2 font-mono font-black text-emerald-700 dark:text-emerald-300">
                        {fmtNum(lot.currentQuantity)}
                      </td>
                      <td className="p-2 font-mono text-rose-600">{fmtNum(lot.shrinkageCount)}</td>
                      <td className="p-2 font-mono">{lot.meta.expiresAt || "—"}</td>
                    </tr>
                  );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-VIEW 2: SECTOR PRODUCERS, FARMS, PLOTS/WELLS/PENS & CYCLES */}
      {/* =================================================================== */}
      {subTab === "producers" && (
        <div className="space-y-4">
          {!readOnly && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 p-3.5 space-y-2.5 bg-emerald-50/30 dark:bg-emerald-950/10">
                <div className="font-black text-emerald-800 dark:text-emerald-300">
                  إضافة منتج / مزارع / مربي مواشي / مورد ألبان ({activeProfile.arName})
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={prodNameAr}
                    onChange={(e) => setProdNameAr(e.target.value)}
                    placeholder="الاسم الكامل"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <input
                    type="text"
                    value={prodPhone}
                    onChange={(e) => setProdPhone(e.target.value)}
                    placeholder="رقم الهاتف"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <select
                    value={prodRole}
                    onChange={(e) => setProdRole(e.target.value as ProducerRole)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    {SECTOR_ALLOWED_PRODUCER_ROLES[activeSector].map((r) => (
                      <option key={r} value={r}>
                        {PRODUCER_ROLE_LABELS[r].ar}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={prodRegion}
                    onChange={(e) => setProdRegion(e.target.value)}
                    placeholder="المنطقة / الوادي"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    value={prodCommPct}
                    onChange={(e) => setProdCommPct(e.target.value)}
                    placeholder="نسبة العمولة %"
                    className="w-28 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <button
                    type="button"
                    disabled={busy || !prodNameAr.trim()}
                    onClick={() =>
                      void runApiPost(
                        "/api/agriculture/producers",
                        {
                          action: "CREATE_PRODUCER",
                          nameAr: prodNameAr.trim(),
                          phone: prodPhone.trim(),
                          producerRole: prodRole,
                          regionAr: prodRegion.trim(),
                          commissionPct: Number(prodCommPct || 0),
                        },
                        `✅ تم إضافة ${prodNameAr.trim()} في قطاع ${activeProfile.arName}`
                      ).then(() => setProdNameAr(""))
                    }
                    className="rounded-xl accent-bg font-black px-4 py-1.5 disabled:opacity-50"
                  >
                    حفظ ملف المنتج
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-2.5 bg-slate-50/40 dark:bg-slate-900/30">
                <div className="font-black">إضافة مزرعة / حظيرة / محطة + حقول وآبار وعنابر</div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <input
                    type="text"
                    value={facNameAr}
                    onChange={(e) => setFacNameAr(e.target.value)}
                    placeholder="اسم المزرعة / الحظيرة"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <select
                    value={facProducerId}
                    onChange={(e) => setFacProducerId(e.target.value)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    <option value="">مالك المزرعة...</option>
                    {producers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nameAr}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busy || !facNameAr.trim()}
                    onClick={() =>
                      void runApiPost(
                        "/api/agriculture/producers",
                        {
                          action: "CREATE_FACILITY",
                          nameAr: facNameAr.trim(),
                          producerId: facProducerId || null,
                          facilityKind: facKind,
                          plannedCycles: 2,
                        },
                        "✅ تم إنشاء المنشأة ودوراتها داخل القطاع"
                      ).then(() => setFacNameAr(""))
                    }
                    className="rounded-xl bg-emerald-600 text-white font-black px-3 py-1.5 disabled:opacity-50"
                  >
                    إنشاء مزرعة/حظيرة
                  </button>
                </div>
                {facilities.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
                    <select
                      value={subFacilityId}
                      onChange={(e) => setSubFacilityId(e.target.value)}
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-bold"
                    >
                      {facilities.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.nameAr}
                        </option>
                      ))}
                    </select>
                    <select
                      value={subUnitKind}
                      onChange={(e) => setSubUnitKind(e.target.value as ProductionSubUnitKind)}
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-bold"
                    >
                      {(Object.keys(SUBUNIT_KIND_LABELS) as ProductionSubUnitKind[]).map((k) => (
                        <option key={k} value={k}>
                          {SUBUNIT_KIND_LABELS[k].ar}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={subUnitNameAr}
                      onChange={(e) => setSubUnitNameAr(e.target.value)}
                      placeholder="اسم البئر / الحقل / العنبر"
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={busy || !subFacilityId || !subUnitNameAr.trim()}
                      onClick={() =>
                        void runApiPost(
                          "/api/agriculture/producers",
                          {
                            action: "CREATE_SUBUNIT",
                            projectId: subFacilityId,
                            subUnitKind,
                            nameAr: subUnitNameAr.trim(),
                          },
                          "✅ تم إضافة الوحدة الإنتاجية (حقل/بئر/حظيرة)"
                        ).then(() => setSubUnitNameAr(""))
                      }
                      className="rounded-xl border border-emerald-600 text-emerald-700 dark:text-emerald-300 font-bold px-2.5 py-1.5"
                    >
                      إضافة وحدة فرعية
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Facilities & Cycles Lock Board */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {facilities.map((f) => (
              <div
                key={f.id}
                className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2 bg-white/70 dark:bg-slate-900/40"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-black text-sm">{f.nameAr}</div>
                    <div className="text-[11px] text-slate-500">
                      {FACILITY_KIND_LABELS[f.facilityKind]?.ar || f.facilityKind} · المالك:{" "}
                      {f.ownerProducerNameAr || "مشترك"}
                    </div>
                  </div>
                  <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                    {f.subUnits.length} وحدة فرعية
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {f.cycles.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      disabled={busy || readOnly}
                      data-testid={`agri-cycle-lock-${c.id}`}
                      onClick={() =>
                        void runApiPost(
                          "/api/agriculture/producers",
                          {
                            action: "TOGGLE_CYCLE_LOCK",
                            cycleId: c.id,
                            isLocked: !c.isLocked,
                          },
                          c.isLocked
                            ? `🔓 تم فتح الدورة "${c.name}"`
                            : `🔒 تم إقفال الدورة "${c.name}" (423 HARVEST_LOCKED)`,
                          "PATCH"
                        )
                      }
                      className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold inline-flex items-center gap-1 ${c.isLocked
                        ? "border-rose-500 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300"
                        : "border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300"
                        }`}
                    >
                      {c.isLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                      <span>{c.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-VIEW 3: PRODUCER ADVANCES (سلف) & SETTLEMENTS */}
      {/* =================================================================== */}
      {subTab === "advances" && (
        <div className="space-y-4">
          {!readOnly && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 p-3.5 space-y-2.5 bg-amber-50/30 dark:bg-amber-950/10">
                <div className="font-black text-amber-800 dark:text-amber-300">
                  صرف سلفة مزارع / مربي / مورد ({activeProfile.arName})
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <select
                    value={finProducerId}
                    onChange={(e) => setFinProducerId(e.target.value)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    <option value="">اختر المنتج...</option>
                    {producers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nameAr} (سلف مفتوحة: {fmtNum(p.openAdvancesTotal)})
                      </option>
                    ))}
                  </select>
                  <select
                    value={finCycleId}
                    onChange={(e) => setFinCycleId(e.target.value)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    <option value="">كل الدورات</option>
                    {allSectorCycles.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.facilityName} — {c.name} {c.isLocked ? "🔒" : ""}
                      </option>
                    ))}
                  </select>
                  <select
                    value={advKind}
                    onChange={(e) => setAdvKind(e.target.value as "CASH" | "INKIND_INPUTS")}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    <option value="CASH">سلفة نقدية / خزينة</option>
                    <option value="INKIND_INPUTS">سلفة مدخلات عينية</option>
                  </select>
                  <input
                    type="number"
                    value={advAmount}
                    onChange={(e) => setAdvAmount(e.target.value)}
                    placeholder="المبلغ (YER)"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <select
                    value={finTreasuryId}
                    onChange={(e) => setFinTreasuryId(e.target.value)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    <option value="">الخزينة الافتراضية</option>
                    {treasuries.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.nameAr}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busy || !finProducerId}
                    onClick={() =>
                      void runApiPost(
                        "/api/agriculture/advances-settlements",
                        {
                          action: "ISSUE_ADVANCE",
                          producerId: finProducerId,
                          harvestCycleId: finCycleId || null,
                          treasuryId: finTreasuryId || null,
                          advanceKind: advKind,
                          amount: Number(advAmount),
                        },
                        "✅ تم صرف السلفة وترحيل القيد المحاسبي"
                      )
                    }
                    className="rounded-xl bg-amber-600 text-white font-black px-3 py-1.5 disabled:opacity-50"
                  >
                    صرف السلفة
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-indigo-200 dark:border-indigo-900/60 p-3.5 space-y-2.5 bg-indigo-50/30 dark:bg-indigo-950/10">
                <div className="font-black text-indigo-800 dark:text-indigo-300">
                  تسوية دورة / قطفة وخصم السلف تلقائياً
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <input
                    type="number"
                    value={stlGrossAmount}
                    onChange={(e) => setStlGrossAmount(e.target.value)}
                    placeholder="إجمالي التوريد/المبيع"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <input
                    type="number"
                    value={stlCommPct}
                    onChange={(e) => setStlCommPct(e.target.value)}
                    placeholder="عمولة الدلالة %"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <input
                    type="number"
                    value={stlTransport}
                    onChange={(e) => setStlTransport(e.target.value)}
                    placeholder="نقل / فرز"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <input
                    type="number"
                    value={stlLoss}
                    onChange={(e) => setStlLoss(e.target.value)}
                    placeholder="حسم فاقد/نافق"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <label className="flex items-center gap-1.5 text-[11px] font-bold">
                    <input
                      type="checkbox"
                      checked={stlPayoutNow}
                      onChange={(e) => setStlPayoutNow(e.target.checked)}
                    />
                    <span>صرف الصافي نقداً</span>
                  </label>
                  <button
                    type="button"
                    disabled={busy || !finProducerId}
                    onClick={() =>
                      void runApiPost(
                        "/api/agriculture/advances-settlements",
                        {
                          action: "SETTLE_PRODUCER_CYCLE",
                          producerId: finProducerId,
                          harvestCycleId: finCycleId || null,
                          treasuryId: finTreasuryId || null,
                          grossSupplyAmount: Number(stlGrossAmount),
                          commissionPct: Number(stlCommPct),
                          transportCost: Number(stlTransport),
                          lossDeduction: Number(stlLoss),
                          payoutNow: stlPayoutNow,
                        },
                        "✅ تم اعتماد التسوية وخصم السلف وترحيل القيود"
                      )
                    }
                    className="rounded-xl bg-indigo-600 text-white font-black px-3 py-1.5 disabled:opacity-50"
                  >
                    اعتماد التسوية
                  </button>
                </div>
              </div>
            </div>
          )}

          {settlements.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
              <table className="w-full text-right text-[11px]">
                <thead className="bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="p-2">رقم التسوية</th>
                    <th className="p-2">المنتج</th>
                    <th className="p-2">الإجمالي</th>
                    <th className="p-2">العمولة</th>
                    <th className="p-2">السلف المخصومة</th>
                    <th className="p-2">صافي الاستحقاق</th>
                  </tr>
                </thead>
                <tbody>
                  {settlements.slice(0, 10).map((s) => (
                    <tr key={s.id} className="border-t border-slate-200 dark:border-slate-800">
                      <td className="p-2 font-mono font-bold">{s.settlementNumber}</td>
                      <td className="p-2 font-bold">{s.producerNameAr}</td>
                      <td className="p-2 font-mono">{fmtNum(s.grossAmount)}</td>
                      <td className="p-2 font-mono text-amber-700">{fmtNum(s.commissionAmount)}</td>
                      <td className="p-2 font-mono text-rose-600">{fmtNum(s.advancesDeducted)}</td>
                      <td className="p-2 font-mono font-black text-emerald-700 dark:text-emerald-300">
                        {fmtNum(s.finalNetPayout)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-VIEW 4: BULK/PARTIAL BUYER TRADING & MARKET DISPATCH MANIFESTS */}
      {/* =================================================================== */}
      {subTab === "trading_dispatch" && (
        <div className="space-y-4">
          {!readOnly && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 p-3.5 space-y-2.5 bg-emerald-50/30 dark:bg-emerald-950/10">
                <div className="font-black text-emerald-800 dark:text-emerald-300">
                  تنفيذ بيع مشتري (جملة / تجزئة FEFO) — {activeProfile.arName}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <select
                    value={tradeItemId}
                    onChange={(e) => setTradeItemId(e.target.value)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    <option value="">اختر الصنف...</option>
                    {(opsData?.items || []).map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.nameAr} ({fmtNum(it.totalBaseQty)})
                      </option>
                    ))}
                  </select>
                  <select
                    value={tradeMode}
                    onChange={(e) => setTradeMode(e.target.value as "BULK" | "PARTIAL")}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    <option value="BULK">بيع جملة (BULK)</option>
                    <option value="PARTIAL">بيع تجزئة / مفرّق (PARTIAL)</option>
                  </select>
                  <select
                    value={tradeUnitCode}
                    onChange={(e) => setTradeUnitCode(e.target.value)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    {Object.values(YEMENI_AGRI_UNITS).map((u) => (
                      <option key={u.code} value={u.code}>
                        {u.arLabel} ({u.code})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    step="any"
                    value={tradeQty}
                    onChange={(e) => setTradeQty(e.target.value)}
                    placeholder="الكمية"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <input
                    type="text"
                    value={tradeBuyerName}
                    onChange={(e) => setTradeBuyerName(e.target.value)}
                    placeholder="اسم المشتري"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <input
                    type="text"
                    value={tradeBuyerPhone}
                    onChange={(e) => setTradeBuyerPhone(e.target.value)}
                    placeholder="هاتف المشتري"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <button
                    type="button"
                    disabled={busy || !tradeItemId}
                    onClick={() =>
                      void runApiPost(
                        "/api/agriculture/trading-dispatch",
                        {
                          action: "EXECUTE_BUYER_TRADE",
                          itemId: tradeItemId,
                          saleMode: tradeMode,
                          unitCode: tradeUnitCode,
                          quantity: Number(tradeQty),
                          buyerName: tradeBuyerName.trim() || "عميل سوق",
                          buyerPhone: tradeBuyerPhone.trim(),
                        },
                        "✅ تم تنفيذ صفقة البيع وإصدار الفاتورة والقيد المالي"
                      )
                    }
                    className="rounded-xl accent-bg font-black px-3 py-1.5 disabled:opacity-50"
                  >
                    تنفيذ البيع
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 p-3.5 space-y-2.5 bg-sky-50/30 dark:bg-sky-950/10">
                <div className="font-black text-sky-800 dark:text-sky-300">
                  إنشاء بيان ترحيل (الحقل / الحظيرة / خزان التبريد ← السوق)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <select
                    value={dspCycleId}
                    onChange={(e) => setDspCycleId(e.target.value)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    <option value="">الدورة (اختياري)...</option>
                    {allSectorCycles.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.facilityName} — {c.name} {c.isLocked ? "🔒" : ""}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={dspMarketAr}
                    onChange={(e) => setDspMarketAr(e.target.value)}
                    placeholder="السوق المستهدف"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <input
                    type="text"
                    value={dspDriverName}
                    onChange={(e) => setDspDriverName(e.target.value)}
                    placeholder="اسم السائق"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <input
                    type="text"
                    value={dspVehicleInfo}
                    onChange={(e) => setDspVehicleInfo(e.target.value)}
                    placeholder="المركبة"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <input
                    type="text"
                    value={dspItemNameAr}
                    onChange={(e) => setDspItemNameAr(e.target.value)}
                    placeholder={`الشحنة (${activeProfile.arName})`}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <input
                    type="number"
                    step="any"
                    value={dspQty}
                    onChange={(e) => setDspQty(e.target.value)}
                    placeholder="الكمية"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runApiPost(
                        "/api/agriculture/trading-dispatch",
                        {
                          action: "CREATE_DISPATCH_MANIFEST",
                          originKind: dspOriginKind,
                          destinationMarketAr: dspMarketAr.trim() || "السوق المركزي",
                          driverName: dspDriverName.trim() || "سائق النقل",
                          vehicleInfo: dspVehicleInfo.trim(),
                          harvestCycleId: dspCycleId || null,
                          lines: [
                            {
                              itemNameAr: dspItemNameAr.trim() || `${activeProfile.arName} — إرسالية`,
                              quantity: Number(dspQty || 1),
                              unitCode: tradeUnitCode,
                            },
                          ],
                        },
                        "✅ تم إصدار بيان الترحيل إلى السوق"
                      )
                    }
                    className="rounded-xl bg-sky-600 text-white font-black px-3 py-1.5 disabled:opacity-50"
                  >
                    إصدار بيان ترحيل
                  </button>
                </div>
              </div>
            </div>
          )}

          {manifests.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
              <table className="w-full text-right text-[11px]">
                <thead className="bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="p-2">رقم البيان</th>
                    <th className="p-2">الوجهة</th>
                    <th className="p-2">السائق / المركبة</th>
                    <th className="p-2">الحالة</th>
                    <th className="p-2">إجراء</th>
                  </tr>
                </thead>
                <tbody>
                  {manifests.slice(0, 10).map((m) => (
                    <tr key={m.id} className="border-t border-slate-200 dark:border-slate-800">
                      <td className="p-2 font-mono font-bold">{m.dispatchNumber}</td>
                      <td className="p-2 font-bold">{m.manifest?.destinationMarketAr || "—"}</td>
                      <td className="p-2">
                        {m.driverName || "—"} ({m.vehicleInfo || "—"})
                      </td>
                      <td className="p-2 font-extrabold">
                        {DISPATCH_STATUS_LABELS[m.tripStatus]?.ar || m.tripStatus}
                      </td>
                      <td className="p-2">
                        {m.tripStatus !== "DELIVERED" && !readOnly && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void runApiPost(
                                "/api/agriculture/trading-dispatch",
                                {
                                  id: m.id,
                                  tripStatus:
                                    m.tripStatus === "PENDING_PICK" ? "IN_TRANSIT" : "DELIVERED",
                                },
                                "✅ تم تحديث حالة الترحيل",
                                "PATCH"
                              )
                            }
                            className="px-2.5 py-1 rounded-lg border border-sky-600 text-sky-700 dark:text-sky-300 font-bold"
                          >
                            {m.tripStatus === "PENDING_PICK" ? "انطلاق للسوق" : "تأكيد التسليم"}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {trades.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
              <table className="w-full text-right text-[11px]">
                <thead className="bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="p-2">رقم الفاتورة</th>
                    <th className="p-2">المشتري</th>
                    <th className="p-2">الإجمالي</th>
                    <th className="p-2">الحالة</th>
                  </tr>
                </thead>
                <tbody>
                  {trades.slice(0, 8).map((t) => (
                    <tr key={t.id} className="border-t border-slate-200 dark:border-slate-800">
                      <td className="p-2 font-mono font-bold">{t.invoiceNumber}</td>
                      <td className="p-2 font-bold">{t.customerNameAr}</td>
                      <td className="p-2 font-mono font-black text-emerald-700 dark:text-emerald-300">
                        {fmtNum(t.totalAmount)} YER
                      </td>
                      <td className="p-2 font-bold">{t.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUBTAB 5: Pricing Tiers, Special Offers & Claims / Returns */}
      {subTab === "pricing_claims" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Pricing Tiers + Tiered Quote Calculator */}
            <div
              data-testid="agri-pricing-quote-box"
              className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2.5"
            >
              <div className="font-black text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                <Calculator className="w-4 h-4" />
                <span>شرائح أسعار الجملة والتجزئة والعروض الخاصة ({activeProfile.arName})</span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {pricingTiers.map((t) => (
                  <span
                    key={t.tierCode}
                    className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[10px] font-bold"
                  >
                    {t.labelAr} ({t.saleMode === "PARTIAL" ? "تجزئة" : "جملة"} ≥ {t.minBaseQty}):{" "}
                    <bdi dir="ltr">
                      {t.adjustmentPct >= 0 ? `+${t.adjustmentPct}%` : `${t.adjustmentPct}%`}
                    </bdi>
                  </span>
                ))}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                <select
                  value={quoteItemId}
                  onChange={(e) => setQuoteItemId(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                >
                  <option value="">صنف افتراضي (5,000)</option>
                  {(opsData?.items || []).map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.nameAr}
                    </option>
                  ))}
                </select>
                <select
                  value={quoteMode}
                  onChange={(e) => setQuoteMode(e.target.value as "BULK" | "PARTIAL")}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                >
                  <option value="BULK">سعر الجملة (Bulk)</option>
                  <option value="PARTIAL">سعر التجزئة (Partial)</option>
                </select>
                <input
                  type="number"
                  step="any"
                  value={quoteQty}
                  onChange={(e) => setQuoteQty(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                  placeholder="الكمية"
                />
                <select
                  value={quoteUnitCode}
                  onChange={(e) => setQuoteUnitCode(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                >
                  {activeProfile.defaultUnits.map((u) => (
                    <option key={u} value={u}>
                      {YEMENI_AGRI_UNITS[u]?.arLabel || u}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runQuoteTieredPrice()}
                className="rounded-xl bg-emerald-600 text-white font-black px-3 py-1.5 disabled:opacity-50"
              >
                احتساب عرض السعر للشريحة
              </button>

              {quoteResult && (
                <div className="rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 p-2 text-[11px] flex flex-wrap justify-between gap-2">
                  <span>
                    الشريحة المطبقة: <strong>{quoteResult.appliedTierLabelAr}</strong> ({quoteResult.requestedQty}{" "}
                    {quoteResult.unitCode})
                  </span>
                  <span className="font-mono font-black text-emerald-700 dark:text-emerald-300">
                    {fmtNum(quoteResult.lineTotal)} YER ({fmtNum(quoteResult.finalPricePerEnteredUnit)}/وحدة)
                  </span>
                </div>
              )}

              {!readOnly && (
                <div className="border-t border-slate-200 dark:border-slate-700 pt-2.5 space-y-2">
                  <div className="font-bold text-rose-700 dark:text-rose-300">
                    نشر عرض تصفية / طزاجة على بوابة المشترين
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <select
                      value={offerLotId}
                      onChange={(e) => setOfferLotId(e.target.value)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                    >
                      <option value="">بدون ربط دفعة</option>
                      {(opsData?.lots || []).map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.lotNumber} ({fmtNum(l.currentQuantity)})
                        </option>
                      ))}
                    </select>
                    <select
                      value={offerKind}
                      onChange={(e) => setOfferKind(e.target.value as SpecialOfferKind)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                    >
                      <option value="SAME_DAY_QAT_CLEARANCE">تصفية قات طازج اليوم</option>
                      <option value="NEAR_EXPIRY_MARKDOWN">تخفيض قرب انتهاء الصلاحية</option>
                      <option value="FRESH_HARVEST_PROMO">عرض محصول موسمي طازج</option>
                      <option value="BULK_VOLUME_DEAL">عرض كميات الجملة</option>
                    </select>
                    <input
                      type="number"
                      value={offerDiscountPct}
                      onChange={(e) => setOfferDiscountPct(e.target.value)}
                      placeholder="نسبة الخصم %"
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                    />
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={offerTitleAr}
                      onChange={(e) => setOfferTitleAr(e.target.value)}
                      placeholder="عنوان العرض على البوابة..."
                      className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runApiPost(
                          "/api/agriculture/pricing-offers",
                          {
                            action: "CREATE_SPECIAL_OFFER",
                            lotId: offerLotId || undefined,
                            itemId: quoteItemId || undefined,
                            offerKind,
                            discountPct: Number(offerDiscountPct),
                            titleAr: offerTitleAr || undefined,
                            publishToPortal: true,
                          },
                          "✅ تم نشر العرض الخاص على بوابة المشترين"
                        )
                      }
                      className="rounded-xl bg-rose-600 text-white font-black px-3 py-1.5 disabled:opacity-50"
                    >
                      نشر عرض تصفية
                    </button>
                  </div>
                </div>
              )}

              {specialOffers.length > 0 && (
                <div className="space-y-1 pt-1">
                  {specialOffers.slice(0, 4).map((o) => (
                    <div
                      key={o.id}
                      className="flex items-center justify-between text-[11px] px-2 py-1 rounded-lg bg-rose-50/60 dark:bg-rose-950/20"
                    >
                      <span className="font-bold">
                        {o.offerCode} — {o.titleAr} (-{o.discountPct}%)
                      </span>
                      <span className="font-mono font-black text-rose-700 dark:text-rose-300">
                        {fmtNum(o.offerUnitPrice)} YER
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Rejections, Returns & Weight/Quality/Mortality Claims */}
            <div
              data-testid="agri-claims-box"
              className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2.5"
            >
              <div className="font-black text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
                <ReceiptText className="w-4 h-4" />
                <span>المرفوضات والمرتجعات ومطالبات الوزن والجودة والنفوق</span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-900/50">
                  مرتجعات/تعويضات المشترين:{" "}
                  <strong className="font-mono">{fmtNum(claimsSummary.totalBuyerRefundsAndCredits)} YER</strong>
                </div>
                <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-900/50">
                  خصومات مطالبات المنتجين:{" "}
                  <strong className="font-mono">{fmtNum(claimsSummary.totalProducerDeductions)} YER</strong>
                </div>
              </div>

              {!readOnly && (
                <div className="space-y-2 border-t border-slate-200 dark:border-slate-700 pt-2">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <select
                      value={claimPartyKind}
                      onChange={(e) => setClaimPartyKind(e.target.value as "BUYER" | "PRODUCER")}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                    >
                      <option value="BUYER">مرتجع / مطالبة مشتري (Credit Note)</option>
                      <option value="PRODUCER">خصم مطالبة على منتج (Debit Note)</option>
                    </select>
                    <select
                      value={claimType}
                      onChange={(e) => setClaimType(e.target.value as ClaimType)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                    >
                      <option value="BUYER_SALES_RETURN">مرتجع مبيعات</option>
                      <option value="PRODUCE_REJECTION">رفض استلام شحنة</option>
                      <option value="WEIGHT_SHORTAGE_CLAIM">مطالبة نقص وزن</option>
                      <option value="QUALITY_SPOILAGE_CLAIM">مطالبة جودة / تلف</option>
                      <option value="LIVESTOCK_MORTALITY_CLAIM">مطالبة نفوق مواشي</option>
                    </select>
                    {claimPartyKind === "BUYER" ? (
                      <select
                        value={claimDisposition}
                        onChange={(e) => setClaimDisposition(e.target.value as ClaimDisposition)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                      >
                        <option value="FINANCIAL_ONLY">إشعار دائن خصم فوري</option>
                        <option value="RESTOCK_SALABLE">إعادة للمخزون (قابل للبيع)</option>
                        <option value="WRITE_OFF_LOSS">إعدام تالف / خسارة قطاع</option>
                      </select>
                    ) : (
                      <select
                        value={claimProducerId}
                        onChange={(e) => setClaimProducerId(e.target.value)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                      >
                        {producers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.nameAr}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {claimPartyKind === "BUYER" ? (
                      <input
                        type="text"
                        value={claimCounterpartyName}
                        onChange={(e) => setClaimCounterpartyName(e.target.value)}
                        placeholder="اسم المشتري"
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                      />
                    ) : (
                      <select
                        value={claimLotId}
                        onChange={(e) => setClaimLotId(e.target.value)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                      >
                        <option value="">دفعة (اختياري)</option>
                        {(opsData?.lots || []).map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.lotNumber}
                          </option>
                        ))}
                      </select>
                    )}
                    <input
                      type="number"
                      step="any"
                      value={claimQty}
                      onChange={(e) => setClaimQty(e.target.value)}
                      placeholder="الكمية"
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                    />
                    <input
                      type="number"
                      step="any"
                      value={claimAmount}
                      onChange={(e) => setClaimAmount(e.target.value)}
                      placeholder="مبلغ المطالبة YER"
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={busy || (claimPartyKind === "PRODUCER" && !claimProducerId)}
                      onClick={() =>
                        void runApiPost(
                          "/api/agriculture/claims-returns",
                          claimPartyKind === "BUYER"
                            ? {
                              action: "PROCESS_BUYER_CLAIM_OR_RETURN",
                              claimType,
                              disposition: claimDisposition,
                              buyerNameAr: claimCounterpartyName,
                              lotId: claimLotId || undefined,
                              claimedQty: Number(claimQty),
                              claimAmount: Number(claimAmount),
                              unitCode: activeProfile.defaultUnits[0] || "KG",
                              reasonAr: claimReasonAr,
                            }
                            : {
                              action: "PROCESS_PRODUCER_DEDUCTION_CLAIM",
                              producerId: claimProducerId,
                              claimType,
                              lotId: claimLotId || undefined,
                              claimedQty: Number(claimQty),
                              claimAmount: Number(claimAmount),
                              unitCode: activeProfile.defaultUnits[0] || "KG",
                              reasonAr: claimReasonAr,
                            },
                          "✅ تم قيد المطالبة والخصم المحاسبي في القطاع بنجاح"
                        )
                      }
                      className="rounded-xl bg-indigo-600 text-white font-black px-3 py-1.5 disabled:opacity-50"
                    >
                      اعتماد المطالبة
                    </button>
                  </div>
                  <input
                    type="text"
                    value={claimReasonAr}
                    onChange={(e) => setClaimReasonAr(e.target.value)}
                    placeholder="سبب المطالبة أو المرتجع..."
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                  />
                </div>
              )}

              {claims.length > 0 && (
                <div className="space-y-1 max-h-40 overflow-y-auto pt-1">
                  {claims.slice(0, 6).map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between text-[11px] px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-900/50"
                    >
                      <span>
                        <strong>{c.claimNumber}</strong> · {c.counterpartyNameAr} ({c.documentNumber || "—"})
                      </span>
                      <span className="font-mono font-black text-indigo-700 dark:text-indigo-300">
                        {fmtNum(c.approvedAmount)} YER
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB 6: Sector Alerts, AR/EN Sector Copilot & OCR Weigh-Ticket Workflow */}
      {subTab === "alerts_copilot_ocr" && (
        <div className="space-y-4">
          {/* Sector Alerts Strip */}
          <div
            data-testid="agri-alerts-box"
            className="rounded-xl border border-amber-500/30 bg-amber-50/40 dark:bg-amber-950/10 p-3 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-black text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                <Bell className="w-4 h-4" />
                <span>
                  تنبيهات قطاع {activeProfile.arName} (سلسلة التبريد / الصلاحية / الحظائر / التسويات) —{" "}
                  {sectorAlerts.length}
                </span>
              </div>
              {!readOnly && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void runApiPost(
                      "/api/agriculture/alerts",
                      {},
                      "✅ تم مزامنة تنبيهات القطاع مع مركز الإشعارات"
                    )
                  }
                  className="px-3 py-1 rounded-lg bg-amber-600 text-white font-black text-[11px] disabled:opacity-50"
                >
                  مزامنة إلى الإشعارات
                </button>
              )}
            </div>

            {sectorAlerts.length === 0 ? (
              <div className="text-[11px] text-slate-500">
                لا توجد تنبيهات تبريد أو صلاحية أو حظائر أو تسويات متأخرة داخل هذا القطاع حالياً.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {sectorAlerts.slice(0, 6).map((a) => (
                  <div
                    key={a.alertId}
                    className={`p-2.5 rounded-lg border text-[11px] space-y-0.5 ${a.severity === "CRITICAL"
                      ? "border-rose-400 bg-rose-50/80 dark:bg-rose-950/30"
                      : "border-amber-300 bg-white/80 dark:bg-slate-900/60"
                      }`}
                  >
                    <div className="font-black">{a.titleAr}</div>
                    <div className="text-slate-600 dark:text-slate-300">{a.detailAr}</div>
                    <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                      الإجراء الموصى: {a.recommendedActionAr}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Sector-Aware AR/EN Copilot */}
            <div
              data-testid="agri-copilot-box"
              className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="font-black text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                  <Bot className="w-4 h-4" />
                  <span>المساعد الذكي للقطاع (AR / EN Sector Copilot)</span>
                </div>
                <select
                  value={copilotLang}
                  onChange={(e) => setCopilotLang(e.target.value as "ar" | "en")}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 text-[11px] font-bold"
                >
                  <option value="ar">العربية (AR)</option>
                  <option value="en">English (EN)</option>
                </select>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={copilotPrompt}
                  onChange={(e) => setCopilotPrompt(e.target.value)}
                  placeholder={
                    copilotLang === "en"
                      ? `Ask about ${activeProfile.enName} lots, alerts, or advances...`
                      : `اسأل عن مخزون أو تنبيهات أو سلف قطاع ${activeProfile.arName}...`
                  }
                  className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runCopilotQuery()}
                  className="rounded-xl bg-emerald-600 text-white font-black px-3 py-1.5 inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>استعلام</span>
                </button>
              </div>

              {copilotReply && (
                <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 p-2.5 space-y-2 text-[11px]">
                  <p className="font-bold leading-relaxed whitespace-pre-wrap">{copilotReply.answer}</p>
                  {copilotReply.metricsSummary?.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {copilotReply.metricsSummary.map((m, idx) => (
                        <span
                          key={idx}
                          className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-200 font-bold"
                        >
                          {m.label}: {m.value}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* OCR Weigh-Ticket & Receipt Workflow */}
            <div
              data-testid="agri-ocr-box"
              className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2.5"
            >
              <div className="font-black text-sky-700 dark:text-sky-300 flex items-center gap-1.5">
                <ScanText className="w-4 h-4" />
                <span>مسح تذاكر الميزان وإيصالات الحظائر/الألبان (OCR → ترحيل المخزون)</span>
              </div>

              <textarea
                rows={3}
                value={ocrTextInput}
                onChange={(e) => setOcrTextInput(e.target.value)}
                placeholder="الصق نص تذكرة الوزن أو الإيصال الزراعي هنا..."
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-[11px]"
              />

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={ocrCycleId}
                  onChange={(e) => setOcrCycleId(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 text-[11px]"
                >
                  <option value="">دورة مفتوحة افتراضية</option>
                  {allSectorCycles.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.isLocked ? "🔒" : "🟢"}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runOcrExtract()}
                  className="rounded-xl bg-sky-600 text-white font-black px-3 py-1.5 disabled:opacity-50"
                >
                  استخراج ومراجعة البيانات
                </button>
                {ocrExtraction && !readOnly && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runApiPost(
                        "/api/agriculture/ocr",
                        {
                          mode: "CONFIRM_AND_POST",
                          harvestCycleId: ocrCycleId || undefined,
                          confirmedDraft: ocrExtraction,
                        },
                        "✅ تم اعتماد التذكرة وتوريد صافي الوزن إلى مستودع القطاع"
                      )
                    }
                    className="rounded-xl bg-emerald-600 text-white font-black px-3 py-1.5 disabled:opacity-50"
                  >
                    اعتماد وترحيل للمخزون
                  </button>
                )}
              </div>

              {ocrExtraction && (
                <div className="rounded-lg bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 p-2 text-[11px] space-y-1">
                  <div>
                    الصنف: <strong>{ocrExtraction.itemNameAr}</strong> · القطاع:{" "}
                    <strong>{ocrExtraction.detectedSectorCode}</strong> · الوثيقة:{" "}
                    <span className="font-mono">{ocrExtraction.ticketOrReceiptNumber || "—"}</span>
                  </div>
                  <div>
                    الوزن/الكمية المستحقة:{" "}
                    <strong className="font-mono">
                      {ocrExtraction.payableNetWeightKg ?? ocrExtraction.quantity} {ocrExtraction.unitCode}
                    </strong>{" "}
                    · السعر: <strong className="font-mono">{fmtNum(ocrExtraction.unitPrice)} YER</strong>
                  </div>
                  {(ocrExtraction.weightArithmeticMismatch || ocrExtraction.amountArithmeticMismatch) && (
                    <div className="text-rose-700 dark:text-rose-300 font-bold">
                      ⚠️ تنبيه عدم تطابق حسابي بين القائم والفارغ والصافي المطبوع ({ocrExtraction.summaryAr})
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
