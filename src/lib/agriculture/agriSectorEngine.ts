/**
 * Pure (DB-free) Yemeni Agricultural & Livestock Sector Isolation Engine.
 * Mirrors `src/lib/agriculture_py/{yemeni_agri_engine,sector_isolation_engine,marketplace_sector_access}.py`
 * 1:1 so TypeScript APIs, React UI, and Python domain modules share identical rules, units, and isolation guarantees.
 */

export const AGRICULTURE_SECTOR_CODES = [
  "QAT",
  "VEGETABLES",
  "FRUITS",
  "CROPS_GRAINS",
  "LIVESTOCK",
  "DAIRY",
  "HERBS_SPICES_INPUTS",
] as const;

export type AgricultureSectorCode = (typeof AGRICULTURE_SECTOR_CODES)[number];

export const TENANT_BUSINESS_TYPES = [
  "FARMER_PRODUCER",
  "HERDER_LIVESTOCK_RANCH",
  "WHOLESALE_TRADER",
  "MARKET_COMMISSION_AGENT",
  "COLD_DRY_WAREHOUSE_OPERATOR",
  "DAIRY_PROCESSOR",
  "INTEGRATED_AGRI_ENTERPRISE",
] as const;

export type TenantBusinessType = (typeof TENANT_BUSINESS_TYPES)[number];

export const MARKETPLACE_PARTICIPANT_ROLES = [
  "TENANT",
  "TRADER",
  "BROKER",
  "PRODUCER",
] as const;

export type MarketplaceParticipantRole = (typeof MARKETPLACE_PARTICIPANT_ROLES)[number];

export type StorageClimateType =
  | "DRY"
  | "SHADED_VENTILATED"
  | "COLD_STORAGE"
  | "LIVESTOCK_PEN"
  | "MILK_CHILLER";

export type WarehouseTier = "MAIN" | "SUB_HUB" | "FIELD_COLLECTION";

export type ProduceGrade = "GRADE_A" | "GRADE_B" | "GRADE_C" | "PROCESSING";

export type LivestockSpecies = "SHEEP" | "GOATS" | "CATTLE";

export type DairyOperationStage =
  | "MILK_INTAKE"
  | "CHILLING_TANK"
  | "PROCESSING_CONVERSION"
  | "COLD_CHAIN_DISPATCH";

export interface YemeniAgriUnitSpec {
  code: string;
  arLabel: string;
  enLabel: string;
  defaultFactorToKg: number;
  allowsPartialSplit: boolean;
}

export const YEMENI_AGRI_UNITS: Record<string, YemeniAgriUnitSpec> = {
  KG: {
    code: "KG",
    arLabel: "كجم",
    enLabel: "Kilogram",
    defaultFactorToKg: 1,
    allowsPartialSplit: true,
  },
  TON: {
    code: "TON",
    arLabel: "طن",
    enLabel: "Ton",
    defaultFactorToKg: 1000,
    allowsPartialSplit: true,
  },
  ALAQIYAH: {
    code: "ALAQIYAH",
    arLabel: "علاقية",
    enLabel: "Alaqiyah Bundle",
    defaultFactorToKg: 4,
    allowsPartialSplit: true,
  },
  RABTAH: {
    code: "RABTAH",
    arLabel: "ربطة",
    enLabel: "Bundle (Rabta)",
    defaultFactorToKg: 1,
    allowsPartialSplit: false,
  },
  CRATE: {
    code: "CRATE",
    arLabel: "صندوق",
    enLabel: "Produce Crate",
    defaultFactorToKg: 12,
    allowsPartialSplit: true,
  },
  CARTON: {
    code: "CARTON",
    arLabel: "كرتون",
    enLabel: "Carton",
    defaultFactorToKg: 10,
    allowsPartialSplit: false,
  },
  SACK: {
    code: "SACK",
    arLabel: "جوال",
    enLabel: "Sack (Jowal)",
    defaultFactorToKg: 50,
    allowsPartialSplit: true,
  },
  QUFFAH: {
    code: "QUFFAH",
    arLabel: "قفة",
    enLabel: "Woven Basket (Quffah)",
    defaultFactorToKg: 20,
    allowsPartialSplit: true,
  },
  HEAD: {
    code: "HEAD",
    arLabel: "رأس",
    enLabel: "Livestock Head",
    defaultFactorToKg: 45,
    allowsPartialSplit: false,
  },
  HERD_LOT: {
    code: "HERD_LOT",
    arLabel: "قطيع",
    enLabel: "Livestock Herd / Batch",
    defaultFactorToKg: 900,
    allowsPartialSplit: true,
  },
  LIVE_KG: {
    code: "LIVE_KG",
    arLabel: "كجم وزن حي",
    enLabel: "Live-Weight Kilogram",
    defaultFactorToKg: 1,
    allowsPartialSplit: true,
  },
  LITER: {
    code: "LITER",
    arLabel: "لتر",
    enLabel: "Liter (Milk / Dairy)",
    defaultFactorToKg: 1.03,
    allowsPartialSplit: true,
  },
};

export const TENANT_BUSINESS_TYPE_LABELS: Record<
  TenantBusinessType,
  { ar: string; en: string }
> = {
  FARMER_PRODUCER: { ar: "مزارع / منتج", en: "Farmer / Producer" },
  HERDER_LIVESTOCK_RANCH: { ar: "مربي مواشي / حظيرة", en: "Herder / Livestock Ranch" },
  WHOLESALE_TRADER: { ar: "تاجر جملة", en: "Wholesale Trader" },
  MARKET_COMMISSION_AGENT: { ar: "وكيل / دلال سوق", en: "Market Commission Agent" },
  COLD_DRY_WAREHOUSE_OPERATOR: { ar: "مشغل مستودع مبرد أو جاف", en: "Cold/Dry Warehouse Operator" },
  DAIRY_PROCESSOR: { ar: "معمل ألبان وتبريد", en: "Dairy Processor" },
  INTEGRATED_AGRI_ENTERPRISE: { ar: "مؤسسة زراعية متكاملة", en: "Integrated Agri Enterprise" },
};

export const MARKETPLACE_PARTICIPANT_ROLE_LABELS: Record<
  MarketplaceParticipantRole,
  { ar: string; en: string }
> = {
  TENANT: { ar: "منشأة مستقلة", en: "Tenant Enterprise" },
  TRADER: { ar: "تاجر متخصص", en: "Trader" },
  BROKER: { ar: "دلال / وسيط سوق", en: "Broker / Agent" },
  PRODUCER: { ar: "مزارع / منتج", en: "Producer" },
};

export const STORAGE_CLIMATE_LABELS: Record<StorageClimateType, { ar: string; en: string }> = {
  DRY: { ar: "تخزين جاف", en: "Dry Storage" },
  SHADED_VENTILATED: { ar: "مظلل ومهوّى", en: "Shaded & Ventilated" },
  COLD_STORAGE: { ar: "تخزين مبرد", en: "Cold Storage" },
  LIVESTOCK_PEN: { ar: "حظائر ومراعٍ", en: "Livestock Pen" },
  MILK_CHILLER: { ar: "خزان تبريد الحليب", en: "Milk Chiller Tank" },
};

export const LIVESTOCK_SPECIES_LABELS: Record<LivestockSpecies, { ar: string; en: string }> = {
  SHEEP: { ar: "أغنام", en: "Sheep" },
  GOATS: { ar: "ماعز", en: "Goats" },
  CATTLE: { ar: "أبقار", en: "Cattle" },
};

export const DAIRY_STAGE_LABELS: Record<DairyOperationStage, { ar: string; en: string }> = {
  MILK_INTAKE: { ar: "استلام الحليب الخام", en: "Raw Milk Intake" },
  CHILLING_TANK: { ar: "خزان التبريد المركزي", en: "Chilling Tank" },
  PROCESSING_CONVERSION: { ar: "تصنيع وتحويل (لبن/زبادي/جبن)", en: "Processing & Conversion" },
  COLD_CHAIN_DISPATCH: { ar: "صرف بسلسلة التبريد", en: "Cold-Chain Dispatch" },
};

export interface SectorProfileDefinition {
  code: AgricultureSectorCode;
  arName: string;
  enName: string;
  priorityRank: number;
  defaultUnits: string[];
  allowedStorageClimates: StorageClimateType[];
  lossTerminologyAr: string[];
  recommendedTenantTypes: TenantBusinessType[];
}

export const AGRICULTURE_SECTOR_PROFILES: Record<
  AgricultureSectorCode,
  SectorProfileDefinition
> = {
  QAT: {
    code: "QAT",
    arName: "القات وتجارة القات",
    enName: "Qat Trading & Fresh Leaf",
    priorityRank: 1,
    defaultUnits: ["ALAQIYAH", "RABTAH", "KG"],
    allowedStorageClimates: ["SHADED_VENTILATED", "COLD_STORAGE"],
    lossTerminologyAr: ["ذبول / جفاف", "هدر", "تالف"],
    recommendedTenantTypes: [
      "FARMER_PRODUCER",
      "WHOLESALE_TRADER",
      "MARKET_COMMISSION_AGENT",
      "INTEGRATED_AGRI_ENTERPRISE",
    ],
  },
  VEGETABLES: {
    code: "VEGETABLES",
    arName: "الخضروات",
    enName: "Fresh Vegetables",
    priorityRank: 2,
    defaultUnits: ["CRATE", "CARTON", "QUFFAH", "KG"],
    allowedStorageClimates: ["COLD_STORAGE", "SHADED_VENTILATED", "DRY"],
    lossTerminologyAr: ["تالف", "انكماش وزني", "هدر فرز"],
    recommendedTenantTypes: [
      "FARMER_PRODUCER",
      "WHOLESALE_TRADER",
      "COLD_DRY_WAREHOUSE_OPERATOR",
      "INTEGRATED_AGRI_ENTERPRISE",
    ],
  },
  FRUITS: {
    code: "FRUITS",
    arName: "الفواكه",
    enName: "Fresh Fruits",
    priorityRank: 3,
    defaultUnits: ["CARTON", "CRATE", "KG"],
    allowedStorageClimates: ["COLD_STORAGE", "SHADED_VENTILATED"],
    lossTerminologyAr: ["تلف نضج", "كدمات", "هدر تبريد"],
    recommendedTenantTypes: [
      "FARMER_PRODUCER",
      "WHOLESALE_TRADER",
      "COLD_DRY_WAREHOUSE_OPERATOR",
      "INTEGRATED_AGRI_ENTERPRISE",
    ],
  },
  CROPS_GRAINS: {
    code: "CROPS_GRAINS",
    arName: "المحاصيل والحبوب والبقوليات",
    enName: "Crops, Grains & Legumes",
    priorityRank: 4,
    defaultUnits: ["SACK", "TON", "KG"],
    allowedStorageClimates: ["DRY"],
    lossTerminologyAr: ["رطوبة / تسوس", "فرق وزن جوال", "هدر تخزين"],
    recommendedTenantTypes: [
      "FARMER_PRODUCER",
      "WHOLESALE_TRADER",
      "COLD_DRY_WAREHOUSE_OPERATOR",
      "INTEGRATED_AGRI_ENTERPRISE",
    ],
  },
  LIVESTOCK: {
    code: "LIVESTOCK",
    arName: "المواشي والأغنام والابقار",
    enName: "Livestock (Sheep, Goats, Cattle)",
    priorityRank: 5,
    defaultUnits: ["HEAD", "HERD_LOT", "LIVE_KG"],
    allowedStorageClimates: ["LIVESTOCK_PEN", "SHADED_VENTILATED"],
    lossTerminologyAr: ["نافق", "نقص وزن", "استبعاد صحي"],
    recommendedTenantTypes: [
      "HERDER_LIVESTOCK_RANCH",
      "WHOLESALE_TRADER",
      "INTEGRATED_AGRI_ENTERPRISE",
    ],
  },
  DAIRY: {
    code: "DAIRY",
    arName: "الألبان ومنتجاتها",
    enName: "Dairy & Milk Operations",
    priorityRank: 6,
    defaultUnits: ["LITER", "KG", "CARTON"],
    allowedStorageClimates: ["MILK_CHILLER", "COLD_STORAGE"],
    lossTerminologyAr: ["فساد / حموضة", "فاقد تبريد", "فاقد تصنيع"],
    recommendedTenantTypes: [
      "DAIRY_PROCESSOR",
      "HERDER_LIVESTOCK_RANCH",
      "INTEGRATED_AGRI_ENTERPRISE",
    ],
  },
  HERBS_SPICES_INPUTS: {
    code: "HERBS_SPICES_INPUTS",
    arName: "الأعشاب والتوابل والمدخلات الزراعية",
    enName: "Herbs, Spices & Agricultural Inputs",
    priorityRank: 7,
    defaultUnits: ["KG", "SACK", "CARTON"],
    allowedStorageClimates: ["DRY", "SHADED_VENTILATED"],
    lossTerminologyAr: ["هدر عبوات", "تلف صلاحية", "فرق جرد"],
    recommendedTenantTypes: [
      "FARMER_PRODUCER",
      "WHOLESALE_TRADER",
      "COLD_DRY_WAREHOUSE_OPERATOR",
      "INTEGRATED_AGRI_ENTERPRISE",
    ],
  },
};

export class SectorIsolationError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 403) {
    super(message);
    this.name = "SectorIsolationError";
    this.status = status;
    this.code = "SECTOR_ISOLATION_VIOLATION";
  }
}

export function isAgricultureSectorCode(raw: unknown): raw is AgricultureSectorCode {
  const s = String(raw || "").trim().toUpperCase();
  return (AGRICULTURE_SECTOR_CODES as readonly string[]).includes(s);
}

export function normalizeAgricultureSectorCode(
  raw: unknown,
  fallback: AgricultureSectorCode = "QAT"
): AgricultureSectorCode {
  const s = String(raw || "").trim().toUpperCase();
  return isAgricultureSectorCode(s) ? s : fallback;
}

export function normalizeTenantBusinessType(
  raw: unknown,
  fallback: TenantBusinessType = "INTEGRATED_AGRI_ENTERPRISE"
): TenantBusinessType {
  const s = String(raw || "").trim().toUpperCase();
  return (TENANT_BUSINESS_TYPES as readonly string[]).includes(s)
    ? (s as TenantBusinessType)
    : fallback;
}

export function normalizeParticipantRole(
  raw: unknown,
  fallback: MarketplaceParticipantRole = "TENANT"
): MarketplaceParticipantRole {
  const s = String(raw || "").trim().toUpperCase();
  return (MARKETPLACE_PARTICIPANT_ROLES as readonly string[]).includes(s)
    ? (s as MarketplaceParticipantRole)
    : fallback;
}

export function normalizeItemOrPortalSector(
  raw: unknown,
  fallback: string = "HARVEST"
): string {
  const s = String(raw || "").trim().toUpperCase();
  if (isAgricultureSectorCode(s)) return s;
  if (s === "COMMERCIAL" || s === "HARVEST") return s;
  return fallback;
}

function roundQuant(val: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round((val + Number.EPSILON) * factor) / factor;
}

export function convertBetweenAgriUnits(
  quantity: number,
  fromUnitCode: string,
  toUnitCode: string,
  customFactorToKg?: Record<string, number>
): number {
  const qty = Number(quantity);
  if (!Number.isFinite(qty) || qty < 0) {
    throw new Error("Quantity must be non-negative");
  }
  const fromCode = fromUnitCode.trim().toUpperCase();
  const toCode = toUnitCode.trim().toUpperCase();

  const fromSpec = YEMENI_AGRI_UNITS[fromCode];
  const toSpec = YEMENI_AGRI_UNITS[toCode];

  const fromFactor =
    customFactorToKg && fromCode in customFactorToKg
      ? customFactorToKg[fromCode]
      : fromSpec?.defaultFactorToKg;
  const toFactor =
    customFactorToKg && toCode in customFactorToKg
      ? customFactorToKg[toCode]
      : toSpec?.defaultFactorToKg;

  if (!fromFactor || !toFactor || toFactor <= 0) {
    throw new Error(`Unsupported agricultural unit conversion: ${fromUnitCode} -> ${toUnitCode}`);
  }
  return roundQuant((qty * fromFactor) / toFactor, 4);
}

export interface HarvestLotBatch {
  lotId: string;
  itemId: string;
  sectorCode: AgricultureSectorCode;
  farmName: string;
  harvestCycleLabel: string;
  harvestedAt: Date | string;
  grade: string;
  warehouseTier: WarehouseTier;
  climateType: StorageClimateType;
  availableKg: number;
  unitPricePerKg: number;
  expiresAt?: Date | string | null;
  partialMarkupPct?: number;
}

export function calculatePartialOrBulkPrice(
  lot: Pick<HarvestLotBatch, "availableKg" | "unitPricePerKg" | "partialMarkupPct">,
  requestedKg: number,
  bulkThresholdKg = 100
): {
  lineTotal: number;
  effectivePricePerKg: number;
  isPartialSale: boolean;
  isBulkSale: boolean;
} {
  const reqKg = Math.max(0, Number(requestedKg) || 0);
  const isBulkSale = reqKg >= bulkThresholdKg;
  const isPartialSale = !isBulkSale && reqKg < Math.min(lot.availableKg, bulkThresholdKg);
  const markupPct = Number(lot.partialMarkupPct || 0);
  const markupMultiplier = isPartialSale ? 1 + markupPct / 100 : 1;
  const effectivePricePerKg = roundQuant(lot.unitPricePerKg * markupMultiplier, 2);
  const lineTotal = roundQuant(reqKg * effectivePricePerKg, 2);
  return {
    lineTotal,
    effectivePricePerKg,
    isPartialSale,
    isBulkSale,
  };
}

export function selectFefoLots<T extends { availableKg: number; harvestedAt: Date | string; expiresAt?: Date | string | null }>(
  lots: T[],
  neededKg: number
): Array<{ lot: T; allocatedKg: number }> {
  let remaining = Math.max(0, Number(neededKg) || 0);
  const maxTime = Number.MAX_SAFE_INTEGER;
  const eligible = lots
    .filter((l) => l.availableKg > 0)
    .slice()
    .sort((a, b) => {
      const aExp = a.expiresAt ? new Date(a.expiresAt).getTime() : maxTime;
      const bExp = b.expiresAt ? new Date(b.expiresAt).getTime() : maxTime;
      if (aExp !== bExp) return aExp - bExp;
      return new Date(a.harvestedAt).getTime() - new Date(b.harvestedAt).getTime();
    });

  const allocations: Array<{ lot: T; allocatedKg: number }> = [];
  for (const lot of eligible) {
    if (remaining <= 0.0001) break;
    const takeKg = Math.min(lot.availableKg, remaining);
    allocations.push({ lot, allocatedKg: roundQuant(takeKg, 3) });
    remaining = roundQuant(remaining - takeKg, 3);
  }
  return allocations;
}

export function recordShrinkageAndRepack(params: {
  availableKg: number;
  shrinkageKg: number;
  reasonAr: string;
  climateType: StorageClimateType;
}): {
  remainingKg: number;
  shrinkageKg: number;
  requiresLedgerAdjustment: boolean;
  note: string;
} {
  const avail = Math.max(0, Number(params.availableKg) || 0);
  const reqShrink = Math.max(0, Number(params.shrinkageKg) || 0);
  const cleanShrink = Math.min(avail, reqShrink);
  const remainingKg = roundQuant(avail - cleanShrink, 3);
  return {
    remainingKg,
    shrinkageKg: roundQuant(cleanShrink, 3),
    requiresLedgerAdjustment: cleanShrink > 0,
    note: `[${params.climateType}] ${params.reasonAr} (${roundQuant(cleanShrink, 3)} كجم)`,
  };
}

export function recordLivestockMortalityAndHealth(params: {
  headCount: number;
  liveWeightKg: number;
  mortalityHeads?: number;
  quarantinedHeads?: number;
  weightShrinkageKg?: number;
  reasonAr?: string;
}): {
  remainingHeads: number;
  healthyHeads: number;
  mortalityHeads: number;
  quarantinedHeads: number;
  remainingLiveWeightKg: number;
  weightLossKg: number;
  requiresLedgerAdjustment: boolean;
  note: string;
} {
  const availHeads = Math.max(0, Math.round(Number(params.headCount) || 0));
  const availWeight = Math.max(0, Number(params.liveWeightKg) || 0);
  const dead = Math.max(0, Math.min(availHeads, Math.round(Number(params.mortalityHeads) || 0)));
  const remainingHeads = availHeads - dead;
  const quarantined = Math.max(
    0,
    Math.min(remainingHeads, Math.round(Number(params.quarantinedHeads) || 0))
  );
  const healthyHeads = remainingHeads - quarantined;

  let weightLoss = Math.max(0, Number(params.weightShrinkageKg) || 0);
  if (dead > 0 && weightLoss === 0 && availHeads > 0) {
    weightLoss = (availWeight / availHeads) * dead;
  }
  const cleanWeightLoss = Math.min(availWeight, weightLoss);
  const remainingLiveWeightKg = roundQuant(availWeight - cleanWeightLoss, 3);
  const reason = (params.reasonAr || "نافق / استبعاد صحي").trim();

  return {
    remainingHeads,
    healthyHeads,
    mortalityHeads: dead,
    quarantinedHeads: quarantined,
    remainingLiveWeightKg,
    weightLossKg: roundQuant(cleanWeightLoss, 3),
    requiresLedgerAdjustment: dead > 0 || cleanWeightLoss > 0,
    note: `[LIVESTOCK_PEN] ${reason}: نافق ${dead} رأس، عزل صحي ${quarantined} رأس، فاقد وزن ${roundQuant(cleanWeightLoss, 3)} كجم وزن حي`,
  };
}

export function processDairyMilkConversion(params: {
  inputLiters: number;
  yieldRatio: number;
  spoilageLiters?: number;
  chillerTempC?: number;
  outputUnitCode?: string;
}): {
  netChilledLiters: number;
  spoilageLiters: number;
  convertedOutputQty: number;
  outputUnitCode: string;
  processingLossLiters: number;
  coldChainCompliant: boolean;
  requiresLedgerAdjustment: boolean;
  note: string;
} {
  const totalIn = Math.max(0, Number(params.inputLiters) || 0);
  const spoil = Math.max(0, Math.min(totalIn, Number(params.spoilageLiters) || 0));
  const netChilledLiters = roundQuant(totalIn - spoil, 3);
  const ratio = Math.max(0, Number(params.yieldRatio) || 0);
  const temp = Number.isFinite(Number(params.chillerTempC)) ? Number(params.chillerTempC) : 4.0;
  const coldChainCompliant = temp <= 6.0;
  const convertedOutputQty = roundQuant(netChilledLiters * ratio, 3);
  const processingLossLiters = roundQuant(Math.max(0, netChilledLiters - convertedOutputQty), 3);
  const outputUnitCode = (params.outputUnitCode || "KG").trim().toUpperCase();

  return {
    netChilledLiters,
    spoilageLiters: roundQuant(spoil, 3),
    convertedOutputQty,
    outputUnitCode,
    processingLossLiters,
    coldChainCompliant,
    requiresLedgerAdjustment: spoil > 0 || !coldChainCompliant,
    note: `[MILK_CHILLER ${temp}°C] صافي ${netChilledLiters} لتر -> ${convertedOutputQty} ${outputUnitCode} (فاقد/تلف ${roundQuant(spoil, 3)} لتر)`,
  };
}

export function resolveSectorWarehouseCode(
  sectorCode: AgricultureSectorCode,
  tier: WarehouseTier = "MAIN"
): string {
  return tier === "MAIN" ? `WH-SEC-${sectorCode}` : `WH-SEC-${sectorCode}-${tier}`;
}

export function resolveSectorCostCenterCode(sectorCode: AgricultureSectorCode): string {
  return `CC-SEC-${sectorCode}`;
}

export function assertSameSectorIsolation(
  sourceSector: AgricultureSectorCode,
  targetSector: AgricultureSectorCode,
  contextLabel: string
): void {
  if (sourceSector !== targetSector) {
    throw new SectorIsolationError(
      `SECTOR_ISOLATION_VIOLATION (${contextLabel}): لا يمكن الخلط أو التحويل بين القطاعات (${sourceSector} -> ${targetSector})`,
      400
    );
  }
}

export interface OnboardingSectorSelectionResult {
  tenantType: TenantBusinessType;
  participantRole: MarketplaceParticipantRole;
  enabledSectors: AgricultureSectorCode[];
  primarySector: AgricultureSectorCode;
  isolatedWarehouseScopes: string[];
  isolatedInventoryScopes: string[];
  isolatedLotScopes: string[];
  isolatedLedgerScopes: string[];
}

export function buildOnboardingSectorSelection(
  tenantType: TenantBusinessType,
  selectedSectors: AgricultureSectorCode[],
  participantRole: MarketplaceParticipantRole = "TENANT"
): OnboardingSectorSelectionResult {
  const unique = Array.from(new Set(selectedSectors.filter((s) => isAgricultureSectorCode(s))));
  const ordered =
    unique.length > 0
      ? unique.sort(
          (a, b) =>
            AGRICULTURE_SECTOR_PROFILES[a].priorityRank -
            AGRICULTURE_SECTOR_PROFILES[b].priorityRank
        )
      : (["QAT"] as AgricultureSectorCode[]);

  return {
    tenantType,
    participantRole,
    enabledSectors: ordered,
    primarySector: ordered[0],
    isolatedWarehouseScopes: ordered.map((s) => `wh:${s.toLowerCase()}`),
    isolatedInventoryScopes: ordered.map((s) => `inv:${s.toLowerCase()}`),
    isolatedLotScopes: ordered.map((s) => `lot:${s.toLowerCase()}`),
    isolatedLedgerScopes: ordered.map((s) => `gl:${s.toLowerCase()}`),
  };
}

export interface InternalWorkspaceScope {
  tenantId: string;
  participantRole: MarketplaceParticipantRole;
  businessType: TenantBusinessType;
  isSpecializedSingleSector: boolean;
  strictSectorIsolation: boolean;
  allowedSectors: AgricultureSectorCode[];
}

export function createInternalWorkspaceScope(params: {
  tenantId: string;
  participantRole: MarketplaceParticipantRole;
  businessType: TenantBusinessType;
  selectedSectors: AgricultureSectorCode[];
  strictSectorIsolation?: boolean;
}): InternalWorkspaceScope {
  const unique = Array.from(new Set(params.selectedSectors.filter((s) => isAgricultureSectorCode(s))));
  const allowedSectors =
    unique.length > 0
      ? unique.sort(
          (a, b) =>
            AGRICULTURE_SECTOR_PROFILES[a].priorityRank -
            AGRICULTURE_SECTOR_PROFILES[b].priorityRank
        )
      : (["QAT"] as AgricultureSectorCode[]);

  return {
    tenantId: params.tenantId,
    participantRole: params.participantRole,
    businessType: params.businessType,
    isSpecializedSingleSector: allowedSectors.length === 1,
    strictSectorIsolation: params.strictSectorIsolation ?? true,
    allowedSectors,
  };
}

export function canAccessInternalSector(
  scope: InternalWorkspaceScope,
  targetSector: AgricultureSectorCode
): boolean {
  return scope.allowedSectors.includes(targetSector);
}

export function assertInternalSectorAccess(
  scope: InternalWorkspaceScope,
  targetSector: AgricultureSectorCode,
  contextLabel = "internal_workspace"
): void {
  if (!canAccessInternalSector(scope, targetSector)) {
    throw new SectorIsolationError(
      `SECTOR_ISOLATION_VIOLATION (${contextLabel}): النشاط (${scope.tenantId}) مخصص لقطاع [${scope.allowedSectors.join(", ")}] ولا يملك صلاحية الوصول إلى قطاع ${targetSector}`,
      403
    );
  }
}

export function filterInternalSectorItems<T extends { sectorCode?: string | null; sectorType?: string | null }>(
  scope: InternalWorkspaceScope,
  items: T[]
): T[] {
  const allowed = new Set<string>(scope.allowedSectors);
  return items.filter((it) => {
    const raw = (it.sectorCode || it.sectorType || "").toString().trim().toUpperCase();
    return allowed.has(raw);
  });
}

export interface ClientPortalOfferItem {
  offerId: string;
  sellerTenantId: string;
  sellerTenantSlug?: string;
  sellerDisplayName: string;
  sellerRole: MarketplaceParticipantRole;
  sectorCode: AgricultureSectorCode;
  sku?: string | null;
  imageUrl?: string | null;
  itemNameAr: string;
  gradeLabel?: string;
  countryOfOrigin?: string | null;
  producerCompany?: string | null;
  allowsPartial: boolean;
  unitCode: string;
  unitLabelAr: string;
  partialUnitLabel?: string | null;
  unitPrice: number;
  partialUnitPrice?: number;
  currency: string;
  publishedToPortal: boolean;
  availableBulkQty?: number | null;
  availabilityStatus: string;
  pickupLocation?: string | null;
  tenantUrl?: string | null;
}

export function listClientPortalCatalog(
  allOffers: ClientPortalOfferItem[],
  filters?: {
    sectorCode?: AgricultureSectorCode | null;
    sellerRole?: MarketplaceParticipantRole | null;
    onlyPartialSupported?: boolean;
  }
): ClientPortalOfferItem[] {
  return allOffers.filter((offer) => {
    if (!offer.publishedToPortal) return false;
    if (filters?.sectorCode && offer.sectorCode !== filters.sectorCode) return false;
    if (filters?.sellerRole && offer.sellerRole !== filters.sellerRole) return false;
    if (filters?.onlyPartialSupported && !offer.allowsPartial) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Non-invasive structured metadata tags persisted inside existing DB columns
// ---------------------------------------------------------------------------

export interface WarehouseSectorMeta {
  sectorCode: AgricultureSectorCode | null;
  climateType: StorageClimateType;
  warehouseTier: WarehouseTier;
  cleanLocation: string;
}

const WH_META_RE = /\s*\[SECTOR:([A-Z0-9_]+)\|CLIMATE:([A-Z0-9_]+)(?:\|TIER:([A-Z0-9_]+))?\]\s*$/;

export function formatWarehouseSectorLocation(
  locationText: string | null | undefined,
  meta: {
    sectorCode: AgricultureSectorCode;
    climateType?: StorageClimateType;
    warehouseTier?: WarehouseTier;
  }
): string {
  const clean = String(locationText || "").replace(WH_META_RE, "").trim();
  const climate = meta.climateType || AGRICULTURE_SECTOR_PROFILES[meta.sectorCode].allowedStorageClimates[0];
  const tier = meta.warehouseTier || "MAIN";
  const tag = `[SECTOR:${meta.sectorCode}|CLIMATE:${climate}|TIER:${tier}]`;
  return clean ? `${clean} ${tag}` : tag;
}

export function parseWarehouseSectorLocation(
  rawLocation: string | null | undefined,
  warehouseCode?: string | null
): WarehouseSectorMeta {
  const raw = String(rawLocation || "");
  const match = raw.match(WH_META_RE);
  if (match) {
    const sectorCode = isAgricultureSectorCode(match[1]) ? match[1] : null;
    const climateRaw = match[2] as StorageClimateType;
    const climateType: StorageClimateType =
      climateRaw in STORAGE_CLIMATE_LABELS ? climateRaw : "SHADED_VENTILATED";
    const tierRaw = (match[3] || "MAIN") as WarehouseTier;
    const warehouseTier: WarehouseTier =
      tierRaw === "SUB_HUB" || tierRaw === "FIELD_COLLECTION" ? tierRaw : "MAIN";
    return {
      sectorCode,
      climateType,
      warehouseTier,
      cleanLocation: raw.replace(WH_META_RE, "").trim(),
    };
  }
  const code = String(warehouseCode || "").trim().toUpperCase();
  if (code.startsWith("WH-SEC-")) {
    const rest = code.slice("WH-SEC-".length);
    const matchedSector = AGRICULTURE_SECTOR_CODES.find(
      (s) => rest === s || rest.startsWith(`${s}-`)
    );
    if (matchedSector) {
      return {
        sectorCode: matchedSector,
        climateType: AGRICULTURE_SECTOR_PROFILES[matchedSector].allowedStorageClimates[0],
        warehouseTier: "MAIN",
        cleanLocation: raw.trim(),
      };
    }
  }
  return {
    sectorCode: null,
    climateType: "SHADED_VENTILATED",
    warehouseTier: "MAIN",
    cleanLocation: raw.trim(),
  };
}

export interface LotMetaPayload {
  sectorCode?: AgricultureSectorCode;
  climateType?: StorageClimateType;
  warehouseTier?: WarehouseTier;
  unitCode?: string;
  expiresAt?: string | null;
  partialMarkupPct?: number;
  allowsPartial?: boolean;
  species?: LivestockSpecies;
  headCount?: number;
  liveWeightKg?: number;
  healthStatus?: string;
  quarantinedHeads?: number;
  dairyStage?: DairyOperationStage;
  chillerTempC?: number;
  acidityPh?: number;
}

const LOT_META_SPLIT = " ||META:";

export function formatLotGradeMeta(gradeLabel: string, meta: LotMetaPayload): string {
  const cleanGrade = String(gradeLabel || "GRADE_A").split(LOT_META_SPLIT)[0].trim() || "GRADE_A";
  const compact: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (v !== undefined && v !== null && v !== "") compact[k] = v;
  }
  if (Object.keys(compact).length === 0) return cleanGrade;
  return `${cleanGrade}${LOT_META_SPLIT}${JSON.stringify(compact)}`;
}

const SECTOR_INPUT_ALIASES: Record<string, AgricultureSectorCode> = {
  qat: "QAT",
  vegetables: "VEGETABLES",
  veg: "VEGETABLES",
  fruits: "FRUITS",
  fruit: "FRUITS",
  crops: "CROPS_GRAINS",
  grains: "CROPS_GRAINS",
  crops_grains: "CROPS_GRAINS",
  livestock: "LIVESTOCK",
  cattle: "LIVESTOCK",
  dairy: "DAIRY",
  milk: "DAIRY",
  herbs: "HERBS_SPICES_INPUTS",
  spices: "HERBS_SPICES_INPUTS",
  inputs: "HERBS_SPICES_INPUTS",
  herbs_spices_inputs: "HERBS_SPICES_INPUTS",
};

export function normalizeSelectedSectorsInput(raw: unknown): {
  valid: AgricultureSectorCode[];
  invalid: string[];
} {
  const arr = Array.isArray(raw) ? raw : [];
  const valid: AgricultureSectorCode[] = [];
  const invalid: string[] = [];
  const seen = new Set<AgricultureSectorCode>();
  for (const item of arr) {
    const cleaned = String(item ?? "").trim();
    if (!cleaned) continue;
    const upper = cleaned.toUpperCase();
    const mapped = isAgricultureSectorCode(upper)
      ? upper
      : SECTOR_INPUT_ALIASES[cleaned.toLowerCase()];
    if (!mapped) {
      invalid.push(cleaned);
      continue;
    }
    if (!seen.has(mapped)) {
      seen.add(mapped);
      valid.push(mapped);
    }
  }
  return { valid, invalid };
}

export function parseLotGradeMeta(rawGrade: string | null | undefined): {
  gradeLabel: string;
  meta: LotMetaPayload;
} {
  const raw = String(rawGrade || "");
  const idx = raw.indexOf(LOT_META_SPLIT);
  if (idx < 0) {
    return { gradeLabel: raw.trim() || "GRADE_A", meta: {} };
  }
  const gradeLabel = raw.slice(0, idx).trim() || "GRADE_A";
  const jsonPart = raw.slice(idx + LOT_META_SPLIT.length).trim();
  try {
    const parsed = JSON.parse(jsonPart);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { gradeLabel, meta: parsed as LotMetaPayload };
    }
  } catch {
    // ignore invalid json
  }
  return { gradeLabel, meta: {} };
}
