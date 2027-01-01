import { prisma } from "@/lib/prisma";
import {
  buildTenantMarketplaceUrl,
  buildTenantWorkspaceUrl,
  isInfraDnsHostSlug,
  isReservedOrInfraTenantSlug,
  listRegisteredTenants,
  resolveTenantBySlugAsync,
  runWithTenant,
  syncTenantRegistryWithDb,
  type TenantMetadata,
} from "@/lib/tenant";
import { resolveTenantBrand } from "@/lib/tenant/tenantBrandResolver";
import { normalizeCatalogSearchText } from "@/lib/catalog/catalogSearchEngine";

export interface MarketplaceMerchantDto {
  slug: string;
  nameAr: string;
  nameEn: string;
  tenantUrl: string;
  marketplaceUrl: string;
  logoUrl: string | null;
  brandColor: string;
  sector: string;
  taglineAr: string;
  taglineEn: string;
  publishedItemCount: number;
  warehouseCount: number;
  whatsappPhone?: string | null;
}

export interface TenantStorefrontBrandingDto {
  tenantSlug: string;
  tenantId: string;
  nameAr: string;
  nameEn: string;
  legalNameAr: string;
  legalNameEn: string;
  brandShortMark: string;
  logoUrl: string | null;
  effectiveLogoUrl: string;
  faviconUrl: string | null;
  effectiveFaviconUrl: string;
  brandColor: string;
  accentColor: string;
  whiteLabelEnabled: boolean;
  defaultTheme: string;
  defaultLang: "ar" | "en";
  taglineAr: string;
  taglineEn: string;
  descriptionAr: string;
  descriptionEn: string;
  whatsappPhone: string | null;
  contactPhone: string | null;
  contactAddress: string | null;
  supportEmail: string | null;
  tenantUrl: string;
  marketplaceUrl: string;
}

export interface MarketplaceItemUnitDto {
  unitCode: string;
  labelAr: string;
  labelEn: string;
  factorToBase: number;
  wholesalePrice: number;
  retailPrice: number;
}

export interface MarketplaceCatalogItemDto {
  tenantSlug: string;
  tenantNameAr: string;
  tenantNameEn: string;
  tenantLogoUrl: string | null;
  tenantBrandColor: string;
  tenantWhatsAppPhone?: string | null;
  itemId: string;
  boardItemId: string | null;
  sku: string;
  barcode: string | null;
  nameAr: string;
  nameEn: string | null;
  category: string;
  baseUnit: string;
  units: MarketplaceItemUnitDto[];
  inStock: boolean;
  availabilityStatus: "AVAILABLE" | "LIMITED" | "UNAVAILABLE";
  currency: string;
  imageUrl: string | null;
}

export interface MarketplaceCategoryFacetDto {
  name: string;
  count: number;
}

export interface MarketplaceQueryParams {
  rootDomain?: string;
  q?: string | null;
  tenantSlug?: string | null;
  lockedTenantSlug?: string | null;
  category?: string | null;
  page?: number;
  pageSize?: number;
  bypassCache?: boolean;
}

export interface MarketplaceQueryResult {
  merchants: MarketplaceMerchantDto[];
  categories: MarketplaceCategoryFacetDto[];
  items: MarketplaceCatalogItemDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
  generatedAt: string;
}

interface MarketplaceSnapshot {
  merchants: MarketplaceMerchantDto[];
  items: MarketplaceCatalogItemDto[];
  cachedAtMs: number;
  generatedAt: string;
}

const MARKETPLACE_CACHE_TTL_MS = 30_000;
const MARKETPLACE_MAX_CONCURRENCY = 4;
const snapshotCache = new Map<string, MarketplaceSnapshot>();

export function invalidateMarketplaceCache(): void {
  snapshotCache.clear();
}

function isSyntheticTestSlug(slug: string): boolean {
  return /^(?:test|tmp|smoke|qa|e2e|demo-tmp)[-_]/i.test(slug);
}

function toSafePublicLogoUrl(raw: string | null | undefined, slug: string): string | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("data:")) {
    return `/api/public/tenant/logo?slug=${encodeURIComponent(slug)}`;
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return trimmed;
  }
  return null;
}

function toSafePublicImageUrl(raw: string | null | undefined): string | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/api/public/") || trimmed.startsWith("/uploads/") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  return null;
}

function toNum(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function normalizeAvailability(
  raw: string | null | undefined,
  inStock: boolean
): "AVAILABLE" | "LIMITED" | "UNAVAILABLE" {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "UNAVAILABLE" || s === "OUT_OF_STOCK") return "UNAVAILABLE";
  if (s === "LIMITED") return "LIMITED";
  return inStock ? "AVAILABLE" : "UNAVAILABLE";
}

async function runWithConcurrency<T, R>(
  list: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(list.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (cursor < list.length) {
      const idx = cursor++;
      results[idx] = await worker(list[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function collectTenantMarketplaceData(
  meta: TenantMetadata,
  rootDomain: string
): Promise<{ merchant: MarketplaceMerchantDto; items: MarketplaceCatalogItemDto[] } | null> {
  const slug = String(meta.slug || meta.tenantId || "").trim().toLowerCase();
  if (!slug || slug === "default") return null;

  try {
    return await runWithTenant(slug, async () => {
      const [profile, warehouseCount, boardRows, activeItems] = await Promise.all([
        prisma.enterpriseProfile
          .findUnique({
            where: { id: "default" },
            select: {
              legalNameAr: true,
              legalNameEn: true,
              brandDisplayNameAr: true,
              brandDisplayNameEn: true,
              whiteLabelEnabled: true,
              logoUrl: true,
              logoLightUrl: true,
              enterpriseLogoCustomUrl: true,
              faviconUrl: true,
              primaryColor: true,
              brandColor: true,
              accentColor: true,
              taglineAr: true,
              taglineEn: true,
              contactWhatsApp: true,
              contactPhone: true,
              phone: true,
            },
          })
          .catch(() => null),
        prisma.warehouse.count({ where: { isActive: true } }).catch(() => 0),
        // Agricultural-first: include ALL published HARVEST & agricultural catalog board items
        prisma.portalCatalogBoardItem
          .findMany({
            where: {
              isPublished: true,
            },
            orderBy: [{ displayOrder: "asc" }, { createdAt: "desc" }],
            select: {
              id: true,
              inventoryItemId: true,
              sku: true,
              titleAr: true,
              titleEn: true,
              gradeLabel: true,
              categoryLabel: true,
              sectorType: true,
              unitCode: true,
              unitLabel: true,
              unitPrice: true,
              bulkUnitLabel: true,
              partialUnitLabel: true,
              partialUnitPrice: true,
              multiplierToBase: true,
              remainingQty: true,
              currency: true,
              availabilityStatus: true,
              imageUrl: true,
            },
          })
          .catch(() => []),
        // Strictly public fields ONLY — never select purchasePrice, dispatchCost, minSellPrice, or avgUnitCostBase
        prisma.inventoryItem
          .findMany({
            where: {
              isActive: true,
              archivedAt: null,
            },
            orderBy: [{ updatedAt: "desc" }],
            select: {
              id: true,
              sku: true,
              barcode: true,
              nameAr: true,
              nameEn: true,
              grade: true,
              sectorType: true,
              wholesalePrice: true,
              retailPrice: true,
              imageUrl: true,
              category: {
                select: {
                  nameAr: true,
                  nameEn: true,
                },
              },
              baseUnit: {
                select: {
                  code: true,
                  nameAr: true,
                  nameEn: true,
                },
              },
              conversions: {
                select: {
                  factorToBase: true,
                  customUnitLabel: true,
                  sellPrice: true,
                  unit: {
                    select: {
                      code: true,
                      nameAr: true,
                      nameEn: true,
                    },
                  },
                },
              },
              balances: {
                select: {
                  qtyOnHandBase: true,
                },
              },
            },
          })
          .catch(() => []),
      ]);

      const resolvedBrand = resolveTenantBrand(profile, slug, meta);
      const nameAr = resolvedBrand.nameAr;
      const nameEn = resolvedBrand.nameEn;
      const logoUrl =
        toSafePublicLogoUrl(resolvedBrand.uploadedLogoUrl || resolvedBrand.logoUrl, slug) ||
        resolvedBrand.logoUrl;
      const brandColor = resolvedBrand.primaryColor;
      const sector = meta.sector || meta.primarySector || "HARVEST";
      const taglineAr = resolvedBrand.taglineAr;
      const taglineEn = resolvedBrand.taglineEn;
      const rawWa = String(
        profile?.contactWhatsApp || profile?.contactPhone || profile?.phone || ""
      ).replace(/[^\d+]/g, "");
      const whatsappPhone = rawWa.replace(/^\+/, "").length >= 7 ? rawWa.replace(/^\+/, "") : null;

      const itemById = new Map(activeItems.map((it) => [it.id, it]));
      const itemBySku = new Map(activeItems.map((it) => [it.sku.trim().toLowerCase(), it]));
      const catalogItems: MarketplaceCatalogItemDto[] = [];
      const seenInventoryIds = new Set<string>();

      // Prioritize HARVEST board items first
      const sortedBoard = [...boardRows].sort((a, b) => {
        const ah = String(a.sectorType || "HARVEST").toUpperCase() === "HARVEST" ? 0 : 1;
        const bh = String(b.sectorType || "HARVEST").toUpperCase() === "HARVEST" ? 0 : 1;
        return ah - bh;
      });

      for (const b of sortedBoard) {
        const inv =
          (b.inventoryItemId ? itemById.get(b.inventoryItemId) : undefined) ||
          (b.sku ? itemBySku.get(b.sku.trim().toLowerCase()) : undefined) ||
          null;
        if (inv) seenInventoryIds.add(inv.id);

        const units: MarketplaceItemUnitDto[] = [];
        const baseUnitCode = inv?.baseUnit?.code || b.unitCode || "QAT_BUNCH";
        const mult = Math.max(1, toNum(b.multiplierToBase) || 1);
        const boardWholesale = toNum(b.unitPrice);
        const boardRetail =
          toNum(b.partialUnitPrice) || (mult > 0 ? toNum(boardWholesale / mult) : boardWholesale);

        if (inv && inv.conversions.length > 0) {
          for (const uc of inv.conversions) {
            const f = Math.max(0.0001, toNum(uc.factorToBase) || 1);
            const uCode = uc.unit?.code || baseUnitCode;
            const uLabelAr = uc.customUnitLabel || uc.unit?.nameAr || uCode;
            const uLabelEn = uc.unit?.nameEn || uLabelAr;
            const wPrice = toNum(uc.sellPrice) || toNum(toNum(inv.wholesalePrice) * f) || boardWholesale;
            const rPrice = toNum(uc.sellPrice) || toNum(toNum(inv.retailPrice) * f) || boardRetail;
            units.push({
              unitCode: uCode,
              labelAr: uLabelAr,
              labelEn: uLabelEn,
              factorToBase: f,
              wholesalePrice: wPrice,
              retailPrice: rPrice,
            });
          }
        } else {
          units.push({
            unitCode: b.unitCode || baseUnitCode,
            labelAr: b.bulkUnitLabel || b.unitLabel || "علاقية قات",
            labelEn: b.unitCode || baseUnitCode,
            factorToBase: mult,
            wholesalePrice: boardWholesale,
            retailPrice: boardRetail,
          });
          if (mult > 1 && b.partialUnitLabel) {
            units.push({
              unitCode: baseUnitCode,
              labelAr: b.partialUnitLabel,
              labelEn: inv?.baseUnit?.nameEn || baseUnitCode,
              factorToBase: 1,
              wholesalePrice: boardRetail,
              retailPrice: boardRetail,
            });
          }
        }

        const stockAvailFromBalances = inv
          ? inv.balances.reduce((sum, sb) => sum + Math.max(0, toNum(sb.qtyOnHandBase)), 0)
          : null;
        const boardRemaining =
          b.remainingQty !== null && b.remainingQty !== undefined ? toNum(b.remainingQty) : null;
        const rawAvail = String(b.availabilityStatus || "AVAILABLE").toUpperCase();
        const inStock =
          rawAvail !== "UNAVAILABLE" &&
          rawAvail !== "OUT_OF_STOCK" &&
          (boardRemaining !== null
            ? boardRemaining > 0
            : stockAvailFromBalances !== null
              ? stockAvailFromBalances > 0
              : true);

        catalogItems.push({
          tenantSlug: slug,
          tenantNameAr: nameAr,
          tenantNameEn: nameEn,
          tenantLogoUrl: logoUrl,
          tenantBrandColor: brandColor,
          tenantWhatsAppPhone: whatsappPhone,
          itemId: inv?.id || b.id,
          boardItemId: b.id,
          sku: b.sku || inv?.sku || b.id.slice(0, 8).toUpperCase(),
          barcode: inv?.barcode || null,
          nameAr: b.titleAr || inv?.nameAr || "صنف زراعي",
          nameEn: b.titleEn || inv?.nameEn || null,
          category:
            b.categoryLabel ||
            inv?.category?.nameAr ||
            b.gradeLabel ||
            "قطفات ومنتجات زراعية",
          baseUnit: inv?.baseUnit?.nameAr || b.unitLabel || "علاقية قات",
          units,
          inStock,
          availabilityStatus: normalizeAvailability(b.availabilityStatus, inStock),
          currency: b.currency || "YER",
          imageUrl: toSafePublicImageUrl(b.imageUrl || inv?.imageUrl),
        });
      }

      // Include active agricultural inventory items not yet pinned to the portal board
      const sortedActive = [...activeItems].sort((a, b) => {
        const ah = String(a.sectorType || "HARVEST").toUpperCase() === "HARVEST" ? 0 : 1;
        const bh = String(b.sectorType || "HARVEST").toUpperCase() === "HARVEST" ? 0 : 1;
        return ah - bh;
      });

      for (const inv of sortedActive) {
        if (seenInventoryIds.has(inv.id)) continue;
        const baseUnitCode = inv.baseUnit?.code || "QAT_BUNCH";
        const baseUnitLabelAr = inv.baseUnit?.nameAr || "علاقية قات";
        const baseUnitLabelEn = inv.baseUnit?.nameEn || baseUnitCode;
        const baseWholesale = toNum(inv.wholesalePrice);
        const baseRetail = toNum(inv.retailPrice) || baseWholesale;

        const units: MarketplaceItemUnitDto[] = [];
        if (inv.conversions.length > 0) {
          for (const uc of inv.conversions) {
            const f = Math.max(0.0001, toNum(uc.factorToBase) || 1);
            const uCode = uc.unit?.code || baseUnitCode;
            units.push({
              unitCode: uCode,
              labelAr: uc.customUnitLabel || uc.unit?.nameAr || uCode,
              labelEn: uc.unit?.nameEn || uCode,
              factorToBase: f,
              wholesalePrice: toNum(uc.sellPrice) || toNum(baseWholesale * f),
              retailPrice: toNum(uc.sellPrice) || toNum(baseRetail * f),
            });
          }
        }
        if (!units.some((u) => u.unitCode === baseUnitCode)) {
          units.push({
            unitCode: baseUnitCode,
            labelAr: baseUnitLabelAr,
            labelEn: baseUnitLabelEn,
            factorToBase: 1,
            wholesalePrice: baseWholesale,
            retailPrice: baseRetail,
          });
        }

        const totalAvail = inv.balances.reduce((sum, sb) => sum + Math.max(0, toNum(sb.qtyOnHandBase)), 0);
        const inStock = totalAvail > 0;

        catalogItems.push({
          tenantSlug: slug,
          tenantNameAr: nameAr,
          tenantNameEn: nameEn,
          tenantLogoUrl: logoUrl,
          tenantBrandColor: brandColor,
          tenantWhatsAppPhone: whatsappPhone,
          itemId: inv.id,
          boardItemId: null,
          sku: inv.sku,
          barcode: inv.barcode || null,
          nameAr: inv.nameAr,
          nameEn: inv.nameEn || null,
          category: inv.category?.nameAr || inv.grade || "قطفات ومنتجات زراعية",
          baseUnit: baseUnitLabelAr,
          units,
          inStock,
          availabilityStatus: inStock ? "AVAILABLE" : "UNAVAILABLE",
          currency: "YER",
          imageUrl: toSafePublicImageUrl(inv.imageUrl),
        });
      }

      const merchant: MarketplaceMerchantDto = {
        slug,
        nameAr,
        nameEn,
        tenantUrl: buildTenantWorkspaceUrl(slug, rootDomain),
        marketplaceUrl: buildTenantMarketplaceUrl(slug, rootDomain),
        logoUrl,
        brandColor,
        sector,
        taglineAr,
        taglineEn,
        publishedItemCount: catalogItems.length,
        warehouseCount,
        whatsappPhone,
      };

      return { merchant, items: catalogItems };
    });
  } catch (err) {
    console.warn(`[marketplace] skipping tenant "${slug}":`, err instanceof Error ? err.message : err);
    return null;
  }
}

async function getOrBuildSnapshot(rootDomain: string, bypassCache = false): Promise<MarketplaceSnapshot> {
  const cleanRoot = rootDomain.trim().toLowerCase() || "qat.world";
  const cached = snapshotCache.get(cleanRoot);
  if (!bypassCache && cached && Date.now() - cached.cachedAtMs < MARKETPLACE_CACHE_TTL_MS) {
    return cached;
  }

  await syncTenantRegistryWithDb().catch(() => undefined);
  const all = listRegisteredTenants().filter((t) => {
    const slug = String(t.slug || "").trim().toLowerCase();
    return (
      slug &&
      slug !== "default" &&
      t.status === "ACTIVE" &&
      t.showOnHomepage !== false &&
      !isInfraDnsHostSlug(slug) &&
      !isReservedOrInfraTenantSlug(slug) &&
      !isSyntheticTestSlug(slug)
    );
  });

  const collected = await runWithConcurrency(all, MARKETPLACE_MAX_CONCURRENCY, (meta) =>
    collectTenantMarketplaceData(meta, cleanRoot)
  );

  const merchants: MarketplaceMerchantDto[] = [];
  const items: MarketplaceCatalogItemDto[] = [];
  for (const row of collected) {
    if (!row) continue;
    merchants.push(row.merchant);
    items.push(...row.items);
  }

  merchants.sort((a, b) => b.publishedItemCount - a.publishedItemCount || a.nameAr.localeCompare(b.nameAr, "ar"));

  const snap: MarketplaceSnapshot = {
    merchants,
    items,
    cachedAtMs: Date.now(),
    generatedAt: new Date().toISOString(),
  };
  snapshotCache.set(cleanRoot, snap);
  return snap;
}

export async function queryPublicMarketplace(
  params: MarketplaceQueryParams
): Promise<MarketplaceQueryResult> {
  const rootDomain = (params.rootDomain || "qat.world").trim().toLowerCase();
  const page = Math.max(1, Math.floor(Number(params.page) || 1));
  const pageSize = Math.min(100, Math.max(1, Math.floor(Number(params.pageSize) || 24)));
  const lockedSlug = params.lockedTenantSlug ? params.lockedTenantSlug.trim().toLowerCase() : null;
  const filterSlug = lockedSlug || (params.tenantSlug ? params.tenantSlug.trim().toLowerCase() : null);
  const filterCategory = params.category ? params.category.trim().toLowerCase() : null;
  const normQ = normalizeCatalogSearchText(params.q || "");
  const tokens = normQ ? normQ.split(" ").filter(Boolean) : [];

  const snapshot = await getOrBuildSnapshot(rootDomain, Boolean(params.bypassCache));
  const scopedMerchants = lockedSlug
    ? snapshot.merchants.filter((m) => m.slug === lockedSlug)
    : snapshot.merchants;

  let filtered = snapshot.items;
  if (filterSlug) {
    filtered = filtered.filter((it) => it.tenantSlug === filterSlug);
  }

  const categoryCounts = new Map<string, number>();
  for (const it of filtered) {
    const key = it.category || "قطفات ومنتجات زراعية";
    categoryCounts.set(key, (categoryCounts.get(key) || 0) + 1);
  }
  const categories: MarketplaceCategoryFacetDto[] = Array.from(categoryCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ar"));

  if (filterCategory) {
    filtered = filtered.filter((it) => it.category.trim().toLowerCase() === filterCategory);
  }

  if (tokens.length > 0) {
    filtered = filtered.filter((it) => {
      const hay = normalizeCatalogSearchText(
        [
          it.nameAr,
          it.nameEn,
          it.sku,
          it.barcode,
          it.category,
          it.tenantNameAr,
          it.tenantNameEn,
          it.baseUnit,
        ]
          .filter(Boolean)
          .join(" ")
      );
      return tokens.every((tok) => hay.includes(tok));
    });
  }

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * pageSize;
  const items = filtered.slice(start, start + pageSize);

  return {
    merchants: scopedMerchants,
    categories,
    items,
    pagination: {
      page: safePage,
      pageSize,
      total,
      totalPages,
      hasMore: safePage < totalPages,
    },
    generatedAt: snapshot.generatedAt,
  };
}

export async function getPublicMarketplaceItemByKey(params: {
  rootDomain?: string;
  itemKey: string;
  tenantSlug?: string | null;
}): Promise<MarketplaceCatalogItemDto | null> {
  const rootDomain = (params.rootDomain || "qat.world").trim().toLowerCase();
  const key = params.itemKey.trim().toLowerCase();
  if (!key) return null;
  const snapshot = await getOrBuildSnapshot(rootDomain);
  const slugFilter = params.tenantSlug ? params.tenantSlug.trim().toLowerCase() : null;
  return (
    snapshot.items.find((it) => {
      if (slugFilter && it.tenantSlug !== slugFilter) return false;
      return (
        it.itemId.toLowerCase() === key ||
        (it.boardItemId && it.boardItemId.toLowerCase() === key) ||
        it.sku.toLowerCase() === key ||
        `${it.tenantSlug}:${it.itemId}`.toLowerCase() === key ||
        `${it.tenantSlug}:${it.sku}`.toLowerCase() === key
      );
    }) || null
  );
}

export async function resolveTenantStorefrontBranding(
  rawSlug: string,
  rootDomain = "qat.world"
): Promise<TenantStorefrontBrandingDto | null> {
  const slug = String(rawSlug || "").trim().toLowerCase();
  if (!slug || slug === "default" || isReservedOrInfraTenantSlug(slug)) return null;
  const effectiveRoot = String(rootDomain || "qat.world").trim().toLowerCase();

  await syncTenantRegistryWithDb().catch(() => undefined);
  const meta = await resolveTenantBySlugAsync(slug).catch(() => null);
  if (!meta || meta.status !== "ACTIVE") return null;

  return runWithTenant(slug, async () => {
    const profile = await prisma.enterpriseProfile
      .findUnique({
        where: { id: "default" },
        select: {
          legalNameAr: true,
          legalNameEn: true,
          brandDisplayNameAr: true,
          brandDisplayNameEn: true,
          whiteLabelEnabled: true,
          logoUrl: true,
          logoLightUrl: true,
          enterpriseLogoCustomUrl: true,
          faviconUrl: true,
          primaryColor: true,
          brandColor: true,
          accentColor: true,
          taglineAr: true,
          taglineEn: true,
          aboutMissionAr: true,
          aboutMissionEn: true,
          contactWhatsApp: true,
          contactPhone: true,
          phone: true,
          contactAddress: true,
          supportEmail: true,
          email: true,
        },
      })
      .catch(() => null);

    const resolved = resolveTenantBrand(profile, slug, meta);
    const rawWa = String(
      profile?.contactWhatsApp || profile?.contactPhone || profile?.phone || ""
    ).replace(/[^\d+]/g, "");
    const whatsappPhone = rawWa.replace(/^\+/, "").length >= 7 ? rawWa.replace(/^\+/, "") : null;

    return {
      tenantSlug: slug,
      tenantId: meta.tenantId || slug,
      nameAr: resolved.nameAr,
      nameEn: resolved.nameEn,
      legalNameAr: resolved.legalNameAr,
      legalNameEn: resolved.legalNameEn,
      brandShortMark: resolved.brandShortMark,
      logoUrl: resolved.uploadedLogoUrl,
      effectiveLogoUrl: resolved.logoUrl,
      faviconUrl: resolved.uploadedFaviconUrl,
      effectiveFaviconUrl: resolved.faviconUrl,
      brandColor: resolved.primaryColor,
      accentColor: resolved.accentColor,
      whiteLabelEnabled: resolved.whiteLabelEnabled,
      defaultTheme: "emerald",
      defaultLang: "ar",
      taglineAr: resolved.taglineAr,
      taglineEn: resolved.taglineEn,
      descriptionAr: profile?.aboutMissionAr || resolved.taglineAr,
      descriptionEn: profile?.aboutMissionEn || resolved.taglineEn,
      whatsappPhone,
      contactPhone: profile?.contactPhone || profile?.phone || null,
      contactAddress: profile?.contactAddress || null,
      supportEmail: profile?.supportEmail || profile?.email || null,
      tenantUrl: buildTenantWorkspaceUrl(slug, effectiveRoot),
      marketplaceUrl: buildTenantMarketplaceUrl(slug, effectiveRoot),
    };
  });
}

export async function listMarketplaceMerchantsSummary(
  rootDomain = "qat.world",
  bypassCache = false
): Promise<MarketplaceMerchantDto[]> {
  const result = await queryPublicMarketplace({
    rootDomain,
    page: 1,
    pageSize: 1,
    ...(bypassCache ? { refresh: true } : {}),
  } as Parameters<typeof queryPublicMarketplace>[0]);
  return result.merchants;
}
