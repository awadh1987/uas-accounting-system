import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveAuthenticatedClient, resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { computeClientCatalogBoardStats, listPublishedClientCatalogBoard } from "@/lib/clientPortal/catalogBoard";
import { isSectorAllowed } from "@/lib/clientPortal/portalPolicy";
import { resolveClientSectorAccess } from "@/lib/clientPortal/portalService";
import { isAgricultureSectorCode } from "@/lib/agriculture/agriSectorEngine";
import {
  getActiveTenantSectorConfig,
  isSectorItemVisibleForTenantInternalPortal,
} from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/client-portal/catalog
 * Public / client-facing tenant-scoped pricing, grading & availability board.
 * Returns strictly published items (isPublished = true) with zero purchasePrice,
 * internal cost, profit margin, or cross-tenant data.
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const scope = resolveRequestTenantScope(req);
    const [{ items: allItems }, sectorCfg] = await Promise.all([
      listPublishedClientCatalogBoard(),
      getActiveTenantSectorConfig(),
    ]);
    let items = allItems.filter((it) =>
      isSectorItemVisibleForTenantInternalPortal(it.sectorType, sectorCfg)
    );
    const url = new URL(req.url);
    const agriSector = (url.searchParams.get("agricultureSector") || "").trim().toUpperCase();
    const onlyPartial = url.searchParams.get("onlyPartial") === "true";

    // Authenticated clients only receive catalog items of sectors enabled for their account (403 on explicit forbidden sector).
    const auth = await resolveAuthenticatedClient(req);
    if (auth.ok) {
      const access = await resolveClientSectorAccess(auth.account);
      const wanted = (url.searchParams.get("sectorType") || "").trim().toUpperCase();
      if (wanted && !isSectorAllowed(access.sectorMode, wanted)) {
        return jsonError("⛔ هذا القطاع غير متاح لحسابك", 403);
      }
      items = items.filter((it) => isSectorAllowed(access.sectorMode, it.sectorType || "HARVEST"));
    }

    if (agriSector && isAgricultureSectorCode(agriSector)) {
      items = items.filter((it) => String(it.sectorType || "").toUpperCase() === agriSector);
    }
    if (onlyPartial) {
      items = items.filter((it) => String(it.saleMode || "BOTH").toUpperCase() !== "BULK");
    }

    return NextResponse.json({
      success: true,
      tenantSlug: scope.tenantSlug,
      enabledSectors: sectorCfg.enabledSectors,
      primarySector: sectorCfg.primarySector,
      isSpecializedSingleSector: sectorCfg.scope.isSpecializedSingleSector,
      items,
      stats: computeClientCatalogBoardStats(items),
    });
  } catch (err) {
    console.error("GET /api/client-portal/catalog error:", err);
    return jsonError("تعذر تحميل قائمة الأصناف والأسعار المنشورة", 500);
  }
});
