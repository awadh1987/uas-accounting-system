/**
 * Pure (DB-free) Phase 3 Yemeni Agricultural & Livestock Engine:
 * - Bulk vs. Partial Pricing Tiers
 * - Freshness & Clearance Special Offers
 * - Produce Rejections, Returns & Weight / Quality / Mortality Claims
 * - Sector-Scoped Cold-Chain, Shelf-Life, Pen-Health & Settlement Alerts
 *
 * Mirrors `src/lib/agriculture_py/agri_phase3_engine.py` 1:1.
 */

import {
  assertSameSectorIsolation,
  convertBetweenAgriUnits,
  YEMENI_AGRI_UNITS,
  type AgricultureSectorCode,
  type LivestockSpecies,
  type StorageClimateType,
} from "./agriSectorEngine";
import { assertHarvestCycleUnlocked } from "./agriPhase2Engine";

export type PricingTierCode =
  | "PARTIAL_RETAIL"
  | "STANDARD_WHOLESALE"
  | "BULK_TIER_1"
  | "BULK_TIER_2";

export interface PricingTierRule {
  tierCode: PricingTierCode;
  labelAr: string;
  labelEn: string;
  saleMode: "PARTIAL" | "BULK" | "ANY";
  minBaseQty: number;
  maxBaseQty?: number | null;
  adjustmentPct: number; // +markup% for partial or -discount% for bulk
  fixedPricePerBase?: number | null;
}

export const DEFAULT_SECTOR_PRICING_TIERS: Record<AgricultureSectorCode, PricingTierRule[]> = {
  QAT: [
    { tierCode: "PARTIAL_RETAIL", labelAr: "تجزئة / مفرّق (ربطة / علاقية)", labelEn: "Partial Retail Split", saleMode: "PARTIAL", minBaseQty: 0, maxBaseQty: 20, adjustmentPct: 10 },
    { tierCode: "STANDARD_WHOLESALE", labelAr: "جملة قياسية", labelEn: "Standard Wholesale", saleMode: "BULK", minBaseQty: 0, maxBaseQty: 99.99, adjustmentPct: 0 },
    { tierCode: "BULK_TIER_1", labelAr: "جملة تجارية (100+ كجم)", labelEn: "Bulk Tier 1 (100+ kg)", saleMode: "BULK", minBaseQty: 100, maxBaseQty: 499.99, adjustmentPct: -5 },
    { tierCode: "BULK_TIER_2", labelAr: "تعاقد / جملة كبرى (500+ كجم)", labelEn: "Bulk Tier 2 (500+ kg)", saleMode: "BULK", minBaseQty: 500, maxBaseQty: null, adjustmentPct: -10 },
  ],
  VEGETABLES: [
    { tierCode: "PARTIAL_RETAIL", labelAr: "تجزئة صناديق / كجم", labelEn: "Partial Crate/Kg", saleMode: "PARTIAL", minBaseQty: 0, maxBaseQty: 48, adjustmentPct: 8 },
    { tierCode: "STANDARD_WHOLESALE", labelAr: "جملة سوق الخضار", labelEn: "Wholesale Produce", saleMode: "BULK", minBaseQty: 0, maxBaseQty: 239.99, adjustmentPct: 0 },
    { tierCode: "BULK_TIER_1", labelAr: "جملة متوسطة (240+ كجم)", labelEn: "Bulk Tier 1 (240+ kg)", saleMode: "BULK", minBaseQty: 240, maxBaseQty: 999.99, adjustmentPct: -6 },
    { tierCode: "BULK_TIER_2", labelAr: "شحنة كاملة (1+ طن)", labelEn: "Bulk Tier 2 (1+ ton)", saleMode: "BULK", minBaseQty: 1000, maxBaseQty: null, adjustmentPct: -12 },
  ],
  FRUITS: [
    { tierCode: "PARTIAL_RETAIL", labelAr: "تجزئة كراتين / كجم", labelEn: "Partial Carton/Kg", saleMode: "PARTIAL", minBaseQty: 0, maxBaseQty: 40, adjustmentPct: 8 },
    { tierCode: "STANDARD_WHOLESALE", labelAr: "جملة فواكه قياسية", labelEn: "Wholesale Fruits", saleMode: "BULK", minBaseQty: 0, maxBaseQty: 199.99, adjustmentPct: 0 },
    { tierCode: "BULK_TIER_1", labelAr: "جملة متوسطة (200+ كجم)", labelEn: "Bulk Tier 1 (200+ kg)", saleMode: "BULK", minBaseQty: 200, maxBaseQty: 999.99, adjustmentPct: -6 },
    { tierCode: "BULK_TIER_2", labelAr: "توريد مركزي (1+ طن)", labelEn: "Bulk Tier 2 (1+ ton)", saleMode: "BULK", minBaseQty: 1000, maxBaseQty: null, adjustmentPct: -11 },
  ],
  CROPS_GRAINS: [
    { tierCode: "PARTIAL_RETAIL", labelAr: "بيع مفرد أقل من جوال", labelEn: "Partial Sack", saleMode: "PARTIAL", minBaseQty: 0, maxBaseQty: 49.99, adjustmentPct: 7 },
    { tierCode: "STANDARD_WHOLESALE", labelAr: "جملة جوالات", labelEn: "Standard Sacks", saleMode: "BULK", minBaseQty: 0, maxBaseQty: 499.99, adjustmentPct: 0 },
    { tierCode: "BULK_TIER_1", labelAr: "جملة (10+ جوال / 500+ كجم)", labelEn: "Bulk Tier 1 (500+ kg)", saleMode: "BULK", minBaseQty: 500, maxBaseQty: 4999.99, adjustmentPct: -5 },
    { tierCode: "BULK_TIER_2", labelAr: "عقود مطاحن وتخزين (5+ طن)", labelEn: "Bulk Tier 2 (5+ tons)", saleMode: "BULK", minBaseQty: 5000, maxBaseQty: null, adjustmentPct: -10 },
  ],
  LIVESTOCK: [
    { tierCode: "PARTIAL_RETAIL", labelAr: "بيع فردي (رأس / رؤوس محدودة)", labelEn: "Individual Head Split", saleMode: "PARTIAL", minBaseQty: 0, maxBaseQty: 225, adjustmentPct: 5 },
    { tierCode: "STANDARD_WHOLESALE", labelAr: "جملة مجموعة / حظيرة", labelEn: "Standard Group", saleMode: "BULK", minBaseQty: 0, maxBaseQty: 899.99, adjustmentPct: 0 },
    { tierCode: "BULK_TIER_1", labelAr: "قطيع كامل (900+ كجم حي)", labelEn: "Full Herd Lot (900+ kg)", saleMode: "BULK", minBaseQty: 900, maxBaseQty: 4499.99, adjustmentPct: -4 },
    { tierCode: "BULK_TIER_2", labelAr: "قطعان كبرى (4500+ كجم حي)", labelEn: "Major Herd Contract", saleMode: "BULK", minBaseQty: 4500, maxBaseQty: null, adjustmentPct: -8 },
  ],
  DAIRY: [
    { tierCode: "PARTIAL_RETAIL", labelAr: "تجزئة / توزيع يومي (لتر)", labelEn: "Partial Daily Liter", saleMode: "PARTIAL", minBaseQty: 0, maxBaseQty: 50, adjustmentPct: 8 },
    { tierCode: "STANDARD_WHOLESALE", labelAr: "جملة مبردة", labelEn: "Chilled Wholesale", saleMode: "BULK", minBaseQty: 0, maxBaseQty: 199.99, adjustmentPct: 0 },
    { tierCode: "BULK_TIER_1", labelAr: "توريد خزان (200+ لتر)", labelEn: "Bulk Tank (200+ L)", saleMode: "BULK", minBaseQty: 200, maxBaseQty: 999.99, adjustmentPct: -5 },
    { tierCode: "BULK_TIER_2", labelAr: "عقود معامل ألبان (1000+ لتر)", labelEn: "Dairy Plant Contract", saleMode: "BULK", minBaseQty: 1000, maxBaseQty: null, adjustmentPct: -10 },
  ],
  HERBS_SPICES_INPUTS: [
    { tierCode: "PARTIAL_RETAIL", labelAr: "تجزئة عبوات / كجم", labelEn: "Partial Package", saleMode: "PARTIAL", minBaseQty: 0, maxBaseQty: 25, adjustmentPct: 10 },
    { tierCode: "STANDARD_WHOLESALE", labelAr: "جملة قياسية", labelEn: "Standard Wholesale", saleMode: "BULK", minBaseQty: 0, maxBaseQty: 199.99, adjustmentPct: 0 },
    { tierCode: "BULK_TIER_1", labelAr: "جملة كميات (200+ كجم)", labelEn: "Bulk Tier 1 (200+ kg)", saleMode: "BULK", minBaseQty: 200, maxBaseQty: 999.99, adjustmentPct: -6 },
    { tierCode: "BULK_TIER_2", labelAr: "توريد مشاريع (1+ طن)", labelEn: "Project Bulk (1+ ton)", saleMode: "BULK", minBaseQty: 1000, maxBaseQty: null, adjustmentPct: -12 },
  ],
};

function round2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function round4(v: number): number {
  return Math.round((v + Number.EPSILON) * 10000) / 10000;
}

export interface TieredPriceEvaluation {
  sectorCode: AgricultureSectorCode;
  saleMode: "BULK" | "PARTIAL";
  unitCode: string;
  lotBaseUnit: "LITER" | "KG";
  requestedQty: number;
  requestedBaseQty: number;
  appliedTierCode: PricingTierCode;
  appliedTierLabelAr: string;
  appliedTierLabelEn: string;
  baseUnitPricePerBase: number;
  tierPricePerBase: number;
  clearanceDiscountPct: number;
  finalPricePerBase: number;
  finalPricePerEnteredUnit: number;
  lineTotal: number;
  totalSavingsAmount: number;
}

export function evaluateTieredLotPrice(params: {
  sectorCode: AgricultureSectorCode;
  saleMode: "BULK" | "PARTIAL";
  requestedQty: number;
  unitCode: string;
  baseUnitPricePerBase: number;
  tiers?: PricingTierRule[];
  clearanceDiscountPct?: number;
  minFloorPricePerBase?: number;
}): TieredPriceEvaluation {
  const reqQty = Number(params.requestedQty);
  if (!Number.isFinite(reqQty) || reqQty <= 0) {
    throw new Error("يرجى إدخال كمية موجبة لحساب التسعير");
  }
  const uCode = params.unitCode.trim().toUpperCase();
  const unitSpec = YEMENI_AGRI_UNITS[uCode];
  if (!unitSpec) {
    throw new Error(`وحدة غير مدعومة للتسعير: ${uCode}`);
  }
  if (Math.abs(reqQty - Math.round(reqQty)) > 0.0001 && !unitSpec.allowsPartialSplit) {
    throw new Error(`الوحدة (${unitSpec.arLabel}) لا تقبل التجزئة الكسرية`);
  }

  const lotBaseUnit: "LITER" | "KG" = params.sectorCode === "DAIRY" ? "LITER" : "KG";
  const requestedBaseQty =
    uCode === lotBaseUnit ? round4(reqQty) : convertBetweenAgriUnits(reqQty, uCode, lotBaseUnit);

  const tierList = (
    params.tiers && params.tiers.length > 0
      ? params.tiers
      : DEFAULT_SECTOR_PRICING_TIERS[params.sectorCode]
  ).slice();

  const matching = tierList
    .filter((t) => {
      if (t.saleMode !== "ANY" && t.saleMode !== params.saleMode) return false;
      if (requestedBaseQty < Number(t.minBaseQty || 0)) return false;
      if (t.maxBaseQty !== undefined && t.maxBaseQty !== null && requestedBaseQty > Number(t.maxBaseQty)) {
        return false;
      }
      return true;
    })
    .sort((a, b) => Number(b.minBaseQty || 0) - Number(a.minBaseQty || 0));

  const chosen: PricingTierRule =
    matching[0] ||
    tierList.find((t) => t.saleMode === params.saleMode) || {
      tierCode: params.saleMode === "PARTIAL" ? "PARTIAL_RETAIL" : "STANDARD_WHOLESALE",
      labelAr: params.saleMode === "PARTIAL" ? "سعر التجزئة" : "سعر الجملة القياسي",
      labelEn: params.saleMode === "PARTIAL" ? "Partial Price" : "Wholesale Price",
      saleMode: params.saleMode,
      minBaseQty: 0,
      adjustmentPct: 0,
    };

  const basePrice = Math.max(0, Number(params.baseUnitPricePerBase || 0));
  const tierPricePerBase =
    chosen.fixedPricePerBase !== undefined && chosen.fixedPricePerBase !== null && Number(chosen.fixedPricePerBase) > 0
      ? round2(Number(chosen.fixedPricePerBase))
      : round2(basePrice * (1 + Number(chosen.adjustmentPct || 0) / 100));

  const clearancePct = Math.max(0, Math.min(90, Number(params.clearanceDiscountPct || 0)));
  let finalPricePerBase = round2(tierPricePerBase * (1 - clearancePct / 100));
  const floor = Math.max(0, Number(params.minFloorPricePerBase || 0));
  if (floor > 0 && finalPricePerBase < floor) {
    finalPricePerBase = round2(floor);
  }

  const lineTotal = round2(requestedBaseQty * finalPricePerBase);
  const standardTotal = round2(requestedBaseQty * basePrice);
  const totalSavingsAmount = round2(Math.max(0, standardTotal - lineTotal));
  const basePerEnteredUnit = requestedBaseQty / reqQty;
  const finalPricePerEnteredUnit = round2(finalPricePerBase * basePerEnteredUnit);

  return {
    sectorCode: params.sectorCode,
    saleMode: params.saleMode,
    unitCode: uCode,
    lotBaseUnit,
    requestedQty: reqQty,
    requestedBaseQty,
    appliedTierCode: chosen.tierCode,
    appliedTierLabelAr: chosen.labelAr,
    appliedTierLabelEn: chosen.labelEn,
    baseUnitPricePerBase: round2(basePrice),
    tierPricePerBase,
    clearanceDiscountPct: clearancePct,
    finalPricePerBase,
    finalPricePerEnteredUnit,
    lineTotal,
    totalSavingsAmount,
  };
}

// ---------------------------------------------------------------------------
// Freshness & Clearance Special Offers
// ---------------------------------------------------------------------------

export type FreshnessState =
  | "PEAK_FRESH"
  | "SAME_DAY_CLEARANCE"
  | "NEAR_EXPIRY_CLEARANCE"
  | "EXPIRED";

export type SpecialOfferKind =
  | "FRESH_HARVEST_PROMO"
  | "SAME_DAY_QAT_CLEARANCE"
  | "NEAR_EXPIRY_MARKDOWN"
  | "BULK_VOLUME_DEAL";

export interface LotFreshnessEvaluation {
  sectorCode: AgricultureSectorCode;
  ageHours: number;
  hoursUntilExpiry: number | null;
  freshnessState: FreshnessState;
  recommendedDiscountPct: number;
  isSalable: boolean;
  badgeAr: string;
  badgeEn: string;
}

export function evaluateLotFreshnessAndClearance(params: {
  sectorCode: AgricultureSectorCode;
  receivedAt: Date | string;
  expiresAt?: Date | string | null;
  now?: Date | string;
  chillerTempC?: number | null;
  manualDiscountPct?: number;
}): LotFreshnessEvaluation {
  const nowMs = params.now ? new Date(params.now).getTime() : Date.now();
  const recvMs = new Date(params.receivedAt).getTime();
  const ageHours = Number.isFinite(recvMs) ? round2(Math.max(0, (nowMs - recvMs) / 3600000)) : 0;

  let hoursUntilExpiry: number | null = null;
  if (params.expiresAt) {
    const expStr = String(params.expiresAt).trim();
    const normalizedExp = /^\d{4}-\d{2}-\d{2}$/.test(expStr) ? `${expStr}T23:59:59.000Z` : expStr;
    const expMs = new Date(normalizedExp).getTime();
    if (Number.isFinite(expMs)) {
      hoursUntilExpiry = round2((expMs - nowMs) / 3600000);
    }
  }

  if (hoursUntilExpiry !== null && hoursUntilExpiry <= 0) {
    return {
      sectorCode: params.sectorCode,
      ageHours,
      hoursUntilExpiry,
      freshnessState: "EXPIRED",
      recommendedDiscountPct: 0,
      isSalable: false,
      badgeAr: "منتهي الصلاحية — محظور الصرف",
      badgeEn: "Expired — Sale Blocked",
    };
  }

  if (params.sectorCode === "QAT" && ageHours >= 10) {
    const disc = params.manualDiscountPct !== undefined ? Math.max(0, params.manualDiscountPct) : 20;
    return {
      sectorCode: params.sectorCode,
      ageHours,
      hoursUntilExpiry,
      freshnessState: "SAME_DAY_CLEARANCE",
      recommendedDiscountPct: disc,
      isSalable: true,
      badgeAr: `تصفية قات طازج اليوم (-${disc}%)`,
      badgeEn: `Same-Day Qat Clearance (-${disc}%)`,
    };
  }

  if (hoursUntilExpiry !== null && hoursUntilExpiry <= 24) {
    const disc = params.manualDiscountPct !== undefined ? Math.max(0, params.manualDiscountPct) : 25;
    return {
      sectorCode: params.sectorCode,
      ageHours,
      hoursUntilExpiry,
      freshnessState: "NEAR_EXPIRY_CLEARANCE",
      recommendedDiscountPct: disc,
      isSalable: true,
      badgeAr: `تصفية عاجلة قبل انتهاء الصلاحية (-${disc}%)`,
      badgeEn: `Urgent Near-Expiry Clearance (-${disc}%)`,
    };
  }

  if (hoursUntilExpiry !== null && hoursUntilExpiry <= 48) {
    const disc = params.manualDiscountPct !== undefined ? Math.max(0, params.manualDiscountPct) : 15;
    return {
      sectorCode: params.sectorCode,
      ageHours,
      hoursUntilExpiry,
      freshnessState: "NEAR_EXPIRY_CLEARANCE",
      recommendedDiscountPct: disc,
      isSalable: true,
      badgeAr: `عرض تصفية قريب الانتهاء (-${disc}%)`,
      badgeEn: `Near-Expiry Offer (-${disc}%)`,
    };
  }

  const manual = Math.max(0, Number(params.manualDiscountPct || 0));
  return {
    sectorCode: params.sectorCode,
    ageHours,
    hoursUntilExpiry,
    freshnessState: "PEAK_FRESH",
    recommendedDiscountPct: manual,
    isSalable: true,
    badgeAr: manual > 0 ? `عرض محصول طازج (-${manual}%)` : "طازج ذروة الجودة",
    badgeEn: manual > 0 ? `Fresh Promo (-${manual}%)` : "Peak Freshness",
  };
}

export interface CatalogOfferValidityMeta {
  offerKind: SpecialOfferKind;
  discountPct: number;
  originalUnitPrice: number;
  bulkTierPrice?: number;
  bulkMinQty?: number;
  clearanceLabelAr?: string;
  expiresAt?: string | null;
}

const OFFER_DELIM = " ||AGRI_OFFER:";
export function formatCatalogOfferValidityNote(
  cleanNote: string | null | undefined,
  meta: CatalogOfferValidityMeta
): string {
  const base = String(cleanNote || "").split(OFFER_DELIM)[0].trim();
  const tag = `${OFFER_DELIM}${JSON.stringify(meta)}`;
  return base ? `${base} ${tag}` : tag.trimStart();
}

export function parseCatalogOfferValidityNote(rawNote: string | null | undefined): {
  cleanNote: string;
  offerMeta: CatalogOfferValidityMeta | null;
} {
  const raw = String(rawNote || "");
  const trimmedDelim = OFFER_DELIM.trimStart();
  let idx = raw.indexOf(OFFER_DELIM);
  let activeDelim = OFFER_DELIM;
  if (idx < 0 && raw.startsWith(trimmedDelim)) {
    idx = 0;
    activeDelim = trimmedDelim;
  }
  if (idx < 0) return { cleanNote: raw.trim(), offerMeta: null };
  const cleanNote = raw.slice(0, idx).trim();
  try {
    const parsed = JSON.parse(raw.slice(idx + activeDelim.length).trim());
    if (parsed && typeof parsed === "object" && "discountPct" in parsed) {
      return { cleanNote, offerMeta: parsed as CatalogOfferValidityMeta };
    }
  } catch {
    // ignore malformed json
  }
  return { cleanNote, offerMeta: null };
}

// ---------------------------------------------------------------------------
// Produce Rejections, Returns & Weight / Quality / Mortality Claims
// ---------------------------------------------------------------------------

export type ClaimType =
  | "PRODUCE_REJECTION"
  | "BUYER_SALES_RETURN"
  | "WEIGHT_SHORTAGE_CLAIM"
  | "QUALITY_SPOILAGE_CLAIM"
  | "LIVESTOCK_MORTALITY_CLAIM";

export type ClaimCounterpartyKind = "BUYER" | "PRODUCER";
export type ClaimDisposition = "RESTOCK_SALABLE" | "WRITE_OFF_LOSS" | "FINANCIAL_ONLY";

export interface ClaimFinancialResult {
  sectorCode: AgricultureSectorCode;
  claimType: ClaimType;
  counterpartyKind: ClaimCounterpartyKind;
  unitCode: string;
  lotBaseUnit: "LITER" | "KG";
  claimedQty: number;
  claimedBaseQty: number;
  grossClaimAmount: number;
  approvedAmount: number;
  disposition: ClaimDisposition;
  restockBaseQty: number;
  writeOffBaseQty: number;
  accountingAction: "ISSUE_SALES_CREDIT_NOTE" | "ISSUE_VENDOR_DEBIT_NOTE";
}

export function calculateClaimFinancialImpact(params: {
  sectorCode: AgricultureSectorCode;
  claimType: ClaimType;
  counterpartyKind: ClaimCounterpartyKind;
  claimedQty: number;
  unitCode: string;
  unitPricePerEnteredUnit: number;
  explicitClaimAmount?: number | null;
  maxDocumentAmount?: number | null;
  disposition?: ClaimDisposition;
  cycleIsLocked?: boolean;
  cycleName?: string | null;
}): ClaimFinancialResult {
  if (params.cycleIsLocked) {
    assertHarvestCycleUnlocked(
      { name: params.cycleName || "", isLocked: true },
      `claim:${params.claimType}`
    );
  }
  const qty = Math.max(0, Number(params.claimedQty || 0));
  if (qty <= 0) {
    throw new Error("كمية المطالبة أو المرتجع يجب أن تكون أكبر من صفر");
  }
  const uCode = params.unitCode.trim().toUpperCase();
  if (!YEMENI_AGRI_UNITS[uCode]) {
    throw new Error(`وحدة المطالبة غير مدعومة: ${uCode}`);
  }
  const lotBaseUnit: "LITER" | "KG" = params.sectorCode === "DAIRY" ? "LITER" : "KG";
  const claimedBaseQty =
    uCode === lotBaseUnit ? round4(qty) : convertBetweenAgriUnits(qty, uCode, lotBaseUnit);

  const unitPrice = Math.max(0, Number(params.unitPricePerEnteredUnit || 0));
  const grossRaw =
    params.explicitClaimAmount !== undefined &&
    params.explicitClaimAmount !== null &&
    Number(params.explicitClaimAmount) > 0
      ? Number(params.explicitClaimAmount)
      : qty * unitPrice;
  const grossClaimAmount = round2(Math.max(0, grossRaw));

  const maxCap =
    params.maxDocumentAmount !== undefined &&
    params.maxDocumentAmount !== null &&
    Number(params.maxDocumentAmount) > 0
      ? Number(params.maxDocumentAmount)
      : grossClaimAmount;
  const approvedAmount = round2(Math.min(grossClaimAmount, maxCap));

  let disposition: ClaimDisposition =
    params.disposition ||
    (params.claimType === "BUYER_SALES_RETURN" ? "RESTOCK_SALABLE" : "WRITE_OFF_LOSS");
  if (
    (params.claimType === "LIVESTOCK_MORTALITY_CLAIM" ||
      params.claimType === "QUALITY_SPOILAGE_CLAIM") &&
    disposition === "RESTOCK_SALABLE"
  ) {
    disposition = "WRITE_OFF_LOSS";
  }

  return {
    sectorCode: params.sectorCode,
    claimType: params.claimType,
    counterpartyKind: params.counterpartyKind,
    unitCode: uCode,
    lotBaseUnit,
    claimedQty: qty,
    claimedBaseQty,
    grossClaimAmount,
    approvedAmount,
    disposition,
    restockBaseQty: disposition === "RESTOCK_SALABLE" ? claimedBaseQty : 0,
    writeOffBaseQty: disposition === "WRITE_OFF_LOSS" ? claimedBaseQty : 0,
    accountingAction:
      params.counterpartyKind === "BUYER" ? "ISSUE_SALES_CREDIT_NOTE" : "ISSUE_VENDOR_DEBIT_NOTE",
  };
}

// ---------------------------------------------------------------------------
// Sector-Scoped Operational Alerts Engine
// ---------------------------------------------------------------------------

export type SectorAlertCategory = "COLD_CHAIN" | "SHELF_LIFE" | "PEN_HEALTH" | "SETTLEMENT";
export type SectorAlertSeverity = "INFO" | "WARNING" | "CRITICAL";

export interface SectorOperationalAlert {
  alertId: string;
  sectorCode: AgricultureSectorCode;
  category: SectorAlertCategory;
  severity: SectorAlertSeverity;
  titleAr: string;
  titleEn: string;
  detailAr: string;
  detailEn: string;
  entityType: string;
  entityId: string;
  recommendedActionAr: string;
  recommendedActionEn: string;
}

export function evaluateSectorOperationalAlerts(params: {
  sectorCode: AgricultureSectorCode;
  now?: Date | string;
  lots: Array<{
    id: string;
    lotNumber: string;
    sectorCode: AgricultureSectorCode;
    currentQuantity: number;
    initialQuantity: number;
    shrinkageCount?: number;
    receivedDate: Date | string;
    expiresAt?: string | null;
    climateType?: StorageClimateType;
    chillerTempC?: number | null;
    acidityPh?: number | null;
    species?: LivestockSpecies;
    headCount?: number | null;
    quarantinedHeads?: number | null;
    healthStatus?: string | null;
  }>;
  manifests?: Array<{
    id: string;
    dispatchNumber: string;
    sectorCode: AgricultureSectorCode;
    tripStatus: string;
    chillerTempC?: number | null;
  }>;
  openAdvances?: Array<{
    id: string;
    advanceNumber: string;
    sectorCode: AgricultureSectorCode;
    producerNameAr: string;
    remainingAmount: number;
    createdAt: Date | string;
  }>;
  unpaidProducerBills?: Array<{
    id: string;
    billNumber: string;
    sectorCode: AgricultureSectorCode;
    producerNameAr: string;
    balanceDue: number;
  }>;
}): SectorOperationalAlert[] {
  const alerts: SectorOperationalAlert[] = [];
  const nowMs = params.now ? new Date(params.now).getTime() : Date.now();

  for (const lot of params.lots) {
    assertSameSectorIsolation(lot.sectorCode, params.sectorCode, `alert_lot:${lot.lotNumber}`);
    if (Number(lot.currentQuantity || 0) <= 0) continue;

    // 1. Cold-chain thermal & acidity monitoring (Dairy & Cold Storage)
    const isColdMonitored =
      params.sectorCode === "DAIRY" ||
      lot.climateType === "COLD_STORAGE" ||
      lot.climateType === "MILK_CHILLER";
    if (isColdMonitored && lot.chillerTempC !== undefined && lot.chillerTempC !== null) {
      const temp = Number(lot.chillerTempC);
      if (temp > 6.0) {
        const critical = temp > 8.0;
        alerts.push({
          alertId: `cold:${lot.id}`,
          sectorCode: params.sectorCode,
          category: "COLD_CHAIN",
          severity: critical ? "CRITICAL" : "WARNING",
          titleAr: critical
            ? `خطر تبريد حرج (${temp}°C) — ${lot.lotNumber}`
            : `ارتفاع حرارة التبريد (${temp}°C) — ${lot.lotNumber}`,
          titleEn: critical
            ? `Critical Cold-Chain Breach (${temp}°C) — ${lot.lotNumber}`
            : `Cold-Chain Temp Warning (${temp}°C) — ${lot.lotNumber}`,
          detailAr: `الدفعة ${lot.lotNumber} تجاوزت حد الأمان (6.0°C). الكمية: ${lot.currentQuantity}.`,
          detailEn: `Lot ${lot.lotNumber} exceeded 6.0°C safety threshold. Qty: ${lot.currentQuantity}.`,
          entityType: "InventoryLot",
          entityId: lot.id,
          recommendedActionAr: "فحص خزان/غرفة التبريد فوراً أو تصفية الدفعة",
          recommendedActionEn: "Inspect chiller unit immediately or trigger clearance",
        });
      }
    }
    if (params.sectorCode === "DAIRY" && lot.acidityPh !== undefined && lot.acidityPh !== null) {
      const ph = Number(lot.acidityPh);
      if (ph < 6.5 || ph > 6.85) {
        alerts.push({
          alertId: `ph:${lot.id}`,
          sectorCode: params.sectorCode,
          category: "COLD_CHAIN",
          severity: "CRITICAL",
          titleAr: `انحراف حموضة الحليب (pH ${ph}) — ${lot.lotNumber}`,
          titleEn: `Milk Acidity pH Deviation (${ph}) — ${lot.lotNumber}`,
          detailAr: `درجة pH خارج النطاق القياسي (6.5 - 6.85) وتستوجب الفرز أو الاستبعاد.`,
          detailEn: `pH ${ph} is outside 6.5-6.85 safe milk range.`,
          entityType: "InventoryLot",
          entityId: lot.id,
          recommendedActionAr: "عزل الدفعة أو تسجيل مطالبة جودة",
          recommendedActionEn: "Quarantine milk batch or record quality claim",
        });
      }
    }

    // 2. Shelf-life & Freshness Clearance monitoring
    const fresh = evaluateLotFreshnessAndClearance({
      sectorCode: params.sectorCode,
      receivedAt: lot.receivedDate,
      expiresAt: lot.expiresAt,
      now: new Date(nowMs),
      chillerTempC: lot.chillerTempC,
    });
    if (fresh.freshnessState !== "PEAK_FRESH") {
      alerts.push({
        alertId: `shelf:${lot.id}`,
        sectorCode: params.sectorCode,
        category: "SHELF_LIFE",
        severity: fresh.freshnessState === "EXPIRED" ? "CRITICAL" : "WARNING",
        titleAr: `${fresh.badgeAr} — ${lot.lotNumber}`,
        titleEn: `${fresh.badgeEn} — ${lot.lotNumber}`,
        detailAr: `متاح ${lot.currentQuantity} في الدفعة ${lot.lotNumber}.`,
        detailEn: `Available ${lot.currentQuantity} in lot ${lot.lotNumber}.`,
        entityType: "InventoryLot",
        entityId: lot.id,
        recommendedActionAr:
          fresh.freshnessState === "EXPIRED"
            ? "تسجيل فاقد/إتلاف فوري ومنع البيع"
            : `نشر عرض تصفية بخصم مقترح ${fresh.recommendedDiscountPct}%`,
        recommendedActionEn:
          fresh.freshnessState === "EXPIRED"
            ? "Write off expired stock immediately"
            : `Publish clearance offer at ${fresh.recommendedDiscountPct}% discount`,
      });
    }

    // 3. Livestock Pen Health & Mortality monitoring
    if (params.sectorCode === "LIVESTOCK") {
      const qHeads = Number(lot.quarantinedHeads || 0);
      const shrinkRatio =
        Number(lot.initialQuantity || 0) > 0
          ? Number(lot.shrinkageCount || 0) / Number(lot.initialQuantity)
          : 0;
      if (
        qHeads > 0 ||
        (lot.healthStatus && lot.healthStatus !== "HEALTHY") ||
        shrinkRatio >= 0.05
      ) {
        alerts.push({
          alertId: `pen:${lot.id}`,
          sectorCode: "LIVESTOCK",
          category: "PEN_HEALTH",
          severity: qHeads >= 3 || shrinkRatio >= 0.1 ? "CRITICAL" : "WARNING",
          titleAr: `تنبيه صحة القطيع / الحظيرة — ${lot.lotNumber}`,
          titleEn: `Livestock Pen Health Alert — ${lot.lotNumber}`,
          detailAr: `عزل صحي: ${qHeads} رأس | نسبة الفقد/النافق: ${round2(shrinkRatio * 100)}%.`,
          detailEn: `Quarantined: ${qHeads} heads | Loss ratio: ${round2(shrinkRatio * 100)}%.`,
          entityType: "InventoryLot",
          entityId: lot.id,
          recommendedActionAr: "فحص بيطري أو تسجيل مطالبة نافق",
          recommendedActionEn: "Schedule vet inspection or record mortality claim",
        });
      }
    }
  }

  for (const m of params.manifests || []) {
    assertSameSectorIsolation(m.sectorCode, params.sectorCode, `alert_dispatch:${m.dispatchNumber}`);
    if (
      m.tripStatus === "IN_TRANSIT" &&
      m.chillerTempC !== undefined &&
      m.chillerTempC !== null &&
      Number(m.chillerTempC) > 6.5
    ) {
      alerts.push({
        alertId: `dsp_cold:${m.id}`,
        sectorCode: params.sectorCode,
        category: "COLD_CHAIN",
        severity: "CRITICAL",
        titleAr: `ارتفاع حرارة شحنة مبردة أثناء النقل (${m.chillerTempC}°C)`,
        titleEn: `In-Transit Chiller Temperature Alert (${m.chillerTempC}°C)`,
        detailAr: `بيان الترحيل ${m.dispatchNumber} تجاوز حرارة النقل الآمنة.`,
        detailEn: `Dispatch ${m.dispatchNumber} exceeded safe transport temperature.`,
        entityType: "CommercialDispatchOrder",
        entityId: m.id,
        recommendedActionAr: "التنسيق الفوري مع السائق وتحويل الشحنة للتبريد",
        recommendedActionEn: "Contact driver immediately to restore cooling",
      });
    }
  }

  for (const adv of params.openAdvances || []) {
    assertSameSectorIsolation(adv.sectorCode, params.sectorCode, `alert_adv:${adv.advanceNumber}`);
    if (Number(adv.remainingAmount || 0) > 0) {
      alerts.push({
        alertId: `adv:${adv.id}`,
        sectorCode: params.sectorCode,
        category: "SETTLEMENT",
        severity: Number(adv.remainingAmount) >= 100000 ? "WARNING" : "INFO",
        titleAr: `سلفة مفتوحة بانتظار التسوية (${adv.producerNameAr})`,
        titleEn: `Open Producer Advance Pending Settlement (${adv.producerNameAr})`,
        detailAr: `السلفة ${adv.advanceNumber} بمبلغ متبقٍ ${adv.remainingAmount} YER.`,
        detailEn: `Advance ${adv.advanceNumber} has ${adv.remainingAmount} YER remaining.`,
        entityType: "ProducerAdvance",
        entityId: adv.id,
        recommendedActionAr: "تصفية السلفة مع تسوية القطفة / التوريد القادمة",
        recommendedActionEn: "Deduct balance on next cycle settlement",
      });
    }
  }

  for (const bill of params.unpaidProducerBills || []) {
    assertSameSectorIsolation(bill.sectorCode, params.sectorCode, `alert_bill:${bill.billNumber}`);
    if (Number(bill.balanceDue || 0) > 0.01) {
      alerts.push({
        alertId: `bill:${bill.id}`,
        sectorCode: params.sectorCode,
        category: "SETTLEMENT",
        severity: "WARNING",
        titleAr: `تسوية منتج مستحقة الدفع (${bill.producerNameAr})`,
        titleEn: `Unpaid Producer Settlement (${bill.producerNameAr})`,
        detailAr: `التسوية ${bill.billNumber} برصيد متبقٍ ${bill.balanceDue} YER.`,
        detailEn: `Settlement ${bill.billNumber} balance due: ${bill.balanceDue} YER.`,
        entityType: "VendorBill",
        entityId: bill.id,
        recommendedActionAr: "صرف صافي التسوية من الخزينة",
        recommendedActionEn: "Disburse net settlement payout from treasury",
      });
    }
  }

  return alerts;
}
