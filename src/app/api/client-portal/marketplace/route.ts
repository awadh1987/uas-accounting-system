import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { listPublishedClientCatalogBoard } from "@/lib/clientPortal/catalogBoard";
import {
  listRegisteredTenants,
  runWithTenant,
  syncTenantRegistryWithDb,
} from "@/lib/tenant";
import {
  AGRICULTURE_SECTOR_CODES,
  AGRICULTURE_SECTOR_PROFILES,
  isAgricultureSectorCode,
  listClientPortalCatalog,
  normalizeAgricultureSectorCode,
  normalizeParticipantRole,
  type AgricultureSectorCode,
  type ClientPortalOfferItem,
  type MarketplaceParticipantRole,
} from "@/lib/agriculture/agriSectorEngine";
import {
  isSectorItemVisibleForTenantInternalPortal,
  resolveTenantSectorConfigFromRecords,
} from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/client-portal/marketplace
 * Cross-sector buyer discovery across Qat, Vegetables, Fruits, Crops/Grains, Livestock, Dairy,
 * and Herbs/Spices/Inputs. Internal tenant/trader/broker workspaces stay strictly isolated, while
 * `/client/portal` buyers can filter and browse published offers across sectors and sellers.
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const scope = resolveRequestTenantScope(req);
    const url = req.nextUrl;

    const rawSector = (url.searchParams.get("sectorCode") || "").trim().toUpperCase();
    const rawRole = (url.searchParams.get("sellerRole") || "").trim().toUpperCase();
    const onlyPartialSupported = url.searchParams.get("onlyPartial") === "true";
    const crossTenant =
      url.searchParams.get("crossTenant") === "true" || scope.tenantSlug === "default";

    const filterSector: AgricultureSectorCode | null =
      rawSector && isAgricultureSectorCode(rawSector) ? rawSector : null;
    const filterRole: MarketplaceParticipantRole | null =
      rawRole && ["TENANT", "TRADER", "BROKER", "PRODUCER"].includes(rawRole)
        ? (rawRole as MarketplaceParticipantRole)
        : null;

    const allOffers: ClientPortalOfferItem[] = [];

    if (crossTenant) {
      await syncTenantRegistryWithDb().catch(() => {});
      const tenants = listRegisteredTenants().filter((t) => t.status === "ACTIVE");
      for (const meta of tenants) {
        try {
          const tenantOffers = await runWithTenant(meta.tenantId, async () => {
            await ensurePortalSchemaReady(meta.slug);
            const [board, settingsRow] = await Promise.all([
              listPublishedClientCatalogBoard(),
              prisma.systemSettings
                .findUnique({ where: { id: "default" }, select: { tenantAdminConfigJson: true } })
                .catch(() => null),
            ]);
            const secCfg = resolveTenantSectorConfigFromRecords({
              tenantId: meta.tenantId,
              tenantAdminConfigJson: settingsRow?.tenantAdminConfigJson,
              tenantMeta: meta,
            });
            const sellerRole = normalizeParticipantRole(secCfg.participantRole, "TENANT");
            return board.items
              .filter((item) => isSectorItemVisibleForTenantInternalPortal(item.sectorType, secCfg))
              .map(
                (item): ClientPortalOfferItem => ({
                  offerId: item.id,
                  sellerTenantId: meta.tenantId,
                  sellerTenantSlug: meta.slug,
                  sellerDisplayName: meta.nameAr || meta.companyName || meta.slug,
                  sellerRole,
                  sectorCode: isAgricultureSectorCode(item.sectorType)
                    ? item.sectorType
                    : normalizeAgricultureSectorCode(secCfg.primarySector, "QAT"),
                  sku: item.sku ?? null,
                  imageUrl: item.imageUrl ?? null,
                  mediaGallery: item.mediaGallery ?? [],
                  shortVideoUrl: item.shortVideoUrl ?? null,
                  videoPosterUrl: item.videoPosterUrl ?? null,
                  videoDurationSec: item.videoDurationSec ?? null,
                  itemNameAr: item.titleAr,
                  gradeLabel: item.gradeLabel,
                  countryOfOrigin: item.countryOfOrigin ?? null,
                  producerCompany: item.producerCompany ?? null,
                  allowsPartial: String(item.saleMode || "BOTH").toUpperCase() !== "BULK",
                  unitCode: item.unitCode,
                  unitLabelAr: item.displayUnitLabel || item.unitLabel,
                  partialUnitLabel: item.partialUnitLabel ?? null,
                  unitPrice: item.unitPrice,
                  partialUnitPrice: item.partialUnitPrice || item.unitPrice,
                  currency: item.currency || "YER",
                  publishedToPortal: true,
                  availableBulkQty: item.remainingQty ?? item.publishedQty ?? null,
                  availabilityStatus: item.availabilityStatus,
                  pickupLocation: item.pickupLocation,
                  tenantUrl: meta.tenantUrl || null,
                })
              );
          });
          allOffers.push(...tenantOffers);
        } catch {
          // Skip unavailable tenant DBs gracefully without failing marketplace browse
        }
      }
    } else {
      const [board, settingsRow] = await Promise.all([
        listPublishedClientCatalogBoard(),
        prisma.systemSettings
          .findUnique({ where: { id: "default" }, select: { tenantAdminConfigJson: true } })
          .catch(() => null),
      ]);
      const secCfg = resolveTenantSectorConfigFromRecords({
        tenantId: scope.tenantId,
        tenantAdminConfigJson: settingsRow?.tenantAdminConfigJson,
      });
      const sellerRole = normalizeParticipantRole(secCfg.participantRole, "TENANT");
      for (const item of board.items) {
        if (!isSectorItemVisibleForTenantInternalPortal(item.sectorType, secCfg)) continue;
        allOffers.push({
          offerId: item.id,
          sellerTenantId: scope.tenantId,
          sellerTenantSlug: scope.tenantSlug,
          sellerDisplayName: scope.tenantSlug,
          sellerRole,
          sectorCode: isAgricultureSectorCode(item.sectorType)
            ? item.sectorType
            : normalizeAgricultureSectorCode(secCfg.primarySector, "QAT"),
          sku: item.sku ?? null,
          imageUrl: item.imageUrl ?? null,
          mediaGallery: item.mediaGallery ?? [],
          shortVideoUrl: item.shortVideoUrl ?? null,
          videoPosterUrl: item.videoPosterUrl ?? null,
          videoDurationSec: item.videoDurationSec ?? null,
          itemNameAr: item.titleAr,
          gradeLabel: item.gradeLabel,
          countryOfOrigin: item.countryOfOrigin ?? null,
          producerCompany: item.producerCompany ?? null,
          allowsPartial: String(item.saleMode || "BOTH").toUpperCase() !== "BULK",
          unitCode: item.unitCode,
          unitLabelAr: item.displayUnitLabel || item.unitLabel,
          partialUnitLabel: item.partialUnitLabel ?? null,
          unitPrice: item.unitPrice,
          partialUnitPrice: item.partialUnitPrice || item.unitPrice,
          currency: item.currency || "YER",
          publishedToPortal: true,
          availableBulkQty: item.remainingQty ?? item.publishedQty ?? null,
          availabilityStatus: item.availabilityStatus,
          pickupLocation: item.pickupLocation,
        });
      }
    }

    const filteredOffers = listClientPortalCatalog(allOffers, {
      sectorCode: filterSector,
      sellerRole: filterRole,
      onlyPartialSupported,
    });

    return NextResponse.json({
      success: true,
      crossSectorMarketplace: true,
      tenantSlug: scope.tenantSlug,
      sectors: AGRICULTURE_SECTOR_CODES.map((c) => AGRICULTURE_SECTOR_PROFILES[c]),
      offers: filteredOffers,
      totalCount: filteredOffers.length,
    });
  } catch (err) {
    console.error("GET /api/client-portal/marketplace error:", err);
    return jsonError("تعذر تحميل سوق القطاعات الزراعية في بوابة العملاء", 500);
  }
});
