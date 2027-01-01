import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { dAdd, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";

export const dynamic = "force-dynamic";

/**
 * GET /api/ops/dashboard-summary
 * Agricultural-First (`HARVEST` / `QAT_BUNCH`) Executive Dashboard KPI Summary.
 * Scoped by optional `projectId`, `subProjectId`, `harvest`, `from`, and `to`.
 * Strictly RBAC-protected (never exposed to public/client portal callers).
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, {
      moduleId: "dashboard",
      action: "view",
    });
    if (!auth.ok) return auth.response;

    const sp = req.nextUrl.searchParams;
    const projectId = (sp.get("projectId") || "").trim();
    const subProjectId = (sp.get("subProjectId") || "").trim();
    const harvest = (sp.get("harvest") || "").trim();
    const fromDate = (sp.get("from") || "").trim();
    const toDate = (sp.get("to") || "").trim();

    const scopedProject = projectId && projectId !== "ALL" ? projectId : undefined;
    const scopedSub = subProjectId && subProjectId !== "ALL" ? subProjectId : undefined;
    const scopedHarvest = harvest && harvest !== "ALL" ? harvest : undefined;

    const [
      glAgg,
      treasuryAccounts,
      openInvoices,
      harvestBatches,
      salesRows,
      expenseRows,
      workerRows,
      unreadNotifications,
      pendingWhatsapp,
      pendingPortalRequests,
    ] = await Promise.all([
      prisma.journalEntryLine.aggregate({
        where: { journalEntry: { status: "POSTED" } },
        _sum: {
          baseDebit: true,
          baseCredit: true,
          debitBase: true,
          creditBase: true,
          debit: true,
          credit: true,
        },
      }),
      prisma.treasuryAccount.findMany({
        select: { id: true, nameAr: true, type: true, balance: true, currency: true },
      }).catch(() => []),
      prisma.salesInvoice.findMany({
        where: {
          ...(scopedProject ? { projectId: scopedProject } : {}),
          ...(scopedSub ? { subProjectId: scopedSub } : {}),
          status: { notIn: ["DRAFT", "VOIDED"] },
          balanceDue: { gt: 0 },
        },
        select: { balanceDue: true, dueDate: true, date: true },
      }).catch(() => []),
      prisma.harvestInventoryBatch.findMany({
        where: {
          ...(scopedProject ? { projectId: scopedProject } : {}),
          ...(scopedHarvest ? { harvestName: scopedHarvest } : {}),
        },
        select: {
          harvestedBundles: true,
          shrinkageBundles: true,
          harvestName: true,
        },
      }).catch(() => []),
      prisma.saleTransaction.findMany({
        where: {
          ...(scopedProject ? { projectId: scopedProject } : {}),
          ...(scopedSub ? { subProjectId: scopedSub } : {}),
          ...(scopedHarvest ? { harvestName: scopedHarvest } : {}),
          ...(fromDate || toDate
            ? {
                saleDate: {
                  ...(fromDate ? { gte: fromDate } : {}),
                  ...(toDate ? { lte: toDate } : {}),
                },
              }
            : {}),
        },
        select: { totalAmount: true, creditPaid: true, debitReceivable: true, bundlesCount: true },
      }).catch(() => []),
      prisma.operatingExpense.findMany({
        where: {
          ...(scopedProject ? { projectId: scopedProject } : {}),
          ...(scopedSub ? { subProjectId: scopedSub } : {}),
          ...(scopedHarvest ? { harvestName: scopedHarvest } : {}),
          ...(fromDate || toDate
            ? {
                expenseDate: {
                  ...(fromDate ? { gte: fromDate } : {}),
                  ...(toDate ? { lte: toDate } : {}),
                },
              }
            : {}),
        },
        select: { totalAmount: true },
      }).catch(() => []),
      prisma.workerWageEntry.findMany({
        where: {
          ...(scopedProject ? { projectId: scopedProject } : {}),
          ...(scopedSub ? { subProjectId: scopedSub } : {}),
          ...(scopedHarvest ? { harvestName: scopedHarvest } : {}),
          ...(fromDate || toDate
            ? {
                workDate: {
                  ...(fromDate ? { gte: fromDate } : {}),
                  ...(toDate ? { lte: toDate } : {}),
                },
              }
            : {}),
        },
        select: { totalWage: true },
      }).catch(() => []),
      prisma.notificationEvent.count({ where: { isRead: false } }).catch(() => 0),
      prisma.whatsAppOutboxMessage.count({ where: { status: { in: ["PENDING", "QUEUED", "PENDING_APPROVAL"] } } }).catch(() => 0),
      prisma.clientGoodsRequest.count({ where: { status: "PENDING_REVIEW", isArchived: false } }).catch(() => 0),
    ]);

    const totalDr = toDecimalNumber(glAgg._sum.baseDebit || glAgg._sum.debitBase || glAgg._sum.debit, 0);
    const totalCr = toDecimalNumber(glAgg._sum.baseCredit || glAgg._sum.creditBase || glAgg._sum.credit, 0);
    const glBalanceDiff = round4Decimal(dSub(totalDr, totalCr, 4));

    const treasuryTotal = round2Decimal(
      treasuryAccounts.reduce((sum: number, a: { balance: unknown }) => dAdd(sum, toDecimalNumber(a.balance as number, 0), 2), 0)
    );

    const nowMs = Date.now();
    const aging = { current: 0, d1_30: 0, d31_60: 0, d60plus: 0, total: 0 };
    for (const inv of openInvoices) {
      const due = toDecimalNumber(inv.balanceDue, 0);
      if (due <= 0) continue;
      aging.total = dAdd(aging.total, due, 2);
      const refDate = inv.dueDate || inv.date;
      const daysOver = refDate ? Math.floor((nowMs - new Date(refDate).getTime()) / 86_400_000) : 0;
      if (daysOver <= 0) aging.current = dAdd(aging.current, due, 2);
      else if (daysOver <= 30) aging.d1_30 = dAdd(aging.d1_30, due, 2);
      else if (daysOver <= 60) aging.d31_60 = dAdd(aging.d31_60, due, 2);
      else aging.d60plus = dAdd(aging.d60plus, due, 2);
    }

    let harvestedBundles = 0;
    let shrinkageBundles = 0;
    for (const b of harvestBatches) {
      harvestedBundles = dAdd(harvestedBundles, toDecimalNumber(b.harvestedBundles, 0), 2);
      shrinkageBundles = dAdd(shrinkageBundles, toDecimalNumber(b.shrinkageBundles, 0), 2);
    }
    const soldBundles = salesRows.reduce((s: number, r: { bundlesCount: unknown }) => dAdd(s, toDecimalNumber(r.bundlesCount as number, 0), 2), 0);
    const availableBundles = Math.max(0, dSub(harvestedBundles, dAdd(soldBundles, shrinkageBundles, 2), 2));
    const shrinkageRatePct =
      harvestedBundles > 0
        ? round2Decimal((shrinkageBundles / harvestedBundles) * 100)
        : 0;

    const totalSales = round2Decimal(salesRows.reduce((s: number, r: { totalAmount: unknown }) => dAdd(s, toDecimalNumber(r.totalAmount as number, 0), 2), 0));
    const totalCollected = round2Decimal(salesRows.reduce((s: number, r: { creditPaid: unknown }) => dAdd(s, toDecimalNumber(r.creditPaid as number, 0), 2), 0));
    const totalExpenses = round2Decimal(expenseRows.reduce((s: number, r: { totalAmount: unknown }) => dAdd(s, toDecimalNumber(r.totalAmount as number, 0), 2), 0));
    const totalWages = round2Decimal(workerRows.reduce((s: number, r: { totalWage: unknown }) => dAdd(s, toDecimalNumber(r.totalWage as number, 0), 2), 0));
    const netProfit = round2Decimal(dSub(totalSales, dAdd(totalExpenses, totalWages, 2), 2));

    const [activePortalClients, activeB2bOrders, topFarmRow] = await Promise.all([
      prisma.clientPortalAccount.count({ where: { status: "ACTIVE" } }).catch(() => 0),
      prisma.clientGoodsRequest
        .count({
          where: {
            status: { in: ["PENDING_REVIEW", "CONFIRMED", "READY_FOR_PICKUP"] },
            isArchived: false,
          },
        })
        .catch(() => 0),
      prisma.project
        .findMany({
          select: { id: true, name: true, estimatedValue: true },
          take: 25,
        })
        .then((list) =>
          list.length > 0
            ? list.sort(
                (a, b) =>
                  toDecimalNumber(b.estimatedValue, 0) - toDecimalNumber(a.estimatedValue, 0)
              )[0]
            : null
        )
        .catch(() => null),
    ]);

    return NextResponse.json(
      {
        success: true,
        scope: { projectId: scopedProject || "ALL", subProjectId: scopedSub || "ALL", harvest: scopedHarvest || "ALL" },
        glHealth: {
          totalDebitBase: round4Decimal(totalDr),
          totalCreditBase: round4Decimal(totalCr),
          glBalanceDiff,
          isBalanced: Math.abs(glBalanceDiff) < 0.0001,
        },
        treasury: {
          totalBalance: treasuryTotal,
          accountCount: treasuryAccounts.length,
        },
        receivablesAging: aging,
        harvestStock: {
          unitLabelAr: "علاقية / ربطة",
          harvestedBundles,
          availableBundles,
          shrinkageBundles,
          shrinkageRatePct,
          batchCount: harvestBatches.length,
        },
        agriHighlights: {
          topFarmName: topFarmRow?.name || null,
          topFarmValue: topFarmRow ? round2Decimal(toDecimalNumber(topFarmRow.estimatedValue, 0)) : 0,
          activeB2bOrders,
          activePortalClients,
        },
        pnl: {
          totalSales,
          totalCollected,
          totalExpenses,
          totalWages,
          netProfit,
        },
        inbox: {
          unreadNotifications,
          pendingWhatsapp,
          pendingPortalRequests,
        },
        generatedAt: new Date().toISOString(),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("GET /api/ops/dashboard-summary error:", err);
    return jsonError("تعذر تحميل ملخص لوحة المؤشرات الزراعية", 500);
  }
});
