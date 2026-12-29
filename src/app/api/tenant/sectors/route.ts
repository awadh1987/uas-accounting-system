import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import {
  AGRICULTURE_SECTOR_CODES,
  AGRICULTURE_SECTOR_PROFILES,
  SectorIsolationError,
  normalizeSelectedSectorsInput,
} from "@/lib/agriculture/agriSectorEngine";
import {
  ensureSectorInfrastructureProvisionedTx,
  getActiveTenantSectorConfig,
  loadStarterSectorCatalogTx,
  saveTenantSectorOnboardingTx,
  type StarterSectorCatalogLoadResult,
} from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "projects", action: "view" });
  if (!auth.ok) return auth.response;
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const cfg = await getActiveTenantSectorConfig();
    const infra = await prisma.$transaction((tx) =>
      ensureSectorInfrastructureProvisionedTx(tx, cfg.enabledSectors)
    );
    return NextResponse.json({
      success: true,
      tenantId: cfg.tenantId,
      slug: cfg.slug,
      tenantType: cfg.tenantType,
      participantRole: cfg.participantRole,
      enabledSectors: cfg.enabledSectors,
      primarySector: cfg.primarySector,
      isolatedScopes: {
        warehouses: cfg.onboarding.isolatedWarehouseScopes,
        inventory: cfg.onboarding.isolatedInventoryScopes,
        lots: cfg.onboarding.isolatedLotScopes,
        ledger: cfg.onboarding.isolatedLedgerScopes,
      },
      warehouses: infra.warehouses,
      costCenters: infra.costCenters,
      sectorProfiles: cfg.enabledSectors.map((c) => AGRICULTURE_SECTOR_PROFILES[c]),
      allSectors: AGRICULTURE_SECTOR_CODES.map((c) => AGRICULTURE_SECTOR_PROFILES[c]),
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("GET /api/tenant/sectors error:", err);
    return jsonError("تعذر تحميل قطاعات المنشأة / Failed to load tenant sectors", 500);
  }
});

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  try {
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "system",
      action: "cms",
    });
    if (!auth.ok) return auth.response;

    const rawSectors =
      body.selected_sectors ?? body.selectedSectors ?? body.enabled_sectors ?? body.enabledSectors;
    if (!Array.isArray(rawSectors)) {
      return jsonError("يرجى تمرير مصفوفة القطاعات المختارة / selected_sectors array is required", 400);
    }
    const parsed = normalizeSelectedSectorsInput(rawSectors);
    if (parsed.invalid.length > 0) {
      return jsonError(
        `قطاعات غير صالحة: ${parsed.invalid.join(", ")} | Invalid sector(s): ${parsed.invalid.join(", ")}`,
        400
      );
    }
    if (parsed.valid.length === 0) {
      return jsonError("يجب تفعيل قطاع زراعي واحد على الأقل / At least one sector must remain active", 400);
    }

    const shouldLoadStarterCatalog =
      body.loadStarterCatalog === true || body.load_starter_catalog === true;

    const currentCfg = await getActiveTenantSectorConfig();
    const { saved, starterCatalogSummary } = await prisma.$transaction(async (tx) => {
      const nextCfg = await saveTenantSectorOnboardingTx(tx, {
        tenantId: currentCfg.tenantId,
        tenantType:
          body.tenantType ??
          (parsed.valid.length > 1 ? "INTEGRATED_AGRI_ENTERPRISE" : currentCfg.tenantType),
        participantRole: body.participantRole ?? currentCfg.participantRole,
        selectedSectors: parsed.valid,
        strictSectorIsolation: true,
        actorUserId: auth.actor.userId,
        provisionInfrastructure: true,
      });

      let catalogSummary: StarterSectorCatalogLoadResult | null = null;
      if (shouldLoadStarterCatalog) {
        catalogSummary = await loadStarterSectorCatalogTx(tx, nextCfg.enabledSectors);
      }

      await appendAuditLogTx(tx, {
        ...auth.actor,
        actionType: "تحديث قطاعات المنشأة الزراعية",
        entityReference: `TenantSectors:${nextCfg.enabledSectors.join(",")}`,
        details: catalogSummary
          ? `القطاعات النشطة: ${nextCfg.enabledSectors.join(", ")} (القطاع الرئيسي: ${nextCfg.primarySector}) — تحميل الكتالوج الجاهز: +${catalogSummary.createdCount} / تخطي ${catalogSummary.skippedCount}`
          : `القطاعات النشطة: ${nextCfg.enabledSectors.join(", ")} (القطاع الرئيسي: ${nextCfg.primarySector})`,
      });
      return { saved: nextCfg, starterCatalogSummary: catalogSummary };
    });

    return NextResponse.json({
      success: true,
      tenantId: saved.tenantId,
      slug: saved.slug,
      tenantType: saved.tenantType,
      participantRole: saved.participantRole,
      enabledSectors: saved.enabledSectors,
      primarySector: saved.primarySector,
      scope: saved.scope,
      onboarding: saved.onboarding,
      sectorProfiles: saved.enabledSectors.map((c) => AGRICULTURE_SECTOR_PROFILES[c]),
      ...(starterCatalogSummary ? { starterCatalogSummary } : {}),
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("PATCH /api/tenant/sectors error:", err);
    return jsonError("تعذر تحديث قطاعات المنشأة / Failed to update tenant sectors", 500);
  }
});
