/**
 * Pure (DB-free) Phase 2 Yemeni Agricultural & Livestock Supply Chain Engine:
 * - Sector-isolated farmer / herder / milk-supplier profiles
 * - Farms / plots / wells / pens / herds / milking centers & cycles
 * - Harvest/cycle lock guard (`423 HARVEST_LOCKED`)
 * - Producer advances (سلف) & settlements (تسويات) across Qat, Crops, Produce, Livestock, Dairy
 * - Bulk & partial buyer trading planner across Yemeni units & FEFO lots
 * - Field / pen / intake-to-market dispatch manifests
 *
 * Mirrors `src/lib/agriculture_py/agri_phase2_engine.py` 1:1.
 */

import {
  assertSameSectorIsolation,
  calculatePartialOrBulkPrice,
  convertBetweenAgriUnits,
  selectFefoLots,
  YEMENI_AGRI_UNITS,
  type AgricultureSectorCode,
  type LivestockSpecies,
  type StorageClimateType,
} from "./agriSectorEngine";

export const PRODUCER_ROLES = [
  "QAT_FARMER",
  "PRODUCE_FARMER",
  "CROP_FARMER",
  "LIVESTOCK_HERDER",
  "DAIRY_SUPPLIER",
  "HERBS_INPUTS_PRODUCER",
] as const;

export type ProducerRole = (typeof PRODUCER_ROLES)[number];

export const PRODUCER_ROLE_LABELS: Record<ProducerRole, { ar: string; en: string }> = {
  QAT_FARMER: { ar: "مزارع قات", en: "Qat Farmer" },
  PRODUCE_FARMER: { ar: "مزارع خضروات وفواكه", en: "Produce Farmer" },
  CROP_FARMER: { ar: "مزارع محاصيل وحبوب", en: "Crops & Grains Farmer" },
  LIVESTOCK_HERDER: { ar: "مربي مواشي / حظيرة", en: "Livestock Herder" },
  DAIRY_SUPPLIER: { ar: "مورد حليب / منتج ألبان", en: "Dairy Supplier" },
  HERBS_INPUTS_PRODUCER: { ar: "منتج أعشاب ومدخلات", en: "Herbs & Inputs Producer" },
};

export const SECTOR_ALLOWED_PRODUCER_ROLES: Record<AgricultureSectorCode, ProducerRole[]> = {
  QAT: ["QAT_FARMER"],
  VEGETABLES: ["PRODUCE_FARMER"],
  FRUITS: ["PRODUCE_FARMER"],
  CROPS_GRAINS: ["CROP_FARMER"],
  LIVESTOCK: ["LIVESTOCK_HERDER"],
  DAIRY: ["DAIRY_SUPPLIER", "LIVESTOCK_HERDER"],
  HERBS_SPICES_INPUTS: ["HERBS_INPUTS_PRODUCER", "CROP_FARMER"],
};

export const PRODUCTION_FACILITY_KINDS = [
  "QAT_FARM",
  "VEGETABLE_FARM",
  "FRUIT_ORCHARD",
  "GRAIN_FARM",
  "LIVESTOCK_RANCH",
  "DAIRY_COLLECTION_CENTER",
  "HERBS_INPUTS_FARM",
] as const;

export type ProductionFacilityKind = (typeof PRODUCTION_FACILITY_KINDS)[number];

export const FACILITY_KIND_LABELS: Record<ProductionFacilityKind, { ar: string; en: string }> = {
  QAT_FARM: { ar: "مزرعة / محطة قات", en: "Qat Farm" },
  VEGETABLE_FARM: { ar: "مزرعة خضروات", en: "Vegetable Farm" },
  FRUIT_ORCHARD: { ar: "بستان فواكه", en: "Fruit Orchard" },
  GRAIN_FARM: { ar: "مزرعة محاصيل وحبوب", en: "Grain Farm" },
  LIVESTOCK_RANCH: { ar: "حظيرة / مرعى مواشي", en: "Livestock Ranch" },
  DAIRY_COLLECTION_CENTER: { ar: "مركز تجميع وتبريد ألبان", en: "Dairy Collection Center" },
  HERBS_INPUTS_FARM: { ar: "منشأة أعشاب ومدخلات", en: "Herbs & Inputs Facility" },
};

export const SECTOR_DEFAULT_FACILITY_KIND: Record<AgricultureSectorCode, ProductionFacilityKind> = {
  QAT: "QAT_FARM",
  VEGETABLES: "VEGETABLE_FARM",
  FRUITS: "FRUIT_ORCHARD",
  CROPS_GRAINS: "GRAIN_FARM",
  LIVESTOCK: "LIVESTOCK_RANCH",
  DAIRY: "DAIRY_COLLECTION_CENTER",
  HERBS_SPICES_INPUTS: "HERBS_INPUTS_FARM",
};

export const PRODUCTION_SUBUNIT_KINDS = [
  "PLOT",
  "TERRACE",
  "WELL",
  "LIVESTOCK_PEN",
  "HERD",
  "MILK_CHILLER_TANK",
  "DRY_SILO",
] as const;

export type ProductionSubUnitKind = (typeof PRODUCTION_SUBUNIT_KINDS)[number];

export const SUBUNIT_KIND_LABELS: Record<ProductionSubUnitKind, { ar: string; en: string }> = {
  PLOT: { ar: "حقل / جربة زراعية", en: "Field Plot" },
  TERRACE: { ar: "مدرج / ديم", en: "Mountain Terrace" },
  WELL: { ar: "بئر / مصدر ري", en: "Water Well" },
  LIVESTOCK_PEN: { ar: "عنبر / حظيرة", en: "Livestock Pen" },
  HERD: { ar: "قطيع مخصص", en: "Herd Group" },
  MILK_CHILLER_TANK: { ar: "خزان تبريد حليب", en: "Milk Chiller Tank" },
  DRY_SILO: { ar: "صومعة / مخزن جاف", en: "Dry Silo" },
};

export type DispatchOriginKind =
  | "FIELD_PLOT"
  | "WELL_UNIT"
  | "LIVESTOCK_PEN"
  | "MILK_INTAKE_TANK"
  | "SECTOR_WAREHOUSE";

export type DispatchDestinationKind =
  | "CENTRAL_MARKET"
  | "REGIONAL_SOUQ"
  | "COLD_STORAGE_HUB"
  | "DAIRY_PLANT"
  | "BUYER_DIRECT";

export type DispatchManifestStatus =
  | "PENDING_PICK"
  | "IN_TRANSIT"
  | "MARKET_RECEIVED"
  | "DELIVERED"
  | "PARTIAL_RETURN"
  | "CANCELLED";

export const DISPATCH_STATUS_LABELS: Record<DispatchManifestStatus, { ar: string; en: string }> = {
  PENDING_PICK: { ar: "قيد التجهيز بالمحطة/الحقل", en: "Pending Pick" },
  IN_TRANSIT: { ar: "في الطريق إلى السوق", en: "In Transit" },
  MARKET_RECEIVED: { ar: "تم الاستلام في السوق", en: "Received at Market" },
  DELIVERED: { ar: "تم التسليم والفرز", en: "Delivered" },
  PARTIAL_RETURN: { ar: "مرتجع جزئي", en: "Partial Return" },
  CANCELLED: { ar: "ملغي", en: "Cancelled" },
};

export class HarvestCycleLockedError extends Error {
  status = 423;
  code = "HARVEST_LOCKED";
  constructor(message = "🔒 هذه الدورة / القطفة مغلقة محاسبياً! لا يمكن التعديل أو الترحيل") {
    super(message);
    this.name = "HarvestCycleLockedError";
  }
}

export function assertHarvestCycleUnlocked(
  cycle: { id?: string; name?: string; isLocked?: boolean } | null | undefined,
  contextLabel = "harvest_cycle"
): void {
  if (cycle?.isLocked) {
    throw new HarvestCycleLockedError(
      `HARVEST_LOCKED (${contextLabel}): الدورة "${cycle.name || cycle.id || ""}" مقفلة ولا تسمح بالعمليات المباشرة`
    );
  }
}

export function defaultProducerRoleForSector(sector: AgricultureSectorCode): ProducerRole {
  return SECTOR_ALLOWED_PRODUCER_ROLES[sector][0];
}

export function assertProducerRoleMatchesSector(
  producerRole: ProducerRole,
  sector: AgricultureSectorCode
): void {
  const allowed = SECTOR_ALLOWED_PRODUCER_ROLES[sector];
  if (!allowed.includes(producerRole)) {
    throw new Error(
      `SECTOR_ISOLATION_VIOLATION: صفة المنتج (${producerRole}) لا تطابق قطاع ${sector}`
    );
  }
}

function round2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function round4(v: number): number {
  return Math.round((v + Number.EPSILON) * 10000) / 10000;
}

// ---------------------------------------------------------------------------
// Non-invasive structured metadata encoders / parsers
// ---------------------------------------------------------------------------

function formatTaggedJson<T extends object>(
  cleanText: string | null | undefined,
  delimiter: string,
  meta: T
): string {
  const rawClean = String(cleanText || "");
  const idx = rawClean.indexOf(delimiter);
  const base = (idx >= 0 ? rawClean.slice(0, idx) : rawClean).trim();
  const compact: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (v !== undefined && v !== null && v !== "") compact[k] = v;
  }
  const tag = `${delimiter}${JSON.stringify(compact)}`;
  return base ? `${base} ${tag}` : tag.trimStart();
}

function parseTaggedJson<T extends object>(
  raw: string | null | undefined,
  delimiter: string
): { cleanText: string; meta: Partial<T> } {
  const text = String(raw || "");
  const trimmedDelimiter = delimiter.trimStart();
  let idx = text.indexOf(delimiter);
  let activeDelim = delimiter;
  if (idx < 0 && text.startsWith(trimmedDelimiter)) {
    idx = 0;
    activeDelim = trimmedDelimiter;
  }
  if (idx < 0) {
    return { cleanText: text.trim(), meta: {} };
  }
  const cleanText = text.slice(0, idx).trim();
  const jsonPart = text.slice(idx + activeDelim.length).trim();
  try {
    const parsed = JSON.parse(jsonPart);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { cleanText, meta: parsed as Partial<T> };
    }
  } catch {
    // ignore malformed json
  }
  return { cleanText, meta: {} };
}

export interface ProducerProfileMeta {
  sectorCode: AgricultureSectorCode;
  producerRole: ProducerRole;
  regionAr?: string;
  commissionPct?: number;
  defaultPayoutMethod?: string;
  species?: LivestockSpecies;
  dailyMilkQuotaLiters?: number;
}

const PRODUCER_DELIM = " ||AGRI_PRODUCER:";
export function formatProducerAddressMeta(
  cleanAddress: string | null | undefined,
  meta: ProducerProfileMeta
): string {
  return formatTaggedJson(cleanAddress, PRODUCER_DELIM, meta);
}
export function parseProducerAddressMeta(rawAddress: string | null | undefined) {
  return parseTaggedJson<ProducerProfileMeta>(rawAddress, PRODUCER_DELIM);
}

export interface FacilityMeta {
  sectorCode: AgricultureSectorCode;
  facilityKind: ProductionFacilityKind;
  regionAr?: string;
  areaDonumOrFeddan?: number;
  producerVendorId?: string | null;
}

const FACILITY_DELIM = " ||AGRI_FACILITY:";
export function formatFacilityNotesMeta(
  cleanNotes: string | null | undefined,
  meta: FacilityMeta
): string {
  return formatTaggedJson(cleanNotes, FACILITY_DELIM, meta);
}
export function parseFacilityNotesMeta(rawNotes: string | null | undefined) {
  return parseTaggedJson<FacilityMeta>(rawNotes, FACILITY_DELIM);
}

export interface SubUnitMeta {
  sectorCode: AgricultureSectorCode;
  subUnitKind: ProductionSubUnitKind;
  areaOrCapacity?: number;
  waterDepthMeters?: number;
  capacityHeadsOrLiters?: number;
  species?: LivestockSpecies;
}

const SUBUNIT_DELIM = " ||AGRI_SUBUNIT:";
export function formatSubUnitNotesMeta(
  cleanNotes: string | null | undefined,
  meta: SubUnitMeta
): string {
  return formatTaggedJson(cleanNotes, SUBUNIT_DELIM, meta);
}
export function parseSubUnitNotesMeta(rawNotes: string | null | undefined) {
  return parseTaggedJson<SubUnitMeta>(rawNotes, SUBUNIT_DELIM);
}

export interface AdvanceMeta {
  sectorCode: AgricultureSectorCode;
  producerId: string;
  projectId?: string | null;
  subProjectId?: string | null;
  harvestCycleId?: string | null;
  harvestName?: string | null;
  advanceKind: "CASH" | "INKIND_INPUTS";
}

const ADVANCE_DELIM = " ||AGRI_ADVANCE:";
export function formatAdvanceNotesMeta(
  cleanNotes: string | null | undefined,
  meta: AdvanceMeta
): string {
  return formatTaggedJson(cleanNotes, ADVANCE_DELIM, meta);
}
export function parseAdvanceNotesMeta(rawNotes: string | null | undefined) {
  return parseTaggedJson<AdvanceMeta>(rawNotes, ADVANCE_DELIM);
}

export interface SettlementMeta {
  sectorCode: AgricultureSectorCode;
  producerId: string;
  harvestCycleId?: string | null;
  harvestName?: string | null;
  grossAmount: number;
  commissionAmount: number;
  transportHandlingDeduction: number;
  lossDeduction: number;
  advancesDeducted: number;
  finalNetPayout: number;
}

const SETTLEMENT_DELIM = " ||AGRI_SETTLEMENT:";
export function formatSettlementNotesMeta(
  cleanNotes: string | null | undefined,
  meta: SettlementMeta
): string {
  return formatTaggedJson(cleanNotes, SETTLEMENT_DELIM, meta);
}
export function parseSettlementNotesMeta(rawNotes: string | null | undefined) {
  return parseTaggedJson<SettlementMeta>(rawNotes, SETTLEMENT_DELIM);
}

export interface DispatchManifestLinePayload {
  lotId?: string | null;
  lotNumber?: string | null;
  itemId?: string | null;
  itemNameAr: string;
  quantity: number;
  unitCode: string;
  baseQty?: number;
  gradeLabel?: string;
}

export interface DispatchManifestPayload {
  sectorCode: AgricultureSectorCode;
  originKind: DispatchOriginKind;
  destinationKind: DispatchDestinationKind;
  destinationMarketAr: string;
  projectId?: string | null;
  subProjectId?: string | null;
  harvestCycleId?: string | null;
  harvestName?: string | null;
  producerId?: string | null;
  climateType?: StorageClimateType;
  chillerTempC?: number | null;
  headCount?: number | null;
  liveWeightKg?: number | null;
  litersDispatched?: number | null;
  deductedStock?: boolean;
  lines: DispatchManifestLinePayload[];
}

export function serializeDispatchManifestPayload(payload: DispatchManifestPayload): string {
  return JSON.stringify(payload);
}

export function parseDispatchManifestPayload(rawJson: string | null | undefined): DispatchManifestPayload | null {
  if (!rawJson) return null;
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "sectorCode" in parsed) {
      return parsed as DispatchManifestPayload;
    }
    if (Array.isArray(parsed)) {
      return null;
    }
  } catch {
    // ignore malformed json
  }
  return null;
}

// ---------------------------------------------------------------------------
// Advances & Settlements Pure Engine
// ---------------------------------------------------------------------------

export interface OpenAdvanceEntry {
  id: string;
  sectorCode: AgricultureSectorCode;
  producerId: string;
  amount: number;
  settledAmount: number;
}

export function calculateOpenAdvancesBalance(
  advances: OpenAdvanceEntry[],
  sectorCode: AgricultureSectorCode,
  producerId: string
): {
  totalIssued: number;
  totalSettled: number;
  totalRemaining: number;
  openItems: Array<{ id: string; remainingAmount: number }>;
} {
  let totalIssued = 0;
  let totalSettled = 0;
  const openItems: Array<{ id: string; remainingAmount: number }> = [];

  for (const adv of advances) {
    assertSameSectorIsolation(adv.sectorCode, sectorCode, `advance:${adv.id}`);
    if (adv.producerId !== producerId) continue;
    const amt = Math.max(0, Number(adv.amount) || 0);
    const settled = Math.max(0, Math.min(amt, Number(adv.settledAmount) || 0));
    const rem = round2(amt - settled);
    totalIssued = round2(totalIssued + amt);
    totalSettled = round2(totalSettled + settled);
    if (rem > 0.009) {
      openItems.push({ id: adv.id, remainingAmount: rem });
    }
  }

  return {
    totalIssued,
    totalSettled,
    totalRemaining: round2(totalIssued - totalSettled),
    openItems,
  };
}

export interface SettlementCalculationInput {
  sectorCode: AgricultureSectorCode;
  grossSupplyAmount?: number;
  deliveredQty?: number;
  unitPrice?: number;
  commissionPct?: number;
  transportCost?: number;
  sortingHandlingCost?: number;
  shrinkageMortalitySpoilageDeduction?: number;
  openAdvances: Array<{ id: string; remainingAmount: number }>;
  maxAdvanceDeduction?: number;
}

export interface SettlementCalculationResult {
  sectorCode: AgricultureSectorCode;
  grossAmount: number;
  commissionPct: number;
  commissionAmount: number;
  transportHandlingDeduction: number;
  lossDeduction: number;
  netPayableBeforeAdvances: number;
  advancesDeducted: number;
  advanceAllocations: Array<{ advanceId: string; deductedAmount: number }>;
  remainingOpenAdvancesAfterSettlement: number;
  finalNetPayout: number;
}

export function calculateProducerSettlement(
  input: SettlementCalculationInput
): SettlementCalculationResult {
  const grossRaw =
    input.grossSupplyAmount !== undefined && Number(input.grossSupplyAmount) > 0
      ? Number(input.grossSupplyAmount)
      : Math.max(0, Number(input.deliveredQty || 0)) * Math.max(0, Number(input.unitPrice || 0));

  const grossAmount = round2(Math.max(0, grossRaw));
  const commissionPct = Math.max(0, Math.min(100, Number(input.commissionPct || 0)));
  const commissionAmount = round2((grossAmount * commissionPct) / 100);
  const transportHandlingDeduction = round2(
    Math.max(0, Number(input.transportCost || 0)) + Math.max(0, Number(input.sortingHandlingCost || 0))
  );
  const lossDeduction = round2(Math.max(0, Number(input.shrinkageMortalitySpoilageDeduction || 0)));

  const totalDeductions = commissionAmount + transportHandlingDeduction + lossDeduction;
  const netPayableBeforeAdvances = round2(Math.max(0, grossAmount - totalDeductions));

  const totalOpenAdv = round2(
    input.openAdvances.reduce((sum, a) => sum + Math.max(0, Number(a.remainingAmount) || 0), 0)
  );
  const maxAllowed =
    input.maxAdvanceDeduction !== undefined && input.maxAdvanceDeduction !== null
      ? Math.max(0, Number(input.maxAdvanceDeduction) || 0)
      : netPayableBeforeAdvances;

  let remainingToDeduct = round2(Math.min(netPayableBeforeAdvances, maxAllowed, totalOpenAdv));
  const advanceAllocations: Array<{ advanceId: string; deductedAmount: number }> = [];
  let advancesDeducted = 0;

  for (const adv of input.openAdvances) {
    if (remainingToDeduct <= 0.009) break;
    const rem = Math.max(0, Number(adv.remainingAmount) || 0);
    if (rem <= 0) continue;
    const take = round2(Math.min(rem, remainingToDeduct));
    if (take > 0) {
      advanceAllocations.push({ advanceId: adv.id, deductedAmount: take });
      advancesDeducted = round2(advancesDeducted + take);
      remainingToDeduct = round2(remainingToDeduct - take);
    }
  }

  return {
    sectorCode: input.sectorCode,
    grossAmount,
    commissionPct,
    commissionAmount,
    transportHandlingDeduction,
    lossDeduction,
    netPayableBeforeAdvances,
    advancesDeducted,
    advanceAllocations,
    remainingOpenAdvancesAfterSettlement: round2(Math.max(0, totalOpenAdv - advancesDeducted)),
    finalNetPayout: round2(Math.max(0, netPayableBeforeAdvances - advancesDeducted)),
  };
}

// ---------------------------------------------------------------------------
// Bulk & Partial Buyer Trading Planner
// ---------------------------------------------------------------------------

export interface BuyerTradeCandidateLot {
  lotId: string;
  lotNumber: string;
  sectorCode: AgricultureSectorCode;
  availableBaseQty: number;
  unitCostPerBaseUnit: number;
  partialMarkupPct?: number;
  allowsPartial?: boolean;
  harvestedAt: Date | string;
  expiresAt?: Date | string | null;
  harvestCycleLocked?: boolean;
  harvestCycleName?: string | null;
}

export interface PlannedBuyerTradeLine {
  lotId: string;
  lotNumber: string;
  allocatedBaseQty: number;
  effectiveUnitPriceBase: number;
  lineTotal: number;
  isPartialSale: boolean;
  isBulkSale: boolean;
}

export interface PlannedBuyerTradeResult {
  sectorCode: AgricultureSectorCode;
  saleMode: "BULK" | "PARTIAL";
  requestedQty: number;
  unitCode: string;
  lotBaseUnit: "LITER" | "KG";
  requestedBaseQty: number;
  totalAllocatedBaseQty: number;
  shortfallBaseQty: number;
  totalAmount: number;
  allocations: PlannedBuyerTradeLine[];
}

export function planBulkOrPartialBuyerTrade(params: {
  sectorCode: AgricultureSectorCode;
  saleMode: "BULK" | "PARTIAL";
  requestedQty: number;
  unitCode: string;
  customUnitPricePerEnteredUnit?: number | null;
  bulkThresholdBaseQty?: number;
  lots: BuyerTradeCandidateLot[];
}): PlannedBuyerTradeResult {
  const reqQty = Number(params.requestedQty);
  if (!Number.isFinite(reqQty) || reqQty <= 0) {
    throw new Error("يرجى إدخال كمية بيع موجبة");
  }
  const unitCode = params.unitCode.trim().toUpperCase();
  const unitSpec = YEMENI_AGRI_UNITS[unitCode];
  if (!unitSpec) {
    throw new Error(`وحدة البيع غير مدعومة: ${unitCode}`);
  }

  const isFractional = Math.abs(reqQty - Math.round(reqQty)) > 0.0001;
  if (isFractional && !unitSpec.allowsPartialSplit) {
    throw new Error(`الوحدة (${unitSpec.arLabel}) لا تقبل الكسور — يرجى إدخال عدد صحيح أو اختيار كجم/وزن حي`);
  }

  const lotBaseUnit: "LITER" | "KG" = params.sectorCode === "DAIRY" ? "LITER" : "KG";
  const requestedBaseQty =
    unitCode === lotBaseUnit
      ? round4(reqQty)
      : unitCode === "LITER" && lotBaseUnit === "LITER"
      ? round4(reqQty)
      : convertBetweenAgriUnits(reqQty, unitCode, lotBaseUnit);

  for (const l of params.lots) {
    assertSameSectorIsolation(l.sectorCode, params.sectorCode, `buyer_trade:${l.lotNumber}`);
    if (l.harvestCycleLocked) {
      assertHarvestCycleUnlocked(
        { id: l.lotId, name: l.harvestCycleName || l.lotNumber, isLocked: true },
        `buyer_trade:${l.lotNumber}`
      );
    }
  }

  const eligibleLots = params.lots
    .filter((l) => {
      if (l.availableBaseQty <= 0) return false;
      if (params.saleMode === "PARTIAL" && l.allowsPartial === false) return false;
      return true;
    })
    .map((l) => ({
      ...l,
      availableKg: l.availableBaseQty,
    }));

  const fefo = selectFefoLots(eligibleLots, requestedBaseQty);
  const customPrice =
    params.customUnitPricePerEnteredUnit !== undefined &&
    params.customUnitPricePerEnteredUnit !== null &&
    Number(params.customUnitPricePerEnteredUnit) > 0
      ? Number(params.customUnitPricePerEnteredUnit)
      : null;

  const basePerEnteredUnit = requestedBaseQty > 0 ? requestedBaseQty / reqQty : 1;
  const customBasePrice = customPrice !== null ? round4(customPrice / basePerEnteredUnit) : null;
  const bulkThreshold = Math.max(1, Number(params.bulkThresholdBaseQty || 100));

  const allocations: PlannedBuyerTradeLine[] = [];
  let totalAllocatedBaseQty = 0;
  let totalAmount = 0;

  for (const alloc of fefo) {
    const lot = alloc.lot;
    const baseCostOrPrice = customBasePrice ?? Math.max(0, Number(lot.unitCostPerBaseUnit || 0));
    const pricing = calculatePartialOrBulkPrice(
      {
        availableKg: lot.availableBaseQty,
        unitPricePerKg: baseCostOrPrice,
        partialMarkupPct: customBasePrice !== null ? 0 : Number(lot.partialMarkupPct || 0),
      },
      alloc.allocatedKg,
      params.saleMode === "BULK" ? alloc.allocatedKg : bulkThreshold
    );

    const isPartialSale = params.saleMode === "PARTIAL" ? true : pricing.isPartialSale;
    const effectivePriceBase =
      params.saleMode === "PARTIAL" && customBasePrice === null
        ? round2(baseCostOrPrice * (1 + Math.max(0, Number(lot.partialMarkupPct || 0)) / 100))
        : pricing.effectivePricePerKg;
    const lineTotal = round2(alloc.allocatedKg * effectivePriceBase);

    allocations.push({
      lotId: lot.lotId,
      lotNumber: lot.lotNumber,
      allocatedBaseQty: alloc.allocatedKg,
      effectiveUnitPriceBase: effectivePriceBase,
      lineTotal,
      isPartialSale,
      isBulkSale: !isPartialSale,
    });

    totalAllocatedBaseQty = round4(totalAllocatedBaseQty + alloc.allocatedKg);
    totalAmount = round2(totalAmount + lineTotal);
  }

  return {
    sectorCode: params.sectorCode,
    saleMode: params.saleMode,
    requestedQty: reqQty,
    unitCode,
    lotBaseUnit,
    requestedBaseQty,
    totalAllocatedBaseQty,
    shortfallBaseQty: round4(Math.max(0, requestedBaseQty - totalAllocatedBaseQty)),
    totalAmount,
    allocations,
  };
}

export function validateDispatchManifestInput(params: {
  sectorCode: AgricultureSectorCode;
  destinationMarketAr: string;
  driverName: string;
  lines: Array<{ itemNameAr: string; quantity: number }>;
  cycleIsLocked?: boolean;
  cycleName?: string;
}): void {
  if (params.cycleIsLocked) {
    assertHarvestCycleUnlocked(
      { name: params.cycleName, isLocked: true },
      `dispatch:${params.sectorCode}`
    );
  }
  if (!params.destinationMarketAr.trim()) {
    throw new Error("يرجى تحديد السوق أو مركز الاستلام المستهدف");
  }
  if (!params.driverName.trim()) {
    throw new Error("يرجى تحديد اسم السائق / الموصل");
  }
  if (!params.lines || params.lines.length === 0) {
    throw new Error("يجب أن يحتوي بيان الترحيل على بند واحد على الأقل");
  }
  for (const line of params.lines) {
    if (!line.itemNameAr.trim() || !(Number(line.quantity) > 0)) {
      throw new Error("كل بند في بيان الترحيل يجب أن يتضمن اسماً وكمية موجبة");
    }
  }
}
