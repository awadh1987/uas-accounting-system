import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  renderBarcodeSvg,
  validateBarcode,
  type BarcodeSymbology,
} from "@/lib/barcode/barcodeEngine";
import {
  bulkIssueMissingBarcodes,
  issueOrRecodeBarcode,
  listBarcodeWorkbenchOverview,
  lookupBarcode,
  manageBarcodeAlias,
  type BarcodeWorkbenchFilter,
} from "@/lib/barcode/barcodeAccountingBridge";
import {
  buildEscPosLabels,
  buildPrintableLabelsHtml,
  buildTsplLabels,
  buildZplLabels,
  type LabelExportFormat,
  type LabelItemSpec,
  type LabelPresetId,
} from "@/lib/barcode/labelPrinter";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, {
      moduleId: "inventory",
      action: "view",
    });
    if (!auth.ok) return auth.response;

    const sp = req.nextUrl.searchParams;
    const action = (sp.get("action") || "overview").toLowerCase();
    const tenantSlug = getActiveTenantSlug() || "default";

    if (action === "svg") {
      const code = (sp.get("code") || "").trim();
      const symbology = (sp.get("symbology") || "CODE128").toUpperCase() as BarcodeSymbology;
      if (!code) return jsonError("الباركود مطلوب", 400);
      const svg = renderBarcodeSvg(code, symbology);
      return new NextResponse(svg, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    if (action === "validate") {
      const code = (sp.get("code") || "").trim();
      const rawSym = (sp.get("symbology") || "AUTO").toUpperCase();
      const symbology = rawSym === "AUTO" ? undefined : (rawSym as BarcodeSymbology);
      return NextResponse.json({ success: true, result: validateBarcode(code, symbology) });
    }

    if (action === "lookup") {
      const code = (sp.get("code") || "").trim();
      const res = await lookupBarcode({ tenantSlug, rawCode: code });
      return NextResponse.json({ success: true, ...res });
    }

    const filter = (sp.get("filter") || "ALL").toUpperCase() as BarcodeWorkbenchFilter;
    const search = (sp.get("q") || sp.get("search") || "").trim() || null;
    const includeCost =
      auth.actor.userRole === "SUPER_ADMIN" ||
      auth.actor.userRole === "CHIEF_ACCOUNTANT" ||
      auth.actor.userRole === "EXTERNAL_AUDITOR";

    const data = await listBarcodeWorkbenchOverview({
      tenantSlug,
      filter,
      search,
      includeCost,
    });

    return NextResponse.json({ success: true, tenantSlug, ...data });
  } catch (err) {
    console.error("GET /api/ops/inventory/barcodes error:", err);
    return jsonError("تعذر تحميل مركز الباركود الزراعي", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const body = (await guardedReq.json().catch(() => ({}))) as Record<string, unknown>;
      const action = String(body.action || "").trim().toUpperCase();
      const isReadOnly = action === "EXPORT_LABELS" || action === "LOOKUP";
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "inventory",
        action: isReadOnly ? "view" : "edit",
      });
      if (!auth.ok) return auth.response;

      const tenantSlug = getActiveTenantSlug() || "default";
      const actor = {
        userId: auth.actor.userId || "system",
        userDisplay: auth.actor.userDisplay,
        userRole: auth.actor.userRole,
      };

      if (action === "LOOKUP") {
        const res = await lookupBarcode({
          tenantSlug,
          rawCode: String(body.code || ""),
        });
        return NextResponse.json({ success: true, ...res });
      }

      if (action === "ISSUE" || action === "RECODE") {
        const res = await issueOrRecodeBarcode({
          tenantSlug,
          itemId: String(body.itemId || ""),
          conversionId: body.conversionId ? String(body.conversionId) : null,
          newBarcode: body.barcode ? String(body.barcode) : null,
          symbology: (String(body.symbology || "EAN13").toUpperCase() as BarcodeSymbology),
          reason: String(body.reason || (action === "ISSUE" ? "إصدار باركود قطفة جديد" : "")),
          keepLegacyAlias: body.keepLegacyAlias !== false,
          actor,
        });
        return NextResponse.json({ success: true, result: res });
      }

      if (action === "BULK_ISSUE_MISSING") {
        const res = await bulkIssueMissingBarcodes({
          tenantSlug,
          symbology: String(body.symbology || "EAN13").toUpperCase() as BarcodeSymbology,
          actor,
        });
        return NextResponse.json({ success: true, result: res });
      }

      if (action === "ADD_ALIAS" || action === "DEACTIVATE_ALIAS") {
        const res = await manageBarcodeAlias({
          tenantSlug,
          action: action === "ADD_ALIAS" ? "ADD" : "DEACTIVATE",
          itemId: body.itemId ? String(body.itemId) : undefined,
          conversionId: body.conversionId ? String(body.conversionId) : null,
          aliasId: body.aliasId ? String(body.aliasId) : undefined,
          barcode: body.barcode ? String(body.barcode) : undefined,
          aliasType: body.aliasType ? String(body.aliasType) : "HARVEST_LOT",
          note: body.note ? String(body.note) : null,
          actor,
        });
        return NextResponse.json({ success: true, result: res });
      }

      if (action === "EXPORT_LABELS") {
        const format = String(body.format || "PRINT_HTML").toUpperCase() as LabelExportFormat;
        const presetId = String(body.presetId || "60x40mm") as LabelPresetId;
        const rawItems = Array.isArray(body.items) ? (body.items as LabelItemSpec[]) : [];
        const items: LabelItemSpec[] = rawItems.map((it) => ({
          ...it,
          farmSlug: it.farmSlug || tenantSlug,
          unitLabel: it.unitLabel || "علاقية قات",
        }));
        const canViewCost =
          auth.actor.userRole === "SUPER_ADMIN" ||
          auth.actor.userRole === "CHIEF_ACCOUNTANT";
        const visibility = {
          showCompanyName: true,
          companyName: String(body.companyName || tenantSlug),
          showSku: true,
          showUnitTier: true,
          showWholesalePrice: Boolean(body.showWholesalePrice),
          showRetailPrice: body.showRetailPrice !== false,
          showInternalCost: Boolean(body.showInternalCost) && canViewCost,
          canViewCost,
          showBatchAndExpiry: true,
          showLocation: true,
        };

        if (format === "ZPL") {
          const payload = buildZplLabels(items, presetId, visibility);
          return NextResponse.json({ success: true, format, mimeType: "text/plain", payload });
        }
        if (format === "TSPL") {
          const payload = buildTsplLabels(items, presetId, visibility);
          return NextResponse.json({ success: true, format, mimeType: "text/plain", payload });
        }
        if (format === "ESCPOS") {
          const bytes = buildEscPosLabels(items, visibility);
          return NextResponse.json({
            success: true,
            format,
            mimeType: "application/octet-stream",
            base64: Buffer.from(bytes).toString("base64"),
          });
        }
        const html = buildPrintableLabelsHtml(items, presetId, visibility);
        return NextResponse.json({ success: true, format: "PRINT_HTML", mimeType: "text/html", payload: html });
      }

      return jsonError("إجراء الباركود غير مدعوم", 400);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "تعذر تنفيذ إجراء الباركود";
      return jsonError(msg, 400);
    }
  });
});
