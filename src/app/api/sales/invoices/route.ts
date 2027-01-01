import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import {
  getExchangeRateToYER,
  postJournalEntry,
  postSalesInvoice,
  recordAuditDiffTx,
  reverseJournalEntry,
} from "@/lib/accounting/ledgerService";
import { dAdd, dMul, dSub } from "@/lib/decimalMath";
import { mapProjectIdToSalesRevenueCode } from "@/lib/accounting/coaCatalog";
import { authorizeApiAction, jsonError, lockedError } from "@/lib/apiHelpers";
import { resolveDirectSaleCustomerPolicyTx } from "@/lib/sales/walkInCustomerPolicy";
import {
  convertDraftSalesInvoice,
  deleteDraftSalesInvoice,
  getDraftSalesInvoice,
  listDraftSalesInvoices,
  releaseDraftSoftHold,
  releaseExpiredDraftSoftHoldsTx,
  saveDraftSalesInvoice,
} from "@/lib/sales/directSalesDraftEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
  if (!auth.ok) return auth.response;
    const { searchParams } = new URL(req.url);
    const projectId = searchParams.get("projectId");
    const statusParam = (searchParams.get("status") || "").trim().toUpperCase();
    const draftIdParam = (searchParams.get("draftId") || "").trim();
    const limitParam = Number.parseInt(searchParams.get("limit") || searchParams.get("pageSize") || "200", 10);
    const take = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 500) : 200;

    if (draftIdParam) {
      const draft = await getDraftSalesInvoice(draftIdParam);
      if (!draft) return jsonError("المسودة غير موجودة", 404);
      return NextResponse.json({ draft });
    }

    if (statusParam === "DRAFT") {
      const drafts = await listDraftSalesInvoices({
        projectId: projectId && projectId !== "ALL" ? projectId : null,
        limit: take,
      });
      return NextResponse.json({ drafts });
    }

    const invoices = await prisma.salesInvoice.findMany({
      take,
      where: {
        status: { not: "DRAFT" },
        ...(projectId && projectId !== "ALL" ? { projectId } : {}),
      },
      include: {
        customer: { select: { id: true, code: true, nameAr: true, phone: true } },
        project: { select: { id: true, code: true, nameAr: true } },
        subProject: { select: { id: true, code: true, nameAr: true } },
        harvestCycle: { select: { id: true, name: true } },
      },
      orderBy: { date: "desc" },
    });
    return NextResponse.json({
      invoices: invoices.map((inv) => ({
        ...inv,
        totalAmount: Number(inv.totalAmount),
        paidAmount: Number(inv.paidAmount),
        balanceDue: Number(inv.balanceDue),
      })),
    });
  } catch (error) {
    console.error("GET /api/sales/invoices error:", error);
    return jsonError("تعذر تحميل فواتير المبيعات", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || "").trim().toUpperCase();
    const auth = await authorizeApiAction(body, req, {
      moduleId: "sales",
      action: "create",
      dateChanged: Boolean(body.date),
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    // Park / update a tenant-scoped DRAFT invoice (no GL posting, optional soft hold metadata)
    if (action === "SAVE_DRAFT") {
      const projectId = String(body.projectId || "").trim();
      if (!projectId) {
        return jsonError("يرجى اختيار المشروع الزراعي / المزرعة لحفظ المسودة", 400);
      }
      const rawItems = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : [];
      const draft = await saveDraftSalesInvoice({
        draftId: body.draftId ? String(body.draftId).trim() : null,
        projectId,
        subProjectId: body.subProjectId ? String(body.subProjectId).trim() : null,
        harvestCycleId: body.harvestCycleId ? String(body.harvestCycleId).trim() : null,
        harvest: body.harvest ? String(body.harvest).trim() : null,
        grade: body.grade ? String(body.grade).trim() : null,
        customerId: body.customerId ? String(body.customerId).trim() : null,
        customerName: body.customerName ? String(body.customerName).trim() : null,
        customerPhone: body.customerPhone ? String(body.customerPhone).trim() : null,
        currency: String(body.currency || "YER").toUpperCase(),
        dailyBatchLabel: body.dailyBatchLabel ? String(body.dailyBatchLabel).trim() : null,
        salesOfficerId: actor.userId ?? null,
        salesOfficerTitle: body.salesOfficerTitle
          ? String(body.salesOfficerTitle).trim()
          : actor.userDisplay || "مسؤول المبيعات",
        paymentMode:
          body.paymentMode === "CREDIT" || body.paymentMode === "SPLIT"
            ? body.paymentMode
            : "CASH",
        paidNow: Number(body.paidAmount ?? body.paidNow ?? 0) || 0,
        tenderedCash:
          body.tenderedCash !== undefined && body.tenderedCash !== null
            ? Number(body.tenderedCash)
            : null,
        notes: body.notes ? String(body.notes).trim() : null,
        enableSoftHold: Boolean(body.enableSoftHold),
        holdTtlMinutes: Number(body.holdTtlMinutes) || 0,
        items: rawItems.map((it) => ({
          description: String(it.description || "علاقية / صنف زراعي").trim(),
          quantity: Math.max(0, Number(it.quantity) || 0) || 1,
          unitPrice: Math.max(0, Number(it.unitPrice) || 0),
          itemId: it.itemId ? String(it.itemId).trim() : null,
          warehouseId: it.warehouseId ? String(it.warehouseId).trim() : null,
          unitId: it.unitId ? String(it.unitId).trim() : null,
        })),
        actor: {
          userId: actor.userId ?? null,
          userRole: actor.userRole,
          userDisplay: actor.userDisplay || "مسؤول المبيعات",
        },
      });
      return NextResponse.json({ success: true, draft }, { status: 201 });
    }

    if (action === "CONVERT_DRAFT") {
      const draftId = String(body.draftId || body.id || "").trim();
      if (!draftId) return jsonError("معرف المسودة مطلوب للتحويل", 400);
      const converted = await convertDraftSalesInvoice({
        draftId,
        paidAmount: body.paidAmount !== undefined ? Number(body.paidAmount) : undefined,
        treasuryAccountId: body.treasuryAccountId ? String(body.treasuryAccountId).trim() : null,
        revenueAccountCode: body.revenueAccountCode ? String(body.revenueAccountCode).trim() : null,
        date: body.date ? String(body.date) : new Date(),
        notes: body.notes !== undefined ? String(body.notes).trim() : undefined,
        overrideCreditLimit: Boolean(body.overrideCreditLimit),
        actor: {
          userId: actor.userId ?? null,
          userRole: actor.userRole,
          userDisplay: actor.userDisplay || "مسؤول المبيعات",
        },
      });
      return NextResponse.json({ success: true, ...converted }, { status: 201 });
    }

    if (action === "RELEASE_DRAFT_HOLD") {
      const draftId = String(body.draftId || body.id || "").trim();
      if (!draftId) return jsonError("معرف المسودة مطلوب", 400);
      const draft = await releaseDraftSoftHold(draftId);
      if (!draft) return jsonError("المسودة غير موجودة", 404);
      return NextResponse.json({ success: true, draft });
    }

    if (action === "RELEASE_EXPIRED_HOLDS") {
      const result = await prisma.$transaction((tx) => releaseExpiredDraftSoftHoldsTx(tx));
      return NextResponse.json({ success: true, ...result });
    }

    let customerId = String(body.customerId || "").trim();
    const isWalkIn = Boolean(body.isWalkIn);
    const walkInName = body.customerName ? String(body.customerName).trim() : null;
    const walkInPhone = body.customerPhone ? String(body.customerPhone).trim() : null;
    const paymentModeRaw = String(body.paymentMode || "").trim().toUpperCase();
    const paymentMode: "CASH" | "CREDIT" | "SPLIT" | undefined =
      paymentModeRaw === "CASH" || paymentModeRaw === "CREDIT" || paymentModeRaw === "SPLIT"
        ? paymentModeRaw
        : undefined;
    const paidImmediate = Number(body.paidAmount ?? body.creditPaidImmediate ?? 0) || 0;
    const projectId = String(body.projectId || "").trim();
    const subProjectId = body.subProjectId ? String(body.subProjectId).trim() : null;
    const harvestCycleId = body.harvestCycleId ? String(body.harvestCycleId).trim() : null;
    const invTypeRaw = String(body.invoiceType || "INVOICE").toUpperCase();
    const invoiceType =
      invTypeRaw === "CREDIT_NOTE" || invTypeRaw === "DEBIT_NOTE" ? invTypeRaw : "INVOICE";
    const originalInvoiceId = body.originalInvoiceId ? String(body.originalInvoiceId).trim() : null;
    const rawItems = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : undefined;
    const parsedItems = rawItems?.map((it) => ({
      description: String(it.description || "صنف مبيعات").trim(),
      quantity: Number(it.quantity) || 1,
      unitPrice: Number(it.unitPrice) || 0,
      itemId: it.itemId ? String(it.itemId).trim() : null,
      warehouseId: it.warehouseId ? String(it.warehouseId).trim() : null,
      unitId: it.unitId ? String(it.unitId).trim() : null,
      taxCodeId: it.taxCodeId ? String(it.taxCodeId).trim() : null,
      whtCodeId: it.whtCodeId ? String(it.whtCodeId).trim() : null,
    }));
    const itemsTotal = parsedItems?.reduce((s, it) => s + it.quantity * it.unitPrice, 0) ?? 0;
    const amount = Number(body.amount) || itemsTotal;
    const currency = String(body.currency || "YER").toUpperCase();
    const notes = body.notes ? String(body.notes).trim() : undefined;

    if ((!customerId && !isWalkIn && !walkInName) || !projectId || amount <= 0) {
      return jsonError("يرجى تحديد العميل (أو بيع حضوري نقدي) والمشروع وإدخال المبلغ", 400);
    }

    if (!customerId) {
      const policy = await prisma.$transaction((tx) =>
        resolveDirectSaleCustomerPolicyTx(tx, {
          customerName: walkInName,
          customerPhone: walkInPhone,
          isWalkIn,
          totalAmount: amount,
          paidAmount: paymentMode === "CASH" && paidImmediate <= 0 ? amount : paidImmediate,
          paymentMode,
          actor,
        })
      );
      customerId = policy.customer.id;
    }

    const customAccount =
      body.customAccount && typeof body.customAccount === "object"
        ? (body.customAccount as { nameAr: string; nameEn?: string; parentCode: string; code?: string })
        : undefined;
    const revenueAccountCode = body.revenueAccountCode ? String(body.revenueAccountCode).trim() : undefined;
    const revenueAccountId = body.revenueAccountId ? String(body.revenueAccountId).trim() : undefined;
    const treasuryAccountId = body.treasuryAccountId ? String(body.treasuryAccountId).trim() : undefined;
    const sequenceNumber = body.sequenceNumber ? String(body.sequenceNumber).trim() : undefined;
    const dailyBatchLabel = body.dailyBatchLabel ? String(body.dailyBatchLabel).trim() : undefined;
    const salesOfficerId = body.salesOfficerId ? String(body.salesOfficerId).trim() : undefined;
    const salesOfficerTitle = body.salesOfficerTitle ? String(body.salesOfficerTitle).trim() : undefined;
    const overrideCreditLimit =
      Boolean(body.overrideCreditLimit) &&
      (actor.userRole === "SUPER_ADMIN" || actor.userRole === "CHIEF_ACCOUNTANT");

    const result = await postSalesInvoice({
      customerId,
      projectId,
      subProjectId,
      harvestCycleId,
      invoiceType,
      originalInvoiceId,
      items: parsedItems,
      amount,
      currency,
      date: body.date ? String(body.date) : new Date(),
      dueDate: body.dueDate ? String(body.dueDate) : null,
      taxCodeId: body.taxCodeId ? String(body.taxCodeId).trim() : null,
      whtCodeId: body.whtCodeId ? String(body.whtCodeId).trim() : null,
      taxInclusive: Boolean(body.taxInclusive),
      overrideCreditLimit,
      notes,
      revenueAccountId,
      revenueAccountCode,
      customAccount,
      sequenceNumber,
      dailyBatchLabel,
      salesOfficerId,
      salesOfficerTitle,
      treasuryAccountId,
      costCenterId: body.costCenterId ? String(body.costCenterId) : null,
      createdById: actor.userId ?? undefined,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر إصدار فاتورة المبيعات";
    if (msg.includes("HARVEST_LOCKED")) return lockedError();
    return jsonError(msg, 400);
  }
});

async function handleInvoiceUpdate(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف فاتورة المبيعات مطلوب", 400);

    const existing = await prisma.salesInvoice.findUnique({
      where: { id },
      include: { customer: true, project: true, harvestCycle: true },
    });
    if (!existing) return jsonError("فاتورة المبيعات غير موجودة", 404);
    if (existing.status === "VOIDED" || existing.status === "PENDING_APPROVAL") {
      return jsonError("لا يمكن تعديل فاتورة ملغاة أو بانتظار الاعتماد", 400);
    }
    if (existing.harvestCycle?.isLocked) return lockedError();

    const dateChanged =
      body.date !== undefined &&
      String(body.date).slice(0, 10) !== existing.date.toISOString().slice(0, 10);

    const auth = await authorizeApiAction(body, req, {
      moduleId: "sales",
      action: "edit",
      dateChanged,
    });
    if (!auth.ok) return auth.response;

    const nextAmount = body.amount !== undefined ? Number(body.amount) : Number(existing.totalAmount);
    if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
      return jsonError("قيمة الفاتورة غير صالحة", 400);
    }
    if (nextAmount < dSub(Number(existing.paidAmount), 0.005, 4)) {
      return jsonError("TOTAL_LESS_THAN_PAID: لا يمكن خفض قيمة الفاتورة عن المبلغ المحصل بالفعل.", 400);
    }
    const nextProjectId = body.projectId ? String(body.projectId).trim() : existing.projectId;
    const nextSubProjectId =
      body.subProjectId !== undefined
        ? body.subProjectId
          ? String(body.subProjectId).trim()
          : null
        : existing.subProjectId;
    const nextCycleId =
      body.harvestCycleId !== undefined
        ? body.harvestCycleId
          ? String(body.harvestCycleId).trim()
          : null
        : existing.harvestCycleId;
    const nextDate = body.date ? new Date(String(body.date)) : existing.date;
    const nextNotes =
      body.notes !== undefined ? (body.notes ? String(body.notes).trim() : null) : existing.notes;

    if (nextCycleId && nextCycleId !== existing.harvestCycleId) {
      const targetCycle = await prisma.harvestCycle.findUnique({ where: { id: nextCycleId } });
      if (targetCycle?.isLocked) return lockedError();
    }

    const financialChanged =
      dateChanged ||
      Math.abs(nextAmount - Number(existing.totalAmount)) > 0.005 ||
      nextProjectId !== existing.projectId ||
      nextSubProjectId !== existing.subProjectId ||
      nextCycleId !== existing.harvestCycleId;

    const updated = await prisma.$transaction(async (tx) => {
      let nextJournalEntryId = existing.journalEntryId;
      if (financialChanged && existing.journalEntryId) {
        if (
          existing.invoiceType === "CREDIT_NOTE" ||
          Number(existing.taxAmount) > 0.005 ||
          Number(existing.whtAmount) > 0.005
        ) {
          throw new Error(
            "COMPLEX_INVOICE_AMEND_REQUIRES_VOID_REISSUE: لتعديل فاتورة تتضمن ضرائب أو استقطاع أو إشعار دائن، يرجى إلغاؤها وإعادة إصدارها."
          );
        }
        const rate = await getExchangeRateToYER(tx, existing.currency, nextDate);

        // Enforce Customer.creditLimit when increasing invoice amount
        const creditLimit = Number(existing.customer.creditLimit || 0);
        const canOverrideCredit =
          Boolean(body.overrideCreditLimit) &&
          (auth.actor.userRole === "SUPER_ADMIN" || auth.actor.userRole === "CHIEF_ACCOUNTANT");
        if (
          creditLimit > 0 &&
          !canOverrideCredit &&
          nextAmount > Number(existing.totalAmount) + 0.005
        ) {
          const openInvs = await tx.salesInvoice.findMany({
            where: {
              customerId: existing.customerId,
              id: { not: existing.id },
              balanceDue: { gt: 0 },
              status: { not: "VOIDED" },
              documentStatus: { not: "VOIDED" },
              invoiceType: { not: "CREDIT_NOTE" },
            },
            select: { balanceDue: true, exchangeRate: true },
          });
          const otherArBase = openInvs.reduce(
            (s, i) => dAdd(s, dMul(Number(i.balanceDue), Number(i.exchangeRate) || 1, 4), 4),
            0
          );
          const nextExposureBase = dMul(Math.max(0, dSub(nextAmount, Number(existing.paidAmount), 4)), rate, 4);
          if (dAdd(otherArBase, nextExposureBase, 4) > creditLimit + 0.01) {
            throw new Error(
              `CREDIT_LIMIT_EXCEEDED: زيادة الفاتورة تتجاوز حد ائتمان العميل (${creditLimit.toLocaleString("en-US")}).`
            );
          }
        }

        await reverseJournalEntry({
          tx,
          journalEntryId: existing.journalEntryId,
          createdById: auth.actor.userId ?? undefined,
          reason: `تعديل فاتورة مبيعات ${existing.invoiceNumber}`,
        });

        const newJe = await postJournalEntry({
          tx,
          date: nextDate,
          reference: `${existing.invoiceNumber}-REV`,
          narrationAr: `قيد معدل لفاتورة مبيعات ${existing.invoiceNumber} - ${existing.customer.nameAr}`,
          narrationEn: `Amended Sales Invoice ${existing.invoiceNumber}`,
          sourceType: "SALES_INVOICE",
          sourceId: existing.id,
          projectId: nextProjectId,
          subProjectId: nextSubProjectId,
          createdById: auth.actor.userId ?? undefined,
          lines: [
            {
              accountId: existing.customer.accountId,
              debit: nextAmount,
              currency: existing.currency,
              exchangeRate: rate,
              memo: `ذمة مدينة معدلة - ${existing.customer.nameAr}`,
              projectId: nextProjectId,
              subProjectId: nextSubProjectId,
              harvestCycleId: nextCycleId,
            },
            {
              accountCode: mapProjectIdToSalesRevenueCode(nextProjectId),
              credit: nextAmount,
              currency: existing.currency,
              exchangeRate: rate,
              memo: nextNotes || `إيراد مبيعات معدل`,
              projectId: nextProjectId,
              subProjectId: nextSubProjectId,
              harvestCycleId: nextCycleId,
            },
          ],
        });
        nextJournalEntryId = newJe.id;
      }

      const paid = Number(existing.paidAmount);
      const nextDue = Math.max(0, nextAmount - paid);
      const invoice = await tx.salesInvoice.update({
        where: { id },
        data: {
          projectId: nextProjectId,
          subProjectId: nextSubProjectId,
          harvestCycleId: nextCycleId,
          date: nextDate,
          totalAmount: nextAmount,
          balanceDue: nextDue,
          status: nextDue <= 0.005 ? "PAID" : paid > 0 ? "PARTIALLY_PAID" : "POSTED",
          notes: nextNotes,
          journalEntryId: nextJournalEntryId,
        },
        include: { customer: true, project: true, harvestCycle: true },
      });

      await recordAuditDiffTx(tx, {
        userId: auth.actor.userId,
        action: "UPDATE",
        entity: "SalesInvoice",
        entityId: id,
        before: {
          date: existing.date.toISOString().slice(0, 10),
          totalAmount: Number(existing.totalAmount),
          projectId: existing.projectId,
        },
        after: {
          date: invoice.date.toISOString().slice(0, 10),
          totalAmount: Number(invoice.totalAmount),
          projectId: invoice.projectId,
        },
      });

      return invoice;
    });

    return NextResponse.json({ invoice: updated });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تعديل فاتورة المبيعات";
    if (msg.includes("HARVEST_LOCKED")) return lockedError();
    return jsonError(msg, 400);
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return handleInvoiceUpdate(req);
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return handleInvoiceUpdate(req);
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "delete" });
    if (!auth.ok) return auth.response;
    const id = new URL(req.url).searchParams.get("id") || "";
    if (!id) return jsonError("معرف المسودة مطلوب", 400);
    const deleted = await deleteDraftSalesInvoice(id);
    if (!deleted) {
      return jsonError("المسودة غير موجودة أو لا يمكن حذف فاتورة مرحلة", 400);
    }
    return NextResponse.json({ success: true, deletedId: id });
  } catch (error) {
    console.error("DELETE /api/sales/invoices error:", error);
    return jsonError("تعذر حذف المسودة", 500);
  }
});

