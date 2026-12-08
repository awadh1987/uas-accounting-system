import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { AgricultureSectorCode } from "@/lib/agriculture/agriSectorEngine";
import {
  DEFAULT_SECTOR_PRICING_TIERS,
  type PricingTierRule,
  type SpecialOfferKind,
} from "@/lib/agriculture/agriPhase3Engine";

export interface StoredSpecialOfferRecord {
  id: string;
  offerCode: string;
  sectorCode: AgricultureSectorCode;
  offerKind: SpecialOfferKind;
  titleAr: string;
  lotId: string | null;
  itemId: string | null;
  unitCode: string;
  originalUnitPrice: number;
  discountPct: number;
  offerUnitPrice: number;
  partialUnitPrice: number;
  bulkTierPrice: number;
  bulkMinQty: number;
  expiresAt: string | null;
  catalogBoardItemId: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface SectorPricingOfferStore {
  tiers: PricingTierRule[];
  specialOffers: StoredSpecialOfferRecord[];
}

function offersStoreId(sectorCode: AgricultureSectorCode): string {
  return `agri_p3_offers_${sectorCode.toLowerCase()}`;
}

export async function readSectorPricingOfferStore(
  db: Prisma.TransactionClient | typeof prisma,
  sectorCode: AgricultureSectorCode
): Promise<SectorPricingOfferStore> {
  const row = await db.tenantIntegrationSetting
    .findUnique({ where: { id: offersStoreId(sectorCode) } })
    .catch(() => null);
  if (!row?.configJson) {
    return {
      tiers: DEFAULT_SECTOR_PRICING_TIERS[sectorCode],
      specialOffers: [],
    };
  }
  try {
    const parsed = JSON.parse(row.configJson) as Partial<SectorPricingOfferStore>;
    return {
      tiers:
        Array.isArray(parsed.tiers) && parsed.tiers.length > 0
          ? parsed.tiers
          : DEFAULT_SECTOR_PRICING_TIERS[sectorCode],
      specialOffers: Array.isArray(parsed.specialOffers) ? parsed.specialOffers : [],
    };
  } catch {
    return {
      tiers: DEFAULT_SECTOR_PRICING_TIERS[sectorCode],
      specialOffers: [],
    };
  }
}

export async function writeSectorPricingOfferStoreTx(
  tx: Prisma.TransactionClient,
  sectorCode: AgricultureSectorCode,
  store: SectorPricingOfferStore
) {
  await tx.tenantIntegrationSetting.upsert({
    where: { id: offersStoreId(sectorCode) },
    update: { configJson: JSON.stringify(store), isActive: true },
    create: {
      id: offersStoreId(sectorCode),
      provider: "AGRI_PHASE3_PRICING",
      configJson: JSON.stringify(store),
      isActive: true,
    },
  });
}
