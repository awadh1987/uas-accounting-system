import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError, lockedError } from "@/lib/apiHelpers";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { withIdempotency } from "@/lib/idempotencyGuard";
import {
  AGRICULTURE_SECTOR_PROFILES,
  assertInternalSectorAccess,
  assertSameSectorIsolation,
  isAgricultureSectorCode,
  parseLotGradeMeta,
  resolveSectorCostCenterCode,
  resolveSectorWarehouseCode,
  SectorIsolationError,
  YEMENI_AGRI_UNITS,
  type AgricultureSectorCode,
} from "@/lib/agriculture/agriSectorEngine";
import { HarvestCycleLockedError } from "@/lib/agriculture/agriPhase2Engine";
import {
  DEFAULT_SECTOR_PRICING_TIERS,
  evaluateLotFreshnessAndClearance,
  evaluateTieredLotPrice,
  formatCatalogOfferValidityNote,
  type PricingTierRule,
  type SpecialOfferKind,
} from "@/lib/agriculture/agriPhase3Engine";
import {
  assertCycleUnlockedTx,
  ensureSectorInfrastructureProvisionedTx,
  getActiveTenantSectorConfig,
  isHarvestLockedErrorLike,
} from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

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

function resolveRequiredSector(raw: unknown): AgricultureSectorCode {
  const s = String(raw || "").trim().toUpperCase();
  if (!isAgricultureSectorCode(s)) {
    throw new SectorIsolationError(`رمز القطاع الزراعي غير صالح: ${s || "EMPTY"}`, 400);
  }
  return s;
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

async function writeSectorPricingOfferStoreTx(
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

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory" });
    if (!auth.ok) return auth.response;

    const sectorCfg = await getActiveTenantSectorConfig();
    const sectorCode = resolveRequiredSector(
      req.nextUrl.searchParams.get("sector") || sectorCfg.primarySector
    );
    assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_pricing_offers:GET");

    const [store, items, rawLots] = await Promise.all([
      readSectorPricingOfferStore(prisma, sectorCode),
      prisma.inventoryItem.findMany({
        where: { sectorType: sectorCode, isActive: true },
        select: { id: true, sku: true, nameAr: true, wholesalePrice: true, retailPrice: true },
        orderBy: { createdAt: "desc" },
      }),
      prisma.inventoryLot.findMany({
        where: { currentQuantity: { gt: 0 } },
        orderBy: [{ receivedDate: "asc" }],
        take: 150,
      }),
    ]);

    const itemIdSet = new Set(items.map((i) => i.id));
    const lotFreshnessEvaluations = rawLots
      .map((l) => {
        const parsed = parseLotGradeMeta(l.grade);
        const lotSec = parsed.meta.sectorCode || (l.itemId && itemIdSet.has(l.itemId) ? sectorCode : null);
        if (lotSec !== sectorCode) return null;
        const evalRes = evaluateLotFreshnessAndClearance({
          sectorCode,
          receivedAt: l.receivedDate,
          expiresAt: parsed.meta.expiresAt || null,
          chillerTempC: parsed.meta.chillerTempC ?? null,
        });
        return {
          lotId: l.id,
          lotNumber: l.lotNumber,
          itemId: l.itemId,
          currentQuantity: Number(l.currentQuantity),
          unitCost: Number(l.unitCost),
          ...evalRes,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    return NextResponse.json({
      success: true,
      sectorCode,
      profile: AGRICULTURE_SECTOR_PROFILES[sectorCode],
      ledgerCostCenterCode: resolveSectorCostCenterCode(sectorCode),
      tiers: store.tiers,
      specialOffers: store.specialOffers.slice().reverse(),
      lotFreshnessEvaluations,
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("GET /api/agriculture/pricing-offers error:", err);
    return jsonError("تعذر تحميل شرائح الأسعار وعروض التصفية", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      await ensureSqliteDatabaseReady();
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, r, {
        moduleId: "inventory",
        action: "create",
      });
      if (!auth.ok) return auth.response;

      const sectorCfg = await getActiveTenantSectorConfig();
      const sectorCode = resolveRequiredSector(body.sectorCode ?? sectorCfg.primarySector);
      assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_pricing_offers:POST");

      const action = String(body.action || "").trim().toUpperCase();
      if (!action) return jsonError("يرجى تحديد العملية المطلوبة (action)", 400);

      const res = await prisma.$transaction(async (tx) => {
        await ensureSectorInfrastructureProvisionedTx(tx, [sectorCode]);
        const profile = AGRICULTURE_SECTOR_PROFILES[sectorCode];
        const store = await readSectorPricingOfferStore(tx, sectorCode);

        // ------------------------------------------------------------------
        // 1. SAVE_PRICING_TIERS (Configure Bulk vs Partial Tiers for Sector)
        // ------------------------------------------------------------------
        if (action === "SAVE_PRICING_TIERS") {
          const incomingTiers = Array.isArray(body.tiers) ? (body.tiers as PricingTierRule[]) : null;
          if (!incomingTiers || incomingTiers.length === 0) {
            return { error: "يرجى إرسال مصفوفة شرائح التسعير (tiers)", status: 400 as const };
          }
          store.tiers = incomingTiers.map((t) => ({
            tierCode: t.tierCode || "STANDARD_WHOLESALE",
            labelAr: String(t.labelAr || t.tierCode),
            labelEn: String(t.labelEn || t.tierCode),
            saleMode: t.saleMode === "PARTIAL" || t.saleMode === "BULK" ? t.saleMode : "ANY",
            minBaseQty: Math.max(0, Number(t.minBaseQty || 0)),
            maxBaseQty: t.maxBaseQty !== undefined && t.maxBaseQty !== null ? Number(t.maxBaseQty) : null,
            adjustmentPct: Number(t.adjustmentPct || 0),
            fixedPricePerBase:
              t.fixedPricePerBase !== undefined && t.fixedPricePerBase !== null
                ? Math.max(0, Number(t.fixedPricePerBase))
                : null,
          }));
          await writeSectorPricingOfferStoreTx(tx, sectorCode, store);

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `تحديث شرائح الأسعار (${sectorCode})`,
            entityReference: `TIERS:${sectorCode}`,
            details: `${store.tiers.length} شريحة (جملة وتجزئة)`,
          });
          return { tiers: store.tiers };
        }

        // ------------------------------------------------------------------
        // 2. QUOTE_TIERED_PRICE (Calculate Bulk vs Partial Tiered Price)
        // ------------------------------------------------------------------
        if (action === "QUOTE_TIERED_PRICE") {
          const saleMode =
            String(body.saleMode || "BULK").trim().toUpperCase() === "PARTIAL" ? "PARTIAL" : "BULK";
          const quantity = Number(body.quantity || 0);
          const unitCode = String(body.unitCode || profile.defaultUnits[0] || "KG").trim().toUpperCase();
          let basePricePerBase = Math.max(0, Number(body.baseUnitPricePerBase || 0));
          let clearancePct = Math.max(0, Number(body.clearanceDiscountPct || 0));

          const itemId = body.itemId ? String(body.itemId).trim() : null;
          const lotId = body.lotId ? String(body.lotId).trim() : null;
          if (itemId) {
            const it = await tx.inventoryItem.findUnique({ where: { id: itemId } });
            if (!it) return { error: "الصنف غير موجود", status: 404 as const };
            if (isAgricultureSectorCode(it.sectorType)) {
              assertSameSectorIsolation(it.sectorType, sectorCode, `quote_item:${it.sku}`);
            }
            if (basePricePerBase <= 0) {
              basePricePerBase = Number(it.wholesalePrice || it.retailPrice || 0);
            }
          }
          if (lotId) {
            const lot = await tx.inventoryLot.findUnique({ where: { id: lotId } });
            if (!lot) return { error: "الدفعة غير موجودة", status: 404 as const };
            const lMeta = parseLotGradeMeta(lot.grade).meta;
            if (lMeta.sectorCode) {
              assertSameSectorIsolation(lMeta.sectorCode, sectorCode, `quote_lot:${lot.lotNumber}`);
            }
            if (basePricePerBase <= 0) basePricePerBase = Number(lot.unitCost || 0);
            const activeOffer = store.specialOffers.find((o) => o.isActive && o.lotId === lot.id);
            if (activeOffer && clearancePct === 0) clearancePct = activeOffer.discountPct;
          }

          const quote = evaluateTieredLotPrice({
            sectorCode,
            saleMode,
            requestedQty: quantity,
            unitCode,
            baseUnitPricePerBase: basePricePerBase,
            tiers: store.tiers,
            clearanceDiscountPct: clearancePct,
          });
          return { quote };
        }

        // ------------------------------------------------------------------
        // 3. CREATE_SPECIAL_OFFER (Freshness / Clearance Offer + Portal Board Sync)
        // ------------------------------------------------------------------
        if (action === "CREATE_SPECIAL_OFFER") {
          const lotId = body.lotId ? String(body.lotId).trim() : null;
          let itemId = body.itemId ? String(body.itemId).trim() : null;

          if (body.harvestCycleId) {
            await assertCycleUnlockedTx(tx, { harvestCycleId: String(body.harvestCycleId) }, "special_offer");
          }

          let lotRecord = null;
          if (lotId) {
            lotRecord = await tx.inventoryLot.findUnique({ where: { id: lotId } });
            if (!lotRecord) return { error: "الدفعة المحددة غير موجودة", status: 404 as const };
            if (lotRecord.harvestCycleId) {
              await assertCycleUnlockedTx(
                tx,
                { harvestCycleId: lotRecord.harvestCycleId },
                `special_offer:${lotRecord.lotNumber}`
              );
            }
            const lMeta = parseLotGradeMeta(lotRecord.grade).meta;
            if (lMeta.sectorCode) {
              assertSameSectorIsolation(lMeta.sectorCode, sectorCode, `offer_lot:${lotRecord.lotNumber}`);
            }
            if (!itemId && lotRecord.itemId) itemId = lotRecord.itemId;
          }

          let itemRecord = null;
          if (itemId) {
            itemRecord = await tx.inventoryItem.findUnique({ where: { id: itemId } });
            if (!itemRecord) return { error: "الصنف المحدد غير موجود", status: 404 as const };
            if (isAgricultureSectorCode(itemRecord.sectorType)) {
              assertSameSectorIsolation(itemRecord.sectorType, sectorCode, `offer_item:${itemRecord.sku}`);
            }
          }

          const unitCode = String(
            body.unitCode ||
              (lotRecord ? parseLotGradeMeta(lotRecord.grade).meta.unitCode : null) ||
              profile.defaultUnits[0] ||
              "KG"
          )
            .trim()
            .toUpperCase();
          const unitSpec = YEMENI_AGRI_UNITS[unitCode] || YEMENI_AGRI_UNITS.KG;

          const lotParsed = lotRecord ? parseLotGradeMeta(lotRecord.grade) : null;
          const freshEval = lotRecord
            ? evaluateLotFreshnessAndClearance({
                sectorCode,
                receivedAt: lotRecord.receivedDate,
                expiresAt: lotParsed?.meta.expiresAt || null,
                chillerTempC: lotParsed?.meta.chillerTempC ?? null,
                manualDiscountPct:
                  body.discountPct !== undefined ? Number(body.discountPct) : undefined,
              })
            : null;

          if (freshEval && !freshEval.isSalable) {
            return { error: "لا يمكن نشر عرض على دفعة منتهية الصلاحية", status: 400 as const };
          }

          const discountPct = Math.max(
            0,
            Math.min(
              85,
              Number(
                body.discountPct !== undefined
                  ? body.discountPct
                  : freshEval?.recommendedDiscountPct || 15
              )
            )
          );
          const originalUnitPrice = Math.max(
            1,
            Number(
              body.originalUnitPrice ||
                itemRecord?.wholesalePrice ||
                (lotRecord ? Number(lotRecord.unitCost) * Number(unitSpec.defaultFactorToKg) : 0) ||
                1000
            )
          );
          const offerUnitPrice =
            body.offerUnitPrice !== undefined && Number(body.offerUnitPrice) > 0
              ? Number(body.offerUnitPrice)
              : Math.round(originalUnitPrice * (1 - discountPct / 100) * 100) / 100;
          const partialUnitPrice =
            body.partialUnitPrice !== undefined && Number(body.partialUnitPrice) > 0
              ? Number(body.partialUnitPrice)
              : Math.round(offerUnitPrice * 1.08 * 100) / 100;
          const bulkMinQty = Math.max(2, Number(body.bulkMinQty || 25));
          const bulkTierPrice =
            body.bulkTierPrice !== undefined && Number(body.bulkTierPrice) > 0
              ? Number(body.bulkTierPrice)
              : Math.round(offerUnitPrice * 0.92 * 100) / 100;

          const offerKindRaw = String(body.offerKind || "SAME_DAY_QAT_CLEARANCE").trim().toUpperCase();
          const offerKind: SpecialOfferKind = (
            ["FRESH_HARVEST_PROMO", "SAME_DAY_QAT_CLEARANCE", "NEAR_EXPIRY_MARKDOWN", "BULK_VOLUME_DEAL"].includes(
              offerKindRaw
            )
              ? offerKindRaw
              : "FRESH_HARVEST_PROMO"
          ) as SpecialOfferKind;

          const titleAr = String(
            body.titleAr || `عرض تصفية طازج — ${itemRecord?.nameAr || profile.arName}`
          ).trim();
          const offerCode = `OFR-${sectorCode.slice(0, 3)}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
          const publishToPortal = body.publishToPortal !== false;

          let catalogBoardItemId: string | null = null;
          if (publishToPortal) {
            const validityNote = formatCatalogOfferValidityNote(
              body.validityNote ? String(body.validityNote) : `عرض خاص حتى نفاد الكمية`,
              {
                offerKind,
                discountPct,
                originalUnitPrice,
                bulkTierPrice,
                bulkMinQty,
                clearanceLabelAr: freshEval?.badgeAr || `تصفية طازجة (-${discountPct}%)`,
                expiresAt: lotParsed?.meta.expiresAt || (body.expiresAt ? String(body.expiresAt) : null),
              }
            );

            const boardRow = await tx.portalCatalogBoardItem.create({
              data: {
                inventoryItemId: itemRecord?.id ?? null,
                sku: itemRecord?.sku ?? null,
                titleAr,
                titleEn: itemRecord?.nameEn ?? titleAr,
                gradeLabel: String(lotParsed?.gradeLabel || itemRecord?.grade || "درجة أولى"),
                categoryLabel: profile.arName,
                sectorType: sectorCode,
                categoryGroup: sectorCode,
                saleMode: unitSpec.allowsPartialSplit ? "BOTH" : "BULK",
                unitCode: unitSpec.code,
                unitLabel: unitSpec.arLabel,
                unitPrice: offerUnitPrice,
                bulkUnitLabel: `${unitSpec.arLabel} (جملة ${bulkMinQty}+)`,
                partialUnitLabel: unitSpec.allowsPartialSplit ? `${unitSpec.arLabel} (مفرّق)` : null,
                partialUnitPrice,
                multiplierToBase: unitSpec.defaultFactorToKg,
                publishedQty: lotRecord ? Number(lotRecord.currentQuantity) : null,
                remainingQty: lotRecord ? Number(lotRecord.currentQuantity) : null,
                availabilityStatus: "LIMITED",
                pickupLocation: resolveSectorWarehouseCode(sectorCode),
                freshnessLabel: freshEval?.badgeAr || `عرض تصفية طازج (-${discountPct}%)`,
                effectiveDate: new Date().toISOString().slice(0, 10),
                validityNote,
                isPublished: true,
                publishedAt: new Date(),
                publishedById: auth.actor.userId ?? null,
                publishedByName: auth.actor.userDisplay,
                createdById: auth.actor.userId ?? null,
                createdByName: auth.actor.userDisplay,
              },
            });
            catalogBoardItemId = boardRow.id;
          }

          const offerRecord: StoredSpecialOfferRecord = {
            id: crypto.randomUUID(),
            offerCode,
            sectorCode,
            offerKind,
            titleAr,
            lotId: lotRecord?.id ?? null,
            itemId: itemRecord?.id ?? null,
            unitCode: unitSpec.code,
            originalUnitPrice,
            discountPct,
            offerUnitPrice,
            partialUnitPrice,
            bulkTierPrice,
            bulkMinQty,
            expiresAt: lotParsed?.meta.expiresAt || (body.expiresAt ? String(body.expiresAt) : null),
            catalogBoardItemId,
            isActive: true,
            createdAt: new Date().toISOString(),
          };
          store.specialOffers.push(offerRecord);
          await writeSectorPricingOfferStoreTx(tx, sectorCode, store);

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `نشر عرض تصفية وطزاجة (${sectorCode})`,
            entityReference: offerCode,
            details: `${titleAr} | خصم ${discountPct}% (${originalUnitPrice} -> ${offerUnitPrice} YER)`,
          });

          return { specialOffer: offerRecord, catalogBoardItemId, freshness: freshEval };
        }

        return { error: `عملية غير مدعومة: ${action}`, status: 400 as const };
      });

      if (res && typeof res === "object" && "error" in res && res.error) {
        return jsonError(String(res.error), (res as { status?: number }).status || 400);
      }
      return NextResponse.json({ success: true, sectorCode, ...res }, { status: 201 });
    } catch (err) {
      if (err instanceof HarvestCycleLockedError || isHarvestLockedErrorLike(err)) {
        return lockedError();
      }
      if (err instanceof SectorIsolationError) {
        return jsonError(err.message, err.status);
      }
      console.error("POST /api/agriculture/pricing-offers error:", err);
      return jsonError("تعذر تحديث شرائح الأسعار أو عروض التصفية", 500);
    }
  });
});
