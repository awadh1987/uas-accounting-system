import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import {
  convertDraftSalesInvoice,
  deleteDraftSalesInvoice,
  listDraftSalesInvoices,
} from "@/lib/sales/directSalesDraftEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug() || "default";
    const includeCompleted = req.nextUrl.searchParams.get("includeCompleted") === "true";

    const [drafts, portalRequests, warehouses] = await Promise.all([
      listDraftSalesInvoices({ limit: 100 }),
      prisma.clientGoodsRequest
        .findMany({
          take: 100,
          where: includeCompleted
            ? { tenantSlug }
            : {
                tenantSlug,
                status: { in: ["PENDING_REVIEW", "CONFIRMED", "READY_FOR_PICKUP", "RETURNED_TO_CLIENT"] },
              },
          include: {
            clientAccount: { select: { fullName: true, tradeName: true, phone: true } },
            lines: { take: 20 },
          },
          orderBy: { createdAt: "desc" },
        })
        .catch(() => []),
      prisma.warehouse
        .findMany({
          where: { isActive: true },
          select: { id: true, code: true, nameAr: true, isDefault: true },
          orderBy: [{ isDefault: "desc" }, { nameAr: "asc" }],
        })
        .catch(() => []),
    ]);

    const tickets = [
      ...drafts.map((d) => ({
        id: d.id,
        source: "DRAFT" as const,
        ticketNo: d.invoiceNumber,
        customerName: d.customerName,
        customerPhone: d.customerPhone || "",
        projectName: d.projectName || "المزرعة / المشروع",
        harvestLabel: d.harvestName || d.dailyBatchLabel || "القطفة الأولى",
        status: d.softHoldActive ? "HELD" : "DRAFT",
        itemCount: d.items.length,
        totalAmount: d.totalAmount,
        currency: d.currency || "YER",
        notes: d.notes || "",
        createdAt: d.createdAt,
      })),
      ...portalRequests.map((r) => ({
        id: r.id,
        source: "PORTAL" as const,
        ticketNo: r.requestNumber,
        customerName: r.clientAccount?.tradeName || r.clientAccount?.fullName || "عميل بوابة",
        customerPhone: r.clientAccount?.phone || "",
        projectName: "طلب بوابة / حضور",
        harvestLabel: r.harvestName || r.pickupLocation || "استلام من البوابة",
        status: String(r.status || "PENDING_REVIEW"),
        itemCount: r.lines.length,
        totalAmount: Number(r.totalConfirmed || r.totalEstimated || 0),
        currency: r.currency || "YER",
        notes: r.pickupNotes || r.clientResponseNote || "",
        createdAt: r.createdAt.toISOString(),
      })),
    ];

    const counts = {
      total: tickets.length,
      drafts: drafts.length,
      portalPending: portalRequests.filter((r) => r.status === "PENDING_REVIEW").length,
      ready: portalRequests.filter((r) => r.status === "READY_FOR_PICKUP" || r.status === "CONFIRMED").length,
      held: drafts.filter((d) => d.softHoldActive).length,
    };

    return NextResponse.json({
      success: true,
      tenantSlug,
      domain: "qat.world",
      tickets,
      counts,
      warehouses,
    });
  } catch (err) {
    console.error("GET /api/sales/gate-queue error:", err);
    return jsonError("تعذر تحميل قائمة انتظار بوابة العملاء الحضورية", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "").trim().toUpperCase();
    const auth = await authorizeApiAction(body, req, {
      moduleId: "sales",
      action: action === "DELETE_DRAFT" ? "delete" : "edit",
    });
    if (!auth.ok) return auth.response;

    const draftId = String(body.draftId || body.id || "").trim();
    if (!draftId) {
      return jsonError("معرف التذكرة / المسودة مطلوب", 400);
    }

    if (action === "CONVERT_DRAFT" || action === "COLLECT_AND_PAY") {
      const result = await convertDraftSalesInvoice({
        draftId,
        paidAmount: body.paidAmount !== undefined ? Number(body.paidAmount) : undefined,
        treasuryAccountId: body.treasuryAccountId ? String(body.treasuryAccountId) : null,
        notes: body.notes ? String(body.notes) : undefined,
        actor: {
          userId: auth.actor.userId ?? null,
          userRole: auth.actor.userRole,
          userDisplay: auth.actor.userDisplay || "مسؤول المبيعات",
        },
      });
      return NextResponse.json({ success: true, ...result });
    }

    if (action === "DELETE_DRAFT") {
      const ok = await deleteDraftSalesInvoice(draftId);
      if (!ok) return jsonError("المسودة غير موجودة", 404);
      return NextResponse.json({ success: true, deletedId: draftId });
    }

    if (action === "UPDATE_PORTAL_STATUS") {
      const nextStatus = String(body.status || "CONFIRMED").trim().toUpperCase();
      const allowed = [
        "PENDING_REVIEW",
        "CONFIRMED",
        "READY_FOR_PICKUP",
        "COMPLETED",
        "CANCELLED",
      ];
      if (!allowed.includes(nextStatus)) {
        return jsonError("حالة الطلب غير صالحة", 400);
      }
      const tenantSlug = getActiveTenantSlug() || "default";
      const updated = await prisma.clientGoodsRequest.updateMany({
        where: { id: draftId, tenantSlug },
        data: { status: nextStatus },
      });
      if (updated.count === 0) return jsonError("الطلب غير موجود", 404);
      return NextResponse.json({ success: true, id: draftId, status: nextStatus });
    }

    return jsonError("إجراء غير مدعوم في بوابة الانتظار", 400);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "تعذر تنفيذ إجراء بوابة الانتظار";
    return jsonError(msg, 400);
  }
});
