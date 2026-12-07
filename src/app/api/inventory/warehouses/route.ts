import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { DEFAULT_WAREHOUSES, slugifyLookupCode } from "@/lib/multiUnitInventoryEngine";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { provisionEntityGen6AccountAndCostCenter } from "@/lib/accountingCoreEngine";
import { withIdempotency } from "@/lib/idempotencyGuard";
import {
  archiveMasterRecord,
  restoreMasterRecord,
  safeDeleteOrArchiveMasterRecord,
} from "@/lib/masterLifecycle";
import {
  AGRICULTURE_SECTOR_PROFILES,
  assertInternalSectorAccess,
  formatWarehouseSectorLocation,
  isAgricultureSectorCode,
  parseWarehouseSectorLocation,
  resolveSectorCostCenterCode,
  resolveSectorWarehouseCode,
  SectorIsolationError,
  type StorageClimateType,
  type WarehouseTier,
} from "@/lib/agriculture/agriSectorEngine";
import {
  ensureSectorInfrastructureProvisionedTx,
  getActiveTenantSectorConfig,
} from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

export async function ensureDefaultWarehousesSeeded() {
  const count = await prisma.warehouse.count();
  if (count > 0) return;
  for (const w of DEFAULT_WAREHOUSES) {
    await prisma.warehouse.upsert({
      where: { code: w.code },
      update: {},
      create: w,
    });
  }
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    await ensureDefaultWarehousesSeeded();
    const sectorCfg = await getActiveTenantSectorConfig();
    if (sectorCfg.strictSectorIsolation) {
      await prisma.$transaction((tx) =>
        ensureSectorInfrastructureProvisionedTx(tx, sectorCfg.enabledSectors)
      );
    }
    const rawSector = (req.nextUrl?.searchParams?.get("sectorCode") || "").trim().toUpperCase();
    if (rawSector) {
      if (!isAgricultureSectorCode(rawSector)) {
        return jsonError(`رمز القطاع غير صالح: ${rawSector}`, 400);
      }
      if (sectorCfg.strictSectorIsolation) {
        assertInternalSectorAccess(sectorCfg.scope, rawSector, "warehouses:GET");
      }
    }

    const showArchived = req.nextUrl?.searchParams?.get("includeArchived") === "true";
    const warehouses = await prisma.warehouse.findMany({
      where: showArchived ? {} : { isActive: true },
      orderBy: [{ isDefault: "desc" }, { nameAr: "asc" }],
    });

    const allowedSet = new Set<string>(sectorCfg.enabledSectors);
    const enriched = warehouses
      .map((w) => {
        const meta = parseWarehouseSectorLocation(w.location, w.code);
        return {
          ...w,
          sectorCode: meta.sectorCode,
          climateType: meta.climateType,
          warehouseTier: meta.warehouseTier,
          cleanLocation: meta.cleanLocation,
        };
      })
      .filter((w) => {
        if (rawSector) return w.sectorCode === rawSector;
        if (!sectorCfg.strictSectorIsolation || !w.sectorCode) return true;
        return allowedSet.has(w.sectorCode);
      });

    return NextResponse.json({ warehouses: enriched });
  } catch (error) {
    if (error instanceof SectorIsolationError) {
      return jsonError(error.message, error.status);
    }
    console.error("GET /api/inventory/warehouses error:", error);
    return jsonError("تعذر تحميل المستودعات / Failed to load warehouses", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      await ensureSqliteDatabaseReady();
      await ensureDefaultWarehousesSeeded();
      const body = (await r.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, r, {
        moduleId: "inventory",
        action: "create",
      });
      if (!auth.ok) return auth.response;

      const nameAr = String(body.nameAr || "").trim();
      const nameEn = String(body.nameEn || nameAr).trim();
      if (!nameAr) {
        return jsonError("يرجى إدخال اسم المستودع / Warehouse name is required.", 400);
      }

      const sectorCfg = await getActiveTenantSectorConfig();
      const rawSector = String(body.sectorCode || "").trim().toUpperCase();
      let resolvedLocation = body.location !== undefined ? String(body.location) : undefined;
      let resolvedCostCenterId: string | null = null;

      if (rawSector) {
        if (!isAgricultureSectorCode(rawSector)) {
          return jsonError(`رمز القطاع غير صالح: ${rawSector}`, 400);
        }
        if (sectorCfg.strictSectorIsolation) {
          assertInternalSectorAccess(sectorCfg.scope, rawSector, "warehouses:POST");
        }
        const profile = AGRICULTURE_SECTOR_PROFILES[rawSector];
        const rawClimate = String(body.climateType || profile.allowedStorageClimates[0])
          .trim()
          .toUpperCase() as StorageClimateType;
        const climateType = profile.allowedStorageClimates.includes(rawClimate)
          ? rawClimate
          : profile.allowedStorageClimates[0];
        const tierRaw = String(body.warehouseTier || "MAIN").trim().toUpperCase();
        const warehouseTier: WarehouseTier =
          tierRaw === "SUB_HUB" || tierRaw === "FIELD_COLLECTION" ? tierRaw : "MAIN";
        resolvedLocation = formatWarehouseSectorLocation(resolvedLocation, {
          sectorCode: rawSector,
          climateType,
          warehouseTier,
        });
        const ccCode = resolveSectorCostCenterCode(rawSector);
        const cc = await prisma.costCenter.upsert({
          where: { code: ccCode },
          update: { isActive: true },
          create: {
            code: ccCode,
            nameAr: `نطاق دفتر قطاع — ${profile.arName}`,
            nameEn: `Sector Ledger — ${profile.enName}`,
            generation: 1,
            centerType: "DEPARTMENT",
            customLabel: `SECTOR:${rawSector}`,
            isCustom: false,
            isActive: true,
          },
        });
        resolvedCostCenterId = cc.id;
      }

      const rawCode = String(body.code || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
      const code =
        rawCode ||
        (rawSector && isAgricultureSectorCode(rawSector) && body.tier === "MAIN"
          ? resolveSectorWarehouseCode(rawSector, "MAIN")
          : slugifyLookupCode(nameEn || nameAr, "WH"));

      const warehouse = await prisma.warehouse.upsert({
        where: { code },
        update: {
          nameAr,
          nameEn,
          location: resolvedLocation,
          ...(resolvedCostCenterId ? { costCenterId: resolvedCostCenterId } : {}),
          isActive: true,
          archivedAt: null,
        },
        create: {
          code,
          nameAr,
          nameEn,
          location: resolvedLocation ?? null,
          ...(resolvedCostCenterId ? { costCenterId: resolvedCostCenterId } : {}),
          isDefault: Boolean(body.isDefault),
          isCustom: body.isCustom !== undefined ? Boolean(body.isCustom) : true,
          isActive: true,
        },
      });
      // Accounting-Core: every warehouse owns a Gen-6 inventory GL leaf + Cost Center
      const prov = await provisionEntityGen6AccountAndCostCenter({
        entityType: "WAREHOUSE",
        entityId: warehouse.id,
        nameAr: warehouse.nameAr,
        nameEn: warehouse.nameEn,
        costCenterId: resolvedCostCenterId ?? warehouse.costCenterId,
      });
      const linked = await prisma.warehouse.findUnique({ where: { id: warehouse.id } });
      const whMeta = parseWarehouseSectorLocation(linked?.location ?? warehouse.location, warehouse.code);
      return NextResponse.json(
        {
          success: true,
          warehouse: {
            ...(linked ?? warehouse),
            sectorCode: whMeta.sectorCode,
            climateType: whMeta.climateType,
            warehouseTier: whMeta.warehouseTier,
            cleanLocation: whMeta.cleanLocation,
          },
          glAccount: prov.account,
          costCenterId: prov.costCenterId,
        },
        { status: 201 }
      );
    } catch (error) {
      if (error instanceof SectorIsolationError) {
        return jsonError(error.message, error.status);
      }
      console.error("POST /api/inventory/warehouses error:", error);
      return jsonError("تعذر حفظ المستودع / Failed to save warehouse", 500);
    }
  });
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const auth = await authorizeApiAction(body, req, {
      moduleId: "inventory",
      action: "delete",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;
    const id = searchParams.get("id") || String(body.id || "");
    const action = String(body.action || searchParams.get("action") || "SAFE_DELETE").toUpperCase();
    if (!id) return jsonError("معرف المستودع مطلوب / Warehouse id is required", 400);

    const validActor = {
      userId: actor.userId,
      userRole: actor.userRole,
      userDisplay: actor.userDisplay || "مستخدم النظام",
    };

    let result;
    if (action === "ARCHIVE") {
      result = await archiveMasterRecord("Warehouse", id, validActor);
    } else if (action === "RESTORE") {
      result = await restoreMasterRecord("Warehouse", id, validActor);
    } else {
      result = await safeDeleteOrArchiveMasterRecord("Warehouse", id, validActor);
    }

    return NextResponse.json(result, { status: result.status });
  } catch (error) {
    console.error("DELETE /api/inventory/warehouses error:", error);
    return jsonError("تعذر حذف أو أرشفة المستودع", 500);
  }
});
