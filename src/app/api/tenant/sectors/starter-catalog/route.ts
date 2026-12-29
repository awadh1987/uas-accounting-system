import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import {
  SectorIsolationError,
  getStarterSectorCatalogPreset,
  normalizeSelectedSectorsInput,
} from "@/lib/agriculture/agriSectorEngine";
import {
  getActiveTenantSectorConfig,
  loadStarterSectorCatalogTx,
} from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory", action: "view" });
  if (!auth.ok) return auth.response;
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const cfg = await getActiveTenantSectorConfig();
    const sectorParam = req.nextUrl.searchParams.get("sector")?.trim();

    let targetSectors = cfg.enabledSectors;
    if (sectorParam) {
      const parsed = normalizeSelectedSectorsInput([sectorParam]);
      if (parsed.invalid.length > 0 || parsed.valid.length === 0) {
        return jsonError(
          `قطاع غير صالح: ${sectorParam} | Invalid sector: ${sectorParam}`,
          400
        );
      }
      targetSectors = parsed.valid;
    }

    return NextResponse.json({
      success: true,
      tenantId: cfg.tenantId,
      slug: cfg.slug,
      enabledSectors: cfg.enabledSectors,
      presets: targetSectors.map((code) => getStarterSectorCatalogPreset(code)),
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("GET /api/tenant/sectors/starter-catalog error:", err);
    return jsonError(
      "تعذر تحميل قوالب كتالوج القطاعات / Failed to load starter sector catalog presets",
      500
    );
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "inventory",
      action: "create",
    });
    if (!auth.ok) return auth.response;

    const cfg = await getActiveTenantSectorConfig();
    const rawInput =
      body.sectors ??
      body.selected_sectors ??
      body.selectedSectors ??
      (body.sector ? [body.sector] : cfg.enabledSectors);

    const parsed = normalizeSelectedSectorsInput(
      Array.isArray(rawInput) ? rawInput : [rawInput]
    );
    if (parsed.invalid.length > 0) {
      return jsonError(
        `قطاعات غير صالحة: ${parsed.invalid.join(", ")} | Invalid sector(s): ${parsed.invalid.join(", ")}`,
        400
      );
    }
    if (parsed.valid.length === 0) {
      return jsonError(
        "يجب تحديد قطاع زراعي صالح واحد على الأقل / At least one valid sector is required",
        400
      );
    }

    const enabledSet = new Set(cfg.enabledSectors);
    const forbidden = parsed.valid.filter((sec) => !enabledSet.has(sec));
    if (forbidden.length > 0) {
      return jsonError(
        `القطاع غير مفعّل لهذه المنشأة: ${forbidden.join(", ")} | Sector(s) not enabled for tenant: ${forbidden.join(", ")}`,
        403
      );
    }

    const summary = await prisma.$transaction(async (tx) => {
      const result = await loadStarterSectorCatalogTx(tx, parsed.valid);
      await appendAuditLogTx(tx, {
        ...auth.actor,
        actionType: "تحميل كتالوج القطاع الجاهز",
        entityReference: `StarterCatalog:${parsed.valid.join(",")}`,
        details: `تم إنشاء ${result.createdCount} صنف وتخطي ${result.skippedCount} صنف موجود مسبقاً`,
      });
      return result;
    });

    return NextResponse.json({
      success: true,
      tenantId: cfg.tenantId,
      ...summary,
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("POST /api/tenant/sectors/starter-catalog error:", err);
    return jsonError(
      "تعذر تحميل كتالوج القطاع الجاهز / Failed to load starter sector catalog",
      500
    );
  }
});
