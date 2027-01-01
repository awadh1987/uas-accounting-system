import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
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
import { dAdd, dDiv, dSub, dSum, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import {
  AGRICULTURE_SECTOR_PROFILES,
  assertInternalSectorAccess,
  assertSameSectorIsolation,
  isAgricultureSectorCode,
  parseLotGradeMeta,
  resolveSectorCostCenterCode,
  SectorIsolationError,
  type AgricultureSectorCode,
} from "@/lib/agriculture/agriSectorEngine";
import {
  formatFacilityNotesMeta,
  HarvestCycleLockedError,
  parseProducerAddressMeta,
  SECTOR_DEFAULT_FACILITY_KIND,
} from "@/lib/agriculture/agriPhase2Engine";
import {
  calculateClaimFinancialImpact,
  type ClaimDisposition,
  type ClaimType,
} from "@/lib/agriculture/agriPhase3Engine";
import {
  assertCycleUnlockedTx,
  ensurePostableControlAccountTx,
  ensureSectorInfrastructureProvisionedTx,
  ensureYemeniUnitsSeededTx,
  getActiveTenantSectorConfig,
  isHarvestLockedErrorLike,
} from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

interface StoredClaimRecord {
  id: string;
  claimNumber: string;
  sectorCode: AgricultureSectorCode;
  claimType: ClaimType;
  counterpartyKind: "BUYER" | "PRODUCER";
  counterpartyId: string;
  counterpartyNameAr: string;
  unitCode: string;
  claimedQty: number;
  claimedBaseQty: number;
  approvedAmount: number;
  disposition: ClaimDisposition;
  accountingAction: "ISSUE_SALES_CREDIT_NOTE" | "ISSUE_VENDOR_DEBIT_NOTE";
  documentId: string | null;
  documentNumber: string | null;
  journalEntryId: string | null;
  lotId: string | null;
  reasonAr: string;
  createdAt: string;
}

interface SectorClaimsStore {
  claims: StoredClaimRecord[];
}

function resolveRequiredSector(raw: unknown): AgricultureSectorCode {
  const s = String(raw || "").trim().toUpperCase();
  if (!isAgricultureSectorCode(s)) {
    throw new SectorIsolationError(`رمز القطاع الزراعي غير صالح: ${s || "EMPTY"}`, 400);
  }
  return s;
}

function claimsStoreId(sectorCode: AgricultureSectorCode): string {
  return `agri_p3_claims_${sectorCode.toLowerCase()}`;
}

async function readSectorClaimsStore(
  db: Prisma.TransactionClient | typeof prisma,
  sectorCode: AgricultureSectorCode
): Promise<SectorClaimsStore> {
  const row = await db.tenantIntegrationSetting
    .findUnique({ where: { id: claimsStoreId(sectorCode) } })
    .catch(() => null);
  if (!row?.configJson) return { claims: [] };
  try {
    const parsed = JSON.parse(row.configJson) as Partial<SectorClaimsStore>;
    return { claims: Array.isArray(parsed.claims) ? parsed.claims : [] };
  } catch {
    return { claims: [] };
  }
}

async function lockRowForUpdateIfPostgres(
  tx: Prisma.TransactionClient,
  table: "TenantIntegrationSetting" | "SalesInvoice" | "VendorBill" | "InventoryLot" | "TreasuryAccount",
  id: string
): Promise<void> {
  if (!id) return;
  const dbUrl = (process.env.DATABASE_URL || "").trim().toLowerCase();
  if (!dbUrl.startsWith("postgres")) return;
  await tx.$executeRawUnsafe(`SELECT id FROM "${table}" WHERE id = $1 FOR UPDATE`, id);
}

async function writeSectorClaimsStoreTx(
  tx: Prisma.TransactionClient,
  sectorCode: AgricultureSectorCode,
  store: SectorClaimsStore
) {
  await tx.tenantIntegrationSetting.upsert({
    where: { id: claimsStoreId(sectorCode) },
    update: { configJson: JSON.stringify(store), isActive: true },
    create: {
      id: claimsStoreId(sectorCode),
      provider: "AGRI_PHASE3_CLAIMS",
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
    assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_claims_returns:GET");

    const store = await readSectorClaimsStore(prisma, sectorCode);
    const claims = store.claims.filter((c) => c.sectorCode === sectorCode);

    const summary = claims.reduce(
      (acc, c) => {
        if (c.counterpartyKind === "BUYER") acc.totalBuyerRefundsAndCredits += c.approvedAmount;
        else acc.totalProducerDeductions += c.approvedAmount;
        if (c.disposition === "RESTOCK_SALABLE") acc.totalRestockedBaseQty += c.claimedBaseQty;
        if (c.disposition === "WRITE_OFF_LOSS") acc.totalWrittenOffBaseQty += c.claimedBaseQty;
        return acc;
      },
      {
        totalBuyerRefundsAndCredits: 0,
        totalProducerDeductions: 0,
        totalRestockedBaseQty: 0,
        totalWrittenOffBaseQty: 0,
      }
    );

    return NextResponse.json({
      success: true,
      sectorCode,
      profile: AGRICULTURE_SECTOR_PROFILES[sectorCode],
      ledgerCostCenterCode: resolveSectorCostCenterCode(sectorCode),
      claims: claims.slice().reverse(),
      summary,
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("GET /api/agriculture/claims-returns error:", err);
    return jsonError("تعذر تحميل سجل المرتجعات والمطالبات", 500);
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
      assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_claims_returns:POST");

      const action = String(body.action || "").trim().toUpperCase();
      if (!action) return jsonError("يرجى تحديد نوع المعالجة (action)", 400);

      const res = await prisma.$transaction(async (tx) => {
        await ensureYemeniUnitsSeededTx(tx);
        const infra = await ensureSectorInfrastructureProvisionedTx(tx, [sectorCode]);
        const defaultWh = infra.warehouses[0];
        const sectorCc = infra.costCenters[0];
        const profile = AGRICULTURE_SECTOR_PROFILES[sectorCode];

        const requestedCycleId = body.harvestCycleId ? String(body.harvestCycleId).trim() : null;
        const requestedProjectId = body.projectId ? String(body.projectId).trim() : null;
        const requestedHarvestName = body.harvestName ? String(body.harvestName).trim() : null;

        const { cycle: directCycle } = await assertCycleUnlockedTx(
          tx,
          {
            harvestCycleId: requestedCycleId,
            projectId: requestedProjectId,
            harvestName: requestedHarvestName,
          },
          `claims:${action}`
        );

        const ensureSectorProject = async () => {
          const pid = directCycle?.projectId || requestedProjectId;
          if (pid) {
            const p = await tx.project.findUnique({ where: { id: pid } });
            if (p) return p;
          }
          const existing = await tx.project.findFirst({
            where: { costCenterId: sectorCc.id, isActive: true },
            orderBy: { createdAt: "asc" },
          });
          if (existing) return existing;
          const cnt = await tx.project.count();
          return tx.project.create({
            data: {
              code: `CLM-PRJ-${sectorCode.slice(0, 3)}-${String(cnt + 1).padStart(3, "0")}`,
              name: `مطالبات ومرتجعات ${profile.arName}`,
              nameAr: `مطالبات ومرتجعات ${profile.arName}`,
              nameEn: `${profile.enName} Claims`,
              costCenterId: sectorCc.id,
              status: "ACTIVE",
              notes: formatFacilityNotesMeta("نطاق مرتجعات ومطالبات القطاع", {
                sectorCode,
                facilityKind: SECTOR_DEFAULT_FACILITY_KIND[sectorCode],
              }),
            },
          });
        };

        const lotId = body.lotId ? String(body.lotId).trim() : null;
        let lotRecord = null;
        if (lotId) {
          lotRecord = await tx.inventoryLot.findUnique({ where: { id: lotId } });
          if (!lotRecord) return { error: "الدفعة المحددة غير موجودة", status: 404 as const };
          if (lotRecord.harvestCycleId) {
            await assertCycleUnlockedTx(
              tx,
              { harvestCycleId: lotRecord.harvestCycleId },
              `claims_lot:${lotRecord.lotNumber}`
            );
          }
          const lMeta = parseLotGradeMeta(lotRecord.grade).meta;
          if (lMeta.sectorCode) {
            assertSameSectorIsolation(lMeta.sectorCode, sectorCode, `claim_lot:${lotRecord.lotNumber}`);
          }
        }

        const itemId = body.itemId ? String(body.itemId).trim() : lotRecord?.itemId || null;
        let itemRecord = null;
        if (itemId) {
          itemRecord = await tx.inventoryItem.findUnique({ where: { id: itemId } });
          if (!itemRecord) return { error: "الصنف المحدد غير موجود", status: 404 as const };
          if (isAgricultureSectorCode(itemRecord.sectorType)) {
            assertSameSectorIsolation(itemRecord.sectorType, sectorCode, `claim_item:${itemRecord.sku}`);
          }
        }

        const claimsStore = await readSectorClaimsStore(tx, sectorCode);
        await lockRowForUpdateIfPostgres(tx, "TenantIntegrationSetting", claimsStoreId(sectorCode));
        const reasonAr = String(body.reasonAr || "مطالبة جودة / وزن / مرتجع").trim();
        const unitCode = String(body.unitCode || profile.defaultUnits[0] || "KG").trim().toUpperCase();
        const claimedQty = Number(body.claimedQty ?? body.quantity ?? 0);
        const unitPrice = Number(body.unitPrice || itemRecord?.wholesalePrice || lotRecord?.unitCost || 0);

        // ------------------------------------------------------------------
        // 1. PROCESS_BUYER_CLAIM_OR_RETURN (Sales Credit Note / Cash Refund)
        // ------------------------------------------------------------------
        if (action === "PROCESS_BUYER_CLAIM_OR_RETURN") {
          const originalInvoiceId = body.originalInvoiceId ? String(body.originalInvoiceId).trim() : null;
          if (originalInvoiceId) {
            await lockRowForUpdateIfPostgres(tx, "SalesInvoice", originalInvoiceId);
          }
          const originalInvoice = originalInvoiceId
            ? await tx.salesInvoice.findUnique({
                where: { id: originalInvoiceId },
                include: { customer: true },
              })
            : null;
          if (originalInvoiceId && !originalInvoice) {
            return { error: "الفاتورة الأصلية غير موجودة", status: 404 as const };
          }
          if (originalInvoice && originalInvoice.status === "VOIDED") {
            return { error: "لا يمكن تسجيل مطالبة أو مرتجع على فاتورة ملغاة", status: 409 as const };
          }
          if (originalInvoice?.harvestCycleId) {
            await assertCycleUnlockedTx(
              tx,
              { harvestCycleId: originalInvoice.harvestCycleId },
              `buyer_claim_inv:${originalInvoice.invoiceNumber}`
            );
          }
          if (originalInvoice?.costCenterId && originalInvoice.costCenterId !== sectorCc.id) {
            throw new SectorIsolationError(
              `SECTOR_ISOLATION_VIOLATION: الفاتورة (${originalInvoice.invoiceNumber}) خارج قطاع ${sectorCode}`,
              403
            );
          }

          let remainingInvoiceRefundable: number | null = null;
          if (originalInvoice) {
            const priorCredits = await tx.salesInvoice.findMany({
              where: {
                originalInvoiceId: originalInvoice.id,
                invoiceType: "CREDIT_NOTE",
                status: { not: "VOIDED" },
              },
              select: { totalAmount: true },
            });
            const alreadyRefunded = dSum(priorCredits.map((c) => toDecimalNumber(c.totalAmount, 0)), 4);
            remainingInvoiceRefundable = Math.max(0, dSub(toDecimalNumber(originalInvoice.totalAmount, 0), alreadyRefunded, 4));
            if (remainingInvoiceRefundable <= 0.0001) {
              return { error: "REFUND_CAP_REACHED: تم استنفاد كامل قيمة الفاتورة في مطالبات/مرتجعات سابقة", status: 409 as const };
            }
          }

          const claimTypeRaw = String(body.claimType || "BUYER_SALES_RETURN").trim().toUpperCase();
          const claimType: ClaimType = (
            [
              "PRODUCE_REJECTION",
              "BUYER_SALES_RETURN",
              "WEIGHT_SHORTAGE_CLAIM",
              "QUALITY_SPOILAGE_CLAIM",
              "LIVESTOCK_MORTALITY_CLAIM",
            ].includes(claimTypeRaw)
              ? claimTypeRaw
              : "BUYER_SALES_RETURN"
          ) as ClaimType;

          const dispositionRaw = body.disposition ? String(body.disposition).trim().toUpperCase() : undefined;
          const calc = calculateClaimFinancialImpact({
            sectorCode,
            claimType,
            counterpartyKind: "BUYER",
            claimedQty,
            unitCode,
            unitPricePerEnteredUnit: unitPrice,
            explicitClaimAmount:
              body.claimAmount !== undefined && body.claimAmount !== null
                ? Number(body.claimAmount)
                : null,
            maxDocumentAmount: remainingInvoiceRefundable,
            disposition: dispositionRaw as ClaimDisposition | undefined,
          });
          if (remainingInvoiceRefundable !== null && calc.approvedAmount > dAdd(remainingInvoiceRefundable, 0.0001, 4)) {
            return {
              error: `REFUND_EXCEEDS_REMAINING_INVOICE_BALANCE: المبلغ المعتمد (${calc.approvedAmount}) يتجاوز المتبقي القابل للاسترداد (${remainingInvoiceRefundable})`,
              status: 409 as const,
            };
          }

          const customer = originalInvoice?.customer
            ? originalInvoice.customer
            : await ensureCustomerWithAccountTx(tx, {
                name: String(body.buyerName || "عميل مرتجع/مطالبة"),
                phone: body.buyerPhone ? String(body.buyerPhone) : "",
                costCenterId: sectorCc.id,
              });

          // Inventory adjustment (atomic conditional updateMany guards against concurrent over-restock / double write-off)
          if (lotRecord && calc.restockBaseQty > 0) {
            await lockRowForUpdateIfPostgres(tx, "InventoryLot", lotRecord.id);
            const freshLot = await tx.inventoryLot.findUnique({ where: { id: lotRecord.id } });
            if (!freshLot) {
              return { error: "CONCURRENT_LOT_CONFLICT: الدفعة غير متوفرة", status: 409 as const };
            }
            const maxRestockable = Math.max(
              0,
              dSub(toDecimalNumber(freshLot.initialQuantity, 0), toDecimalNumber(freshLot.currentQuantity, 0), 4)
            );
            if (maxRestockable > 0 && calc.restockBaseQty > dAdd(maxRestockable, 0.0001, 4)) {
              return {
                error: `RESTOCK_EXCEEDS_DISPATCHED_QTY: كمية الإرجاع (${calc.restockBaseQty}) تتجاوز الكمية المصرّفة من الدفعة (${maxRestockable})`,
                status: 409 as const,
              };
            }
            const restockClaim = await tx.inventoryLot.updateMany({
              where: {
                id: freshLot.id,
                currentQuantity: freshLot.currentQuantity,
              },
              data: {
                currentQuantity: { increment: round4Decimal(calc.restockBaseQty) },
              },
            });
            if (restockClaim.count !== 1) {
              return { error: "CONCURRENT_LOT_STOCK_CONFLICT: تعذر تحديث رصيد الدفعة لتعديل متزامن", status: 409 as const };
            }
            if (freshLot.itemId && freshLot.warehouseId) {
              await tx.stockBalance.updateMany({
                where: { itemId: freshLot.itemId, warehouseId: freshLot.warehouseId },
                data: { qtyOnHandBase: { increment: round4Decimal(calc.restockBaseQty) } },
              });
              await tx.stockMovement.create({
                data: {
                  itemId: freshLot.itemId,
                  warehouseId: freshLot.warehouseId,
                  movementType: "ADJUSTMENT_IN",
                  enteredQty: calc.restockBaseQty,
                  enteredUnitId: itemRecord?.baseUnitId || (await tx.unitOfMeasure.findFirstOrThrow()).id,
                  factorToBase: 1,
                  baseQtyDelta: calc.restockBaseQty,
                  unitCostBase: Number(freshLot.unitCost || 0),
                  referenceType: `CLAIM_RESTOCK_${sectorCode}`,
                  referenceId: freshLot.id,
                  costCenterId: sectorCc.id,
                  notes: `مرتجع مبيعات صالح لإعادة البيع (${reasonAr})`,
                },
              });
            }
          } else if (lotRecord && calc.writeOffBaseQty > 0 && body.deductFromLotStock) {
            await lockRowForUpdateIfPostgres(tx, "InventoryLot", lotRecord.id);
            const freshLot = await tx.inventoryLot.findUnique({ where: { id: lotRecord.id } });
            if (!freshLot) {
              return { error: "CONCURRENT_LOT_CONFLICT: الدفعة غير متوفرة", status: 409 as const };
            }
            const deductQty = round4Decimal(
              Math.min(toDecimalNumber(freshLot.currentQuantity, 0), calc.writeOffBaseQty)
            );
            if (deductQty > 0) {
              const writeOffClaim = await tx.inventoryLot.updateMany({
                where: {
                  id: freshLot.id,
                  currentQuantity: { gte: deductQty },
                },
                data: {
                  currentQuantity: { decrement: deductQty },
                  shrinkageCount: { increment: deductQty },
                },
              });
              if (writeOffClaim.count !== 1) {
                return { error: "CONCURRENT_LOT_STOCK_CONFLICT: الكمية المتاحة في الدفعة غير كافية أو تغيرت بالتزامن", status: 409 as const };
              }
            }
          }

          const revenueAcc = await ensurePostableControlAccountTx(tx, "411101", {
            nameAr: "إيرادات مبيعات القطاعات الزراعية",
            nameEn: "Agricultural Sector Sales Revenue",
            type: "REVENUE",
            parentCode: "411100",
          });

          const settlementMode =
            String(body.settlementMode || "INVOICE_DEDUCTION").trim().toUpperCase() === "CASH_REFUND"
              ? "CASH_REFUND"
              : "INVOICE_DEDUCTION";

          let creditAccountId = customer.accountId;
          let treasuryId: string | null = null;
          if (settlementMode === "CASH_REFUND") {
            const tr = body.treasuryId
              ? await tx.treasuryAccount.findUnique({ where: { id: String(body.treasuryId).trim() } })
              : await tx.treasuryAccount.findFirst({
                  where: { isActive: true },
                  orderBy: [{ isDefaultPayments: "desc" }, { code: "asc" }],
                });
            if (tr && tr.isActive) {
              await lockRowForUpdateIfPostgres(tx, "TreasuryAccount", tr.id);
              const freshTr = await tx.treasuryAccount.findUnique({ where: { id: tr.id } });
              if (!freshTr || !freshTr.isActive) {
                return { error: "CONCURRENT_TREASURY_CONFLICT: الخزينة غير نشطة", status: 409 as const };
              }
              treasuryId = freshTr.id;
              creditAccountId = freshTr.accountId;
              const trRate = await getExchangeRateToYER(tx, freshTr.currency, new Date());
              const nextBal = dSub(toDecimalNumber(freshTr.balance, 0), dDiv(calc.approvedAmount, trRate, 4), 4);
              const nextBalYer = dSub(toDecimalNumber(freshTr.balanceYER, 0), calc.approvedAmount, 4);
              const trClaim = await tx.treasuryAccount.updateMany({
                where: {
                  id: freshTr.id,
                  isActive: true,
                  balance: freshTr.balance,
                  balanceYER: freshTr.balanceYER,
                },
                data: {
                  balance: nextBal,
                  balanceYER: nextBalYer,
                },
              });
              if (trClaim.count !== 1) {
                return { error: "CONCURRENT_TREASURY_CONFLICT: تغير رصيد الخزينة بسبب عملية متزامنة", status: 409 as const };
              }
            }
          }

          if (settlementMode === "INVOICE_DEDUCTION" && originalInvoice && calc.approvedAmount > 0) {
            const currentBalDue = toDecimalNumber(originalInvoice.balanceDue, 0);
            if (calc.approvedAmount > dAdd(currentBalDue, 0.0001, 4)) {
              return {
                error: `DEDUCTION_EXCEEDS_BALANCE_DUE: مبلغ الحسم (${calc.approvedAmount}) يتجاوز الرصيد المستحق على الفاتورة (${currentBalDue})`,
                status: 409 as const,
              };
            }
            const newBal = Math.max(0, dSub(currentBalDue, calc.approvedAmount, 4));
            const invClaim = await tx.salesInvoice.updateMany({
              where: {
                id: originalInvoice.id,
                balanceDue: originalInvoice.balanceDue,
                status: { not: "VOIDED" },
              },
              data: {
                balanceDue: newBal,
                status: newBal <= 0.01 ? "PAID" : originalInvoice.status,
              },
            });
            if (invClaim.count !== 1) {
              return { error: "CONCURRENT_INVOICE_CLAIM_CONFLICT: تم تعديل الفاتورة بواسطة طلب متزامن", status: 409 as const };
            }
          }

          const resolvedProject = await ensureSectorProject();
          const claimNum = `CLM-BYR-${sectorCode.slice(0, 3)}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

          const je =
            calc.approvedAmount > 0
              ? await postJournalEntry({
                  tx,
                  reference: claimNum,
                  narrationAr: `إشعار دائن / مرتجع مشتري (${sectorCode}) — ${customer.nameAr}: ${reasonAr}`,
                  narrationEn: `Buyer Credit Claim ${claimNum} (${sectorCode})`,
                  sourceType: "SALES_INVOICE",
                  sourceId: customer.id,
                  projectId: resolvedProject.id,
                  costCenterId: sectorCc.id,
                  createdById: auth.actor.userId ?? undefined,
                  skipApprovalCheck: true,
                  status: "POSTED",
                  lines: [
                    {
                      accountId: revenueAcc.id,
                      debit: calc.approvedAmount,
                      projectId: resolvedProject.id,
                      harvestCycleId: directCycle?.id ?? originalInvoice?.harvestCycleId ?? null,
                      costCenterId: sectorCc.id,
                      memo: `عكس إيراد (${claimType}) — ${claimNum}`,
                    },
                    {
                      accountId: creditAccountId,
                      credit: calc.approvedAmount,
                      projectId: resolvedProject.id,
                      harvestCycleId: directCycle?.id ?? originalInvoice?.harvestCycleId ?? null,
                      costCenterId: sectorCc.id,
                      memo:
                        settlementMode === "CASH_REFUND"
                          ? `رد نقدي للمشتري ${customer.nameAr}`
                          : `حسم إشعار دائن لحساب ${customer.nameAr}`,
                    },
                  ],
                })
              : null;

          const creditNote = await tx.salesInvoice.create({
            data: {
              tenantSlug: scope.tenantSlug,
              invoiceNumber: claimNum,
              invoiceType: "CREDIT_NOTE",
              originalInvoiceId: originalInvoice?.id ?? null,
              customerId: customer.id,
              projectId: resolvedProject.id,
              harvestCycleId: directCycle?.id ?? originalInvoice?.harvestCycleId ?? null,
              treasuryAccountId: treasuryId,
              revenueAccountCode: revenueAcc.code,
              subTotal: calc.approvedAmount,
              totalAmount: calc.approvedAmount,
              paidAmount: settlementMode === "CASH_REFUND" ? calc.approvedAmount : 0,
              balanceDue: settlementMode === "CASH_REFUND" ? 0 : calc.approvedAmount,
              status: "POSTED",
              currency: "YER",
              currencyCode: "YER",
              exchangeRate: 1,
              foreignAmount: calc.approvedAmount,
              baseAmount: calc.approvedAmount,
              journalEntryId: je?.id ?? null,
              costCenterId: sectorCc.id,
              notes: `[${sectorCode}|${claimType}|${calc.disposition}] ${reasonAr}`,
            },
          });

          await syncPublishedCatalogStockTx(tx).catch(() => null);

          const rec: StoredClaimRecord = {
            id: crypto.randomUUID(),
            claimNumber: claimNum,
            sectorCode,
            claimType,
            counterpartyKind: "BUYER",
            counterpartyId: customer.id,
            counterpartyNameAr: customer.nameAr,
            unitCode,
            claimedQty: calc.claimedQty,
            claimedBaseQty: calc.claimedBaseQty,
            approvedAmount: calc.approvedAmount,
            disposition: calc.disposition,
            accountingAction: calc.accountingAction,
            documentId: creditNote.id,
            documentNumber: creditNote.invoiceNumber,
            journalEntryId: je?.id ?? null,
            lotId: lotRecord?.id ?? null,
            reasonAr,
            createdAt: new Date().toISOString(),
          };
          claimsStore.claims.push(rec);
          await writeSectorClaimsStoreTx(tx, sectorCode, claimsStore);

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `مرتجع / مطالبة مشتري (${sectorCode})`,
            entityReference: claimNum,
            details: `${customer.nameAr} | ${calc.approvedAmount} YER | ${calc.disposition} | مركز ${sectorCc.code}`,
          });

          return { claim: rec, creditNote, journalEntry: je ? { id: je.id, entryNumber: je.entryNumber } : null };
        }

        // ------------------------------------------------------------------
        // 2. PROCESS_PRODUCER_DEDUCTION_CLAIM (Vendor Debit Note / Deduction)
        // ------------------------------------------------------------------
        if (action === "PROCESS_PRODUCER_DEDUCTION_CLAIM") {
          const producerId = String(body.producerId || "").trim();
          if (!producerId) return { error: "يرجى تحديد المنتج / المزارع / المربي", status: 400 as const };
          const vendor = await tx.vendor.findUnique({ where: { id: producerId } });
          if (!vendor) return { error: "ملف المنتج غير موجود", status: 404 as const };

          const vMeta = parseProducerAddressMeta(vendor.address).meta;
          if (vMeta.sectorCode) {
            assertSameSectorIsolation(vMeta.sectorCode, sectorCode, `claim_producer:${vendor.code}`);
          } else if (vendor.costCenterId && vendor.costCenterId !== sectorCc.id) {
            throw new SectorIsolationError(
              `SECTOR_ISOLATION_VIOLATION: المنتج (${vendor.code}) خارج قطاع ${sectorCode}`,
              403
            );
          }

          const originalBillId = body.originalBillId ? String(body.originalBillId).trim() : null;
          if (originalBillId) {
            await lockRowForUpdateIfPostgres(tx, "VendorBill", originalBillId);
          }
          const originalBill = originalBillId
            ? await tx.vendorBill.findUnique({ where: { id: originalBillId } })
            : null;
          if (originalBillId && !originalBill) {
            return { error: "سند التسوية الأصلية غير موجود", status: 404 as const };
          }
          if (originalBill && originalBill.status === "VOIDED") {
            return { error: "لا يمكن تسجيل حسم على سند تسوية ملغى", status: 409 as const };
          }
          if (originalBill?.costCenterId && originalBill.costCenterId !== sectorCc.id) {
            throw new SectorIsolationError(
              `SECTOR_ISOLATION_VIOLATION: التسوية (${originalBill.billNumber}) خارج قطاع ${sectorCode}`,
              403
            );
          }

          let remainingBillDeductible: number | null = null;
          if (originalBill) {
            const priorDebits = await tx.vendorBill.findMany({
              where: {
                originalBillId: originalBill.id,
                billType: "DEBIT_NOTE",
                status: { not: "VOIDED" },
              },
              select: { totalAmount: true },
            });
            const alreadyDeducted = dSum(priorDebits.map((b) => toDecimalNumber(b.totalAmount, 0)), 4);
            remainingBillDeductible = Math.max(0, dSub(toDecimalNumber(originalBill.totalAmount, 0), alreadyDeducted, 4));
            if (remainingBillDeductible <= 0.0001) {
              return { error: "DEDUCTION_CAP_REACHED: تم استنفاد كامل قيمة سند التسوية في مطالبات سابقة", status: 409 as const };
            }
          }

          const claimTypeRaw = String(body.claimType || "PRODUCE_REJECTION").trim().toUpperCase();
          const claimType: ClaimType = (
            [
              "PRODUCE_REJECTION",
              "WEIGHT_SHORTAGE_CLAIM",
              "QUALITY_SPOILAGE_CLAIM",
              "LIVESTOCK_MORTALITY_CLAIM",
            ].includes(claimTypeRaw)
              ? claimTypeRaw
              : "PRODUCE_REJECTION"
          ) as ClaimType;

          const calc = calculateClaimFinancialImpact({
            sectorCode,
            claimType,
            counterpartyKind: "PRODUCER",
            claimedQty,
            unitCode,
            unitPricePerEnteredUnit: unitPrice,
            explicitClaimAmount:
              body.claimAmount !== undefined && body.claimAmount !== null
                ? Number(body.claimAmount)
                : null,
            maxDocumentAmount: remainingBillDeductible,
            disposition: "WRITE_OFF_LOSS",
          });
          if (remainingBillDeductible !== null && calc.approvedAmount > dAdd(remainingBillDeductible, 0.0001, 4)) {
            return {
              error: `DEDUCTION_EXCEEDS_REMAINING_BILL: مبلغ الحسم (${calc.approvedAmount}) يتجاوز المتبقي من سند التسوية (${remainingBillDeductible})`,
              status: 409 as const,
            };
          }

          if (lotRecord && body.deductFromLotStock !== false && calc.writeOffBaseQty > 0) {
            await lockRowForUpdateIfPostgres(tx, "InventoryLot", lotRecord.id);
            const freshLot = await tx.inventoryLot.findUnique({ where: { id: lotRecord.id } });
            if (!freshLot) {
              return { error: "CONCURRENT_LOT_CONFLICT: الدفعة غير متوفرة", status: 409 as const };
            }
            const deductQty = round4Decimal(
              Math.min(toDecimalNumber(freshLot.currentQuantity, 0), calc.writeOffBaseQty)
            );
            if (deductQty > 0) {
              const lotClaim = await tx.inventoryLot.updateMany({
                where: {
                  id: freshLot.id,
                  currentQuantity: { gte: deductQty },
                },
                data: {
                  currentQuantity: { decrement: deductQty },
                  shrinkageCount: { increment: deductQty },
                },
              });
              if (lotClaim.count !== 1) {
                return { error: "CONCURRENT_LOT_STOCK_CONFLICT: الكمية المتاحة في الدفعة غير كافية أو تغيرت بالتزامن", status: 409 as const };
              }
              if (freshLot.itemId && (freshLot.warehouseId || defaultWh?.id)) {
                const wid = freshLot.warehouseId || defaultWh.id;
                const sbClaim = await tx.stockBalance.updateMany({
                  where: { itemId: freshLot.itemId, warehouseId: wid, qtyOnHandBase: { gte: deductQty } },
                  data: { qtyOnHandBase: { decrement: deductQty } },
                });
                if (sbClaim.count !== 1) {
                  return { error: "CONCURRENT_STOCK_BALANCE_CONFLICT: رصيد المستودع غير كافٍ للخصم أو تغير بالتزامن", status: 409 as const };
                }
              }
            }
          }

          if (originalBill && calc.approvedAmount > 0) {
            const currentBillBal = toDecimalNumber(originalBill.balanceDue, 0);
            if (calc.approvedAmount > dAdd(currentBillBal, 0.0001, 4)) {
              return {
                error: `DEDUCTION_EXCEEDS_BILL_BALANCE_DUE: مبلغ الحسم (${calc.approvedAmount}) يتجاوز الرصيد المستحق على السند (${currentBillBal})`,
                status: 409 as const,
              };
            }
            const newBal = Math.max(0, dSub(currentBillBal, calc.approvedAmount, 4));
            const billClaim = await tx.vendorBill.updateMany({
              where: {
                id: originalBill.id,
                balanceDue: originalBill.balanceDue,
                status: { not: "VOIDED" },
              },
              data: {
                balanceDue: newBal,
                status: newBal <= 0.01 ? "PAID" : originalBill.status,
              },
            });
            if (billClaim.count !== 1) {
              return { error: "CONCURRENT_BILL_CLAIM_CONFLICT: تم تعديل سند التسوية بواسطة طلب متزامن", status: 409 as const };
            }
          }

          const supplyCostAcc = await ensurePostableControlAccountTx(tx, "511101", {
            nameAr: "تكلفة المحاصيل والتوريد الزراعي والحيواني",
            nameEn: "Agricultural Supply & Harvest Cost",
            type: "EXPENSE",
            parentCode: "511100",
          });

          const resolvedProject = await ensureSectorProject();
          const claimNum = `CLM-PRD-${sectorCode.slice(0, 3)}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

          const je =
            calc.approvedAmount > 0
              ? await postJournalEntry({
                  tx,
                  reference: claimNum,
                  narrationAr: `إشعار مدين / حسم رفض أو وزن أو نافق (${sectorCode}) — ${vendor.nameAr}: ${reasonAr}`,
                  narrationEn: `Producer Deduction Claim ${claimNum} (${sectorCode})`,
                  sourceType: "VENDOR_BILL",
                  sourceId: vendor.id,
                  projectId: resolvedProject.id,
                  costCenterId: sectorCc.id,
                  createdById: auth.actor.userId ?? undefined,
                  skipApprovalCheck: true,
                  status: "POSTED",
                  lines: [
                    {
                      accountId: vendor.accountId,
                      debit: calc.approvedAmount,
                      projectId: resolvedProject.id,
                      harvestCycleId: directCycle?.id ?? null,
                      costCenterId: sectorCc.id,
                      memo: `حسم من حساب ${vendor.nameAr} (${claimType})`,
                    },
                    {
                      accountId: supplyCostAcc.id,
                      credit: calc.approvedAmount,
                      projectId: resolvedProject.id,
                      harvestCycleId: directCycle?.id ?? null,
                      costCenterId: sectorCc.id,
                      memo: `تخفيض تكلفة التوريد — ${claimNum}`,
                    },
                  ],
                })
              : null;

          const debitNote = await tx.vendorBill.create({
            data: {
              billNumber: claimNum,
              billType: "DEBIT_NOTE",
              originalBillId: originalBill?.id ?? null,
              vendorId: vendor.id,
              projectId: resolvedProject.id,
              date: new Date(),
              status: "POSTED",
              subTotal: calc.approvedAmount,
              totalAmount: calc.approvedAmount,
              paidAmount: calc.approvedAmount,
              balanceDue: 0,
              currency: "YER",
              currencyCode: "YER",
              exchangeRate: 1,
              foreignAmount: calc.approvedAmount,
              baseAmount: calc.approvedAmount,
              journalEntryId: je?.id ?? null,
              costCenterId: sectorCc.id,
              notes: `[${sectorCode}|${claimType}|${calc.claimedBaseQty}${calc.lotBaseUnit}] ${reasonAr}`,
            },
          });

          await syncPublishedCatalogStockTx(tx).catch(() => null);

          const rec: StoredClaimRecord = {
            id: crypto.randomUUID(),
            claimNumber: claimNum,
            sectorCode,
            claimType,
            counterpartyKind: "PRODUCER",
            counterpartyId: vendor.id,
            counterpartyNameAr: vendor.nameAr,
            unitCode,
            claimedQty: calc.claimedQty,
            claimedBaseQty: calc.claimedBaseQty,
            approvedAmount: calc.approvedAmount,
            disposition: calc.disposition,
            accountingAction: calc.accountingAction,
            documentId: debitNote.id,
            documentNumber: debitNote.billNumber,
            journalEntryId: je?.id ?? null,
            lotId: lotRecord?.id ?? null,
            reasonAr,
            createdAt: new Date().toISOString(),
          };
          claimsStore.claims.push(rec);
          await writeSectorClaimsStoreTx(tx, sectorCode, claimsStore);

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `حسم مطالبة منتج (${sectorCode})`,
            entityReference: claimNum,
            details: `${vendor.nameAr} | ${calc.approvedAmount} YER | ${claimType} | مركز ${sectorCc.code}`,
          });

          return { claim: rec, debitNote, journalEntry: je ? { id: je.id, entryNumber: je.entryNumber } : null };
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
      console.error("POST /api/agriculture/claims-returns error:", err);
      return jsonError("تعذر معالجة المطالبة أو المرتجع", 500);
    }
  }, { failClosed: true });
});
