import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import {
  getExchangeRateToYER,
  postJournalEntry,
  postVendorPayment,
  recordAuditDiffTx,
  reverseJournalEntry,
} from "@/lib/accounting/ledgerService";
import { dAdd, dDiv, dMul, dSub } from "@/lib/decimalMath";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";

function parsePaymentAllocations(
  allocationsJson: string | null | undefined,
  fallbackBillId: string | null | undefined,
  fallbackAmount: number
): Array<{ billId: string; amount: number }> {
  if (allocationsJson) {
    try {
      const parsed = JSON.parse(allocationsJson) as Array<{ billId?: string; amount?: number }>;
      if (Array.isArray(parsed)) {
        const clean = parsed
          .filter((a) => a && typeof a.billId === "string" && a.billId.trim() && Number(a.amount) > 0)
          .map((a) => ({ billId: String(a.billId).trim(), amount: Number(a.amount) }));
        if (clean.length > 0) return clean;
      }
    } catch {
      // fallback below
    }
  }
  return fallbackBillId ? [{ billId: fallbackBillId, amount: fallbackAmount }] : [];
}

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "procurement", action: "view" });
  if (!auth.ok) return auth.response;
    const { searchParams } = new URL(req.url);
    const vendorId = searchParams.get("vendorId");
    const includeVoided = searchParams.get("includeVoided") === "true";

    const limitParam = Number.parseInt(searchParams.get("limit") || searchParams.get("pageSize") || "200", 10);
    const take = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 500) : 200;

    const payments = await prisma.paymentVoucher.findMany({
      take,
      where: {
        ...(vendorId && vendorId !== "ALL" ? { vendorId } : {}),
        ...(includeVoided ? {} : { documentStatus: { not: "VOIDED" } }),
      },
      include: {
        vendor: { select: { id: true, code: true, nameAr: true, nameEn: true, phone: true } },
        bill: { select: { id: true, billNumber: true, totalAmount: true, balanceDue: true } },
        treasury: { select: { id: true, code: true, nameAr: true, nameEn: true, currency: true } },
        subProject: { select: { id: true, code: true, nameAr: true } },
      },
      orderBy: { date: "desc" },
    });

    return NextResponse.json({
      payments: payments.map((p) => ({
        id: p.id,
        voucherNumber: p.voucherNumber,
        date: p.date.toISOString(),
        vendorId: p.vendorId,
        vendor: p.vendor,
        billId: p.billId,
        bill: p.bill
          ? {
              id: p.bill.id,
              billNumber: p.bill.billNumber,
              totalAmount: Number(p.bill.totalAmount),
              balanceDue: Number(p.bill.balanceDue),
            }
          : null,
        treasuryId: p.treasuryId,
        treasury: p.treasury,
        amount: Number(p.amount),
        transferFee: Number(p.transferFee),
        currency: p.currency,
        referenceNumber: p.referenceNumber,
        projectId: p.projectId,
        subProjectId: p.subProjectId,
        subProject: p.subProject,
        acquisitionCycleId: p.acquisitionCycleId,
        notes: p.notes,
        journalEntryId: p.journalEntryId,
        qrVerificationHash: p.qrVerificationHash,
      })),
    });
  } catch (error) {
    console.error("GET /api/procurement/payments error:", error);
    return jsonError("تعذر تحميل سندات صرف الموردين", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "procurement",
      action: "treasury",
      dateChanged: Boolean(body.date),
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    const vendorId = String(body.vendorId || "").trim();
    const billId = body.billId ? String(body.billId).trim() : null;
    const projectId = body.projectId ? String(body.projectId).trim() : null;
    const subProjectId = body.subProjectId ? String(body.subProjectId).trim() : null;
    const acquisitionCycleId = body.acquisitionCycleId ? String(body.acquisitionCycleId).trim() : null;
    const treasuryId = String(body.treasuryId || "").trim();
    const amount = Number(body.amount) || 0;
    const transferFee = Number(body.transferFee) || 0;
    const currency = String(body.currency || "YER").toUpperCase();
    const referenceNumber = body.referenceNumber ? String(body.referenceNumber).trim() : undefined;
    const notes = body.notes ? String(body.notes).trim() : undefined;

    if (!vendorId || !treasuryId || amount <= 0) {
      return jsonError("يرجى تحديد المورد والخزينة وإدخال مبلغ صحيح", 400);
    }

    const allocations = Array.isArray(body.allocations)
      ? (body.allocations as Array<Record<string, unknown>>)
          .filter((a) => a.billId && Number(a.amount) > 0)
          .map((a) => ({ billId: String(a.billId).trim(), amount: Number(a.amount) }))
      : undefined;

    const result = await postVendorPayment({
      vendorId,
      billId,
      allocations,
      projectId,
      subProjectId,
      acquisitionCycleId,
      treasuryId,
      amount,
      transferFee,
      currency,
      date: body.date ? String(body.date) : new Date(),
      referenceNumber,
      notes,
      costCenterId: body.costCenterId ? String(body.costCenterId) : null,
      createdById: actor.userId ?? undefined,
    });

    return NextResponse.json(
      { payment: result.voucher, journalEntry: result.journalEntry },
      { status: 201 }
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر إصدار سند صرف المورد";
    return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
  }
});

async function handlePaymentUpdate(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف سند الصرف مطلوب للتعديل", 400);

    const existing = await prisma.paymentVoucher.findUnique({
      where: { id },
      include: { vendor: true, treasury: true },
    });
    if (!existing) return jsonError("سند الصرف غير موجود", 404);
    if (existing.documentStatus === "VOIDED" || existing.documentStatus === "PENDING_APPROVAL") {
      return jsonError("لا يمكن تعديل سند صرف ملغى أو بانتظار الاعتماد", 400);
    }

    const dateChanged =
      body.date !== undefined &&
      String(body.date).slice(0, 10) !== existing.date.toISOString().slice(0, 10);

    const auth = await authorizeApiAction(body, req, {
      moduleId: "procurement",
      action: "edit",
      dateChanged,
    });
    if (!auth.ok) return auth.response;

    const nextAmount = body.amount !== undefined ? Number(body.amount) : Number(existing.amount);
    if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
      return jsonError("مبلغ الصرف غير صالح", 400);
    }
    const nextFee =
      body.transferFee !== undefined ? Math.max(0, Number(body.transferFee) || 0) : Number(existing.transferFee);
    const nextTreasuryId = body.treasuryId ? String(body.treasuryId).trim() : existing.treasuryId;
    const nextSubProjectId =
      body.subProjectId !== undefined
        ? body.subProjectId
          ? String(body.subProjectId).trim()
          : null
        : existing.subProjectId;
    const nextDate = body.date ? new Date(String(body.date)) : existing.date;
    const nextNotes =
      body.notes !== undefined ? (body.notes ? String(body.notes).trim() : null) : existing.notes;
    const nextRef =
      body.referenceNumber !== undefined
        ? body.referenceNumber
          ? String(body.referenceNumber).trim()
          : null
        : existing.referenceNumber;

    const financialChanged =
      dateChanged ||
      Math.abs(nextAmount - Number(existing.amount)) > 0.005 ||
      Math.abs(nextFee - Number(existing.transferFee)) > 0.005 ||
      nextTreasuryId !== existing.treasuryId ||
      nextSubProjectId !== existing.subProjectId;

    const updated = await prisma.$transaction(async (tx) => {
      let nextJournalEntryId = existing.journalEntryId;

      if (financialChanged) {
        const payRate =
          Number(existing.exchangeRate) > 0 && existing.currency !== "YER"
            ? Number(existing.exchangeRate)
            : await getExchangeRateToYER(tx, existing.currency, existing.date);

        const oldOut = dAdd(Number(existing.amount), Number(existing.transferFee), 4);
        const oldOutYER = dMul(oldOut, payRate, 4);
        const oldTrRate = await getExchangeRateToYER(tx, existing.treasury.currency, existing.date);

        // Restore old treasury deduction
        await tx.treasuryAccount.update({
          where: { id: existing.treasuryId },
          data: {
            balance: dAdd(Number(existing.treasury.balance), dDiv(oldOutYER, oldTrRate, 4), 4),
            balanceYER: dAdd(Number(existing.treasury.balanceYER), oldOutYER, 4),
          },
        });

        const nextTreasury = await tx.treasuryAccount.findUnique({ where: { id: nextTreasuryId } });
        if (!nextTreasury) throw new Error("TREASURY_NOT_FOUND");
        const nextTrRate = await getExchangeRateToYER(tx, nextTreasury.currency, nextDate);
        const newOut = dAdd(nextAmount, nextFee, 4);
        const newOutYER = dMul(newOut, payRate, 4);

        await tx.treasuryAccount.update({
          where: { id: nextTreasury.id },
          data: {
            balance: dSub(Number(nextTreasury.balance), dDiv(newOutYER, nextTrRate, 4), 4),
            balanceYER: dSub(Number(nextTreasury.balanceYER), newOutYER, 4),
          },
        });

        const oldAllocations = parsePaymentAllocations(
          existing.allocationsJson,
          existing.billId,
          Number(existing.amount)
        );
        if (oldAllocations.length > 0 && Math.abs(nextAmount - Number(existing.amount)) > 0.005) {
          if (oldAllocations.length > 1 && !Array.isArray(body.allocations)) {
            throw new Error("MULTI_ALLOCATION_UPDATE_REQUIRES_ALLOCATIONS: يرجى إرسال توزيع الفواتير المحدث أو إلغاء السند وإعادة إصداره.");
          }
          const newAllocations = Array.isArray(body.allocations)
            ? (body.allocations as Array<{ billId?: string; amount?: number }>)
                .filter((a) => a && a.billId && Number(a.amount) > 0)
                .map((a) => ({ billId: String(a.billId).trim(), amount: Number(a.amount) }))
            : [{ billId: oldAllocations[0].billId, amount: nextAmount }];

          const newAllocSum = newAllocations.reduce((s, a) => dAdd(s, a.amount, 4), 0);
          if (newAllocSum > dAdd(nextAmount, 0.01, 4)) {
            throw new Error("OVER_ALLOCATION: إجمالي التوزيع يتجاوز مبلغ سند الصرف الجديد.");
          }

          // Revert old allocations first
          for (const oa of oldAllocations) {
            const bill = await tx.vendorBill.findUnique({ where: { id: oa.billId } });
            if (!bill) continue;
            const billRate =
              Number(bill.exchangeRate) > 0 && bill.currency !== "YER"
                ? Number(bill.exchangeRate)
                : await getExchangeRateToYER(tx, bill.currency, bill.date);
            const revertInBill =
              existing.currency === bill.currency
                ? oa.amount
                : dDiv(dMul(oa.amount, payRate, 4), billRate, 4);
            const nextPaid = Math.max(0, dSub(Number(bill.paidAmount), revertInBill, 4));
            const nextDue = Math.max(0, dSub(Number(bill.totalAmount), nextPaid, 4));
            await tx.vendorBill.update({
              where: { id: bill.id },
              data: {
                paidAmount: nextPaid,
                balanceDue: nextDue,
                status: nextDue <= 0.005 ? "PAID" : nextPaid > 0.005 ? "PARTIALLY_PAID" : "POSTED",
              },
            });
          }

          // Apply new allocations with ownership & overpayment checks
          for (const na of newAllocations) {
            const bill = await tx.vendorBill.findUnique({ where: { id: na.billId } });
            if (!bill) throw new Error(`BILL_NOT_FOUND:${na.billId}`);
            if (bill.vendorId !== existing.vendorId) throw new Error("BILL_VENDOR_MISMATCH");
            if (bill.status === "VOIDED" || bill.documentStatus === "VOIDED") {
              throw new Error("BILL_VOIDED");
            }
            const billRate =
              Number(bill.exchangeRate) > 0 && bill.currency !== "YER"
                ? Number(bill.exchangeRate)
                : await getExchangeRateToYER(tx, bill.currency, bill.date);
            const applyInBill =
              existing.currency === bill.currency
                ? na.amount
                : dDiv(dMul(na.amount, payRate, 4), billRate, 4);
            if (applyInBill > dAdd(Number(bill.balanceDue), 0.01, 4)) {
              throw new Error(`OVERPAYMENT_EXCEEDS_BILL_BALANCE:${bill.billNumber}`);
            }
            const nextPaid = dAdd(Number(bill.paidAmount), applyInBill, 4);
            const nextDue = Math.max(0, dSub(Number(bill.totalAmount), nextPaid, 4));
            await tx.vendorBill.update({
              where: { id: bill.id },
              data: {
                paidAmount: nextPaid,
                balanceDue: nextDue,
                status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
              },
            });
          }
          body._resolvedAllocationsJson = JSON.stringify(newAllocations);
        }

        if (existing.journalEntryId) {
          const existingJe = await tx.journalEntry.findUnique({
            where: { id: existing.journalEntryId },
            select: { status: true, isReversed: true },
          });
          if (existingJe && existingJe.status !== "VOIDED" && !existingJe.isReversed) {
            await reverseJournalEntry({
              tx,
              journalEntryId: existing.journalEntryId,
              createdById: auth.actor.userId ?? undefined,
              reason: `تعديل سند الصرف ${existing.voucherNumber}`,
            });
          }
        }

        const newJe = await postJournalEntry({
          tx,
          date: nextDate,
          reference: `${existing.voucherNumber}-REV`,
          narrationAr: `قيد معدل لسند الصرف ${existing.voucherNumber} - ${existing.vendor.nameAr}`,
          narrationEn: `Amended Payment Voucher ${existing.voucherNumber}`,
          sourceType: "VENDOR_PAYMENT",
          sourceId: existing.id,
          projectId: existing.projectId,
          subProjectId: nextSubProjectId,
          createdById: auth.actor.userId ?? undefined,
          lines: [
            {
              accountId: existing.vendor.accountId,
              debit: nextAmount,
              currency: existing.currency,
              exchangeRate: payRate,
              memo: nextNotes || `سداد معدل للمورد ${existing.vendor.nameAr}`,
              projectId: existing.projectId,
              subProjectId: nextSubProjectId,
            },
            ...(nextFee > 0
              ? [
                  {
                    accountCode: "531201",
                    debit: nextFee,
                    currency: existing.currency,
                    exchangeRate: payRate,
                    memo: `رسوم تحويل معدلة ${existing.voucherNumber}`,
                    projectId: existing.projectId,
                    subProjectId: nextSubProjectId,
                  },
                ]
              : []),
            {
              accountId: nextTreasury.accountId,
              credit: newOut,
              currency: existing.currency,
              exchangeRate: payRate,
              memo: `صرف من ${nextTreasury.nameAr}`,
              projectId: existing.projectId,
              subProjectId: nextSubProjectId,
            },
          ],
        });
        nextJournalEntryId = newJe.id;
      }

      const voucherRate =
        Number(existing.exchangeRate) > 0 && existing.currency !== "YER"
          ? Number(existing.exchangeRate)
          : await getExchangeRateToYER(tx, existing.currency, nextDate);
      const voucher = await tx.paymentVoucher.update({
        where: { id },
        data: {
          date: nextDate,
          treasuryId: nextTreasuryId,
          subProjectId: nextSubProjectId,
          amount: nextAmount,
          foreignAmount: nextAmount,
          baseAmount: dMul(nextAmount, voucherRate, 4),
          transferFee: nextFee,
          referenceNumber: nextRef,
          notes: nextNotes,
          journalEntryId: nextJournalEntryId,
          ...(typeof body._resolvedAllocationsJson === "string"
            ? { allocationsJson: body._resolvedAllocationsJson }
            : {}),
        },
        include: { vendor: true, bill: true, treasury: true },
      });

      await recordAuditDiffTx(tx, {
        userId: auth.actor.userId,
        action: "UPDATE",
        entity: "PaymentVoucher",
        entityId: id,
        before: {
          date: existing.date.toISOString().slice(0, 10),
          amount: Number(existing.amount),
          transferFee: Number(existing.transferFee),
          treasuryId: existing.treasuryId,
        },
        after: {
          date: voucher.date.toISOString().slice(0, 10),
          amount: Number(voucher.amount),
          transferFee: Number(voucher.transferFee),
          treasuryId: voucher.treasuryId,
        },
      });

      return voucher;
    });

    return NextResponse.json({ payment: updated });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تعديل سند الصرف";
    return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return handlePaymentUpdate(req);
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return handlePaymentUpdate(req);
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
      // Body may be empty when passing query param ?id=...
    }

    if (!id) return jsonError("يرجى تحديد معرف سند الصرف المطلوب حذفه", 400);

    const auth = await authorizeApiAction(body, req, {
      moduleId: "procurement",
      action: "delete",
    });
    if (!auth.ok) return auth.response;

    const existing = await prisma.paymentVoucher.findUnique({
      where: { id },
      include: { bill: true, treasury: true },
    });
    if (!existing) return jsonError("سند صرف المورد غير موجود", 404);
    if (existing.documentStatus === "VOIDED") {
      return jsonError("سند صرف المورد ملغى مسبقاً", 400);
    }

    await prisma.$transaction(async (tx) => {
      const payRate =
        Number(existing.exchangeRate) > 0 && existing.currency !== "YER"
          ? Number(existing.exchangeRate)
          : await getExchangeRateToYER(tx, existing.currency, existing.date);

      // 1. Revert ALL allocated bill balances (both single billId and multi-bill allocationsJson)
      const allocations = parsePaymentAllocations(
        existing.allocationsJson,
        existing.billId,
        Number(existing.amount)
      );
      for (const alloc of allocations) {
        const bill = await tx.vendorBill.findUnique({ where: { id: alloc.billId } });
        if (!bill) continue;
        const billRate =
          Number(bill.exchangeRate) > 0 && bill.currency !== "YER"
            ? Number(bill.exchangeRate)
            : await getExchangeRateToYER(tx, bill.currency, bill.date);

        const revertInBill =
          existing.currency === bill.currency
            ? alloc.amount
            : dDiv(dMul(alloc.amount, payRate, 4), billRate, 4);
        const nextPaid = Math.max(0, dSub(Number(bill.paidAmount), revertInBill, 4));
        const nextDue = Math.max(0, dSub(Number(bill.totalAmount), nextPaid, 4));
        const nextStatus =
          bill.status === "VOIDED"
            ? "VOIDED"
            : nextPaid <= 0.005
            ? "POSTED"
            : "PARTIALLY_PAID";
        await tx.vendorBill.update({
          where: { id: bill.id },
          data: {
            paidAmount: nextPaid,
            balanceDue: nextDue,
            status: nextStatus,
          },
        });
      }

      // 2. Restore Treasury balance & balanceYER (stored baseAmount + transferFee)
      if (existing.treasury) {
        const trRate = await getExchangeRateToYER(tx, existing.treasury.currency, existing.date);
        const storedBase =
          Number(existing.baseAmount) > 0
            ? Number(existing.baseAmount)
            : dMul(Number(existing.amount), payRate, 4);
        const totalOutYER = dAdd(storedBase, dMul(Number(existing.transferFee), payRate, 4), 4);
        await tx.treasuryAccount.update({
          where: { id: existing.treasuryId },
          data: {
            balance: dAdd(Number(existing.treasury.balance), dDiv(totalOutYER, trRate, 4), 4),
            balanceYER: dAdd(Number(existing.treasury.balanceYER), totalOutYER, 4),
          },
        });
      }

      // 3. Atomic GL reversal (never hard-delete posted GL entries)
      if (existing.journalEntryId) {
        const existingJe = await tx.journalEntry.findUnique({
          where: { id: existing.journalEntryId },
          select: { status: true, isReversed: true },
        });
        if (existingJe && existingJe.status !== "VOIDED" && !existingJe.isReversed) {
          await reverseJournalEntry({
            journalEntryId: existing.journalEntryId,
            reason: `إلغاء وعكس سند صرف مورد: ${existing.voucherNumber}`,
            createdById: auth.actor.userId ?? undefined,
            tx,
          });
        }
      }

      // 4. Audit trail
      await recordAuditDiffTx(tx, {
        userId: auth.actor.userId,
        action: "VOID",
        entity: "PaymentVoucher",
        entityId: id,
        before: {
          voucherNumber: existing.voucherNumber,
          vendorId: existing.vendorId,
          amount: Number(existing.amount),
          transferFee: Number(existing.transferFee),
          documentStatus: existing.documentStatus,
          date: existing.date.toISOString().slice(0, 10),
        },
        after: {
          documentStatus: "VOIDED",
        },
      });

      // 5. Soft-void payment voucher instead of hard-delete
      await tx.paymentVoucher.update({
        where: { id },
        data: { documentStatus: "VOIDED" },
      });
    });

    return NextResponse.json({
      success: true,
      voided: true,
      deletedId: id,
      voucherNumber: existing.voucherNumber,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر إلغاء سند الصرف";
    return jsonError(msg, 400);
  }
});

