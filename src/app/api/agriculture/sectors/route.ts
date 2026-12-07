import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import {
  AGRICULTURE_SECTOR_CODES,
  AGRICULTURE_SECTOR_PROFILES,
  assertInternalSectorAccess,
  isAgricultureSectorCode,
  MARKETPLACE_PARTICIPANT_ROLE_LABELS,
  parseLotGradeMeta,
  parseWarehouseSectorLocation,
  resolveSectorCostCenterCode,
  SectorIsolationError,
  STORAGE_CLIMATE_LABELS,
  TENANT_BUSINESS_TYPE_LABELS,
  YEMENI_AGRI_UNITS,
  type AgricultureSectorCode,
} from "@/lib/agriculture/agriSectorEngine";
import {
  ensureSectorInfrastructureProvisionedTx,
  getActiveTenantSectorConfig,
  saveTenantSectorOnboardingTx,
} from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory" });
    if (!auth.ok) return auth.response;

    const sectorCfg = await getActiveTenantSectorConfig();
    if (sectorCfg.strictSectorIsolation) {
      await prisma.$transaction((tx) =>
        ensureSectorInfrastructureProvisionedTx(tx, sectorCfg.enabledSectors)
      );
    }

    const requestedSector = (req.nextUrl.searchParams.get("sector") || "").trim().toUpperCase();
    if (requestedSector) {
      if (!isAgricultureSectorCode(requestedSector)) {
        return jsonError(`رمز القطاع غير صالح: ${requestedSector}`, 400);
      }
      assertInternalSectorAccess(sectorCfg.scope, requestedSector, "agriculture_sectors:GET");
    }

    const includeCatalogMeta = req.nextUrl.searchParams.get("includeCatalogMeta") === "true";

    const [warehouses, items, openLots, costCenters] = await Promise.all([
      prisma.warehouse.findMany({
        where: { isActive: true },
        orderBy: { code: "asc" },
      }),
      prisma.inventoryItem.findMany({
        where: { isActive: true },
        include: { balances: true, baseUnit: true },
      }),
      prisma.inventoryLot.findMany({
        where: { currentQuantity: { gt: 0 } },
        orderBy: { receivedDate: "asc" },
      }),
      prisma.costCenter.findMany({
        where: { isActive: true, code: { startsWith: "CC-SEC-" } },
      }),
    ]);

    const itemSectorById = new Map<string, string>();
    for (const it of items) {
      itemSectorById.set(it.id, String(it.sectorType || "").toUpperCase());
    }

    const sectorStats: Record<
      string,
      {
        sectorCode: AgricultureSectorCode;
        warehousesCount: number;
        itemsCount: number;
        openLotsCount: number;
        totalBaseStock: number;
        livestockHeads: number;
        dairyLiters: number;
        ledgerCostCenterCode: string;
        ledgerCostCenterId: string | null;
      }
    > = {};

    for (const sector of sectorCfg.enabledSectors) {
      const ccCode = resolveSectorCostCenterCode(sector);
      const ccRow = costCenters.find((c) => c.code === ccCode) || null;
      const whCount = warehouses.filter((w) => {
        const meta = parseWarehouseSectorLocation(w.location, w.code);
        return meta.sectorCode === sector;
      }).length;
      const secItems = items.filter((it) => String(it.sectorType || "").toUpperCase() === sector);
      const totalBaseStock = secItems.reduce(
        (sum, it) => sum + it.balances.reduce((bSum, b) => bSum + Number(b.qtyOnHandBase || 0), 0),
        0
      );
      const secLots = openLots.filter((lot) => {
        const parsed = parseLotGradeMeta(lot.grade);
        const lotSec =
          parsed.meta.sectorCode || (lot.itemId ? itemSectorById.get(lot.itemId) : undefined);
        return lotSec === sector;
      });
      const livestockHeads =
        sector === "LIVESTOCK"
          ? secLots.reduce((sum, lot) => sum + Number(parseLotGradeMeta(lot.grade).meta.headCount || 0), 0)
          : 0;
      const dairyLiters =
        sector === "DAIRY"
          ? secLots.reduce((sum, lot) => sum + Number(lot.currentQuantity || 0), 0)
          : 0;

      sectorStats[sector] = {
        sectorCode: sector,
        warehousesCount: whCount,
        itemsCount: secItems.length,
        openLotsCount: secLots.length,
        totalBaseStock,
        livestockHeads,
        dairyLiters,
        ledgerCostCenterCode: ccCode,
        ledgerCostCenterId: ccRow?.id ?? null,
      };
    }

    const visibleProfiles = sectorCfg.enabledSectors.map((code) => AGRICULTURE_SECTOR_PROFILES[code]);

    return NextResponse.json({
      success: true,
      scope: sectorCfg.scope,
      onboarding: sectorCfg.onboarding,
      strictSectorIsolation: sectorCfg.strictSectorIsolation,
      sectorProfiles: visibleProfiles,
      ...(includeCatalogMeta
        ? {
            allSectorProfiles: AGRICULTURE_SECTOR_CODES.map((c) => AGRICULTURE_SECTOR_PROFILES[c]),
            tenantBusinessTypes: TENANT_BUSINESS_TYPE_LABELS,
            participantRoles: MARKETPLACE_PARTICIPANT_ROLE_LABELS,
          }
        : {}),
      storageClimates: STORAGE_CLIMATE_LABELS,
      units: Object.values(YEMENI_AGRI_UNITS),
      statsBySector: sectorStats,
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("GET /api/agriculture/sectors error:", err);
    return jsonError("تعذر تحميل بيانات القطاعات الزراعية المستقلة", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "system",
      action: "cms",
    });
    if (!auth.ok) return auth.response;

    const currentCfg = await getActiveTenantSectorConfig();
    const saved = await prisma.$transaction(async (tx) => {
      const nextCfg = await saveTenantSectorOnboardingTx(tx, {
        tenantId: currentCfg.tenantId,
        tenantType: body.tenantType ?? currentCfg.tenantType,
        participantRole: body.participantRole ?? currentCfg.participantRole,
        selectedSectors: body.enabledSectors ?? body.selectedSectors ?? currentCfg.enabledSectors,
        strictSectorIsolation: true,
        actorUserId: auth.actor.userId,
        provisionInfrastructure: true,
      });

      await appendAuditLogTx(tx, {
        ...auth.actor,
        actionType: "تحديث وتجهيز القطاعات الزراعية المستقلة",
        entityReference: `Sectors:${nextCfg.enabledSectors.join(",")}`,
        details: `نوع النشاط: ${nextCfg.tenantType} | القطاعات المفعّلة: ${nextCfg.enabledSectors.join(", ")}`,
      });

      return nextCfg;
    });

    return NextResponse.json({
      success: true,
      scope: saved.scope,
      onboarding: saved.onboarding,
      sectorProfiles: saved.enabledSectors.map((c) => AGRICULTURE_SECTOR_PROFILES[c]),
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("POST /api/agriculture/sectors error:", err);
    return jsonError("تعذر حفظ إعدادات القطاعات الزراعية", 500);
  }
});
