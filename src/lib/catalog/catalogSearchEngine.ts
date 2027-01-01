import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { dAdd, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";

const ARABIC_DIACRITICS_REGEX = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const ARABIC_TATWEEL_REGEX = /\u0640/g;

/**
 * Normalizes Arabic & English catalog search text for forgiving appear-on-typing matching:
 * - Lowercases Latin characters
 * - Strips Arabic diacritics/tashkeel and tatweel
 * - Unifies Alef variants (أ/إ/آ/ٱ -> ا), Yeh/Alef Maksura (ى/ئ -> ي), Teh Marbuta (ة -> ه), Waw Hamza (ؤ -> و)
 * - Converts Arabic-Indic & Eastern Arabic-Indic digits (٠-٩ / ۰-۹) to ASCII digits
 */
export function normalizeCatalogSearchText(raw: string | null | undefined): string {
  if (!raw) return "";
  return String(raw)
    .toLowerCase()
    .replace(ARABIC_DIACRITICS_REGEX, "")
    .replace(ARABIC_TATWEEL_REGEX, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/[ىئ]/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[^\p{L}\p{N}\s\-_/]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function matchesNormalizedQuery(
  normQuery: string,
  candidates: Array<string | null | undefined>
): boolean {
  if (!normQuery) return true;
  const tokens = normQuery.split(" ").filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = candidates
    .map((c) => normalizeCatalogSearchText(c))
    .filter(Boolean)
    .join(" ");
  if (!haystack) return false;
  return tokens.every((tok) => haystack.includes(tok));
}

export interface CatalogTypeaheadUnitTier {
  conversionId: string | null;
  unitId: string;
  unitCode: string;
  unitLabel: string;
  multiplierToBase: number;
  factorToBase: number;
  barcode: string | null;
  bulkUnitPrice: number;
  partialUnitPrice: number;
  unitPrice: number;
  isDefaultSalesUnit: boolean;
}

export interface CatalogTypeaheadItem {
  id: string;
  sku: string;
  barcode: string | null;
  nameAr: string;
  nameEn: string;
  grade: string | null;
  origin: string | null;
  producerCompany: string | null;
  sectorType: string;
  wholesalePrice: number;
  retailPrice: number;
  minSellPrice: number;
  baseUnitId: string;
  baseUnit: { id: string; code: string; nameAr: string };
  defaultWarehouseId: string | null;
  warehouseId: string | null;
  onHandBaseQty: number;
  availableBaseQty: number;
  warehouseAvailableBaseQty: number;
  totalAvailableBaseQty: number;
  conversions: Array<{
    id: string;
    unitId: string;
    unitCode: string;
    unitLabel: string;
    factorToBase: number;
    multiplierToBase: number;
    barcode: string | null;
    sellPrice: number;
    bulkUnitPrice: number;
    partialUnitPrice: number;
    isDefaultSalesUnit: boolean;
    unit: { id: string; code: string; nameAr: string };
  }>;
  unitTiers: CatalogTypeaheadUnitTier[];
  matchedBy?: "barcode_exact" | "sku_exact" | "barcode_prefix" | "sku_prefix" | "name_prefix" | "token";
}

export interface CatalogTypeaheadSearchParams {
  client?: Prisma.TransactionClient | typeof prisma;
  query: string;
  warehouseId?: string | null;
  sectorType?: "COMMERCIAL" | "HARVEST" | null;
  includeArchived?: boolean;
  includeOutOfStock?: boolean;
  limit?: number;
  allowEmptyQuery?: boolean;
}

export interface CatalogTypeaheadSearchResult {
  items: CatalogTypeaheadItem[];
  totalCatalogCount: number;
  totalMatches: number;
  returnedCount: number;
  truncated: boolean;
  normalizedQuery: string;
}

function scoreCandidateMatch(
  normQuery: string,
  tokens: string[],
  fields: {
    skuNorm: string;
    barcodeNorm: string;
    nameArNorm: string;
    nameEnNorm: string;
    gradeNorm: string;
    originNorm: string;
    producerNorm: string;
    convBarcodesNorm: string[];
  }
): { score: number; matchedBy: CatalogTypeaheadItem["matchedBy"] } {
  if (!normQuery) return { score: 1, matchedBy: "token" };

  if (
    fields.barcodeNorm === normQuery ||
    fields.convBarcodesNorm.some((b) => b === normQuery)
  ) {
    return { score: 1000, matchedBy: "barcode_exact" };
  }
  if (fields.skuNorm === normQuery) {
    return { score: 920, matchedBy: "sku_exact" };
  }

  let bestScore = 0;
  let matchedBy: CatalogTypeaheadItem["matchedBy"] = "token";

  if (
    fields.barcodeNorm.startsWith(normQuery) ||
    fields.convBarcodesNorm.some((b) => b.startsWith(normQuery))
  ) {
    bestScore = Math.max(bestScore, 780);
    matchedBy = "barcode_prefix";
  }
  if (fields.skuNorm.startsWith(normQuery)) {
    bestScore = Math.max(bestScore, 740);
    matchedBy = "sku_prefix";
  }
  if (fields.nameArNorm.startsWith(normQuery) || fields.nameEnNorm.startsWith(normQuery)) {
    bestScore = Math.max(bestScore, 680);
    matchedBy = "name_prefix";
  }

  const haystack = [
    fields.nameArNorm,
    fields.nameEnNorm,
    fields.skuNorm,
    fields.barcodeNorm,
    fields.gradeNorm,
    fields.originNorm,
    fields.producerNorm,
    ...fields.convBarcodesNorm,
  ]
    .filter(Boolean)
    .join(" ");

  if (!tokens.every((tok) => haystack.includes(tok))) {
    return { score: 0, matchedBy: undefined };
  }

  let tokenScore = 200;
  for (const tok of tokens) {
    if (fields.nameArNorm.includes(tok)) tokenScore += 80;
    else if (fields.nameEnNorm.includes(tok)) tokenScore += 60;
    else if (fields.skuNorm.includes(tok)) tokenScore += 50;
    else if (fields.barcodeNorm.includes(tok) || fields.convBarcodesNorm.some((b) => b.includes(tok))) tokenScore += 55;
    else if (fields.originNorm.includes(tok) || fields.gradeNorm.includes(tok)) tokenScore += 40;
    else if (fields.producerNorm.includes(tok)) tokenScore += 25;
  }

  return {
    score: Math.max(bestScore, tokenScore),
    matchedBy: bestScore > 0 ? matchedBy : "token",
  };
}

/**
 * Full-catalog appear-on-typing search across agricultural & commercial InventoryItem rows.
 * Uses two-phase projection + top-N hydration so large catalogs search cleanly without preloading.
 */
export async function searchTenantCatalogTypeahead(
  params: CatalogTypeaheadSearchParams
): Promise<CatalogTypeaheadSearchResult> {
  const db = params.client || prisma;
  const safeLimit = Math.min(50, Math.max(1, Math.floor(Number(params.limit) || 40)));
  const normQuery = normalizeCatalogSearchText(params.query || "");
  const tokens = normQuery ? normQuery.split(" ").filter(Boolean) : [];
  const requestedWarehouseId = params.warehouseId ? String(params.warehouseId).trim() : null;

  const baseWhere: Prisma.InventoryItemWhereInput = {
    ...(params.sectorType ? { sectorType: params.sectorType } : {}),
    ...(params.includeArchived ? {} : { isActive: true, archivedAt: null }),
  };

  if (!normQuery && !params.allowEmptyQuery) {
    const totalCatalogCount = await db.inventoryItem.count({ where: baseWhere });
    return {
      items: [],
      totalCatalogCount,
      totalMatches: 0,
      returnedCount: 0,
      truncated: false,
      normalizedQuery: "",
    };
  }

  const indexRows = await db.inventoryItem.findMany({
    where: baseWhere,
    select: {
      id: true,
      sku: true,
      barcode: true,
      nameAr: true,
      nameEn: true,
      grade: true,
      origin: true,
      producerCompany: true,
      updatedAt: true,
      conversions: {
        select: { barcode: true },
      },
    },
    orderBy: [{ updatedAt: "desc" }, { nameAr: "asc" }],
  });

  const totalCatalogCount = indexRows.length;
  const scored: Array<{
    id: string;
    score: number;
    matchedBy: CatalogTypeaheadItem["matchedBy"];
    updatedMs: number;
    nameAr: string;
  }> = [];

  for (const row of indexRows) {
    const { score, matchedBy } = scoreCandidateMatch(normQuery, tokens, {
      skuNorm: normalizeCatalogSearchText(row.sku),
      barcodeNorm: normalizeCatalogSearchText(row.barcode),
      nameArNorm: normalizeCatalogSearchText(row.nameAr),
      nameEnNorm: normalizeCatalogSearchText(row.nameEn),
      gradeNorm: normalizeCatalogSearchText(row.grade),
      originNorm: normalizeCatalogSearchText(row.origin),
      producerNorm: normalizeCatalogSearchText(row.producerCompany),
      convBarcodesNorm: (row.conversions || [])
        .map((c) => normalizeCatalogSearchText(c.barcode))
        .filter(Boolean),
    });
    if (score > 0) {
      scored.push({
        id: row.id,
        score,
        matchedBy,
        updatedMs: row.updatedAt.getTime(),
        nameAr: row.nameAr,
      });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.updatedMs - a.updatedMs ||
      a.nameAr.localeCompare(b.nameAr, "ar")
  );

  const totalMatches = scored.length;
  const topScored = scored.slice(0, safeLimit);
  if (topScored.length === 0) {
    return {
      items: [],
      totalCatalogCount,
      totalMatches: 0,
      returnedCount: 0,
      truncated: false,
      normalizedQuery: normQuery,
    };
  }

  const topIds = topScored.map((s) => s.id);
  const rankMetaById = new Map(topScored.map((s, idx) => [s.id, { idx, matchedBy: s.matchedBy }]));

  const hydrated = await db.inventoryItem.findMany({
    where: { id: { in: topIds } },
    select: {
      id: true,
      sku: true,
      barcode: true,
      nameAr: true,
      nameEn: true,
      grade: true,
      origin: true,
      producerCompany: true,
      sectorType: true,
      wholesalePrice: true,
      retailPrice: true,
      minSellPrice: true,
      baseUnitId: true,
      defaultWarehouseId: true,
      baseUnit: { select: { id: true, code: true, nameAr: true } },
      conversions: {
        orderBy: [{ isDefaultSalesUnit: "desc" }],
        select: {
          id: true,
          unitId: true,
          customUnitLabel: true,
          factorToBase: true,
          barcode: true,
          sellPrice: true,
          isDefaultSalesUnit: true,
          unit: { select: { id: true, code: true, nameAr: true } },
        },
      },
      balances: {
        select: {
          warehouseId: true,
          qtyOnHandBase: true,
        },
      },
    },
  });

  const enriched: CatalogTypeaheadItem[] = hydrated
    .map((item) => {
      const targetWhId = requestedWarehouseId || item.defaultWarehouseId || null;

      let totalOnHand = 0;
      let whOnHand = 0;
      let foundTargetWhBalance = false;

      for (const b of item.balances) {
        const qty = toDecimalNumber(b.qtyOnHandBase, 0);
        totalOnHand = dAdd(totalOnHand, qty, 4);
        if (targetWhId && b.warehouseId === targetWhId) {
          foundTargetWhBalance = true;
          whOnHand = dAdd(whOnHand, qty, 4);
        }
      }

      const totalAvailable = round4Decimal(Math.max(0, totalOnHand));
      const warehouseAvailable = requestedWarehouseId
        ? round4Decimal(Math.max(0, whOnHand))
        : foundTargetWhBalance
          ? round4Decimal(Math.max(0, whOnHand))
          : totalAvailable;

      const wholesalePrice = round2Decimal(toDecimalNumber(item.wholesalePrice, 0));
      const retailPrice = round2Decimal(toDecimalNumber(item.retailPrice, 0));
      const minSellPrice = round2Decimal(toDecimalNumber(item.minSellPrice, 0));
      const baseCode = item.baseUnit?.code || "QAT_BUNCH";
      const baseLabel = item.baseUnit?.nameAr || baseCode;
      const basePartialPrice = retailPrice || wholesalePrice;

      const conversions = item.conversions.map((c) => {
        const factor = Math.max(0.0001, toDecimalNumber(c.factorToBase, 1));
        const sellP = round2Decimal(toDecimalNumber(c.sellPrice, 0));
        const uCode = c.unit?.code || baseCode;
        const uLabel = c.customUnitLabel || c.unit?.nameAr || uCode;
        const bulkP = sellP || round2Decimal(wholesalePrice * factor);
        const partP = sellP || round2Decimal(basePartialPrice * factor);
        return {
          id: c.id,
          unitId: c.unitId,
          unitCode: uCode,
          unitLabel: uLabel,
          factorToBase: factor,
          multiplierToBase: factor,
          barcode: c.barcode ?? null,
          sellPrice: sellP,
          bulkUnitPrice: bulkP,
          partialUnitPrice: partP,
          isDefaultSalesUnit: c.isDefaultSalesUnit,
          unit: {
            id: c.unit?.id || c.unitId,
            code: uCode,
            nameAr: uLabel,
          },
        };
      });

      const unitTiers: CatalogTypeaheadUnitTier[] = conversions.map((c) => ({
        conversionId: c.id,
        unitId: c.unitId,
        unitCode: c.unitCode,
        unitLabel: c.unitLabel,
        multiplierToBase: c.multiplierToBase,
        factorToBase: c.factorToBase,
        barcode: c.barcode,
        bulkUnitPrice: c.bulkUnitPrice,
        partialUnitPrice: c.partialUnitPrice,
        unitPrice: c.multiplierToBase > 1 ? c.bulkUnitPrice : c.partialUnitPrice,
        isDefaultSalesUnit: c.isDefaultSalesUnit,
      }));

      if (!unitTiers.some((t) => t.unitId === item.baseUnitId || t.unitCode === baseCode)) {
        unitTiers.push({
          conversionId: null,
          unitId: item.baseUnitId,
          unitCode: baseCode,
          unitLabel: baseLabel,
          multiplierToBase: 1,
          factorToBase: 1,
          barcode: item.barcode ?? null,
          bulkUnitPrice: wholesalePrice || basePartialPrice,
          partialUnitPrice: basePartialPrice,
          unitPrice: basePartialPrice,
          isDefaultSalesUnit: unitTiers.length === 0,
        });
      }

      unitTiers.sort((a, b) => {
        if (a.isDefaultSalesUnit !== b.isDefaultSalesUnit) return a.isDefaultSalesUnit ? -1 : 1;
        return b.multiplierToBase - a.multiplierToBase;
      });

      const meta = rankMetaById.get(item.id);
      return {
        id: item.id,
        sku: item.sku,
        barcode: item.barcode ?? null,
        nameAr: item.nameAr,
        nameEn: item.nameEn,
        grade: item.grade ?? null,
        origin: item.origin ?? null,
        producerCompany: item.producerCompany ?? null,
        sectorType: item.sectorType,
        wholesalePrice,
        retailPrice,
        minSellPrice,
        baseUnitId: item.baseUnitId,
        baseUnit: {
          id: item.baseUnit?.id || item.baseUnitId,
          code: baseCode,
          nameAr: baseLabel,
        },
        defaultWarehouseId: item.defaultWarehouseId ?? null,
        warehouseId: targetWhId,
        onHandBaseQty: round4Decimal(requestedWarehouseId ? whOnHand : totalOnHand),
        availableBaseQty: warehouseAvailable,
        warehouseAvailableBaseQty: warehouseAvailable,
        totalAvailableBaseQty: totalAvailable,
        conversions,
        unitTiers,
        matchedBy: meta?.matchedBy,
      };
    })
    .filter((it) => (params.includeOutOfStock === false ? it.availableBaseQty > 0 : true));

  enriched.sort(
    (a, b) => (rankMetaById.get(a.id)?.idx ?? 9999) - (rankMetaById.get(b.id)?.idx ?? 9999)
  );

  return {
    items: enriched,
    totalCatalogCount,
    totalMatches,
    returnedCount: enriched.length,
    truncated: totalMatches > enriched.length,
    normalizedQuery: normQuery,
  };
}
