import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError, lockedError } from "@/lib/apiHelpers";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getExchangeRateToYER, postJournalEntry } from "@/lib/accounting/ledgerService";
import { dDiv, dSub } from "@/lib/decimalMath";
import {
  AGRICULTURE_SECTOR_PROFILES,
  assertInternalSectorAccess,
  assertSameSectorIsolation,
  isAgricultureSectorCode,
  resolveSectorCostCenterCode,
  SectorIsolationError,
  type AgricultureSectorCode,
} from "@/lib/agriculture/agriSectorEngine";
import {
  calculateOpenAdvancesBalance,
  calculateProducerSettlement,
  formatAdvanceNotesMeta,
  formatFacilityNotesMeta,
  formatSettlementNotesMeta,
  HarvestCycleLockedError,
  parseFacilityNotesMeta,
  parseProducerAddressMeta,
  SECTOR_DEFAULT_FACILITY_KIND,
} from "@/lib/agriculture/agriPhase2Engine";
import {
  assertCycleUnlockedTx,
  ensurePostableControlAccountTx,
  ensureSectorInfrastructureProvisionedTx,
  getActiveTenantSectorConfig,
  isHarvestLockedErrorLike,
} from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

interface StoredAdvanceRecord {
  id: string;
  advanceNumber: string;
  sectorCode: AgricultureSectorCode;
  producerId: string;
  producerNameAr: string;
  projectId: string | null;
  subProjectId: string | null;
  harvestCycleId: string | null;
  harvestName: string | null;
  advanceKind: "CASH" | "INKIND_INPUTS";
  treasuryId: string | null;
  amount: number;
  settledAmount: number;
  remainingAmount: number;
  status: "OPEN" | "PARTIALLY_SETTLED" | "SETTLED";
  journalEntryId: string | null;
  paymentVoucherId: string | null;
  notes: string;
  createdAt: string;
}

interface StoredSettlementRecord {
  id: string;
  settlementNumber: string;
  sectorCode: AgricultureSectorCode;
  producerId: string;
  producerNameAr: string;
  projectId: string | null;
  subProjectId: string | null;
  harvestCycleId: string | null;
  harvestName: string | null;
  grossAmount: number;
  commissionPct: number;
  commissionAmount: number;
  transportHandlingDeduction: number;
  lossDeduction: number;
  netPayableBeforeAdvances: number;
  advancesDeducted: number;
  finalNetPayout: number;
  immediatePayout: number;
  vendorBillId: string | null;
  journalEntryId: string | null;
  payoutVoucherId: string | null;
  notes: string;
  createdAt: string;
}

interface SectorFinanceStore {
  advances: StoredAdvanceRecord[];
  settlements: StoredSettlementRecord[];
}

function resolveRequiredSector(raw: unknown): AgricultureSectorCode {
  const s = String(raw || "").trim().toUpperCase();
  if (!isAgricultureSectorCode(s)) {
    throw new SectorIsolationError(`رمز القطاع الزراعي غير صالح: ${s || "EMPTY"}`, 400);
  }
  return s;
}

function financeStoreId(sectorCode: AgricultureSectorCode): string {
  return `agri_p2_fin_${sectorCode.toLowerCase()}`;
}

async function readSectorFinanceStore(
  db: Prisma.TransactionClient | typeof prisma,
  sectorCode: AgricultureSectorCode
): Promise<SectorFinanceStore> {
  const row = await db.tenantIntegrationSetting
    .findUnique({ where: { id: financeStoreId(sectorCode) } })
    .catch(() => null);
  if (!row?.configJson) return { advances: [], settlements: [] };
  try {
    const parsed = JSON.parse(row.configJson) as Partial<SectorFinanceStore>;
    return {
      advances: Array.isArray(parsed.advances) ? parsed.advances : [],
      settlements: Array.isArray(parsed.settlements) ? parsed.settlements : [],
    };
  } catch {
    return { advances: [], settlements: [] };
  }
}

async function writeSectorFinanceStoreTx(
  tx: Prisma.TransactionClient,
  sectorCode: AgricultureSectorCode,
  store: SectorFinanceStore
) {
  await tx.tenantIntegrationSetting.upsert({
    where: { id: financeStoreId(sectorCode) },
    update: { configJson: JSON.stringify(store), isActive: true },
    create: {
      id: financeStoreId(sectorCode),
      provider: "AGRI_PHASE2_FINANCE",
      configJson: JSON.stringify(store),
      isActive: true,
    },
  });
}

async function ensureProducerSectorProjectTx(
  tx: Prisma.TransactionClient,
  params: {
    sectorCode: AgricultureSectorCode;
    sectorCostCenterId: string;
    producerId: string;
    producerNameAr: string;
    requestedProjectId?: string | null;
  }
) {
  if (params.requestedProjectId) {
    const proj = await tx.project.findUnique({ where: { id: params.requestedProjectId } });
    if (!proj) throw new SectorIsolationError("المزرعة / المنشأة المحددة غير موجودة", 404);
    const meta = parseFacilityNotesMeta(proj.notes).meta;
    if (meta.sectorCode) {
      assertSameSectorIsolation(meta.sectorCode, params.sectorCode, `project:${proj.code}`);
    } else if (proj.costCenterId && proj.costCenterId !== params.sectorCostCenterId) {
      throw new SectorIsolationError(
        `SECTOR_ISOLATION_VIOLATION: المنشأة (${proj.code}) خارج قطاع ${params.sectorCode}`,
        403
      );
    }
    return proj;
  }

  const existing = await tx.project.findFirst({
    where: { vendorId: params.producerId, costCenterId: params.sectorCostCenterId, isActive: true },
    orderBy: { createdAt: "asc" },
  });
  if (existing) return existing;

  const anySectorProj = await tx.project.findFirst({
    where: { costCenterId: params.sectorCostCenterId, isActive: true },
    orderBy: { createdAt: "asc" },
  });
  if (anySectorProj) return anySectorProj;

  const count = await tx.project.count();
  return tx.project.create({
    data: {
      code: `FRM-${params.sectorCode.slice(0, 3)}-AUTO-${String(count + 1).padStart(3, "0")}`,
      name: `مزرعة/محطة ${params.producerNameAr}`,
      nameAr: `مزرعة/محطة ${params.producerNameAr}`,
      nameEn: `${params.sectorCode} Producer Facility`,
      vendorId: params.producerId,
      costCenterId: params.sectorCostCenterId,
      status: "ACTIVE",
      notes: formatFacilityNotesMeta("منشأة قطاع مخصصة للتسويات", {
        sectorCode: params.sectorCode,
        facilityKind: SECTOR_DEFAULT_FACILITY_KIND[params.sectorCode],
        producerVendorId: params.producerId,
      }),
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
    assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_advances:GET");

    const producerIdFilter = (req.nextUrl.searchParams.get("producerId") || "").trim();
    const store = await readSectorFinanceStore(prisma, sectorCode);

    const advances = store.advances.filter(
      (a) => a.sectorCode === sectorCode && (!producerIdFilter || a.producerId === producerIdFilter)
    );
    const settlements = store.settlements.filter(
      (s) => s.sectorCode === sectorCode && (!producerIdFilter || s.producerId === producerIdFilter)
    );

    const openAdvanceTotalsByProducer: Record<string, number> = {};
    for (const a of advances) {
      if (a.remainingAmount > 0) {
        openAdvanceTotalsByProducer[a.producerId] =
          Math.round(((openAdvanceTotalsByProducer[a.producerId] || 0) + a.remainingAmount) * 100) / 100;
      }
    }

    return NextResponse.json({
      success: true,
      sectorCode,
      profile: AGRICULTURE_SECTOR_PROFILES[sectorCode],
      ledgerCostCenterCode: resolveSectorCostCenterCode(sectorCode),
      advances: advances.slice().reverse(),
      settlements: settlements.slice().reverse(),
      openAdvanceTotalsByProducer,
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("GET /api/agriculture/advances-settlements error:", err);
    return jsonError("تعذر تحميل سجل السلف والتسويات للقطاع", 500);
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
      assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_advances:POST");

      const action = String(body.action || "").trim().toUpperCase();
      if (!action) return jsonError("يرجى تحديد العملية المطلوبة (action)", 400);

      const res = await prisma.$transaction(async (tx) => {
        const infra = await ensureSectorInfrastructureProvisionedTx(tx, [sectorCode]);
        const sectorCc = infra.costCenters[0];

        const producerId = String(body.producerId || "").trim();
        if (!producerId) return { error: "يرجى تحديد المزارع / المربي / المورد", status: 400 as const };

        const vendor = await tx.vendor.findUnique({ where: { id: producerId } });
        if (!vendor) return { error: "ملف المزارع / المورد غير موجود", status: 404 as const };

        const vMeta = parseProducerAddressMeta(vendor.address).meta;
        if (vMeta.sectorCode) {
          assertSameSectorIsolation(vMeta.sectorCode, sectorCode, `producer:${vendor.code}`);
        } else if (vendor.costCenterId && vendor.costCenterId !== sectorCc.id) {
          throw new SectorIsolationError(
            `SECTOR_ISOLATION_VIOLATION: المورد (${vendor.code}) خارج قطاع ${sectorCode}`,
            403
          );
        }

        const requestedProjectId = body.projectId ? String(body.projectId).trim() : null;
        const requestedSubProjectId = body.subProjectId ? String(body.subProjectId).trim() : null;
        const requestedCycleId = body.harvestCycleId ? String(body.harvestCycleId).trim() : null;
        const requestedHarvestName = body.harvestName ? String(body.harvestName).trim() : null;

        const { cycle: targetCycle } = await assertCycleUnlockedTx(
          tx,
          {
            harvestCycleId: requestedCycleId,
            projectId: requestedProjectId,
            harvestName: requestedHarvestName,
          },
          `advances_settlements:${action}`
        );

        const resolvedProject = await ensureProducerSectorProjectTx(tx, {
          sectorCode,
          sectorCostCenterId: sectorCc.id,
          producerId: vendor.id,
          producerNameAr: vendor.nameAr,
          requestedProjectId: targetCycle?.projectId || requestedProjectId,
        });

        const store = await readSectorFinanceStore(tx, sectorCode);

        // ------------------------------------------------------------------
        // 1. ISSUE_ADVANCE (سلفة نقدية / عينية مرتبطة بالمزارع/المربي والقطاع)
        // ------------------------------------------------------------------
        if (action === "ISSUE_ADVANCE") {
          const amount = Math.max(0, Number(body.amount || 0));
          if (amount <= 0) return { error: "مبلغ السلفة يجب أن يكون أكبر من صفر", status: 400 as const };
          const advanceKind =
            String(body.advanceKind || "CASH").trim().toUpperCase() === "INKIND_INPUTS"
              ? "INKIND_INPUTS"
              : "CASH";

          let treasury = body.treasuryId
            ? await tx.treasuryAccount.findUnique({ where: { id: String(body.treasuryId).trim() } })
            : null;
          if (body.treasuryId && (!treasury || !treasury.isActive)) {
            return { error: "حساب الخزينة المحدد غير نشط أو غير موجود", status: 404 as const };
          }
          if (!treasury && advanceKind === "CASH") {
            treasury = await tx.treasuryAccount.findFirst({
              where: { isActive: true },
              orderBy: [{ isDefaultPayments: "desc" }, { code: "asc" }],
            });
          }

          let creditAccountId: string;
          if (advanceKind === "INKIND_INPUTS") {
            const invAcc = await ensurePostableControlAccountTx(tx, "113101", {
              nameAr: "مخزون المدخلات والمحاصيل الزراعية",
              nameEn: "Agricultural Inventory",
              type: "ASSET",
              parentCode: "113100",
            });
            creditAccountId = invAcc.id;
          } else if (treasury) {
            creditAccountId = treasury.accountId;
          } else {
            const cashAcc = await ensurePostableControlAccountTx(tx, "111101", {
              nameAr: "الصندوق الرئيسي",
              nameEn: "Main Cash Vault",
              type: "ASSET",
              parentCode: "111100",
            });
            creditAccountId = cashAcc.id;
          }

          const advNumber = `ADV-${sectorCode.slice(0, 3)}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
          const notes = String(body.notes || `سلفة ${advanceKind === "INKIND_INPUTS" ? "مدخلات عينية" : "نقدية"} للمزارع/المربي`).trim();

          const je = await postJournalEntry({
            tx,
            reference: advNumber,
            narrationAr: `صرف سلفة قطاع (${sectorCode}) — ${vendor.nameAr}: ${notes}`,
            narrationEn: formatAdvanceNotesMeta(`Advance ${advNumber}`, {
              sectorCode,
              producerId: vendor.id,
              projectId: resolvedProject.id,
              subProjectId: requestedSubProjectId,
              harvestCycleId: targetCycle?.id ?? null,
              harvestName: targetCycle?.name ?? requestedHarvestName,
              advanceKind,
            }),
            sourceType: "VENDOR_PAYMENT",
            sourceId: vendor.id,
            projectId: resolvedProject.id,
            subProjectId: requestedSubProjectId,
            costCenterId: sectorCc.id,
            createdById: auth.actor.userId ?? undefined,
            skipApprovalCheck: true,
            status: "POSTED",
            lines: [
              {
                accountId: vendor.accountId,
                debit: amount,
                projectId: resolvedProject.id,
                subProjectId: requestedSubProjectId,
                harvestCycleId: targetCycle?.id ?? null,
                costCenterId: sectorCc.id,
                memo: `سلفة على حساب ${vendor.nameAr} (${advNumber})`,
              },
              {
                accountId: creditAccountId,
                credit: amount,
                projectId: resolvedProject.id,
                subProjectId: requestedSubProjectId,
                harvestCycleId: targetCycle?.id ?? null,
                costCenterId: sectorCc.id,
                memo: `${advNumber} (${sectorCc.code})`,
              },
            ],
          });

          let paymentVoucherId: string | null = null;
          if (treasury && advanceKind === "CASH") {
            const trRate = await getExchangeRateToYER(tx, treasury.currency, new Date());
            const foreignAmt = dDiv(amount, trRate, 4);
            const pv = await tx.paymentVoucher.create({
              data: {
                voucherNumber: advNumber,
                vendorId: vendor.id,
                treasuryId: treasury.id,
                amount: foreignAmt,
                currency: treasury.currency || "YER",
                currencyCode: treasury.currency || "YER",
                exchangeRate: trRate,
                foreignAmount: foreignAmt,
                baseAmount: amount,
                projectId: resolvedProject.id,
                subProjectId: requestedSubProjectId,
                costCenterId: sectorCc.id,
                journalEntryId: je.id,
                notes: formatAdvanceNotesMeta(notes, {
                  sectorCode,
                  producerId: vendor.id,
                  projectId: resolvedProject.id,
                  subProjectId: requestedSubProjectId,
                  harvestCycleId: targetCycle?.id ?? null,
                  harvestName: targetCycle?.name ?? requestedHarvestName,
                  advanceKind,
                }),
              },
            });
            paymentVoucherId = pv.id;
            await tx.treasuryAccount.update({
              where: { id: treasury.id },
              data: {
                balance: dSub(Number(treasury.balance), foreignAmt, 4),
                balanceYER: dSub(Number(treasury.balanceYER), amount, 4),
              },
            });
          }

          const advRecord: StoredAdvanceRecord = {
            id: crypto.randomUUID(),
            advanceNumber: advNumber,
            sectorCode,
            producerId: vendor.id,
            producerNameAr: vendor.nameAr,
            projectId: resolvedProject.id,
            subProjectId: requestedSubProjectId,
            harvestCycleId: targetCycle?.id ?? null,
            harvestName: targetCycle?.name ?? requestedHarvestName ?? null,
            advanceKind,
            treasuryId: treasury?.id ?? null,
            amount,
            settledAmount: 0,
            remainingAmount: amount,
            status: "OPEN",
            journalEntryId: je.id,
            paymentVoucherId,
            notes,
            createdAt: new Date().toISOString(),
          };

          store.advances.push(advRecord);
          await writeSectorFinanceStoreTx(tx, sectorCode, store);

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `صرف سلفة قطاع (${sectorCode})`,
            entityReference: advNumber,
            details: `${vendor.nameAr} | ${amount} YER | قيد ${je.entryNumber} | مركز ${sectorCc.code}`,
          });

          return {
            advance: advRecord,
            journalEntry: { id: je.id, entryNumber: je.entryNumber, status: je.status },
          };
        }

        // ------------------------------------------------------------------
        // 2. SETTLE_PRODUCER_CYCLE (تسوية قطفة/توريد مع خصم السلف والمصاريف والفاقد)
        // ------------------------------------------------------------------
        if (action === "SETTLE_PRODUCER_CYCLE") {
          const openBal = calculateOpenAdvancesBalance(
            store.advances.filter((a) => !targetCycle || !a.harvestCycleId || a.harvestCycleId === targetCycle.id),
            sectorCode,
            vendor.id
          );

          const calc = calculateProducerSettlement({
            sectorCode,
            grossSupplyAmount:
              body.grossSupplyAmount !== undefined ? Number(body.grossSupplyAmount) : undefined,
            deliveredQty: body.deliveredQty !== undefined ? Number(body.deliveredQty) : undefined,
            unitPrice: body.unitPrice !== undefined ? Number(body.unitPrice) : undefined,
            commissionPct:
              body.commissionPct !== undefined
                ? Number(body.commissionPct)
                : Number(vMeta.commissionPct || 0),
            transportCost: Number(body.transportCost || 0),
            sortingHandlingCost: Number(body.sortingHandlingCost || 0),
            shrinkageMortalitySpoilageDeduction: Number(
              body.shrinkageMortalitySpoilageDeduction ?? body.lossDeduction ?? 0
            ),
            openAdvances: openBal.openItems,
            maxAdvanceDeduction:
              body.maxAdvanceDeduction !== undefined && body.maxAdvanceDeduction !== null
                ? Number(body.maxAdvanceDeduction)
                : undefined,
          });

          if (calc.grossAmount <= 0) {
            return { error: "إجمالي قيمة التوريد / المبيعات للتسوية يجب أن يكون أكبر من صفر", status: 400 as const };
          }

          const stlNumber = `STL-${sectorCode.slice(0, 3)}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
          const notes = String(
            body.notes ||
              `تسوية ${AGRICULTURE_SECTOR_PROFILES[sectorCode].arName} — ${vendor.nameAr}`
          ).trim();

          let billJe: { id: string; entryNumber: string; status: string } | null = null;
          if (calc.netPayableBeforeAdvances > 0) {
            const supplyCostAcc = await ensurePostableControlAccountTx(tx, "511101", {
              nameAr: "تكلفة المحاصيل والتوريد الزراعي والحيواني",
              nameEn: "Agricultural Supply & Harvest Cost",
              type: "EXPENSE",
              parentCode: "511100",
            });

            billJe = await postJournalEntry({
              tx,
              reference: stlNumber,
              narrationAr: `تسوية مستحقات منتج (${sectorCode}) — ${vendor.nameAr}: صافي ${calc.netPayableBeforeAdvances} YER`,
              narrationEn: `Settlement ${stlNumber} (${sectorCode})`,
              sourceType: "VENDOR_BILL",
              sourceId: vendor.id,
              projectId: resolvedProject.id,
              subProjectId: requestedSubProjectId,
              costCenterId: sectorCc.id,
              createdById: auth.actor.userId ?? undefined,
              skipApprovalCheck: true,
              status: "POSTED",
              lines: [
                {
                  accountId: supplyCostAcc.id,
                  debit: calc.netPayableBeforeAdvances,
                  projectId: resolvedProject.id,
                  subProjectId: requestedSubProjectId,
                  harvestCycleId: targetCycle?.id ?? null,
                  costCenterId: sectorCc.id,
                  memo: `صافي استحقاق توريد ${vendor.nameAr} (${stlNumber})`,
                },
                {
                  accountId: vendor.accountId,
                  credit: calc.netPayableBeforeAdvances,
                  projectId: resolvedProject.id,
                  subProjectId: requestedSubProjectId,
                  harvestCycleId: targetCycle?.id ?? null,
                  costCenterId: sectorCc.id,
                  memo: `استحقاق تسوية ${stlNumber} (سلف مخصومة: ${calc.advancesDeducted})`,
                },
              ],
            });
          }

          let immediatePayout = 0;
          let payoutVoucherId: string | null = null;
          if (body.payoutNow && calc.finalNetPayout > 0) {
            const requestedPayout =
              body.immediatePayout !== undefined
                ? Math.min(calc.finalNetPayout, Math.max(0, Number(body.immediatePayout)))
                : calc.finalNetPayout;

            if (requestedPayout > 0) {
              const treasury = body.treasuryId
                ? await tx.treasuryAccount.findUnique({ where: { id: String(body.treasuryId).trim() } })
                : await tx.treasuryAccount.findFirst({
                    where: { isActive: true },
                    orderBy: [{ isDefaultPayments: "desc" }, { code: "asc" }],
                  });
              if (!treasury || !treasury.isActive) {
                return { error: "لا توجد خزينة نشطة لصرف صافي التسوية", status: 400 as const };
              }

              const payJe = await postJournalEntry({
                tx,
                reference: `PAY-${stlNumber}`,
                narrationAr: `صرف صافي تسوية (${sectorCode}) — ${vendor.nameAr}`,
                narrationEn: `Settlement Payout ${stlNumber}`,
                sourceType: "VENDOR_PAYMENT",
                sourceId: vendor.id,
                projectId: resolvedProject.id,
                subProjectId: requestedSubProjectId,
                costCenterId: sectorCc.id,
                createdById: auth.actor.userId ?? undefined,
                skipApprovalCheck: true,
                status: "POSTED",
                lines: [
                  {
                    accountId: vendor.accountId,
                    debit: requestedPayout,
                    projectId: resolvedProject.id,
                    subProjectId: requestedSubProjectId,
                    harvestCycleId: targetCycle?.id ?? null,
                    costCenterId: sectorCc.id,
                    memo: `سداد صافي تسوية ${stlNumber}`,
                  },
                  {
                    accountId: treasury.accountId,
                    credit: requestedPayout,
                    projectId: resolvedProject.id,
                    subProjectId: requestedSubProjectId,
                    harvestCycleId: targetCycle?.id ?? null,
                    costCenterId: sectorCc.id,
                    memo: `صرف من ${treasury.nameAr}`,
                  },
                ],
              });

              const trRate = await getExchangeRateToYER(tx, treasury.currency, new Date());
              const payoutForeignAmt = dDiv(requestedPayout, trRate, 4);
              const pv = await tx.paymentVoucher.create({
                data: {
                  voucherNumber: `PV-${stlNumber}`,
                  vendorId: vendor.id,
                  treasuryId: treasury.id,
                  amount: payoutForeignAmt,
                  currency: treasury.currency || "YER",
                  currencyCode: treasury.currency || "YER",
                  exchangeRate: trRate,
                  foreignAmount: payoutForeignAmt,
                  baseAmount: requestedPayout,
                  projectId: resolvedProject.id,
                  subProjectId: requestedSubProjectId,
                  costCenterId: sectorCc.id,
                  journalEntryId: payJe.id,
                  notes: `صرف صافي التسوية ${stlNumber}`,
                },
              });
              payoutVoucherId = pv.id;
              immediatePayout = requestedPayout;

              await tx.treasuryAccount.update({
                where: { id: treasury.id },
                data: {
                  balance: dSub(Number(treasury.balance), payoutForeignAmt, 4),
                  balanceYER: dSub(Number(treasury.balanceYER), requestedPayout, 4),
                },
              });
            }
          }

          const totalApplied = calc.advancesDeducted + immediatePayout;
          const balanceDue = Math.max(0, calc.netPayableBeforeAdvances - totalApplied);
          const billStatus =
            balanceDue <= 0.01 ? "PAID" : totalApplied > 0 ? "PARTIALLY_PAID" : "APPROVED";

          const vendorBill = await tx.vendorBill.create({
            data: {
              billNumber: stlNumber,
              billType: "BILL",
              vendorId: vendor.id,
              projectId: resolvedProject.id,
              subProjectId: requestedSubProjectId,
              date: new Date(),
              status: billStatus,
              subTotal: calc.grossAmount,
              totalAmount: calc.netPayableBeforeAdvances,
              paidAmount: Math.min(calc.netPayableBeforeAdvances, totalApplied),
              balanceDue,
              currency: "YER",
              currencyCode: "YER",
              exchangeRate: 1,
              foreignAmount: calc.netPayableBeforeAdvances,
              baseAmount: calc.netPayableBeforeAdvances,
              journalEntryId: billJe?.id ?? null,
              costCenterId: sectorCc.id,
              notes: formatSettlementNotesMeta(notes, {
                sectorCode,
                producerId: vendor.id,
                harvestCycleId: targetCycle?.id ?? null,
                harvestName: targetCycle?.name ?? requestedHarvestName,
                grossAmount: calc.grossAmount,
                commissionAmount: calc.commissionAmount,
                transportHandlingDeduction: calc.transportHandlingDeduction,
                lossDeduction: calc.lossDeduction,
                advancesDeducted: calc.advancesDeducted,
                finalNetPayout: calc.finalNetPayout,
              }),
            },
          });

          // Update open advances allocation status
          const allocMap = new Map(calc.advanceAllocations.map((a) => [a.advanceId, a.deductedAmount]));
          for (const adv of store.advances) {
            const deducted = allocMap.get(adv.id) || 0;
            if (deducted > 0) {
              adv.settledAmount = Math.round((adv.settledAmount + deducted) * 100) / 100;
              adv.remainingAmount = Math.max(0, Math.round((adv.amount - adv.settledAmount) * 100) / 100);
              adv.status = adv.remainingAmount <= 0.01 ? "SETTLED" : "PARTIALLY_SETTLED";
            }
          }

          const stlRecord: StoredSettlementRecord = {
            id: crypto.randomUUID(),
            settlementNumber: stlNumber,
            sectorCode,
            producerId: vendor.id,
            producerNameAr: vendor.nameAr,
            projectId: resolvedProject.id,
            subProjectId: requestedSubProjectId,
            harvestCycleId: targetCycle?.id ?? null,
            harvestName: targetCycle?.name ?? requestedHarvestName ?? null,
            grossAmount: calc.grossAmount,
            commissionPct: calc.commissionPct,
            commissionAmount: calc.commissionAmount,
            transportHandlingDeduction: calc.transportHandlingDeduction,
            lossDeduction: calc.lossDeduction,
            netPayableBeforeAdvances: calc.netPayableBeforeAdvances,
            advancesDeducted: calc.advancesDeducted,
            finalNetPayout: calc.finalNetPayout,
            immediatePayout,
            vendorBillId: vendorBill.id,
            journalEntryId: billJe?.id ?? null,
            payoutVoucherId,
            notes,
            createdAt: new Date().toISOString(),
          };
          store.settlements.push(stlRecord);
          await writeSectorFinanceStoreTx(tx, sectorCode, store);

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `تسوية حساب منتج (${sectorCode})`,
            entityReference: stlNumber,
            details: `${vendor.nameAr} | إجمالي ${calc.grossAmount} | سلف مخصومة ${calc.advancesDeducted} | صافي ${calc.finalNetPayout}`,
          });

          return {
            settlement: stlRecord,
            calculation: calc,
            vendorBill: { id: vendorBill.id, billNumber: vendorBill.billNumber, status: vendorBill.status },
            journalEntry: billJe ? { id: billJe.id, entryNumber: billJe.entryNumber } : null,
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
      console.error("POST /api/agriculture/advances-settlements error:", err);
      return jsonError("تعذر تنفيذ عملية السلفة أو التسوية", 500);
    }
  }, { failClosed: true });
});
