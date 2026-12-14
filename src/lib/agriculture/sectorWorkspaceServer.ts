import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { provisionEntityGen6AccountAndCostCenter } from "@/lib/accountingCoreEngine";
import { DEFAULT_UOMS } from "@/lib/multiUnitInventoryEngine";
import { findHarvestCycle } from "@/lib/serverBootstrap";
import { getActiveTenantId, getTenantMetadata, updateTenantMetadata, type TenantMetadata } from "@/lib/tenant";
import {
  assertHarvestCycleUnlocked,
  HarvestCycleLockedError,
} from "@/lib/agriculture/agriPhase2Engine";
import {
  AGRICULTURE_SECTOR_CODES,
  AGRICULTURE_SECTOR_PROFILES,
  buildOnboardingSectorSelection,
  createInternalWorkspaceScope,
  formatWarehouseSectorLocation,
  getStarterSectorCatalogPreset,
  isAgricultureSectorCode,
  normalizeParticipantRole,
  normalizeTenantBusinessType,
  resolveSectorCostCenterCode,
  resolveSectorWarehouseCode,
  type AgricultureSectorCode,
  type InternalWorkspaceScope,
  type MarketplaceParticipantRole,
  type OnboardingSectorSelectionResult,
  type TenantBusinessType,
} from "@/lib/agriculture/agriSectorEngine";

const APPROVED_QAT_SLUGS = new Set(["aljabri", "yasser-albukli", "alameri", "slym"]);

export interface TenantSectorConfigResolved {
  tenantId: string;
  slug: string;
  tenantType: TenantBusinessType;
  participantRole: MarketplaceParticipantRole;
  enabledSectors: AgricultureSectorCode[];
  primarySector: AgricultureSectorCode;
  strictSectorIsolation: boolean;
  explicitlyConfigured: boolean;
  onboarding: OnboardingSectorSelectionResult;
  scope: InternalWorkspaceScope;
}

export function parseTenantAdminConfigJsonObject(rawJson?: string | null): Record<string, unknown> {
  if (!rawJson) return {};
  try {
    const parsed = JSON.parse(rawJson);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function resolveTenantSectorConfigFromRecords(params: {
  tenantId: string;
  tenantAdminConfigJson?: string | null;
  tenantMeta?: TenantMetadata | null;
}): TenantSectorConfigResolved {
  const { tenantId, tenantAdminConfigJson, tenantMeta } = params;
  const slug = (tenantMeta?.slug || tenantId || "default").trim().toLowerCase();
  const cfg = parseTenantAdminConfigJsonObject(tenantAdminConfigJson);

  const rawSectors = Array.isArray(cfg.enabledSectors)
    ? cfg.enabledSectors
    : Array.isArray(tenantMeta?.enabledSectors)
    ? tenantMeta.enabledSectors
    : null;
  const parsedSectors = (rawSectors || [])
    .map((s) => String(s || "").trim().toUpperCase())
    .filter((s): s is AgricultureSectorCode => isAgricultureSectorCode(s));

  const hasExplicitType = Boolean(cfg.tenantType || tenantMeta?.tenantType);
  const explicitlyConfigured = parsedSectors.length > 0 || hasExplicitType;

  let defaultSectors: AgricultureSectorCode[] = [...AGRICULTURE_SECTOR_CODES];
  let defaultType: TenantBusinessType = "INTEGRATED_AGRI_ENTERPRISE";
  let defaultRole: MarketplaceParticipantRole = "TENANT";
  let defaultStrict = false;

  if (slug === "default") {
    defaultSectors = [...AGRICULTURE_SECTOR_CODES];
    defaultType = "INTEGRATED_AGRI_ENTERPRISE";
    defaultRole = "TENANT";
    defaultStrict = true;
  } else if (APPROVED_QAT_SLUGS.has(slug)) {
    defaultSectors = ["QAT"];
    defaultType = "MARKET_COMMISSION_AGENT";
    defaultRole = "TRADER";
    defaultStrict = true;
  } else if (explicitlyConfigured) {
    defaultSectors = parsedSectors.length > 0 ? parsedSectors : ["QAT"];
    defaultStrict = true;
  }

  const enabledSectors = parsedSectors.length > 0 ? parsedSectors : defaultSectors;
  const tenantType = normalizeTenantBusinessType(
    cfg.tenantType ?? tenantMeta?.tenantType,
    defaultType
  );
  const participantRole = normalizeParticipantRole(
    cfg.participantRole ?? tenantMeta?.participantRole,
    defaultRole
  );
  const strictSectorIsolation =
    typeof cfg.strictSectorIsolation === "boolean"
      ? cfg.strictSectorIsolation
      : explicitlyConfigured || defaultStrict;

  const onboarding = buildOnboardingSectorSelection(tenantType, enabledSectors, participantRole);
  const scope = createInternalWorkspaceScope({
    tenantId,
    participantRole,
    businessType: tenantType,
    selectedSectors: onboarding.enabledSectors,
    strictSectorIsolation,
  });

  return {
    tenantId,
    slug,
    tenantType: onboarding.tenantType,
    participantRole: onboarding.participantRole,
    enabledSectors: onboarding.enabledSectors,
    primarySector: onboarding.primarySector,
    strictSectorIsolation,
    explicitlyConfigured,
    onboarding,
    scope,
  };
}

export async function getActiveTenantSectorConfig(
  db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<TenantSectorConfigResolved> {
  const tenantId = getActiveTenantId();
  const tenantMeta = getTenantMetadata(tenantId);
  const settingsRow = await db.systemSettings
    .findUnique({ where: { id: "default" }, select: { tenantAdminConfigJson: true } })
    .catch(() => null);
  return resolveTenantSectorConfigFromRecords({
    tenantId,
    tenantAdminConfigJson: settingsRow?.tenantAdminConfigJson,
    tenantMeta,
  });
}

export async function ensureYemeniUnitsSeededTx(
  tx: Prisma.TransactionClient | typeof prisma = prisma
): Promise<void> {
  const existing = await tx.unitOfMeasure.findMany({ select: { code: true } });
  const existingCodes = new Set(existing.map((u) => u.code.toUpperCase()));
  for (const u of DEFAULT_UOMS) {
    if (!existingCodes.has(u.code.toUpperCase())) {
      await tx.unitOfMeasure.upsert({
        where: { code: u.code },
        update: {},
        create: u,
      });
    }
  }
}

export async function ensureSectorInfrastructureProvisionedTx(
  tx: Prisma.TransactionClient,
  enabledSectors: AgricultureSectorCode[]
): Promise<{
  warehouses: Array<{ id: string; code: string; sectorCode: AgricultureSectorCode; costCenterId: string | null }>;
  costCenters: Array<{ id: string; code: string; sectorCode: AgricultureSectorCode }>;
}> {
  await ensureYemeniUnitsSeededTx(tx);

  const warehouses: Array<{
    id: string;
    code: string;
    sectorCode: AgricultureSectorCode;
    costCenterId: string | null;
  }> = [];
  const costCenters: Array<{ id: string; code: string; sectorCode: AgricultureSectorCode }> = [];

  for (const sector of enabledSectors) {
    const profile = AGRICULTURE_SECTOR_PROFILES[sector];
    const ccCode = resolveSectorCostCenterCode(sector);
    const whCode = resolveSectorWarehouseCode(sector, "MAIN");
    const defaultClimate = profile.allowedStorageClimates[0];

    const cc = await tx.costCenter.upsert({
      where: { code: ccCode },
      update: {
        isActive: true,
        archivedAt: null,
      },
      create: {
        code: ccCode,
        nameAr: `نطاق دفتر قطاع — ${profile.arName}`,
        nameEn: `Sector Ledger — ${profile.enName}`,
        generation: 1,
        centerType: "DEPARTMENT",
        customLabel: `SECTOR:${sector}`,
        isCustom: false,
        isActive: true,
      },
    });
    costCenters.push({ id: cc.id, code: cc.code, sectorCode: sector });

    const whLocation = formatWarehouseSectorLocation(`مستودع قطاع ${profile.arName}`, {
      sectorCode: sector,
      climateType: defaultClimate,
      warehouseTier: "MAIN",
    });

    const wh = await tx.warehouse.upsert({
      where: { code: whCode },
      update: {
        isActive: true,
        archivedAt: null,
        costCenterId: cc.id,
      },
      create: {
        code: whCode,
        nameAr: `مستودع ${profile.arName}`,
        nameEn: `${profile.enName} Warehouse`,
        location: whLocation,
        isDefault: false,
        isCustom: false,
        isActive: true,
        costCenterId: cc.id,
      },
    });

    await provisionEntityGen6AccountAndCostCenter(
      {
        entityType: "WAREHOUSE",
        entityId: wh.id,
        nameAr: wh.nameAr,
        nameEn: wh.nameEn,
        costCenterId: cc.id,
      },
      tx as unknown as typeof prisma
    ).catch(() => null);

    warehouses.push({
      id: wh.id,
      code: wh.code,
      sectorCode: sector,
      costCenterId: cc.id,
    });
  }

  return { warehouses, costCenters };
}

export interface StarterSectorCatalogLoadResult {
  sectorsProcessed: AgricultureSectorCode[];
  createdCount: number;
  skippedCount: number;
  itemsBySector: Record<string, { created: string[]; skipped: string[] }>;
}

/**
 * Idempotently seeds starter bilingual catalog items and sector categories
 * into the active tenant schema without overwriting or deleting existing items.
 */
export async function loadStarterSectorCatalogTx(
  tx: Prisma.TransactionClient,
  sectorCodes: AgricultureSectorCode[]
): Promise<StarterSectorCatalogLoadResult> {
  const seen = new Set<AgricultureSectorCode>();
  const uniqueSectors: AgricultureSectorCode[] = [];
  for (const code of sectorCodes) {
    if (isAgricultureSectorCode(code) && !seen.has(code)) {
      seen.add(code);
      uniqueSectors.push(code);
    }
  }
  if (uniqueSectors.length === 0) {
    return { sectorsProcessed: [], createdCount: 0, skippedCount: 0, itemsBySector: {} };
  }

  const infra = await ensureSectorInfrastructureProvisionedTx(tx, uniqueSectors);
  const warehouseBySector = new Map(infra.warehouses.map((w) => [w.sectorCode, w]));

  const units = await tx.unitOfMeasure.findMany({ select: { id: true, code: true } });
  const unitByCode = new Map(units.map((u) => [u.code.toUpperCase(), u.id]));
  const fallbackUnitId = unitByCode.get("KG") ?? unitByCode.get("PIECE") ?? units[0]?.id;

  let createdCount = 0;
  let skippedCount = 0;
  const itemsBySector: Record<string, { created: string[]; skipped: string[] }> = {};

  for (const sectorCode of uniqueSectors) {
    const pack = getStarterSectorCatalogPreset(sectorCode);
    const warehouse = warehouseBySector.get(sectorCode);
    const category = await tx.itemCategory.upsert({
      where: { code: pack.categoryCode },
      update: {},
      create: {
        code: pack.categoryCode,
        nameAr: pack.categoryNameAr,
        nameEn: pack.categoryNameEn,
        isCustom: false,
      },
    });

    const created: string[] = [];
    const skipped: string[] = [];

    for (const preset of pack.items) {
      const existing = await tx.inventoryItem.findUnique({
        where: { sku: preset.sku },
        select: { id: true },
      });
      if (existing) {
        skippedCount += 1;
        skipped.push(preset.sku);
        continue;
      }

      const baseUnitId = unitByCode.get(preset.unitCode.toUpperCase()) ?? fallbackUnitId;
      if (!baseUnitId) {
        skippedCount += 1;
        skipped.push(preset.sku);
        continue;
      }

      const item = await tx.inventoryItem.create({
        data: {
          sku: preset.sku,
          nameAr: preset.nameAr,
          nameEn: preset.nameEn,
          categoryId: category.id,
          itemType: preset.itemType ?? "STOCKABLE",
          sectorType: sectorCode,
          grade: preset.grade,
          origin: preset.origin,
          baseUnitId,
          defaultWarehouseId: warehouse?.id ?? null,
          purchasePrice: preset.purchasePrice,
          wholesalePrice: preset.wholesalePrice,
          retailPrice: preset.retailPrice,
          minSellPrice: preset.minSellPrice,
          isActive: true,
        },
        select: { id: true },
      });

      if (warehouse?.id) {
        await tx.stockBalance.upsert({
          where: {
            itemId_warehouseId: {
              itemId: item.id,
              warehouseId: warehouse.id,
            },
          },
          update: {},
          create: {
            itemId: item.id,
            warehouseId: warehouse.id,
            qtyOnHandBase: 0,
            avgUnitCostBase: preset.purchasePrice,
          },
        });
      }

      createdCount += 1;
      created.push(preset.sku);
    }

    itemsBySector[sectorCode] = { created, skipped };
  }

  return {
    sectorsProcessed: uniqueSectors,
    createdCount,
    skippedCount,
    itemsBySector,
  };
}

export async function saveTenantSectorOnboardingTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantId: string;
    tenantType: unknown;
    participantRole?: unknown;
    selectedSectors?: unknown;
    strictSectorIsolation?: boolean;
    actorUserId?: string | null;
    provisionInfrastructure?: boolean;
  }
): Promise<TenantSectorConfigResolved> {
  const existingSettings = await tx.systemSettings.findUnique({ where: { id: "default" } });
  const existingCfg = parseTenantAdminConfigJsonObject(existingSettings?.tenantAdminConfigJson);

  const tenantType = normalizeTenantBusinessType(
    params.tenantType ?? existingCfg.tenantType,
    "INTEGRATED_AGRI_ENTERPRISE"
  );
  const participantRole = normalizeParticipantRole(
    params.participantRole ?? existingCfg.participantRole,
    "TENANT"
  );

  const rawList = Array.isArray(params.selectedSectors)
    ? params.selectedSectors
    : Array.isArray(existingCfg.enabledSectors)
    ? existingCfg.enabledSectors
    : ["QAT"];

  const cleaned = rawList
    .map((s) => String(s || "").trim().toUpperCase())
    .filter((s): s is AgricultureSectorCode => isAgricultureSectorCode(s));

  const onboarding = buildOnboardingSectorSelection(
    tenantType,
    cleaned.length > 0 ? cleaned : ["QAT"],
    participantRole
  );

  const strictIsolation =
    params.strictSectorIsolation !== undefined
      ? Boolean(params.strictSectorIsolation)
      : true;

  const nextAdminCfg = {
    ...existingCfg,
    tenantType: onboarding.tenantType,
    participantRole: onboarding.participantRole,
    enabledSectors: onboarding.enabledSectors,
    primarySector: onboarding.primarySector,
    strictSectorIsolation: strictIsolation,
    isolatedWarehouseScopes: onboarding.isolatedWarehouseScopes,
    isolatedInventoryScopes: onboarding.isolatedInventoryScopes,
    isolatedLotScopes: onboarding.isolatedLotScopes,
    isolatedLedgerScopes: onboarding.isolatedLedgerScopes,
    updatedAt: new Date().toISOString(),
    ...(params.actorUserId ? { updatedBy: params.actorUserId } : {}),
  };

  await tx.systemSettings.upsert({
    where: { id: "default" },
    update: { tenantAdminConfigJson: JSON.stringify(nextAdminCfg) },
    create: {
      id: "default",
      tenantAdminConfigJson: JSON.stringify(nextAdminCfg),
    },
  });

  const meta = getTenantMetadata(params.tenantId);
  if (meta?.slug) {
    updateTenantMetadata(meta.slug, {
      tenantType: onboarding.tenantType,
      participantRole: onboarding.participantRole,
      enabledSectors: onboarding.enabledSectors,
      primarySector: onboarding.primarySector,
    });
  }

  if (params.provisionInfrastructure !== false) {
    await ensureSectorInfrastructureProvisionedTx(tx, onboarding.enabledSectors);
  }

  return resolveTenantSectorConfigFromRecords({
    tenantId: params.tenantId,
    tenantAdminConfigJson: JSON.stringify(nextAdminCfg),
    tenantMeta: getTenantMetadata(params.tenantId),
  });
}

export async function assertCycleUnlockedTx(
  tx: Prisma.TransactionClient,
  ref: {
    harvestCycleId?: string | null;
    projectId?: string | null;
    harvestName?: string | null;
  },
  contextLabel = "agri_phase2"
): Promise<{
  cycle: { id: string; name: string; projectId: string; isLocked: boolean } | null;
}> {
  if (ref.harvestCycleId) {
    const cycle = await tx.harvestCycle.findUnique({
      where: { id: ref.harvestCycleId },
      select: { id: true, name: true, projectId: true, isLocked: true },
    });
    assertHarvestCycleUnlocked(cycle, contextLabel);
    return { cycle };
  }
  if (ref.projectId && ref.harvestName) {
    const cycle = await findHarvestCycle(tx, ref.projectId, ref.harvestName);
    if (cycle) {
      assertHarvestCycleUnlocked(cycle, contextLabel);
      return {
        cycle: {
          id: cycle.id,
          name: cycle.name,
          projectId: cycle.projectId,
          isLocked: Boolean(cycle.isLocked),
        },
      };
    }
  }
  return { cycle: null };
}

export function isHarvestLockedErrorLike(err: unknown): boolean {
  if (err instanceof HarvestCycleLockedError) return true;
  if (err instanceof Error) {
    if ((err as { code?: string }).code === "HARVEST_LOCKED") return true;
    if (err.message.includes("HARVEST_LOCKED")) return true;
  }
  return false;
}

export function isSectorItemVisibleForTenantInternalPortal(
  itemSectorType: string | null | undefined,
  sectorCfg: TenantSectorConfigResolved
): boolean {
  const sec = String(itemSectorType || "HARVEST").trim().toUpperCase();
  if (!sectorCfg.strictSectorIsolation) return true;
  if (isAgricultureSectorCode(sec)) {
    return sectorCfg.enabledSectors.includes(sec);
  }
  if (sec === "HARVEST") {
    return sectorCfg.enabledSectors.length > 0;
  }
  if (sec === "COMMERCIAL") {
    return !sectorCfg.explicitlyConfigured || !sectorCfg.scope.isSpecializedSingleSector;
  }
  return false;
}

export async function ensurePostableControlAccountTx(
  tx: Prisma.TransactionClient,
  code: string,
  fallback: {
    nameAr: string;
    nameEn: string;
    type: "ASSET" | "LIABILITY" | "REVENUE" | "EXPENSE";
    parentCode: string;
  }
): Promise<{ id: string; code: string; nameAr: string }> {
  const direct = await tx.account.findUnique({
    where: { code },
    select: { id: true, code: true, nameAr: true, isPosting: true, isPostable: true },
  });
  if (direct) {
    if (direct.isPosting || direct.isPostable) {
      return { id: direct.id, code: direct.code, nameAr: direct.nameAr };
    }
    const child = await tx.account.findFirst({
      where: { parentId: direct.id, OR: [{ isPosting: true }, { isPostable: true }] },
      select: { id: true, code: true, nameAr: true },
      orderBy: { code: "asc" },
    });
    if (child) return child;
    const upgraded = await tx.account.update({
      where: { id: direct.id },
      data: { isPosting: true, isPostable: true },
      select: { id: true, code: true, nameAr: true },
    });
    return upgraded;
  }

  let parent = await tx.account.findUnique({
    where: { code: fallback.parentCode },
    select: { id: true, level: true },
  });
  if (!parent) {
    parent = await tx.account.findFirst({
      where: { type: fallback.type, level: { lte: 4 } },
      select: { id: true, level: true },
      orderBy: { code: "desc" },
    });
  }

  const created = await tx.account.create({
    data: {
      code,
      nameAr: fallback.nameAr,
      nameEn: fallback.nameEn,
      level: 5,
      generation: 5,
      type: fallback.type,
      isPosting: true,
      isPostable: true,
      parentCode: fallback.parentCode,
      parentId: parent?.id ?? null,
      parentAccountId: parent?.id ?? null,
      isActive: true,
    },
    select: { id: true, code: true, nameAr: true },
  });
  return created;
}
