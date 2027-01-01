import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError, lockedError } from "@/lib/apiHelpers";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { withIdempotency } from "@/lib/idempotencyGuard";
import {
  ensureCustomerWithAccountTx,
  getExchangeRateToYER,
  postJournalEntry,
} from "@/lib/accounting/ledgerService";
import { dAdd, dDiv, dSub } from "@/lib/decimalMath";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import {
  AGRICULTURE_SECTOR_PROFILES,
  assertInternalSectorAccess,
  assertSameSectorIsolation,
  convertBetweenAgriUnits,
  formatLotGradeMeta,
  isAgricultureSectorCode,
  parseLotGradeMeta,
  parseWarehouseSectorLocation,
  resolveSectorCostCenterCode,
  SectorIsolationError,
  type AgricultureSectorCode,
} from "@/lib/agriculture/agriSectorEngine";
import {
  formatFacilityNotesMeta,
  HarvestCycleLockedError,
  parseDispatchManifestPayload,
  parseFacilityNotesMeta,
  planBulkOrPartialBuyerTrade,
  SECTOR_DEFAULT_FACILITY_KIND,
  serializeDispatchManifestPayload,
  validateDispatchManifestInput,
  type DispatchDestinationKind,
  type DispatchManifestLinePayload,
  type DispatchManifestStatus,
  type DispatchOriginKind,
} from "@/lib/agriculture/agriPhase2Engine";
import { evaluateTieredLotPrice } from "@/lib/agriculture/agriPhase3Engine";
import { readSectorPricingOfferStore } from "@/lib/agriculture/pricingOfferStore";
import {
  assertCycleUnlockedTx,
  ensurePostableControlAccountTx,
  ensureSectorInfrastructureProvisionedTx,
  ensureYemeniUnitsSeededTx,
  getActiveTenantSectorConfig,
  isHarvestLockedErrorLike,
} from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

function resolveRequiredSector(raw: unknown): AgricultureSectorCode {
  const s = String(raw || "").trim().toUpperCase();
  if (!isAgricultureSectorCode(s)) {
    throw new SectorIsolationError(`رمز القطاع الزراعي غير صالح: ${s || "EMPTY"}`, 400);
  }
  return s;
}

const VALID_DISPATCH_STATUSES = new Set<DispatchManifestStatus>([
  "PENDING_PICK",
  "IN_TRANSIT",
  "MARKET_RECEIVED",
  "DELIVERED",
  "PARTIAL_RETURN",
  "CANCELLED",
]);

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory" });
    if (!auth.ok) return auth.response;

    const sectorCfg = await getActiveTenantSectorConfig();
    const sectorCode = resolveRequiredSector(
      req.nextUrl.searchParams.get("sector") || sectorCfg.primarySector
    );
    assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_trading_dispatch:GET");

    await prisma.$transaction((tx) => ensureSectorInfrastructureProvisionedTx(tx, [sectorCode]));
    const sectorCc = await prisma.costCenter.findUnique({
      where: { code: resolveSectorCostCenterCode(sectorCode) },
    });

    const [dispatchRows, invoiceRows, customers] = await Promise.all([
      prisma.commercialDispatchOrder.findMany({
        where: { sectorType: sectorCode },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
      sectorCc
        ? prisma.salesInvoice.findMany({
            where: { costCenterId: sectorCc.id },
            include: {
              customer: { select: { id: true, nameAr: true, phone: true } },
              items: true,
            },
            orderBy: { createdAt: "desc" },
            take: 80,
          })
        : Promise.resolve([]),
      prisma.customer.findMany({
        where: { isActive: true },
        select: { id: true, code: true, nameAr: true, phone: true },
        orderBy: { createdAt: "desc" },
        take: 80,
      }),
    ]);

    return NextResponse.json({
      success: true,
      sectorCode,
      profile: AGRICULTURE_SECTOR_PROFILES[sectorCode],
      ledgerCostCenterCode: resolveSectorCostCenterCode(sectorCode),
      manifests: dispatchRows.map((d) => ({
        id: d.id,
        dispatchNumber: d.dispatchNumber,
        sectorType: d.sectorType,
        warehouseId: d.warehouseId,
        driverName: d.driverName,
        vehicleInfo: d.vehicleInfo,
        tripStatus: d.tripStatus,
        podNotes: d.podNotes,
        pickedAt: d.pickedAt ? d.pickedAt.toISOString() : null,
        dispatchedAt: d.dispatchedAt ? d.dispatchedAt.toISOString() : null,
        deliveredAt: d.deliveredAt ? d.deliveredAt.toISOString() : null,
        createdAt: d.createdAt.toISOString(),
        manifest: parseDispatchManifestPayload(d.itemsJson),
      })),
      trades: invoiceRows.map((inv) => ({
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        customerId: inv.customerId,
        customerNameAr: inv.customer?.nameAr || "",
        customerPhone: inv.customer?.phone || "",
        totalAmount: Number(inv.totalAmount),
        paidAmount: Number(inv.paidAmount),
        balanceDue: Number(inv.balanceDue),
        status: inv.status,
        notes: inv.notes,
        harvestCycleId: inv.harvestCycleId,
        createdAt: inv.createdAt.toISOString(),
        items: inv.items.map((it) => ({
          id: it.id,
          itemId: it.itemId,
          description: it.description,
          quantity: Number(it.quantity),
          unitPrice: Number(it.unitPrice),
          totalAmount: Number(it.totalAmount),
        })),
      })),
      customers,
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("GET /api/agriculture/trading-dispatch error:", err);
    return jsonError("تعذر تحميل سجل التداول وترحيل السوق للقطاع", 500);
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

      const scope = resolveRequestTenantScope(r);
      const sectorCfg = await getActiveTenantSectorConfig();
      const sectorCode = resolveRequiredSector(body.sectorCode ?? sectorCfg.primarySector);
      assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_trading_dispatch:POST");

      const action = String(body.action || "").trim().toUpperCase();
      if (!action) return jsonError("يرجى تحديد العملية المطلوبة (action)", 400);

      const res = await prisma.$transaction(async (tx) => {
        await ensureYemeniUnitsSeededTx(tx);
        const infra = await ensureSectorInfrastructureProvisionedTx(tx, [sectorCode]);
        const defaultWh = infra.warehouses[0];
        const sectorCc = infra.costCenters[0];
        const profile = AGRICULTURE_SECTOR_PROFILES[sectorCode];

        const requestedProjectId = body.projectId ? String(body.projectId).trim() : null;
        const requestedCycleId = body.harvestCycleId ? String(body.harvestCycleId).trim() : null;
        const requestedHarvestName = body.harvestName ? String(body.harvestName).trim() : null;

        const { cycle: directCycle } = await assertCycleUnlockedTx(
          tx,
          {
            harvestCycleId: requestedCycleId,
            projectId: requestedProjectId,
            harvestName: requestedHarvestName,
          },
          `trading_dispatch:${action}`
        );

        const resolveSectorProject = async () => {
          const pid = directCycle?.projectId || requestedProjectId;
          if (pid) {
            const proj = await tx.project.findUnique({ where: { id: pid } });
            if (!proj) throw new SectorIsolationError("المزرعة / المنشأة المحددة غير موجودة", 404);
            const pMeta = parseFacilityNotesMeta(proj.notes).meta;
            if (pMeta.sectorCode) {
              assertSameSectorIsolation(pMeta.sectorCode, sectorCode, `project:${proj.code}`);
            } else if (proj.costCenterId && proj.costCenterId !== sectorCc.id) {
              throw new SectorIsolationError(
                `SECTOR_ISOLATION_VIOLATION: المنشأة (${proj.code}) خارج قطاع ${sectorCode}`,
                403
              );
            }
            return proj;
          }
          const existing = await tx.project.findFirst({
            where: { costCenterId: sectorCc.id, isActive: true },
            orderBy: { createdAt: "asc" },
          });
          if (existing) return existing;

          const count = await tx.project.count();
          return tx.project.create({
            data: {
              code: `SEC-PRJ-${sectorCode.slice(0, 3)}-${String(count + 1).padStart(3, "0")}`,
              name: `نشاط قطاع ${profile.arName}`,
              nameAr: `نشاط قطاع ${profile.arName}`,
              nameEn: `${profile.enName} Operations`,
              costCenterId: sectorCc.id,
              status: "ACTIVE",
              notes: formatFacilityNotesMeta("نطاق مبيعات وتوريد القطاع", {
                sectorCode,
                facilityKind: SECTOR_DEFAULT_FACILITY_KIND[sectorCode],
              }),
            },
          });
        };

        // ------------------------------------------------------------------
        // 1. EXECUTE_BUYER_TRADE (Bulk / Partial trading across Yemeni units & FEFO lots)
        // ------------------------------------------------------------------
        if (action === "EXECUTE_BUYER_TRADE") {
          const itemId = String(body.itemId || "").trim();
          if (!itemId) return { error: "يرجى تحديد الصنف المطلوب بيعه", status: 400 as const };

          const item = await tx.inventoryItem.findUnique({
            where: { id: itemId },
            include: { baseUnit: true },
          });
          if (!item) return { error: "الصنف غير موجود", status: 404 as const };

          if (isAgricultureSectorCode(item.sectorType)) {
            assertSameSectorIsolation(item.sectorType, sectorCode, `trade_item:${item.sku}`);
          } else {
            return { error: `الصنف (${item.sku}) لا ينتمي لقطاع ${sectorCode}`, status: 400 as const };
          }

          const saleMode =
            String(body.saleMode || "BULK").trim().toUpperCase() === "PARTIAL" ? "PARTIAL" : "BULK";
          const requestedQty = Number(body.quantity || 0);
          const unitCode = String(body.unitCode || profile.defaultUnits[0] || "KG").trim().toUpperCase();
          const targetLotId = body.lotId ? String(body.lotId).trim() : null;

          const rawLots = await tx.inventoryLot.findMany({
            where: {
              itemId: item.id,
              currentQuantity: { gt: 0 },
              ...(targetLotId ? { id: targetLotId } : {}),
            },
            include: { harvestCycle: { select: { id: true, name: true, isLocked: true } } },
            orderBy: [{ receivedDate: "asc" }, { createdAt: "asc" }],
          });

          if (rawLots.length === 0) {
            return { error: "لا توجد دفعات متاحة للبيع لهذا الصنف في القطاع", status: 400 as const };
          }

          const candidates = rawLots.map((l) => {
            const parsed = parseLotGradeMeta(l.grade);
            const lotSector = parsed.meta.sectorCode || sectorCode;
            return {
              raw: l,
              parsed,
              lotId: l.id,
              lotNumber: l.lotNumber,
              sectorCode: lotSector,
              availableBaseQty: Number(l.currentQuantity),
              unitCostPerBaseUnit: Number(l.unitCost || item.wholesalePrice || 0),
              partialMarkupPct: Number(parsed.meta.partialMarkupPct || 0),
              allowsPartial: parsed.meta.allowsPartial !== false,
              harvestedAt: l.receivedDate,
              expiresAt: parsed.meta.expiresAt || null,
              harvestCycleLocked: Boolean(l.harvestCycle?.isLocked),
              harvestCycleName: l.harvestCycle?.name || null,
            };
          });

          let effectiveCustomUnitPrice: number | null =
            body.unitPrice !== undefined && body.unitPrice !== null
              ? Number(body.unitPrice)
              : null;

          if (effectiveCustomUnitPrice === null && body.applyPricingTiers === true) {
            const pricingStore = await readSectorPricingOfferStore(tx, sectorCode);
            const activeOffer = pricingStore.specialOffers.find(
              (o) =>
                o.isActive &&
                ((targetLotId && o.lotId === targetLotId) || o.itemId === item.id)
            );
            const basePricePerBase = Number(candidates[0]?.unitCostPerBaseUnit || item.wholesalePrice || 0);
            if (basePricePerBase > 0) {
              const tierEval = evaluateTieredLotPrice({
                sectorCode,
                saleMode,
                requestedQty,
                unitCode,
                baseUnitPricePerBase: basePricePerBase,
                tiers: pricingStore.tiers,
                clearanceDiscountPct: activeOffer?.discountPct || 0,
              });
              effectiveCustomUnitPrice = tierEval.finalPricePerEnteredUnit;
            }
          }

          let plan;
          try {
            plan = planBulkOrPartialBuyerTrade({
              sectorCode,
              saleMode,
              requestedQty,
              unitCode,
              customUnitPricePerEnteredUnit: effectiveCustomUnitPrice,
              lots: candidates,
            });
          } catch (e) {
            if (e instanceof HarvestCycleLockedError) throw e;
            return { error: e instanceof Error ? e.message : "تعذر تخطيط عملية البيع", status: 400 as const };
          }

          if (plan.shortfallBaseQty > 0.01) {
            return {
              error: `الرصيد المتاح غير كافٍ (${plan.totalAllocatedBaseQty} متاح مقابل ${plan.requestedBaseQty} ${plan.lotBaseUnit})`,
              status: 400 as const,
            };
          }

          const resolvedProject = await resolveSectorProject();
          const candidateById = new Map(candidates.map((c) => [c.lotId, c]));
          let primaryCycleId = directCycle?.id ?? null;

          for (const alloc of plan.allocations) {
            const cand = candidateById.get(alloc.lotId)!;
            if (!primaryCycleId && cand.raw.harvestCycleId) {
              primaryCycleId = cand.raw.harvestCycleId;
            }
            const nextQty = Math.max(0, cand.availableBaseQty - alloc.allocatedBaseQty);
            let nextGrade = cand.raw.grade;
            if (sectorCode === "LIVESTOCK" && cand.parsed.meta.headCount) {
              const prevHeads = Number(cand.parsed.meta.headCount || 1);
              const soldHeads =
                unitCode === "HEAD"
                  ? Math.round(requestedQty * (alloc.allocatedBaseQty / plan.totalAllocatedBaseQty))
                  : cand.availableBaseQty > 0
                  ? Math.round((alloc.allocatedBaseQty / cand.availableBaseQty) * prevHeads)
                  : 0;
              nextGrade = formatLotGradeMeta(cand.parsed.gradeLabel, {
                ...cand.parsed.meta,
                sectorCode: "LIVESTOCK",
                headCount: Math.max(0, prevHeads - soldHeads),
                liveWeightKg: nextQty,
              });
            }

            await tx.inventoryLot.update({
              where: { id: cand.raw.id },
              data: {
                currentQuantity: nextQty,
                grade: nextGrade,
              },
            });

            if (cand.raw.warehouseId) {
              const wh = await tx.warehouse.findUnique({ where: { id: cand.raw.warehouseId } });
              if (wh) {
                const whMeta = parseWarehouseSectorLocation(wh.location, wh.code);
                if (whMeta.sectorCode) {
                  assertSameSectorIsolation(whMeta.sectorCode, sectorCode, `trade_wh:${wh.code}`);
                }
              }
              const bal = await tx.stockBalance.findUnique({
                where: { itemId_warehouseId: { itemId: item.id, warehouseId: cand.raw.warehouseId } },
              });
              if (bal) {
                try {
                  await tx.$executeRaw`SELECT id FROM "StockBalance" WHERE id = ${bal.id} FOR UPDATE`;
                } catch (err) {
                  const msg = err instanceof Error ? err.message : "";
                  if (!/syntax error|near "FOR"|SQLITE/i.test(msg) && process.env.DATABASE_URL?.startsWith("postgres")) throw err;
                }
                await tx.stockBalance.update({
                  where: { id: bal.id },
                  data: { qtyOnHandBase: Math.max(0, dSub(Number(bal.qtyOnHandBase), alloc.allocatedBaseQty, 4)) },
                });
              }
              const uom = await tx.unitOfMeasure.findUnique({ where: { code: unitCode } });
              await tx.stockMovement.create({
                data: {
                  itemId: item.id,
                  warehouseId: cand.raw.warehouseId,
                  movementType: "SALE_OUT",
                  enteredQty: alloc.allocatedBaseQty,
                  enteredUnitId: uom?.id || item.baseUnitId,
                  factorToBase: 1,
                  baseQtyDelta: -alloc.allocatedBaseQty,
                  unitCostBase: Number(cand.raw.unitCost || 0),
                  referenceType: `TRADE_${sectorCode}_${saleMode}`,
                  referenceId: cand.raw.id,
                  costCenterId: sectorCc.id,
                  notes: `[${sectorCode}|${saleMode}] صرف بيع ${alloc.allocatedBaseQty} ${plan.lotBaseUnit} من ${cand.lotNumber}`,
                },
              });
            }
          }

          const buyerName = String(body.buyerName || "عميل سوق مباشر").trim();
          const buyerPhone = body.buyerPhone ? String(body.buyerPhone).trim() : "";
          const customer = await ensureCustomerWithAccountTx(tx, {
            name: buyerName,
            phone: buyerPhone,
            costCenterId: sectorCc.id,
          });

          let immediatePaid = 0;
          let debitAccountId = customer.accountId;
          let treasuryId: string | null = null;
          if (body.immediateCash || body.treasuryId) {
            const tr = body.treasuryId
              ? await tx.treasuryAccount.findUnique({ where: { id: String(body.treasuryId).trim() } })
              : await tx.treasuryAccount.findFirst({
                  where: { isActive: true },
                  orderBy: [{ isDefaultReceipts: "desc" }, { code: "asc" }],
                });
            if (tr && tr.isActive) {
              treasuryId = tr.id;
              if (body.immediateCash) {
                debitAccountId = tr.accountId;
                immediatePaid = plan.totalAmount;
                const trRate = await getExchangeRateToYER(tx, tr.currency, new Date());
                await tx.treasuryAccount.update({
                  where: { id: tr.id },
                  data: {
                    balance: dAdd(Number(tr.balance), dDiv(immediatePaid, trRate, 4), 4),
                    balanceYER: dAdd(Number(tr.balanceYER), immediatePaid, 4),
                  },
                });
              }
            }
          }

          const revenueAcc = await ensurePostableControlAccountTx(tx, "411101", {
            nameAr: "إيرادات مبيعات القطاعات الزراعية والحيوانية",
            nameEn: "Agricultural Sector Sales Revenue",
            type: "REVENUE",
            parentCode: "411100",
          });

          const invNumber = `INV-${sectorCode.slice(0, 3)}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
          const je = await postJournalEntry({
            tx,
            reference: invNumber,
            narrationAr: `بيع ${saleMode === "PARTIAL" ? "تجزئة" : "جملة"} (${sectorCode}) — ${item.nameAr} للعميل ${customer.nameAr}`,
            narrationEn: `${saleMode} Buyer Trade ${invNumber} (${sectorCode})`,
            sourceType: "SALES_INVOICE",
            sourceId: customer.id,
            projectId: resolvedProject.id,
            costCenterId: sectorCc.id,
            createdById: auth.actor.userId ?? undefined,
            skipApprovalCheck: true,
            status: "POSTED",
            lines: [
              {
                accountId: debitAccountId,
                debit: plan.totalAmount,
                projectId: resolvedProject.id,
                harvestCycleId: primaryCycleId,
                costCenterId: sectorCc.id,
                memo: `${invNumber} (${buyerName})`,
              },
              {
                accountId: revenueAcc.id,
                credit: plan.totalAmount,
                projectId: resolvedProject.id,
                harvestCycleId: primaryCycleId,
                costCenterId: sectorCc.id,
                memo: `مبيعات ${profile.arName} — ${requestedQty} ${unitCode}`,
              },
            ],
          });

          const balanceDue = Math.max(0, Math.round((plan.totalAmount - immediatePaid) * 100) / 100);
          const uomRecord = await tx.unitOfMeasure.findUnique({ where: { code: unitCode } });
          const effectiveEnteredUnitPrice =
            requestedQty > 0 ? Math.round((plan.totalAmount / requestedQty) * 100) / 100 : 0;

          const invoice = await tx.salesInvoice.create({
            data: {
              tenantSlug: scope.tenantSlug,
              invoiceNumber: invNumber,
              invoiceType: "INVOICE",
              customerId: customer.id,
              projectId: resolvedProject.id,
              harvestCycleId: primaryCycleId,
              treasuryAccountId: treasuryId,
              revenueAccountCode: revenueAcc.code,
              subTotal: plan.totalAmount,
              totalAmount: plan.totalAmount,
              paidAmount: immediatePaid,
              balanceDue,
              status: balanceDue <= 0.01 ? "PAID" : "POSTED",
              currency: "YER",
              currencyCode: "YER",
              exchangeRate: 1,
              foreignAmount: plan.totalAmount,
              baseAmount: plan.totalAmount,
              journalEntryId: je.id,
              costCenterId: sectorCc.id,
              notes: `[AGRI_TRADE:${sectorCode}|MODE:${saleMode}|UNIT:${unitCode}|BASE_QTY:${plan.totalAllocatedBaseQty}] ${String(body.notes || "")}`.trim(),
              items: {
                create: [
                  {
                    itemId: item.id,
                    warehouseId: defaultWh?.id ?? null,
                    description: `${item.nameAr} (${saleMode === "PARTIAL" ? "تجزئة" : "جملة"} - ${unitCode})`,
                    unitId: uomRecord?.id ?? item.baseUnitId,
                    quantity: requestedQty,
                    unitPrice: effectiveEnteredUnitPrice,
                    netAmount: plan.totalAmount,
                    totalAmount: plan.totalAmount,
                  },
                ],
              },
            },
            include: { items: true },
          });

          await syncPublishedCatalogStockTx(tx).catch(() => null);

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `تنفيذ عملية بيع (${sectorCode} / ${saleMode})`,
            entityReference: invNumber,
            details: `${buyerName} | ${requestedQty} ${unitCode} = ${plan.totalAmount} YER | قيد ${je.entryNumber}`,
          });

          return {
            trade: plan,
            invoice: {
              id: invoice.id,
              invoiceNumber: invoice.invoiceNumber,
              totalAmount: Number(invoice.totalAmount),
              balanceDue: Number(invoice.balanceDue),
              status: invoice.status,
              customerNameAr: customer.nameAr,
            },
            journalEntry: { id: je.id, entryNumber: je.entryNumber },
          };
        }

        // ------------------------------------------------------------------
        // 2. CREATE_DISPATCH_MANIFEST (Field / Well / Pen / Chiller -> Market Dispatch)
        // ------------------------------------------------------------------
        if (action === "CREATE_DISPATCH_MANIFEST") {
          const originKindRaw = String(body.originKind || "FIELD_PLOT").trim().toUpperCase();
          const originKind: DispatchOriginKind = (
            ["FIELD_PLOT", "WELL_UNIT", "LIVESTOCK_PEN", "MILK_INTAKE_TANK", "SECTOR_WAREHOUSE"].includes(
              originKindRaw
            )
              ? originKindRaw
              : "FIELD_PLOT"
          ) as DispatchOriginKind;

          const destKindRaw = String(body.destinationKind || "CENTRAL_MARKET").trim().toUpperCase();
          const destinationKind: DispatchDestinationKind = (
            ["CENTRAL_MARKET", "REGIONAL_SOUQ", "COLD_STORAGE_HUB", "DAIRY_PLANT", "BUYER_DIRECT"].includes(
              destKindRaw
            )
              ? destKindRaw
              : "CENTRAL_MARKET"
          ) as DispatchDestinationKind;

          const destinationMarketAr = String(
            body.destinationMarketAr || body.destination || "سوق القطاع المركزي"
          ).trim();
          const driverName = String(body.driverName || "").trim();
          const vehicleInfo = String(body.vehicleInfo || "").trim();

          const rawLines = Array.isArray(body.lines)
            ? (body.lines as Array<Record<string, unknown>>)
            : body.itemNameAr
            ? [
                {
                  lotId: body.lotId,
                  itemId: body.itemId,
                  itemNameAr: body.itemNameAr,
                  quantity: body.quantity,
                  unitCode: body.unitCode || profile.defaultUnits[0] || "KG",
                  gradeLabel: body.gradeLabel,
                },
              ]
            : [];

          const parsedLines: DispatchManifestLinePayload[] = [];
          for (const raw of rawLines) {
            const lotId = raw.lotId ? String(raw.lotId).trim() : null;
            const lineItemId = raw.itemId ? String(raw.itemId).trim() : null;
            let resolvedItemName = String(raw.itemNameAr || "").trim();
            let resolvedLotNumber: string | null = null;
            const lineUnit = String(raw.unitCode || profile.defaultUnits[0] || "KG").trim().toUpperCase();
            const lineQty = Number(raw.quantity || 0);

            if (lotId) {
              const lot = await tx.inventoryLot.findUnique({
                where: { id: lotId },
                include: { harvestCycle: { select: { id: true, name: true, isLocked: true } } },
              });
              if (!lot) return { error: `الدفعة المحددة غير موجودة: ${lotId}`, status: 404 as const };
              if (lot.harvestCycle?.isLocked) {
                throw new HarvestCycleLockedError(
                  `HARVEST_LOCKED (dispatch_lot:${lot.lotNumber}): الدورة مقفلة`
                );
              }
              const lMeta = parseLotGradeMeta(lot.grade).meta;
              if (lMeta.sectorCode) {
                assertSameSectorIsolation(lMeta.sectorCode, sectorCode, `dispatch_lot:${lot.lotNumber}`);
              }
              resolvedLotNumber = lot.lotNumber;
              if (body.deductStockOnDispatch && lot.warehouseId && lot.itemId) {
                const lotBase = sectorCode === "DAIRY" ? "LITER" : "KG";
                const deductBase =
                  lineUnit === lotBase ? lineQty : convertBetweenAgriUnits(lineQty, lineUnit, lotBase);
                if (Number(lot.currentQuantity) < deductBase) {
                  return { error: `الكمية المتاحة في الدفعة ${lot.lotNumber} أقل من المطلوب ترحيله`, status: 400 as const };
                }
                await tx.inventoryLot.update({
                  where: { id: lot.id },
                  data: { currentQuantity: Math.max(0, Number(lot.currentQuantity) - deductBase) },
                });
                const bal = await tx.stockBalance.findUnique({
                  where: { itemId_warehouseId: { itemId: lot.itemId, warehouseId: lot.warehouseId } },
                });
                if (bal) {
                  try {
                    await tx.$executeRaw`SELECT id FROM "StockBalance" WHERE id = ${bal.id} FOR UPDATE`;
                  } catch (err) {
                    const msg = err instanceof Error ? err.message : "";
                    if (!/syntax error|near "FOR"|SQLITE/i.test(msg) && process.env.DATABASE_URL?.startsWith("postgres")) throw err;
                  }
                  await tx.stockBalance.update({
                    where: { id: bal.id },
                    data: { qtyOnHandBase: Math.max(0, dSub(Number(bal.qtyOnHandBase), deductBase, 4)) },
                  });
                }
              }
            }

            if (lineItemId) {
              const it = await tx.inventoryItem.findUnique({ where: { id: lineItemId } });
              if (!it) return { error: "الصنف غير موجود", status: 404 as const };
              if (isAgricultureSectorCode(it.sectorType)) {
                assertSameSectorIsolation(it.sectorType, sectorCode, `dispatch_item:${it.sku}`);
              }
              if (!resolvedItemName) resolvedItemName = it.nameAr;
            }

            parsedLines.push({
              lotId,
              lotNumber: resolvedLotNumber,
              itemId: lineItemId,
              itemNameAr: resolvedItemName || `${profile.arName} — شحنة`,
              quantity: lineQty,
              unitCode: lineUnit,
              gradeLabel: raw.gradeLabel ? String(raw.gradeLabel) : undefined,
            });
          }

          try {
            validateDispatchManifestInput({
              sectorCode,
              destinationMarketAr,
              driverName,
              lines: parsedLines,
              cycleIsLocked: Boolean(directCycle?.isLocked),
              cycleName: directCycle?.name || undefined,
            });
          } catch (e) {
            if (e instanceof HarvestCycleLockedError) throw e;
            return { error: e instanceof Error ? e.message : "بيانات بيان الترحيل غير مكتملة", status: 400 as const };
          }

          const resolvedProject = requestedProjectId || directCycle ? await resolveSectorProject() : null;
          let warehouseId = body.warehouseId ? String(body.warehouseId).trim() : defaultWh?.id || null;
          if (warehouseId) {
            const wh = await tx.warehouse.findUnique({ where: { id: warehouseId } });
            if (!wh) return { error: "المستودع المحدد غير موجود", status: 404 as const };
            const whMeta = parseWarehouseSectorLocation(wh.location, wh.code);
            if (whMeta.sectorCode) {
              assertSameSectorIsolation(whMeta.sectorCode, sectorCode, `dispatch_wh:${wh.code}`);
            }
            warehouseId = wh.id;
          }

          const initialStatusRaw = String(body.tripStatus || "PENDING_PICK").trim().toUpperCase() as DispatchManifestStatus;
          const initialStatus: DispatchManifestStatus = VALID_DISPATCH_STATUSES.has(initialStatusRaw)
            ? initialStatusRaw
            : "PENDING_PICK";

          const dispatchNumber = `DSP-${sectorCode.slice(0, 3)}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
          const payloadStr = serializeDispatchManifestPayload({
            sectorCode,
            originKind,
            destinationKind,
            destinationMarketAr,
            projectId: resolvedProject?.id ?? null,
            subProjectId: body.subProjectId ? String(body.subProjectId).trim() : null,
            harvestCycleId: directCycle?.id ?? requestedCycleId ?? null,
            harvestName: directCycle?.name ?? requestedHarvestName ?? null,
            producerId: body.producerId ? String(body.producerId).trim() : null,
            climateType: body.climateType ? (String(body.climateType).trim().toUpperCase() as never) : profile.allowedStorageClimates[0],
            chillerTempC:
              body.chillerTempC !== undefined && body.chillerTempC !== null
                ? Number(body.chillerTempC)
                : null,
            headCount:
              body.headCount !== undefined && body.headCount !== null ? Number(body.headCount) : null,
            liveWeightKg:
              body.liveWeightKg !== undefined && body.liveWeightKg !== null
                ? Number(body.liveWeightKg)
                : null,
            litersDispatched:
              body.litersDispatched !== undefined && body.litersDispatched !== null
                ? Number(body.litersDispatched)
                : null,
            deductedStock: Boolean(body.deductStockOnDispatch),
            lines: parsedLines,
          });

          const created = await tx.commercialDispatchOrder.create({
            data: {
              dispatchNumber,
              sectorType: sectorCode,
              warehouseId,
              driverName,
              vehicleInfo: vehicleInfo || null,
              tripStatus: initialStatus,
              podNotes: body.podNotes ? String(body.podNotes).trim() : null,
              pickedAt: initialStatus !== "PENDING_PICK" ? new Date() : null,
              dispatchedAt: initialStatus === "IN_TRANSIT" || initialStatus === "DELIVERED" ? new Date() : null,
              deliveredAt: initialStatus === "DELIVERED" || initialStatus === "MARKET_RECEIVED" ? new Date() : null,
              itemsJson: payloadStr,
              createdById: auth.actor.userId ?? null,
              createdByName: auth.actor.userDisplay,
            },
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `إنشاء بيان ترحيل للسوق (${sectorCode})`,
            entityReference: dispatchNumber,
            details: `${originKind} -> ${destinationMarketAr} | سائق: ${driverName} | ${parsedLines.length} بند`,
          });

          return {
            manifest: {
              ...created,
              manifest: parseDispatchManifestPayload(created.itemsJson),
            },
          };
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
      console.error("POST /api/agriculture/trading-dispatch error:", err);
      return jsonError("تعذر تنفيذ عملية التداول أو الترحيل", 500);
    }
  }, { failClosed: true });
});

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "inventory",
      action: "edit",
    });
    if (!auth.ok) return auth.response;

    const sectorCfg = await getActiveTenantSectorConfig();
    const sectorCode = resolveRequiredSector(body.sectorCode ?? sectorCfg.primarySector);
    assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_trading_dispatch:PATCH");

    const id = body.id ? String(body.id).trim() : "";
    const dispatchNumber = body.dispatchNumber ? String(body.dispatchNumber).trim() : "";
    if (!id && !dispatchNumber) {
      return jsonError("يرجى تحديد معرف بيان الترحيل (id أو dispatchNumber)", 400);
    }

    const res = await prisma.$transaction(async (tx) => {
      const existing = id
        ? await tx.commercialDispatchOrder.findUnique({ where: { id } })
        : await tx.commercialDispatchOrder.findUnique({ where: { dispatchNumber } });
      if (!existing) return { error: "بيان الترحيل غير موجود", status: 404 as const };

      if (isAgricultureSectorCode(existing.sectorType)) {
        assertSameSectorIsolation(existing.sectorType, sectorCode, `dispatch:${existing.dispatchNumber}`);
      } else {
        throw new SectorIsolationError(
          `SECTOR_ISOLATION_VIOLATION: بيان الترحيل (${existing.dispatchNumber}) لا ينتمي لقطاع ${sectorCode}`,
          403
        );
      }

      const payload = parseDispatchManifestPayload(existing.itemsJson);
      await assertCycleUnlockedTx(
        tx,
        {
          harvestCycleId:
            (body.harvestCycleId ? String(body.harvestCycleId).trim() : null) ||
            payload?.harvestCycleId ||
            null,
          projectId: payload?.projectId || null,
          harvestName: payload?.harvestName || null,
        },
        `patch_dispatch:${existing.dispatchNumber}`
      );

      if (payload?.lines) {
        for (const l of payload.lines) {
          if (l.lotId) {
            const lot = await tx.inventoryLot.findUnique({
              where: { id: l.lotId },
              select: { harvestCycleId: true },
            });
            if (lot?.harvestCycleId) {
              await assertCycleUnlockedTx(
                tx,
                { harvestCycleId: lot.harvestCycleId },
                `patch_dispatch_lot:${l.lotId}`
              );
            }
          }
        }
      }

      const nextStatusRaw = String(body.tripStatus || existing.tripStatus).trim().toUpperCase() as DispatchManifestStatus;
      if (!VALID_DISPATCH_STATUSES.has(nextStatusRaw)) {
        return { error: `حالة ترحيل غير صالحة: ${nextStatusRaw}`, status: 400 as const };
      }

      const nextPayload = payload
        ? serializeDispatchManifestPayload({
            ...payload,
            ...(body.chillerTempC !== undefined ? { chillerTempC: Number(body.chillerTempC) } : {}),
            ...(body.destinationMarketAr
              ? { destinationMarketAr: String(body.destinationMarketAr).trim() }
              : {}),
          })
        : existing.itemsJson;

      const updated = await tx.commercialDispatchOrder.update({
        where: { id: existing.id },
        data: {
          tripStatus: nextStatusRaw,
          ...(body.podNotes !== undefined ? { podNotes: body.podNotes ? String(body.podNotes).trim() : null } : {}),
          ...(body.driverName ? { driverName: String(body.driverName).trim() } : {}),
          ...(body.vehicleInfo !== undefined ? { vehicleInfo: body.vehicleInfo ? String(body.vehicleInfo).trim() : null } : {}),
          ...(nextStatusRaw === "IN_TRANSIT" && !existing.dispatchedAt ? { dispatchedAt: new Date() } : {}),
          ...((nextStatusRaw === "DELIVERED" || nextStatusRaw === "MARKET_RECEIVED") && !existing.deliveredAt
            ? { deliveredAt: new Date() }
            : {}),
          itemsJson: nextPayload,
        },
      });

      await appendAuditLogTx(tx, {
        ...auth.actor,
        actionType: `تحديث حالة بيان الترحيل (${sectorCode})`,
        entityReference: updated.dispatchNumber,
        details: `${existing.tripStatus} -> ${updated.tripStatus}`,
      });

      return {
        manifest: {
          ...updated,
          manifest: parseDispatchManifestPayload(updated.itemsJson),
        },
      };
    });

    if (res && typeof res === "object" && "error" in res && res.error) {
      return jsonError(String(res.error), (res as { status?: number }).status || 400);
    }

    return NextResponse.json({ success: true, sectorCode, ...res });
  } catch (err) {
    if (err instanceof HarvestCycleLockedError || isHarvestLockedErrorLike(err)) {
      return lockedError();
    }
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("PATCH /api/agriculture/trading-dispatch error:", err);
    return jsonError("تعذر تحديث حالة بيان الترحيل", 500);
  }
});
