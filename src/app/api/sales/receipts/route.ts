import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import {
  getExchangeRateToYER,
  postCustomerReceipt,
  postJournalEntry,
  recordAuditDiffTx,
  reverseJournalEntry,
} from "@/lib/accounting/ledgerService";
import { dAdd, dDiv, dMul, dSub } from "@/lib/decimalMath";

function parseReceiptAllocations(
  allocationsJson: string | null | undefined,
  fallbackInvoiceId: string | null | undefined,
  fallbackAmount: number
): Array<{ invoiceId: string; amount: number }> {
  if (allocationsJson) {
    try {
      const parsed = JSON.parse(allocationsJson) as Array<{ invoiceId?: string; amount?: number }>;
      if (Array.isArray(parsed)) {
        const clean = parsed
          .filter((a) => a && typeof a.invoiceId === "string" && a.invoiceId.trim() && Number(a.amount) > 0)
          .map((a) => ({ invoiceId: String(a.invoiceId).trim(), amount: Number(a.amount) }));
        if (clean.length > 0) return clean;
      }
    } catch {
      // fallback below
    }
  }
  return fallbackInvoiceId ? [{ invoiceId: fallbackInvoiceId, amount: fallbackAmount }] : [];
}
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { createWhatsAppDraftTx } from "@/lib/whatsapp/outboxService";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
  if (!auth.ok) return auth.response;
    const receipts = await prisma.receiptVoucher.findMany({
      take: 200,
      where: { documentStatus: { not: "VOIDED" } },
      include: {
        customer: { select: { id: true, code: true, nameAr: true, phone: true } },
        invoice: { select: { id: true, invoiceNumber: true, totalAmount: true, balanceDue: true } },
        treasury: { select: { id: true, code: true, nameAr: true, currency: true } },
        subProject: { select: { id: true, code: true, nameAr: true } },
      },
      orderBy: { date: "desc" },
    });
    return NextResponse.json({
      receipts: receipts.map((r) => ({
        ...r,
        amount: Number(r.amount),
      })),
    });
  } catch (error) {
    console.error("GET /api/sales/receipts error:", error);
    return jsonError("تعذر تحميل سندات القبض", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "sales",
      action: "create",
      dateChanged: Boolean(body.date),
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    const customerId = String(body.customerId || "").trim();
    const invoiceId = body.invoiceId ? String(body.invoiceId).trim() : null;
    const subProjectId = body.subProjectId ? String(body.subProjectId).trim() : null;
    const treasuryId = String(body.treasuryId || "").trim();
    const amount = Number(body.amount) || 0;
    const currency = String(body.currency || "YER").toUpperCase();
    const notes = body.notes ? String(body.notes).trim() : undefined;

    if (!customerId || !treasuryId || amount <= 0) {
      return jsonError("يرجى تحديد العميل والخزينة وإدخال مبلغ صحيح", 400);
    }

    const allocations = Array.isArray(body.allocations)
      ? (body.allocations as Array<Record<string, unknown>>)
          .filter((a) => a.invoiceId && Number(a.amount) > 0)
          .map((a) => ({ invoiceId: String(a.invoiceId).trim(), amount: Number(a.amount) }))
      : undefined;

    const result = await postCustomerReceipt({
      customerId,
      invoiceId,
      allocations,
      subProjectId,
      treasuryId,
      amount,
      currency,
      date: body.date ? String(body.date) : new Date(),
      notes,
      costCenterId: body.costCenterId ? String(body.costCenterId) : null,
      createdById: actor.userId ?? undefined,
    });

    // Queue an editable WhatsApp payment-receipt draft if customer has a linked phone
    try {
      await ensurePortalSchemaReady();
      const custPhone = result.receipt.customer?.phone;
      if (custPhone) {
        const portalAcc = await prisma.clientPortalAccount.findFirst({
          where: { customerId: result.receipt.customerId },
          select: { id: true, phone: true },
        });
        const openInvs = await prisma.salesInvoice.findMany({
          where: {
            customerId: result.receipt.customerId,
            balanceDue: { gt: 0 },
            status: { notIn: ["DRAFT", "VOIDED"] },
          },
          select: { balanceDue: true },
        });
        const balanceDue = openInvs.reduce((s, r) => s + Number(r.balanceDue || 0), 0);
        await createWhatsAppDraftTx(prisma, {
          eventType: "PAYMENT_RECEIPT",
          clientAccountId: portalAcc?.id ?? null,
          customerId: result.receipt.customerId,
          recipientName: result.receipt.customer?.nameAr || "العميل",
          recipientPhone: portalAcc?.phone || custPhone,
          variables: {
            receiptNumber: result.receipt.voucherNumber,
            paidAmount: Number(result.receipt.amount || 0).toLocaleString("en-US"),
            balanceDue: Math.round(balanceDue).toLocaleString("en-US"),
            currency: result.receipt.currency || "YER",
          },
        });
      }
    } catch {
      // Non-fatal: accounting receipt already posted
    }

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر إصدار سند القبض";
    return jsonError(msg, 400);
  }
});

async function handleReceiptUpdate(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف سند القبض مطلوب للتعديل", 400);

    const existing = await prisma.receiptVoucher.findUnique({
      where: { id },
      include: { customer: true, treasury: true, invoice: true },
    });
    if (!existing) return jsonError("سند القبض غير موجود", 404);
    if (existing.documentStatus === "VOIDED" || existing.documentStatus === "PENDING_APPROVAL") {
      return jsonError("لا يمكن تعديل سند قبض ملغى أو بانتظار الاعتماد", 400);
    }

    const dateChanged =
      body.date !== undefined &&
      String(body.date).slice(0, 10) !== existing.date.toISOString().slice(0, 10);

    const auth = await authorizeApiAction(body, req, {
      moduleId: "sales",
      action: "edit",
      dateChanged,
    });
    if (!auth.ok) return auth.response;

    const nextAmount = body.amount !== undefined ? Number(body.amount) : Number(existing.amount);
    if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
      return jsonError("مبلغ سند القبض غير صالح", 400);
    }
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

    const financialChanged =
      dateChanged ||
      Math.abs(nextAmount - Number(existing.amount)) > 0.005 ||
      nextTreasuryId !== existing.treasuryId ||
      nextSubProjectId !== existing.subProjectId;

    const updated = await prisma.$transaction(async (tx) => {
      let nextJournalEntryId = existing.journalEntryId;

      if (financialChanged) {
        const rcpRate =
          Number(existing.exchangeRate) > 0 && existing.currency !== "YER"
            ? Number(existing.exchangeRate)
            : await getExchangeRateToYER(tx, existing.currency, existing.date);
        const oldYER = dMul(Number(existing.amount), rcpRate, 4);
        const oldTrRate = await getExchangeRateToYER(tx, existing.treasury.currency, existing.date);

        await tx.treasuryAccount.update({
          where: { id: existing.treasuryId },
          data: {
            balance: dSub(Number(existing.treasury.balance), dDiv(oldYER, oldTrRate, 4), 4),
            balanceYER: dSub(Number(existing.treasury.balanceYER), oldYER, 4),
          },
        });

        const nextTreasury = await tx.treasuryAccount.findUnique({ where: { id: nextTreasuryId } });
        if (!nextTreasury) throw new Error("TREASURY_NOT_FOUND");
        const nextTrRate = await getExchangeRateToYER(tx, nextTreasury.currency, nextDate);
        const newYER = dMul(nextAmount, rcpRate, 4);

        await tx.treasuryAccount.update({
          where: { id: nextTreasury.id },
          data: {
            balance: dAdd(Number(nextTreasury.balance), dDiv(newYER, nextTrRate, 4), 4),
            balanceYER: dAdd(Number(nextTreasury.balanceYER), newYER, 4),
          },
        });

        const oldAllocations = parseReceiptAllocations(
          existing.allocationsJson,
          existing.invoiceId,
          Number(existing.amount)
        );
        if (oldAllocations.length > 0 && Math.abs(nextAmount - Number(existing.amount)) > 0.005) {
          if (oldAllocations.length > 1 && !Array.isArray(body.allocations)) {
            throw new Error("MULTI_ALLOCATION_UPDATE_REQUIRES_ALLOCATIONS: يرجى إرسال توزيع الفواتير المحدث.");
          }
          const newAllocations = Array.isArray(body.allocations)
            ? (body.allocations as Array<{ invoiceId?: string; amount?: number }>)
                .filter((a) => a && a.invoiceId && Number(a.amount) > 0)
                .map((a) => ({ invoiceId: String(a.invoiceId).trim(), amount: Number(a.amount) }))
            : [{ invoiceId: oldAllocations[0].invoiceId, amount: nextAmount }];

          const newAllocSum = newAllocations.reduce((s, a) => dAdd(s, a.amount, 4), 0);
          if (newAllocSum > dAdd(nextAmount, 0.01, 4)) {
            throw new Error("OVER_ALLOCATION: إجمالي التوزيع يتجاوز مبلغ سند القبض الجديد.");
          }

          for (const oa of oldAllocations) {
            const inv = await tx.salesInvoice.findUnique({ where: { id: oa.invoiceId } });
            if (!inv) continue;
            const invRate =
              Number(inv.exchangeRate) > 0 && inv.currency !== "YER"
                ? Number(inv.exchangeRate)
                : await getExchangeRateToYER(tx, inv.currency, inv.date);
            const revertInInv =
              existing.currency === inv.currency
                ? oa.amount
                : dDiv(dMul(oa.amount, rcpRate, 4), invRate, 4);
            const nextPaid = Math.max(0, dSub(Number(inv.paidAmount), revertInInv, 4));
            const nextDue = Math.max(0, dSub(Number(inv.totalAmount), nextPaid, 4));
            await tx.salesInvoice.update({
              where: { id: inv.id },
              data: {
                paidAmount: nextPaid,
                balanceDue: nextDue,
                status: nextDue <= 0.005 ? "PAID" : nextPaid > 0.005 ? "PARTIALLY_PAID" : "POSTED",
              },
            });
          }

          for (const na of newAllocations) {
            const inv = await tx.salesInvoice.findUnique({ where: { id: na.invoiceId } });
            if (!inv) throw new Error(`INVOICE_NOT_FOUND:${na.invoiceId}`);
            if (inv.customerId !== existing.customerId) throw new Error("INVOICE_CUSTOMER_MISMATCH");
            if (inv.status === "VOIDED" || inv.documentStatus === "VOIDED") {
              throw new Error("INVOICE_VOIDED");
            }
            const invRate =
              Number(inv.exchangeRate) > 0 && inv.currency !== "YER"
                ? Number(inv.exchangeRate)
                : await getExchangeRateToYER(tx, inv.currency, inv.date);
            const applyInInv =
              existing.currency === inv.currency
                ? na.amount
                : dDiv(dMul(na.amount, rcpRate, 4), invRate, 4);
            if (applyInInv > dAdd(Number(inv.balanceDue), 0.01, 4)) {
              throw new Error(`OVERRECEIPT_EXCEEDS_INVOICE_BALANCE:${inv.invoiceNumber}`);
            }
            const nextPaid = dAdd(Number(inv.paidAmount), applyInInv, 4);
            const nextDue = Math.max(0, dSub(Number(inv.totalAmount), nextPaid, 4));
            await tx.salesInvoice.update({
              where: { id: inv.id },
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
              reason: `تعديل سند القبض ${existing.voucherNumber}`,
            });
          }
        }

        const newJe = await postJournalEntry({
          tx,
          date: nextDate,
          reference: `${existing.voucherNumber}-REV`,
          narrationAr: `قيد معدل لسند القبض ${existing.voucherNumber} - ${existing.customer.nameAr}`,
          narrationEn: `Amended Receipt Voucher ${existing.voucherNumber}`,
          sourceType: "CUSTOMER_RECEIPT",
          sourceId: existing.id,
          projectId: existing.invoice?.projectId ?? null,
          subProjectId: nextSubProjectId,
          createdById: auth.actor.userId ?? undefined,
          lines: [
            {
              accountId: nextTreasury.accountId,
              debit: nextAmount,
              currency: existing.currency,
              exchangeRate: rcpRate,
              memo: `توريد إلى ${nextTreasury.nameAr}`,
              projectId: existing.invoice?.projectId ?? null,
              subProjectId: nextSubProjectId,
              harvestCycleId: existing.invoice?.harvestCycleId ?? null,
            },
            {
              accountId: existing.customer.accountId,
              credit: nextAmount,
              currency: existing.currency,
              exchangeRate: rcpRate,
              memo: nextNotes || `تحصيل معدل من العميل ${existing.customer.nameAr}`,
              projectId: existing.invoice?.projectId ?? null,
              subProjectId: nextSubProjectId,
              harvestCycleId: existing.invoice?.harvestCycleId ?? null,
            },
          ],
        });
        nextJournalEntryId = newJe.id;
      }

      const savedRate =
        Number(existing.exchangeRate) > 0 && existing.currency !== "YER"
          ? Number(existing.exchangeRate)
          : await getExchangeRateToYER(tx, existing.currency, nextDate);
      const receipt = await tx.receiptVoucher.update({
        where: { id },
        data: {
          date: nextDate,
          treasuryId: nextTreasuryId,
          subProjectId: nextSubProjectId,
          amount: nextAmount,
          foreignAmount: nextAmount,
          baseAmount: dMul(nextAmount, savedRate, 4),
          notes: nextNotes,
          journalEntryId: nextJournalEntryId,
          ...(typeof body._resolvedAllocationsJson === "string"
            ? { allocationsJson: body._resolvedAllocationsJson }
            : {}),
        },
        include: { customer: true, invoice: true, treasury: true },
      });

      await recordAuditDiffTx(tx, {
        userId: auth.actor.userId,
        action: "UPDATE",
        entity: "ReceiptVoucher",
        entityId: id,
        before: {
          date: existing.date.toISOString().slice(0, 10),
          amount: Number(existing.amount),
          treasuryId: existing.treasuryId,
        },
        after: {
          date: receipt.date.toISOString().slice(0, 10),
          amount: Number(receipt.amount),
          treasuryId: receipt.treasuryId,
        },
      });

      return receipt;
    });

    return NextResponse.json({ receipt: updated });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تعديل سند القبض";
    return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return handleReceiptUpdate(req);
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return handleReceiptUpdate(req);
});

