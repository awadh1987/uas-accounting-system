import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError, lockedError } from "@/lib/apiHelpers";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { postJournalEntry } from "@/lib/accounting/ledgerService";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";
import { HarvestCycleLockedError } from "@/lib/agriculture/agriPhase2Engine";
import {
  AGRICULTURE_SECTOR_PROFILES,
  assertInternalSectorAccess,
  assertSameSectorIsolation,
  calculatePartialOrBulkPrice,
  convertBetweenAgriUnits,
  formatLotGradeMeta,
  isAgricultureSectorCode,
  parseLotGradeMeta,
  parseWarehouseSectorLocation,
  processDairyMilkConversion,
  recordLivestockMortalityAndHealth,
  recordShrinkageAndRepack,
  resolveSectorCostCenterCode,
  resolveSectorWarehouseCode,
  SectorIsolationError,
  selectFefoLots,
  YEMENI_AGRI_UNITS,
  type AgricultureSectorCode,
  type DairyOperationStage,
  type LivestockSpecies,
  type StorageClimateType,
} from "@/lib/agriculture/agriSectorEngine";
import {
  assertCycleUnlockedTx,
  ensureSectorInfrastructureProvisionedTx,
  ensureYemeniUnitsSeededTx,
  getActiveTenantSectorConfig,
  isHarvestLockedErrorLike,
} from "@/lib/agriculture/sectorWorkspaceServer";
import { computeWeightedAverageCost } from "@/lib/multiUnitInventoryEngine";

export const dynamic = "force-dynamic";

function resolveRequiredSector(raw: unknown): AgricultureSectorCode {
  const s = String(raw || "").trim().toUpperCase();
  if (!isAgricultureSectorCode(s)) {
    throw new SectorIsolationError(`رمز القطاع الزراعي غير صالح: ${s || "EMPTY"}`, 400);
  }
  return s;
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
    assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_operations:GET");

    await prisma.$transaction((tx) => ensureSectorInfrastructureProvisionedTx(tx, [sectorCode]));

    const [warehouses, items, rawLots, rawMovements, costCenter] = await Promise.all([
      prisma.warehouse.findMany({ where: { isActive: true }, orderBy: { code: "asc" } }),
      prisma.inventoryItem.findMany({
        where: { sectorType: sectorCode, isActive: true },
        include: { baseUnit: true, balances: true, defaultWarehouse: true },
        orderBy: { createdAt: "desc" },
      }),
      prisma.inventoryLot.findMany({
        orderBy: [{ receivedDate: "asc" }, { createdAt: "asc" }],
        take: 250,
      }),
      prisma.stockMovement.findMany({
        where: { item: { sectorType: sectorCode } },
        include: { item: { select: { id: true, sku: true, imageUrl: true, mediaGalleryJson: true, shortVideoUrl: true, videoPosterUrl: true, videoDurationSec: true, nameAr: true, sectorType: true } }, warehouse: true, enteredUnit: true },
        orderBy: { createdAt: "desc" },
        take: 80,
      }),
      prisma.costCenter.findUnique({ where: { code: resolveSectorCostCenterCode(sectorCode) } }),
    ]);

    const sectorWarehouses = warehouses
      .map((w) => ({ ...w, meta: parseWarehouseSectorLocation(w.location, w.code) }))
      .filter((w) => w.meta.sectorCode === sectorCode);

    const sectorItemIds = new Set(items.map((i) => i.id));
    const sectorWarehouseIds = new Set(sectorWarehouses.map((w) => w.id));

    const sectorLots = rawLots
      .map((lot) => {
        const parsed = parseLotGradeMeta(lot.grade);
        return {
          ...lot,
          initialQuantity: Number(lot.initialQuantity),
          currentQuantity: Number(lot.currentQuantity),
          shrinkageCount: Number(lot.shrinkageCount),
          unitCost: Number(lot.unitCost),
          gradeLabel: parsed.gradeLabel,
          meta: parsed.meta,
        };
      })
      .filter((lot) => {
        if (lot.meta.sectorCode) return lot.meta.sectorCode === sectorCode;
        if (lot.itemId && sectorItemIds.has(lot.itemId)) return true;
        if (lot.warehouseId && sectorWarehouseIds.has(lot.warehouseId)) return true;
        return false;
      })
      .sort((a, b) => {
        const aExp = a.meta.expiresAt ? new Date(a.meta.expiresAt).getTime() : Number.MAX_SAFE_INTEGER;
        const bExp = b.meta.expiresAt ? new Date(b.meta.expiresAt).getTime() : Number.MAX_SAFE_INTEGER;
        if (aExp !== bExp) return aExp - bExp;
        return new Date(a.receivedDate).getTime() - new Date(b.receivedDate).getTime();
      });

    return NextResponse.json({
      success: true,
      sectorCode,
      profile: AGRICULTURE_SECTOR_PROFILES[sectorCode],
      ledgerScope: {
        costCenterId: costCenter?.id ?? null,
        costCenterCode: resolveSectorCostCenterCode(sectorCode),
        glScope: `gl:${sectorCode.toLowerCase()}`,
      },
      warehouses: sectorWarehouses,
      items: items.map((it) => ({
        ...it,
        purchasePrice: Number(it.purchasePrice),
        wholesalePrice: Number(it.wholesalePrice),
        retailPrice: Number(it.retailPrice),
        totalBaseQty: it.balances.reduce((acc, b) => acc + Number(b.qtyOnHandBase || 0), 0),
      })),
      lots: sectorLots,
      movements: rawMovements.map((m) => ({
        ...m,
        enteredQty: Number(m.enteredQty),
        factorToBase: Number(m.factorToBase),
        baseQtyDelta: Number(m.baseQtyDelta),
        unitCostBase: Number(m.unitCostBase),
      })),
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("GET /api/agriculture/operations error:", err);
    return jsonError("تعذر تحميل عمليات القطاع الزراعي", 500);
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
      assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_operations:POST");

      const action = String(body.action || "").trim().toUpperCase();
      if (!action) {
        return jsonError("يرجى تحديد العملية المطلوبة (action)", 400);
      }

      const result = await prisma.$transaction(async (tx) => {
        await ensureYemeniUnitsSeededTx(tx);
        const infra = await ensureSectorInfrastructureProvisionedTx(tx, [sectorCode]);
        const defaultWh = infra.warehouses[0];
        const sectorCc = infra.costCenters[0];
        const profile = AGRICULTURE_SECTOR_PROFILES[sectorCode];

        const requestedProjectId = body.projectId ? String(body.projectId).trim() : null;
        const requestedHarvestCycleId = body.harvestCycleId ? String(body.harvestCycleId).trim() : null;
        const requestedHarvestName = body.harvestName ? String(body.harvestName).trim() : null;
        const { cycle: linkedCycle } = await assertCycleUnlockedTx(
          tx,
          {
            harvestCycleId: requestedHarvestCycleId,
            projectId: requestedProjectId,
            harvestName: requestedHarvestName,
          },
          `agriculture_operations:${action}`
        );
        const effectiveProjectId = linkedCycle?.projectId || requestedProjectId;
        const effectiveCycleId = linkedCycle?.id || requestedHarvestCycleId;

        const resolveSectorWarehouse = async (requestedWhId?: string | null) => {
          const wid = String(requestedWhId || defaultWh?.id || "").trim();
          const wh = await tx.warehouse.findUnique({ where: { id: wid } });
          if (!wh) throw new SectorIsolationError("المستودع المحدد غير موجود", 404);
          const whMeta = parseWarehouseSectorLocation(wh.location, wh.code);
          if (whMeta.sectorCode) {
            assertSameSectorIsolation(whMeta.sectorCode, sectorCode, `warehouse:${wh.code}`);
          } else {
            throw new SectorIsolationError(
              `SECTOR_ISOLATION_VIOLATION: المستودع (${wh.code}) غير مخصص لقطاع ${sectorCode}`,
              400
            );
          }
          return { wh, whMeta };
        };

        const resolveSectorItem = async (params: {
          itemId?: string | null;
          itemNameAr?: string;
          unitCode: string;
          unitPrice?: number;
          warehouseId: string;
          expiryDate?: string | null;
          gradeLabel?: string;
        }) => {
          if (params.itemId) {
            const found = await tx.inventoryItem.findUnique({
              where: { id: params.itemId },
              include: { baseUnit: true },
            });
            if (!found) throw new SectorIsolationError("الصنف غير موجود", 404);
            const foundSec = String(found.sectorType || "").toUpperCase();
            if (isAgricultureSectorCode(foundSec)) {
              assertSameSectorIsolation(foundSec, sectorCode, `item:${found.sku}`);
            } else {
              throw new SectorIsolationError(
                `SECTOR_ISOLATION_VIOLATION: الصنف (${found.sku}) لا ينتمي لقطاع ${sectorCode}`,
                400
              );
            }
            return found;
          }

          const unitSpec = YEMENI_AGRI_UNITS[params.unitCode] || YEMENI_AGRI_UNITS.KG;
          const uom = await tx.unitOfMeasure.findUnique({ where: { code: unitSpec.code } });
          const fallbackUom = uom || (await tx.unitOfMeasure.findFirstOrThrow());
          const sku = `SEC-${sectorCode.slice(0, 4)}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
          const nameAr = (params.itemNameAr || `${profile.arName} — دفعة`).trim();
          const unitPrice = Math.max(0, Number(params.unitPrice || 0));

          return tx.inventoryItem.create({
            data: {
              sku,
              nameAr,
              nameEn: nameAr,
              itemType: "STOCKABLE",
              sectorType: sectorCode,
              grade: params.gradeLabel || "GRADE_A",
              baseUnitId: fallbackUom.id,
              defaultWarehouseId: params.warehouseId,
              purchasePrice: unitPrice,
              wholesalePrice: unitPrice,
              retailPrice: unitPrice,
              expiryDate: params.expiryDate || null,
              isActive: true,
            },
            include: { baseUnit: true },
          });
        };

        const upsertStockAndMovementIn = async (p: {
          itemId: string;
          baseUnitId: string;
          warehouseId: string;
          enteredQty: number;
          enteredUnitCode: string;
          qtyBase: number;
          unitCostBase: number;
          notes: string;
          refType: string;
          refId: string;
        }) => {
          try {
            await tx.$executeRaw`SELECT id FROM "StockBalance" WHERE "itemId" = ${p.itemId} AND "warehouseId" = ${p.warehouseId} FOR UPDATE`;
          } catch (err) {
            const msg = err instanceof Error ? err.message : "";
            if (!/syntax error|near "FOR"|SQLITE/i.test(msg) && process.env.DATABASE_URL?.startsWith("postgres")) throw err;
          }
          const existingBal = await tx.stockBalance.findUnique({
            where: { itemId_warehouseId: { itemId: p.itemId, warehouseId: p.warehouseId } },
          });
          const wac = computeWeightedAverageCost({
            prevQtyBase: Number(existingBal?.qtyOnHandBase ?? 0),
            prevAvgCostBase: Number(existingBal?.avgUnitCostBase ?? p.unitCostBase),
            incomingQtyBase: p.qtyBase,
            incomingUnitCostBase: p.unitCostBase,
          });
          const balance = await tx.stockBalance.upsert({
            where: { itemId_warehouseId: { itemId: p.itemId, warehouseId: p.warehouseId } },
            update: { qtyOnHandBase: wac.newQtyBase, avgUnitCostBase: wac.newAvgCostBase },
            create: {
              itemId: p.itemId,
              warehouseId: p.warehouseId,
              qtyOnHandBase: wac.newQtyBase,
              avgUnitCostBase: wac.newAvgCostBase,
            },
          });
          const uom = await tx.unitOfMeasure.findUnique({
            where: { code: p.enteredUnitCode },
          });
          const movement = await tx.stockMovement.create({
            data: {
              itemId: p.itemId,
              warehouseId: p.warehouseId,
              movementType: "PURCHASE_IN",
              enteredQty: p.enteredQty,
              enteredUnitId: uom?.id || p.baseUnitId,
              factorToBase: p.enteredQty > 0 ? p.qtyBase / p.enteredQty : 1,
              baseQtyDelta: p.qtyBase,
              unitCostBase: p.unitCostBase,
              referenceType: p.refType,
              referenceId: p.refId,
              costCenterId: sectorCc?.id ?? null,
              notes: p.notes,
            },
          });
          return { balance, movement };
        };

        // ------------------------------------------------------------------
        // 1. RECEIVE_LOT (Qat, Vegetables, Fruits, Crops/Grains, Herbs/Inputs)
        // ------------------------------------------------------------------
        if (action === "RECEIVE_LOT") {
          const { wh, whMeta } = await resolveSectorWarehouse(
            body.warehouseId ? String(body.warehouseId) : undefined
          );
          const unitCode = String(body.unitCode || profile.defaultUnits[0] || "KG").trim().toUpperCase();
          if (!YEMENI_AGRI_UNITS[unitCode]) {
            return { error: `وحدة غير مدعومة: ${unitCode}`, status: 400 as const };
          }
          const quantity = Math.max(0, Number(body.quantity || 0));
          if (quantity <= 0) return { error: "يرجى إدخال كمية موجبة", status: 400 as const };

          const climateRaw = String(body.climateType || whMeta.climateType)
            .trim()
            .toUpperCase() as StorageClimateType;
          if (!profile.allowedStorageClimates.includes(climateRaw)) {
            return {
              error: `بيئة التخزين ${climateRaw} غير مناسبة لقطاع ${profile.arName}`,
              status: 400 as const,
            };
          }

          const qtyKg = convertBetweenAgriUnits(quantity, unitCode, "KG");
          const unitPricePerKg = Math.max(0, Number(body.unitPricePerKg || body.unitPrice || 0));
          const expiresAt = body.expiresAt ? String(body.expiresAt).slice(0, 10) : null;
          const gradeLabel = String(body.grade || "GRADE_A").trim();
          const partialMarkupPct = Math.max(0, Number(body.partialMarkupPct || 0));

          const item = await resolveSectorItem({
            itemId: body.itemId ? String(body.itemId) : null,
            itemNameAr: body.itemNameAr ? String(body.itemNameAr) : `${profile.arName} — دفعة`,
            unitCode: "KG",
            unitPrice: unitPricePerKg,
            warehouseId: wh.id,
            expiryDate: expiresAt,
            gradeLabel,
          });

          const lot = await tx.inventoryLot.create({
            data: {
              lotNumber: `LOT-${sectorCode.slice(0, 3)}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
              projectId: effectiveProjectId,
              harvestCycleId: effectiveCycleId,
              itemId: item.id,
              warehouseId: wh.id,
              grade: formatLotGradeMeta(gradeLabel, {
                sectorCode,
                climateType: climateRaw,
                warehouseTier: whMeta.warehouseTier,
                unitCode,
                expiresAt,
                partialMarkupPct,
                allowsPartial: YEMENI_AGRI_UNITS[unitCode].allowsPartialSplit,
              }),
              initialQuantity: qtyKg,
              currentQuantity: qtyKg,
              unitCost: unitPricePerKg,
              receivedDate: body.harvestedAt ? new Date(String(body.harvestedAt)) : new Date(),
            },
          });

          const { balance, movement } = await upsertStockAndMovementIn({
            itemId: item.id,
            baseUnitId: item.baseUnitId,
            warehouseId: wh.id,
            enteredQty: quantity,
            enteredUnitCode: unitCode,
            qtyBase: qtyKg,
            unitCostBase: unitPricePerKg,
            notes: `[${sectorCode}|${climateRaw}] استلام دفعة ${quantity} ${YEMENI_AGRI_UNITS[unitCode].arLabel} (${qtyKg} كجم)`,
            refType: `SECTOR_${sectorCode}_LOT`,
            refId: lot.id,
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `استلام دفعة قطاع (${sectorCode})`,
            entityReference: lot.lotNumber,
            details: `${item.nameAr}: ${quantity} ${unitCode} = ${qtyKg} كجم | مستودع ${wh.code} | مركز ${sectorCc?.code || ""}`,
          });

          await syncPublishedCatalogStockTx(tx).catch(() => null);
          return { lot, item, balance, movement, qtyKg };
        }

        // ------------------------------------------------------------------
        // 2. ALLOCATE_FEFO (Bulk & Partial Pricing + FEFO Lot Depletion)
        // ------------------------------------------------------------------
        if (action === "ALLOCATE_FEFO") {
          const itemId = String(body.itemId || "").trim();
          const requestedQty = Math.max(0, Number(body.quantity || 0));
          const unitCode = String(body.unitCode || "KG").trim().toUpperCase();
          if (!itemId || requestedQty <= 0) {
            return { error: "يرجى تحديد الصنف وكمية موجبة للتوزيع FEFO", status: 400 as const };
          }
          const item = await tx.inventoryItem.findUnique({
            where: { id: itemId },
            include: { baseUnit: true },
          });
          if (!item) return { error: "الصنف غير موجود", status: 404 as const };
          const itemSec = String(item.sectorType || "").toUpperCase();
          if (isAgricultureSectorCode(itemSec)) {
            assertSameSectorIsolation(itemSec, sectorCode, `fefo_item:${item.sku}`);
          } else {
            return { error: `الصنف لا ينتمي إلى قطاع ${sectorCode}`, status: 400 as const };
          }

          const neededKg = convertBetweenAgriUnits(requestedQty, unitCode, "KG");
          const rawLots = await tx.inventoryLot.findMany({
            where: { itemId: item.id, currentQuantity: { gt: 0 } },
            orderBy: [{ receivedDate: "asc" }, { createdAt: "asc" }],
          });

          const preparedLots = rawLots
            .map((l) => {
              const parsed = parseLotGradeMeta(l.grade);
              return {
                raw: l,
                parsed,
                availableKg: Number(l.currentQuantity),
                harvestedAt: l.receivedDate,
                expiresAt: parsed.meta.expiresAt || null,
              };
            })
            .filter((l) => !l.parsed.meta.sectorCode || l.parsed.meta.sectorCode === sectorCode);

          const allocations = selectFefoLots(preparedLots, neededKg);
          const totalAllocatedKg = allocations.reduce((s, a) => s + a.allocatedKg, 0);
          if (totalAllocatedKg <= 0) {
            return { error: "لا توجد دفعات متاحة للصرف في هذا القطاع", status: 400 as const };
          }

          const bulkThresholdKg = Math.max(1, Number(body.bulkThresholdKg || 100));
          const pricedLines: Array<{
            lotId: string;
            lotNumber: string;
            allocatedKg: number;
            effectivePricePerKg: number;
            lineTotal: number;
            isPartialSale: boolean;
            isBulkSale: boolean;
          }> = [];

          for (const alloc of allocations) {
            const rawLot = alloc.lot.raw;
            if (rawLot.harvestCycleId) {
              await assertCycleUnlockedTx(
                tx,
                { harvestCycleId: rawLot.harvestCycleId },
                `fefo:${rawLot.lotNumber}`
              );
            }
            if (rawLot.warehouseId) {
              const wh = await tx.warehouse.findUnique({ where: { id: rawLot.warehouseId } });
              if (wh) {
                const whMeta = parseWarehouseSectorLocation(wh.location, wh.code);
                if (whMeta.sectorCode) {
                  assertSameSectorIsolation(whMeta.sectorCode, sectorCode, `fefo_wh:${wh.code}`);
                }
              }
            }
            const pricing = calculatePartialOrBulkPrice(
              {
                availableKg: alloc.lot.availableKg,
                unitPricePerKg: Number(rawLot.unitCost || item.wholesalePrice || 0),
                partialMarkupPct: Number(alloc.lot.parsed.meta.partialMarkupPct || 0),
              },
              alloc.allocatedKg,
              bulkThresholdKg
            );

            await tx.inventoryLot.update({
              where: { id: rawLot.id },
              data: { currentQuantity: Math.max(0, alloc.lot.availableKg - alloc.allocatedKg) },
            });

            if (rawLot.warehouseId) {
              const bal = await tx.stockBalance.findUnique({
                where: { itemId_warehouseId: { itemId: item.id, warehouseId: rawLot.warehouseId } },
              });
              if (bal) {
                await tx.stockBalance.update({
                  where: { id: bal.id },
                  data: { qtyOnHandBase: Math.max(0, Number(bal.qtyOnHandBase) - alloc.allocatedKg) },
                });
              }
              const uom = await tx.unitOfMeasure.findUnique({ where: { code: unitCode } });
              await tx.stockMovement.create({
                data: {
                  itemId: item.id,
                  warehouseId: rawLot.warehouseId,
                  movementType: "SALE_OUT",
                  enteredQty: alloc.allocatedKg,
                  enteredUnitId: uom?.id || item.baseUnitId,
                  factorToBase: 1,
                  baseQtyDelta: -alloc.allocatedKg,
                  unitCostBase: Number(rawLot.unitCost || 0),
                  referenceType: `FEFO_${sectorCode}`,
                  referenceId: rawLot.id,
                  costCenterId: sectorCc?.id ?? null,
                  notes: `[FEFO ${sectorCode}] صرف ${alloc.allocatedKg} كجم من ${rawLot.lotNumber}`,
                },
              });
            }

            pricedLines.push({
              lotId: rawLot.id,
              lotNumber: rawLot.lotNumber,
              allocatedKg: alloc.allocatedKg,
              ...pricing,
            });
          }

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `توزيع FEFO (${sectorCode})`,
            entityReference: `FEFO:${item.sku}`,
            details: `صرف ${totalAllocatedKg} كجم عبر ${pricedLines.length} دفعة (المركز: ${sectorCc?.code || ""})`,
          });

          await syncPublishedCatalogStockTx(tx).catch(() => null);
          return {
            requestedKg: neededKg,
            totalAllocatedKg,
            shortfallKg: Math.max(0, neededKg - totalAllocatedKg),
            allocations: pricedLines,
          };
        }

        // ------------------------------------------------------------------
        // 3. RECORD_SHRINKAGE (Wilting / Spoilage / Repack + GL Adjustment)
        // ------------------------------------------------------------------
        if (action === "RECORD_SHRINKAGE") {
          const lotId = String(body.lotId || "").trim();
          const shrinkageQty = Math.max(0, Number(body.shrinkageKg ?? body.shrinkageQty ?? 0));
          const reasonAr = String(body.reasonAr || profile.lossTerminologyAr[0] || "هدر / فاقد").trim();
          if (!lotId || shrinkageQty <= 0) {
            return { error: "يرجى تحديد الدفعة وكمية الفاقد", status: 400 as const };
          }
          const lot = await tx.inventoryLot.findUnique({ where: { id: lotId } });
          if (!lot) return { error: "الدفعة غير موجودة", status: 404 as const };
          if (lot.harvestCycleId) {
            await assertCycleUnlockedTx(
              tx,
              { harvestCycleId: lot.harvestCycleId },
              `shrinkage:${lot.lotNumber}`
            );
          }
          const parsed = parseLotGradeMeta(lot.grade);
          if (parsed.meta.sectorCode) {
            assertSameSectorIsolation(parsed.meta.sectorCode, sectorCode, `shrinkage:${lot.lotNumber}`);
          }

          const shrinkRes = recordShrinkageAndRepack({
            availableKg: Number(lot.currentQuantity),
            shrinkageKg: shrinkageQty,
            reasonAr,
            climateType: parsed.meta.climateType || profile.allowedStorageClimates[0],
          });

          const updatedLot = await tx.inventoryLot.update({
            where: { id: lot.id },
            data: {
              currentQuantity: shrinkRes.remainingKg,
              shrinkageCount: Number(lot.shrinkageCount || 0) + shrinkRes.shrinkageKg,
            },
          });

          let journalEntry: { id: string; entryNumber: string; status: string } | null = null;
          if (lot.itemId && lot.warehouseId && shrinkRes.shrinkageKg > 0) {
            const bal = await tx.stockBalance.findUnique({
              where: { itemId_warehouseId: { itemId: lot.itemId, warehouseId: lot.warehouseId } },
            });
            if (bal) {
              await tx.stockBalance.update({
                where: { id: bal.id },
                data: { qtyOnHandBase: Math.max(0, Number(bal.qtyOnHandBase) - shrinkRes.shrinkageKg) },
              });
            }
            const item = await tx.inventoryItem.findUnique({ where: { id: lot.itemId } });
            if (item) {
              await tx.stockMovement.create({
                data: {
                  itemId: item.id,
                  warehouseId: lot.warehouseId,
                  movementType: "ADJUSTMENT_OUT",
                  enteredQty: shrinkRes.shrinkageKg,
                  enteredUnitId: item.baseUnitId,
                  factorToBase: 1,
                  baseQtyDelta: -shrinkRes.shrinkageKg,
                  unitCostBase: Number(lot.unitCost || item.purchasePrice || 0),
                  referenceType: `SHRINKAGE_${sectorCode}`,
                  referenceId: lot.id,
                  costCenterId: sectorCc?.id ?? null,
                  notes: shrinkRes.note,
                },
              });

              const shrinkValue = Math.round(shrinkRes.shrinkageKg * Number(lot.unitCost || item.purchasePrice || 0) * 100) / 100;
              if (body.postGl !== false && shrinkValue > 0.01) {
                journalEntry = await postJournalEntry({
                  tx,
                  reference: `SHK-${lot.lotNumber.slice(-6)}`,
                  narrationAr: `تسوية فاقد/ذبول (${sectorCode}): ${shrinkRes.note}`,
                  narrationEn: `Sector Shrinkage (${sectorCode}): ${lot.lotNumber}`,
                  sourceType: "ADJUSTMENT",
                  sourceId: lot.id,
                  costCenterId: sectorCc?.id ?? null,
                  createdById: auth.actor.userId ?? undefined,
                  status: "POSTED",
                  lines: [
                    { accountCode: "512301", debit: shrinkValue, costCenterId: sectorCc?.id ?? null, memo: shrinkRes.note },
                    { accountCode: "113101", credit: shrinkValue, costCenterId: sectorCc?.id ?? null, memo: `تخفيض مخزون ${lot.lotNumber}` },
                  ],
                }).catch(() => null);
              }
            }
          }

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `تسجيل فاقد/انكماش (${sectorCode})`,
            entityReference: lot.lotNumber,
            details: shrinkRes.note,
          });
          await syncPublishedCatalogStockTx(tx).catch(() => null);
          return { lot: updatedLot, shrinkage: shrinkRes, journalEntry };
        }

        // ------------------------------------------------------------------
        // 4. LIVESTOCK_INTAKE & LIVESTOCK_MORTALITY_HEALTH (Strictly LIVESTOCK)
        // ------------------------------------------------------------------
        if (action === "LIVESTOCK_INTAKE") {
          assertSameSectorIsolation("LIVESTOCK", sectorCode, "LIVESTOCK_INTAKE");
          const { wh } = await resolveSectorWarehouse(
            body.warehouseId ? String(body.warehouseId) : undefined
          );
          const speciesRaw = String(body.species || "SHEEP").trim().toUpperCase();
          const species: LivestockSpecies =
            speciesRaw === "GOATS" || speciesRaw === "CATTLE" ? speciesRaw : "SHEEP";
          const headCount = Math.max(1, Math.round(Number(body.headCount || 1)));
          const liveWeightKg = Math.max(1, Number(body.liveWeightKg || headCount * 45));
          const unitPricePerLiveKg = Math.max(0, Number(body.unitPricePerLiveKg || 0));
          const penCode = String(body.penCode || wh.code).trim();

          const item = await resolveSectorItem({
            itemId: body.itemId ? String(body.itemId) : null,
            itemNameAr: body.itemNameAr ? String(body.itemNameAr) : `قطيع ${species === "SHEEP" ? "أغنام" : species === "GOATS" ? "ماعز" : "أبقار"}`,
            unitCode: "LIVE_KG",
            unitPrice: unitPricePerLiveKg,
            warehouseId: wh.id,
            gradeLabel: species,
          });

          const lot = await tx.inventoryLot.create({
            data: {
              lotNumber: `LOT-LIV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
              projectId: effectiveProjectId,
              harvestCycleId: effectiveCycleId,
              itemId: item.id,
              warehouseId: wh.id,
              grade: formatLotGradeMeta(species, {
                sectorCode: "LIVESTOCK",
                climateType: "LIVESTOCK_PEN",
                unitCode: "HEAD",
                species,
                headCount,
                liveWeightKg,
                healthStatus: String(body.healthStatus || "HEALTHY"),
              }),
              initialQuantity: liveWeightKg,
              currentQuantity: liveWeightKg,
              unitCost: unitPricePerLiveKg,
              receivedDate: new Date(),
            },
          });

          const { balance, movement } = await upsertStockAndMovementIn({
            itemId: item.id,
            baseUnitId: item.baseUnitId,
            warehouseId: wh.id,
            enteredQty: headCount,
            enteredUnitCode: "HEAD",
            qtyBase: liveWeightKg,
            unitCostBase: unitPricePerLiveKg,
            notes: `[LIVESTOCK|${penCode}] إدخال ${headCount} رأس (${liveWeightKg} كجم وزن حي)`,
            refType: "LIVESTOCK_INTAKE",
            refId: lot.id,
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: "إدخال قطيع مواشي",
            entityReference: lot.lotNumber,
            details: `${species}: ${headCount} رأس | ${liveWeightKg} كجم وزن حي | حظيرة ${penCode}`,
          });
          return { lot, item, balance, movement };
        }

        if (action === "LIVESTOCK_MORTALITY_HEALTH") {
          assertSameSectorIsolation("LIVESTOCK", sectorCode, "LIVESTOCK_MORTALITY_HEALTH");
          const lotId = String(body.lotId || "").trim();
          const lot = await tx.inventoryLot.findUnique({ where: { id: lotId } });
          if (!lot) return { error: "دفعة القطيع غير موجودة", status: 404 as const };
          if (lot.harvestCycleId) {
            await assertCycleUnlockedTx(
              tx,
              { harvestCycleId: lot.harvestCycleId },
              `livestock:${lot.lotNumber}`
            );
          }
          const parsed = parseLotGradeMeta(lot.grade);
          if (parsed.meta.sectorCode) {
            assertSameSectorIsolation(parsed.meta.sectorCode, "LIVESTOCK", `livestock:${lot.lotNumber}`);
          }

          const resHealth = recordLivestockMortalityAndHealth({
            headCount: Number(parsed.meta.headCount || 1),
            liveWeightKg: Number(lot.currentQuantity),
            mortalityHeads: Number(body.mortalityHeads || 0),
            quarantinedHeads: Number(body.quarantinedHeads || 0),
            weightShrinkageKg: Number(body.weightShrinkageKg || 0),
            reasonAr: String(body.reasonAr || "نافق / عزل صحي"),
          });

          const updatedLot = await tx.inventoryLot.update({
            where: { id: lot.id },
            data: {
              currentQuantity: resHealth.remainingLiveWeightKg,
              shrinkageCount: Number(lot.shrinkageCount || 0) + resHealth.weightLossKg,
              grade: formatLotGradeMeta(parsed.gradeLabel, {
                ...parsed.meta,
                sectorCode: "LIVESTOCK",
                headCount: resHealth.remainingHeads,
                liveWeightKg: resHealth.remainingLiveWeightKg,
                quarantinedHeads: resHealth.quarantinedHeads,
                healthStatus: resHealth.quarantinedHeads > 0 ? "QUARANTINE_PARTIAL" : "HEALTHY",
              }),
            },
          });

          if (lot.itemId && lot.warehouseId && resHealth.weightLossKg > 0) {
            const bal = await tx.stockBalance.findUnique({
              where: { itemId_warehouseId: { itemId: lot.itemId, warehouseId: lot.warehouseId } },
            });
            if (bal) {
              await tx.stockBalance.update({
                where: { id: bal.id },
                data: { qtyOnHandBase: Math.max(0, Number(bal.qtyOnHandBase) - resHealth.weightLossKg) },
              });
            }
          }

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: "تحديث الحالة الصحية / نافق المواشي",
            entityReference: lot.lotNumber,
            details: resHealth.note,
          });
          return { lot: updatedLot, health: resHealth };
        }

        // ------------------------------------------------------------------
        // 5. DAIRY_MILK_INTAKE & DAIRY_PROCESS_CONVERSION (Strictly DAIRY)
        // ------------------------------------------------------------------
        if (action === "DAIRY_MILK_INTAKE") {
          assertSameSectorIsolation("DAIRY", sectorCode, "DAIRY_MILK_INTAKE");
          const { wh } = await resolveSectorWarehouse(
            body.warehouseId ? String(body.warehouseId) : undefined
          );
          const liters = Math.max(0, Number(body.liters ?? body.quantity ?? 0));
          if (liters <= 0) return { error: "يرجى إدخال كمية الحليب باللتر", status: 400 as const };
          const chillerTempC = Number.isFinite(Number(body.chillerTempC)) ? Number(body.chillerTempC) : 4.0;
          const acidityPh = Number.isFinite(Number(body.acidityPh)) ? Number(body.acidityPh) : 6.7;
          const unitPricePerLiter = Math.max(0, Number(body.unitPricePerLiter || 0));
          const expiresAt = body.expiresAt ? String(body.expiresAt).slice(0, 10) : null;

          const item = await resolveSectorItem({
            itemId: body.itemId ? String(body.itemId) : null,
            itemNameAr: body.itemNameAr ? String(body.itemNameAr) : "حليب خام مبرد",
            unitCode: "LITER",
            unitPrice: unitPricePerLiter,
            warehouseId: wh.id,
            expiryDate: expiresAt,
            gradeLabel: "RAW_MILK",
          });

          const lot = await tx.inventoryLot.create({
            data: {
              lotNumber: `LOT-DRY-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
              projectId: effectiveProjectId,
              harvestCycleId: effectiveCycleId,
              itemId: item.id,
              warehouseId: wh.id,
              grade: formatLotGradeMeta("RAW_MILK", {
                sectorCode: "DAIRY",
                climateType: "MILK_CHILLER",
                unitCode: "LITER",
                dairyStage: "CHILLING_TANK",
                chillerTempC,
                acidityPh,
                expiresAt,
              }),
              initialQuantity: liters,
              currentQuantity: liters,
              unitCost: unitPricePerLiter,
              receivedDate: new Date(),
            },
          });

          const { balance, movement } = await upsertStockAndMovementIn({
            itemId: item.id,
            baseUnitId: item.baseUnitId,
            warehouseId: wh.id,
            enteredQty: liters,
            enteredUnitCode: "LITER",
            qtyBase: liters,
            unitCostBase: unitPricePerLiter,
            notes: `[DAIRY|MILK_CHILLER ${chillerTempC}°C pH:${acidityPh}] استلام ${liters} لتر`,
            refType: "DAIRY_MILK_INTAKE",
            refId: lot.id,
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: "استلام حليب خام للتبريد (DAIRY)",
            entityReference: lot.lotNumber,
            details: `${liters} لتر | حرارة الخزان ${chillerTempC}°C | pH ${acidityPh}`,
          });
          return { lot, item, balance, movement, coldChainCompliant: chillerTempC <= 6.0 };
        }

        if (action === "DAIRY_PROCESS_CONVERSION") {
          assertSameSectorIsolation("DAIRY", sectorCode, "DAIRY_PROCESS_CONVERSION");
          const sourceLotId = String(body.lotId || "").trim();
          const sourceLot = await tx.inventoryLot.findUnique({ where: { id: sourceLotId } });
          if (!sourceLot) return { error: "دفعة الحليب غير موجودة", status: 404 as const };
          if (sourceLot.harvestCycleId) {
            await assertCycleUnlockedTx(
              tx,
              { harvestCycleId: sourceLot.harvestCycleId },
              `dairy:${sourceLot.lotNumber}`
            );
          }
          const srcParsed = parseLotGradeMeta(sourceLot.grade);
          if (srcParsed.meta.sectorCode) {
            assertSameSectorIsolation(srcParsed.meta.sectorCode, "DAIRY", `dairy:${sourceLot.lotNumber}`);
          }

          const inputLiters = Math.min(
            Number(sourceLot.currentQuantity),
            Math.max(0, Number(body.inputLiters || sourceLot.currentQuantity))
          );
          if (inputLiters <= 0) return { error: "لا توجد كمية حليب متاحة للتصنيع", status: 400 as const };

          const conversion = processDairyMilkConversion({
            inputLiters,
            yieldRatio: Number(body.yieldRatio || 0.45),
            spoilageLiters: Number(body.spoilageLiters || 0),
            chillerTempC: Number(body.chillerTempC ?? srcParsed.meta.chillerTempC ?? 4.0),
            outputUnitCode: String(body.outputUnitCode || "KG"),
          });

          await tx.inventoryLot.update({
            where: { id: sourceLot.id },
            data: {
              currentQuantity: Math.max(0, Number(sourceLot.currentQuantity) - inputLiters),
              shrinkageCount: Number(sourceLot.shrinkageCount || 0) + conversion.spoilageLiters,
            },
          });

          if (sourceLot.itemId && sourceLot.warehouseId) {
            const srcBal = await tx.stockBalance.findUnique({
              where: { itemId_warehouseId: { itemId: sourceLot.itemId, warehouseId: sourceLot.warehouseId } },
            });
            if (srcBal) {
              await tx.stockBalance.update({
                where: { id: srcBal.id },
                data: { qtyOnHandBase: Math.max(0, Number(srcBal.qtyOnHandBase) - inputLiters) },
              });
            }
          }

          const { wh } = await resolveSectorWarehouse(sourceLot.warehouseId || undefined);
          const outItem = await resolveSectorItem({
            itemId: body.outputItemId ? String(body.outputItemId) : null,
            itemNameAr: String(body.outputItemNameAr || "لبن / منتج ألبان مصنّع"),
            unitCode: conversion.outputUnitCode,
            unitPrice: Number(body.outputUnitPrice || sourceLot.unitCost || 0),
            warehouseId: wh.id,
            expiryDate: body.expiresAt ? String(body.expiresAt).slice(0, 10) : null,
            gradeLabel: "PROCESSED_DAIRY",
          });

          const outStage: DairyOperationStage = "COLD_CHAIN_DISPATCH";
          const outLot = await tx.inventoryLot.create({
            data: {
              lotNumber: `LOT-DPR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
              itemId: outItem.id,
              warehouseId: wh.id,
              grade: formatLotGradeMeta("PROCESSED_DAIRY", {
                sectorCode: "DAIRY",
                climateType: "COLD_STORAGE",
                unitCode: conversion.outputUnitCode,
                dairyStage: outStage,
                chillerTempC: Number(body.chillerTempC ?? 4.0),
                expiresAt: body.expiresAt ? String(body.expiresAt).slice(0, 10) : null,
              }),
              initialQuantity: conversion.convertedOutputQty,
              currentQuantity: conversion.convertedOutputQty,
              unitCost: Number(body.outputUnitPrice || sourceLot.unitCost || 0),
              receivedDate: new Date(),
            },
          });

          await upsertStockAndMovementIn({
            itemId: outItem.id,
            baseUnitId: outItem.baseUnitId,
            warehouseId: wh.id,
            enteredQty: conversion.convertedOutputQty,
            enteredUnitCode: conversion.outputUnitCode,
            qtyBase: conversion.convertedOutputQty,
            unitCostBase: Number(body.outputUnitPrice || sourceLot.unitCost || 0),
            notes: conversion.note,
            refType: "DAIRY_CONVERSION",
            refId: outLot.id,
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: "تصنيع وتحويل الألبان (DAIRY)",
            entityReference: outLot.lotNumber,
            details: conversion.note,
          });
          return { sourceLotId: sourceLot.id, outputLot: outLot, outputItem: outItem, conversion };
        }

        // ------------------------------------------------------------------
        // 6. PUBLISH_OFFER_TO_PORTAL (Bridge internal sector item to /client/portal)
        // ------------------------------------------------------------------
        if (action === "PUBLISH_OFFER_TO_PORTAL") {
          const itemId = String(body.itemId || "").trim();
          const titleAr = String(body.titleAr || "").trim();
          const unitCode = String(body.unitCode || profile.defaultUnits[0] || "KG").trim().toUpperCase();
          const unitSpec = YEMENI_AGRI_UNITS[unitCode] || YEMENI_AGRI_UNITS.KG;
          const unitPrice = Math.max(0, Number(body.unitPrice || 0));
          const partialUnitPrice = Math.max(0, Number(body.partialUnitPrice || unitPrice));
          const allowsPartial = body.allowsPartial !== false && unitSpec.allowsPartialSplit;
          const publishedQty =
            body.publishedQty !== undefined && body.publishedQty !== null
              ? Math.max(0, Number(body.publishedQty))
              : null;

          let linkedItem = null;
          if (itemId) {
            linkedItem = await tx.inventoryItem.findUnique({ where: { id: itemId } });
            if (linkedItem && isAgricultureSectorCode(linkedItem.sectorType)) {
              assertSameSectorIsolation(linkedItem.sectorType, sectorCode, `publish:${linkedItem.sku}`);
            }
          }

          const offerTitle = titleAr || linkedItem?.nameAr || `${profile.arName} — عرض`;
          const boardItem = await tx.portalCatalogBoardItem.create({
            data: {
              inventoryItemId: linkedItem?.id ?? null,
              sku: linkedItem?.sku ?? null,
              titleAr: offerTitle,
              titleEn: linkedItem?.nameEn ?? offerTitle,
              gradeLabel: String(body.gradeLabel || linkedItem?.grade || "درجة أولى"),
              categoryLabel: profile.arName,
              sectorType: sectorCode,
              categoryGroup: sectorCode,
              saleMode: allowsPartial ? "BOTH" : "BULK",
              unitCode: unitSpec.code,
              unitLabel: unitSpec.arLabel,
              unitPrice,
              bulkUnitLabel: unitSpec.arLabel,
              partialUnitLabel: allowsPartial ? unitSpec.arLabel : null,
              partialUnitPrice,
              multiplierToBase: unitSpec.defaultFactorToKg,
              publishedQty,
              remainingQty: publishedQty,
              availabilityStatus: "AVAILABLE",
              pickupLocation: String(body.pickupLocation || resolveSectorWarehouseCode(sectorCode)),
              freshnessLabel: `عرض ${profile.arName}`,
              effectiveDate: new Date().toISOString().slice(0, 10),
              isPublished: true,
              publishedAt: new Date(),
              publishedById: auth.actor.userId ?? null,
              publishedByName: auth.actor.userDisplay,
              createdById: auth.actor.userId ?? null,
              createdByName: auth.actor.userDisplay,
            },
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `نشر عرض قطاع إلى بوابة العملاء (${sectorCode})`,
            entityReference: boardItem.id,
            details: `${offerTitle} (${unitSpec.arLabel}) — ${unitPrice} YER`,
          });

          return { offer: boardItem };
        }

        return { error: `عملية غير مدعومة: ${action}`, status: 400 as const };
      });

      if (result && typeof result === "object" && "error" in result && result.error) {
        return jsonError(String(result.error), (result as { status?: number }).status || 400);
      }

      return NextResponse.json({ success: true, sectorCode, ...result }, { status: 201 });
    } catch (err) {
      if (err instanceof HarvestCycleLockedError || isHarvestLockedErrorLike(err)) {
        return lockedError();
      }
      if (err instanceof SectorIsolationError) {
        return jsonError(err.message, err.status);
      }
      console.error("POST /api/agriculture/operations error:", err);
      return jsonError("تعذر تنفيذ العملية الزراعية للقطاع", 500);
    }
  });
});
