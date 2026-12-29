import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { appendAuditLogTx, getBootstrapState } from "@/lib/serverBootstrap";
import { authorizeApiAction, forbiddenError, jsonError } from "@/lib/apiHelpers";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "audit", action: "view" });
    if (!auth.ok) return auth.response;

    const diffLogs = await prisma.auditLog.findMany({
      orderBy: { timestamp: "desc" },
      take: 80,
      include: {
        user: {
          select: { id: true, name: true, fullName: true, role: true },
        },
      },
    });
    return NextResponse.json({ diffLogs });
  } catch (error) {
    console.error("GET /api/audit/log error:", error);
    return jsonError("تعذر تحميل سجل تعديلات الحقول", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, { moduleId: "audit", action: "create" });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    if (actor.userRole !== "SUPER_ADMIN") {
      return forbiddenError("⛔ إضافة أحداث سجل التدقيق اليدوية محصورة بمدير النظام العام (SUPER_ADMIN)");
    }

    const actionType = String(body.action || "").trim().slice(0, 120);
    const details = String(body.details || "").trim().slice(0, 2000);
    const entityReference = String(body.entityReference || "system").trim().slice(0, 160);

    if (!actionType) {
      return jsonError("نوع الحدث مطلوب", 400);
    }

    await prisma.$transaction(async (tx) => {
      await appendAuditLogTx(tx, {
        ...actor,
        actionType,
        entityReference,
        details,
      });
    });

    const state = await getBootstrapState();
    return NextResponse.json({ state }, { status: 201 });
  } catch (error) {
    console.error("POST /api/audit/log error:", error);
    return jsonError("تعذر توثيق الحدث", 500);
  }
});
