import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { listDraftSalesInvoices } from "@/lib/sales/directSalesDraftEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug() || "default";
    const drafts = await listDraftSalesInvoices({ limit: 25 });
    const hostUrl =
      tenantSlug === "default" ? "https://qat.world" : `https://${tenantSlug}.qat.world`;

    return NextResponse.json({
      success: true,
      tenantSlug,
      domain: "qat.world",
      hostUrl,
      tiles: drafts.map((d) => ({
        id: d.id,
        label: d.invoiceNumber,
        customerName: d.customerName,
        itemCount: d.items.length,
        totalAmount: d.totalAmount,
        currency: d.currency || "YER",
        status: d.softHoldActive ? "HELD" : "DRAFT",
        updatedAt: d.createdAt,
      })),
      at: new Date().toISOString(),
    });
  } catch (err) {
    console.error("GET /api/sales/kiosk-live error:", err);
    return jsonError("تعذر تحميل حالة الشاشات المباشرة", 500);
  }
});
