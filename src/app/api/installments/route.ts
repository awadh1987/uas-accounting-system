import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { computeQrVerificationCode } from "@/lib/formulas";
import {
  ensureWorkerWithAccountTx,
  getExchangeRateToYER,
  postJournalEntry,
  reverseJournalEntry,
} from "@/lib/accounting/ledgerService";
import { dAdd, dDiv, dSub } from "@/lib/decimalMath";
import { appendAuditLogTx, getBootstrapState, isHarvestLockedTx } from "@/lib/serverBootstrap";
import { authorizeApiAction, jsonError, lockedError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
  try {
    const body = (await r.json()) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, r, {
      moduleId: "treasury",
      action: "create",
      dateChanged: Boolean(body.date),
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    const type = String(body.type || "CUSTOMER_RECEIPT");
    const targetId = String(body.targetId || "").trim();
    const treasuryId = String(body.treasuryId || "t1").trim();
    const amount = Number(body.amount) || 0;
    const baseVoucherNo =
      String(body.voucherNo || "").trim() ||
      `${type === "CUSTOMER_RECEIPT" ? "RV" : "PV"}-INST-${Math.floor(100 + Math.random() * 900)}`;
    const paymentDate = String(body.date || new Date().toISOString().slice(0, 10));
    const notes = String(body.notes || "دفعة مسجلة").trim();

    if (amount <= 0 || !targetId) {
      return jsonError("يرجى تحديد السجل وإدخال مبلغ صحيح", 400);
    }

    const result = await prisma.$transaction(async (tx) => {
      const treasury = await tx.treasuryAccount.findUnique({ where: { id: treasuryId } });
      if (!treasury) return { status: "TREASURY_NOT_FOUND" as const };

      let targetName = "";
      let phone = "";
      let saleTransactionId: string | null = null;
      let workerWageEntryId: string | null = null;
      let journalEntryId: string | null = null;

      const existingVoucher = await tx.installmentVoucher.findUnique({
        where: { voucherNo: baseVoucherNo },
      });
      const voucherNo = existingVoucher
        ? `${baseVoucherNo}-${Date.now().toString().slice(-4)}`
        : baseVoucherNo;

      const trRate = await getExchangeRateToYER(tx, treasury.currency, paymentDate);

      if (type === "CUSTOMER_RECEIPT") {
        const sale = await tx.saleTransaction.findUnique({
          where: { id: targetId },
          include: { customer: true },
        });
        if (!sale) return { status: "TARGET_NOT_FOUND" as const };
        if (await isHarvestLockedTx(tx, sale.projectId, sale.harvestName)) {
          return { status: "LOCKED" as const };
        }
        if (amount > dAdd(Number(sale.debitReceivable), 0.01, 4)) {
          throw new Error(
            `OVERPAYMENT_EXCEEDS_RECEIVABLE: المبلغ (${amount}) يتجاوز المتبقي على عملية البيع (${Number(sale.debitReceivable)}).`
          );
        }
        const nextCredit = dAdd(Number(sale.creditPaid), amount, 4);
        const nextDebit = Math.max(0, dSub(Number(sale.totalAmount), nextCredit, 4));
        await tx.saleTransaction.update({
          where: { id: sale.id },
          data: { creditPaid: nextCredit, debitReceivable: nextDebit },
        });
        // QAT-HIGH-021: Keep linked SalesInvoice paidAmount/balanceDue/status synchronized
        if (sale.journalEntryId) {
          const linkedInv = await tx.salesInvoice.findFirst({
            where: { journalEntryId: sale.journalEntryId, status: { not: "VOIDED" } },
          });
          if (linkedInv) {
            const invRate = await getExchangeRateToYER(tx, linkedInv.currency, paymentDate);
            const deltaInInv = linkedInv.currency === "YER" ? amount : dDiv(amount, invRate, 4);
            const invNextPaid = dAdd(Number(linkedInv.paidAmount), deltaInInv, 4);
            const invNextDue = Math.max(0, dSub(Number(linkedInv.totalAmount), invNextPaid, 4));
            await tx.salesInvoice.update({
              where: { id: linkedInv.id },
              data: {
                paidAmount: invNextPaid,
                balanceDue: invNextDue,
                status: invNextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
              },
            });
          }
        }
        await tx.treasuryAccount.update({
          where: { id: treasury.id },
          data: {
            balance: dAdd(Number(treasury.balance), dDiv(amount, trRate, 4), 4),
            balanceYER: dAdd(Number(treasury.balanceYER), amount, 4),
          },
        });
        const je = await postJournalEntry({
          tx,
          date: new Date(`${paymentDate}T12:00:00Z`),
          reference: voucherNo,
          narrationAr: `سند قبض دفعة ${voucherNo} من ${sale.customerName}`,
          narrationEn: `Customer Receipt ${voucherNo} - ${sale.customerName}`,
          sourceType: "CUSTOMER_RECEIPT",
          projectId: sale.projectId,
          costCenterId: body.costCenterId ? String(body.costCenterId).trim() : sale.customer.costCenterId ?? null,
          createdById: actor.userId ?? undefined,
          lines: [
            {
              accountId: treasury.accountId,
              debit: amount,
              projectId: sale.projectId,
              harvestCycleId: sale.harvestCycleId,
              memo: `تحصيل إلى ${treasury.nameAr}`,
            },
            {
              accountId: sale.customer.accountId,
              credit: amount,
              projectId: sale.projectId,
              harvestCycleId: sale.harvestCycleId,
              memo: `تخفيض مديونية ${sale.customerName}`,
            },
          ],
        });
        journalEntryId = je.id;
        targetName = `${sale.customerName} (${sale.saleBatchLabel})`;
        phone = sale.customerPhone || "";
        saleTransactionId = sale.id;
      } else {
        const workerEntry = await tx.workerWageEntry.findUnique({
          where: { id: targetId },
          include: { worker: true },
        });
        if (!workerEntry) return { status: "TARGET_NOT_FOUND" as const };
        if (await isHarvestLockedTx(tx, workerEntry.projectId, workerEntry.harvestName)) {
          return { status: "LOCKED" as const };
        }
        if (amount > dAdd(Number(workerEntry.debitBalance), 0.01, 4)) {
          throw new Error(
            `OVERPAYMENT_EXCEEDS_WAGE_DUE: المبلغ (${amount}) يتجاوز المستحق المتبقي للعامل (${Number(workerEntry.debitBalance)}).`
          );
        }
        const dailyLimit = Number(treasury.dailyLimit || 0);
        if (dailyLimit > 0) {
          const amountInTrCurr = dDiv(amount, trRate, 4);
          const dailyUsed = treasury.lastDailyResetDate === paymentDate ? Number(treasury.dailyUsedAmount || 0) : 0;
          if (dAdd(dailyUsed, amountInTrCurr, 4) > dailyLimit + 0.01) {
            throw new Error(`TREASURY_DAILY_LIMIT_EXCEEDED: الصرف يتجاوز الحد اليومي للخزينة (${dailyLimit}).`);
          }
          await tx.treasuryAccount.update({
            where: { id: treasury.id },
            data: {
              dailyUsedAmount: dAdd(dailyUsed, amountInTrCurr, 4),
              lastDailyResetDate: paymentDate,
            },
          });
        }
        const nextCredit = dAdd(Number(workerEntry.creditAmount), amount, 4);
        const nextDebit = Math.max(0, dSub(Number(workerEntry.totalWage), nextCredit, 4));
        await tx.workerWageEntry.update({
          where: { id: workerEntry.id },
          data: { creditAmount: nextCredit, debitBalance: nextDebit },
        });
        await tx.treasuryAccount.update({
          where: { id: treasury.id },
          data: {
            balance: dSub(Number(treasury.balance), dDiv(amount, trRate, 4), 4),
            balanceYER: dSub(Number(treasury.balanceYER), amount, 4),
          },
        });
        const workerRec = workerEntry.worker.accountId
          ? workerEntry.worker
          : await ensureWorkerWithAccountTx(tx, { name: workerEntry.workerName });

        if (workerRec.accountId) {
          const je = await postJournalEntry({
            tx,
            date: new Date(`${paymentDate}T12:00:00Z`),
            reference: voucherNo,
            narrationAr: `سند صرف دفعة أجر ${voucherNo} للعامل ${workerEntry.workerName}`,
            narrationEn: `Worker Payout ${voucherNo} - ${workerEntry.workerName}`,
            sourceType: "WORKER_PAYOUT",
            projectId: workerEntry.projectId,
            createdById: actor.userId ?? undefined,
            lines: [
              {
                accountId: workerRec.accountId,
                debit: amount,
                projectId: workerEntry.projectId,
                harvestCycleId: workerEntry.harvestCycleId,
                memo: `صرف مستحقات العامل ${workerEntry.workerName}`,
              },
              {
                accountId: treasury.accountId,
                credit: amount,
                projectId: workerEntry.projectId,
                harvestCycleId: workerEntry.harvestCycleId,
                memo: `صرف من ${treasury.nameAr}`,
              },
            ],
          });
          journalEntryId = je.id;
        }
        targetName = `${workerEntry.workerName} (${workerEntry.harvestName})`;
        workerWageEntryId = workerEntry.id;
      }

      const qrVerificationHash = computeQrVerificationCode(
        `INST:${voucherNo}|PARTY:${targetName}|AMT:${amount}|DATE:${paymentDate}`
      );

      const voucher = await tx.installmentVoucher.create({
        data: {
          voucherNo,
          type,
          saleTransactionId,
          workerWageEntryId,
          targetName,
          phone,
          treasuryAccountId: treasury.id,
          amountYER: amount,
          qrVerificationHash,
          paymentDate,
          notes,
          journalEntryId,
        },
      });

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: type === "CUSTOMER_RECEIPT" ? "سند قبض دفعة عميل" : "سند صرف دفعة عامل",
        entityReference: voucher.id,
        details: `سند ${voucherNo} — ${targetName} — المبلغ: ${amount.toLocaleString("en-US")} ريال`,
      });

      return { status: "OK" as const, voucher };
    });

    if (result.status === "TREASURY_NOT_FOUND") return jsonError("حساب الخزينة غير موجود", 404);
    if (result.status === "TARGET_NOT_FOUND") return jsonError("السجل المرتبط غير موجود", 404);
    if (result.status === "LOCKED") return lockedError();

    const state = await getBootstrapState();
    return NextResponse.json(
      { createdId: result.voucher.id, voucherNo: result.voucher.voucherNo, state },
      { status: 201 }
    );
  } catch (error) {
    console.error("POST /api/installments error:", error);
    return jsonError("تعذر حفظ سند الدفعة", 500);
  }
  });
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    let id = searchParams.get("id");
    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
      if (!id && body.id) id = String(body.id).trim();
    } catch {
      // Body may be empty
    }

    if (!id) return jsonError("يرجى تحديد معرف السند المطلوب حذفه", 400);
    const auth = await authorizeApiAction(body, req, {
      moduleId: "treasury",
      action: "delete",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    const result = await prisma.$transaction(async (tx) => {
      const voucher = await tx.installmentVoucher.findUnique({ where: { id } });
      if (!voucher) return { status: "NOT_FOUND" as const };

      const voucherAmt = Number(voucher.amountYER);

      // Revert sale balances (and check harvest lock first)
      if (voucher.saleTransactionId) {
        const sale = await tx.saleTransaction.findUnique({ where: { id: voucher.saleTransactionId } });
        if (sale) {
          if (await isHarvestLockedTx(tx, sale.projectId, sale.harvestName)) {
            return { status: "LOCKED" as const };
          }
          const nextCredit = Math.max(0, dSub(Number(sale.creditPaid), voucherAmt, 4));
          const nextDebit = Math.max(0, dSub(Number(sale.totalAmount), nextCredit, 4));
          await tx.saleTransaction.update({
            where: { id: sale.id },
            data: { creditPaid: nextCredit, debitReceivable: nextDebit },
          });
          if (sale.journalEntryId) {
            const linkedInv = await tx.salesInvoice.findFirst({
              where: { journalEntryId: sale.journalEntryId, status: { not: "VOIDED" } },
            });
            if (linkedInv) {
              const invRate = await getExchangeRateToYER(tx, linkedInv.currency, voucher.paymentDate);
              const revertInInv = linkedInv.currency === "YER" ? voucherAmt : dDiv(voucherAmt, invRate, 4);
              const invNextPaid = Math.max(0, dSub(Number(linkedInv.paidAmount), revertInInv, 4));
              const invNextDue = Math.max(0, dSub(Number(linkedInv.totalAmount), invNextPaid, 4));
              await tx.salesInvoice.update({
                where: { id: linkedInv.id },
                data: {
                  paidAmount: invNextPaid,
                  balanceDue: invNextDue,
                  status: invNextDue <= 0.005 ? "PAID" : invNextPaid > 0.005 ? "PARTIALLY_PAID" : "POSTED",
                },
              });
            }
          }
        }
      }

      // Revert worker balances (and check harvest lock first)
      if (voucher.workerWageEntryId) {
        const worker = await tx.workerWageEntry.findUnique({ where: { id: voucher.workerWageEntryId } });
        if (worker) {
          if (await isHarvestLockedTx(tx, worker.projectId, worker.harvestName)) {
            return { status: "LOCKED" as const };
          }
          const nextCredit = Math.max(0, dSub(Number(worker.creditAmount), voucherAmt, 4));
          const nextDebit = Math.max(0, dSub(Number(worker.totalWage), nextCredit, 4));
          await tx.workerWageEntry.update({
            where: { id: worker.id },
            data: { creditAmount: nextCredit, debitBalance: nextDebit },
          });
        }
      }

      // Revert treasury balance & balanceYER atomically
      const treasury = await tx.treasuryAccount.findUnique({ where: { id: voucher.treasuryAccountId } });
      if (treasury) {
        const tCur = (treasury.currency || "YER").toUpperCase();
        const tRateRow =
          tCur === "YER" ? null : await tx.currencyRate.findUnique({ where: { currencyCode: tCur } });
        const tRate = tCur === "YER" ? 1 : Number(tRateRow?.rateToYER) || (tCur === "SAR" ? 425 : 1620);
        const delta = voucher.type === "CUSTOMER_RECEIPT" ? -voucherAmt : voucherAmt;
        await tx.treasuryAccount.update({
          where: { id: treasury.id },
          data: {
            balance: Number(treasury.balance) + delta / tRate,
            balanceYER: Number(treasury.balanceYER) + delta,
          },
        });
      }

      // Atomic reversal of journal entry (never hard-delete posted GL entries)
      if (voucher.journalEntryId) {
        const existingJe = await tx.journalEntry.findUnique({
          where: { id: voucher.journalEntryId },
          select: { status: true, isReversed: true },
        });
        if (existingJe && existingJe.status !== "VOIDED" && !existingJe.isReversed) {
          await reverseJournalEntry({
            journalEntryId: voucher.journalEntryId,
            reason: `إلغاء سند دفعة: ${voucher.voucherNo}`,
            createdById: actor.userId ?? undefined,
            tx,
          });
        }
      }

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: "عكس وحذف سند دفعة",
        entityReference: voucher.id,
        details: `سند ${voucher.voucherNo} — المبلغ: ${voucherAmt.toLocaleString()} ريال`,
      });

      await tx.installmentVoucher.delete({ where: { id: voucher.id } });

      return { status: "OK" as const, voucher };
    });

    if (result.status === "NOT_FOUND") return jsonError("السند غير موجود", 404);
    if (result.status === "LOCKED") return lockedError();

    const state = await getBootstrapState();
    return NextResponse.json({ success: true, deletedId: id, voucherNo: result.voucher.voucherNo, state });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر حذف سند الدفعة";
    return jsonError(msg, 400);
  }
});
