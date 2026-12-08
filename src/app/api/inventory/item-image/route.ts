import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { getActiveTenantId } from "@/lib/tenant/tenantContext";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { MAX_ITEM_IMAGE_BYTES, saveItemImageFile } from "@/lib/itemImageAssets";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

async function authorizeMediaStaff(
  body: Record<string, unknown>,
  req: NextRequest,
  preferSales: boolean
) {
  const primaryModule = preferSales ? "sales" : "inventory";
  const fallbackModule = preferSales ? "inventory" : "sales";
  const first = await authorizeApiAction(body, req, {
    moduleId: primaryModule,
    action: "edit",
  });
  if (first.ok) return first;
  const second = await authorizeApiAction(body, req, {
    moduleId: fallbackModule,
    action: "edit",
  });
  return second.ok ? second : first;
}

/**
 * POST /api/inventory/item-image
 * Uploads or replaces an item image for InventoryItem, PortalCatalogBoardItem, or unsaved item draft.
 * Supports multipart/form-data (`file`, `inventoryItemId?`, `catalogItemId?`, `sku?`)
 * as well as JSON (`dataBase64`, `mimeType`, `inventoryItemId?`, `catalogItemId?`, `sku?`).
 */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const contentType = (req.headers.get("content-type") || "").toLowerCase();

    let inventoryItemId = "";
    let catalogItemId = "";
    let skuHint = "";
    let declaredMime: string | null = null;
    let fileBytes: Buffer | null = null;
    let syncLinked = true;
    const authPayload: Record<string, unknown> = {};

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      inventoryItemId = String(form.get("inventoryItemId") || "").trim();
      catalogItemId = String(form.get("catalogItemId") || "").trim();
      skuHint = String(form.get("sku") || form.get("itemHint") || "").trim();
      if (form.get("syncLinked") === "false") syncLinked = false;
      const uploaded = form.get("file");
      if (!(uploaded instanceof File)) {
        return jsonError("يرجى إرفاق ملف صورة صالح (PNG / JPG / WEBP)", 400);
      }
      if (uploaded.size <= 0) {
        return jsonError("ملف الصورة فارغ", 400);
      }
      if (uploaded.size > MAX_ITEM_IMAGE_BYTES) {
        return jsonError("حجم الصورة يتجاوز الحد الأقصى المسموح (5 ميجابايت)", 400);
      }
      declaredMime = uploaded.type || null;
      fileBytes = Buffer.from(await uploaded.arrayBuffer());
    } else {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      Object.assign(authPayload, body);
      inventoryItemId = String(body.inventoryItemId || "").trim();
      catalogItemId = String(body.catalogItemId || "").trim();
      skuHint = String(body.sku || body.itemHint || "").trim();
      if (body.syncLinked === false) syncLinked = false;
      declaredMime = body.mimeType ? String(body.mimeType) : null;
      const rawB64 = String(body.dataBase64 || "").trim();
      if (!rawB64) {
        return jsonError("يرجى إرفاق بيانات الصورة / Missing image payload", 400);
      }
      const cleanedB64 = rawB64.replace(/^data:[^;]+;base64,/i, "");
      fileBytes = Buffer.from(cleanedB64, "base64");
    }

    const auth = await authorizeMediaStaff(
      authPayload,
      req,
      Boolean(catalogItemId && !inventoryItemId)
    );
    if (!auth.ok) return auth.response;

    const scope = resolveRequestTenantScope(req);
    const tenantKey = scope.tenantSlug || getActiveTenantId() || "default";

    const savedAsset = saveItemImageFile({
      tenantKey,
      bytes: fileBytes,
      declaredMime,
      itemHint: skuHint || catalogItemId || inventoryItemId || "item",
    });

    let updatedInventoryId: string | null = null;
    let updatedCatalogIds: string[] = [];

    await prisma.$transaction(async (tx) => {
      if (inventoryItemId) {
        const inv = await tx.inventoryItem.findUnique({
          where: { id: inventoryItemId },
          select: { id: true, sku: true, nameAr: true },
        });
        if (!inv) {
          throw new Error("الصنف المخزني غير موجود");
        }
        await tx.inventoryItem.update({
          where: { id: inv.id },
          data: { imageUrl: savedAsset.publicUrl },
        });
        updatedInventoryId = inv.id;

        if (syncLinked) {
          const linkedCatalog = await tx.portalCatalogBoardItem.findMany({
            where: { inventoryItemId: inv.id },
            select: { id: true },
          });
          if (linkedCatalog.length > 0) {
            await tx.portalCatalogBoardItem.updateMany({
              where: { inventoryItemId: inv.id },
              data: { imageUrl: savedAsset.publicUrl },
            });
            updatedCatalogIds = linkedCatalog.map((c) => c.id);
          }
        }

        await appendAuditLogTx(tx, {
          userId: auth.actor.userId,
          userDisplay: auth.actor.userDisplay || "مستخدم النظام",
          userRole: auth.actor.userRole,
          actionType: "ITEM_IMAGE_UPDATED",
          entityReference: `Item:${inv.sku}`,
          details: `تحديث صورة الصنف ${inv.nameAr} (${inv.sku})`,
        });
      }

      if (catalogItemId && !updatedCatalogIds.includes(catalogItemId)) {
        const catItem = await tx.portalCatalogBoardItem.findUnique({
          where: { id: catalogItemId },
          select: { id: true, titleAr: true, inventoryItemId: true },
        });
        if (!catItem) {
          throw new Error("بطاقة الصنف في البوابة غير موجودة");
        }
        await tx.portalCatalogBoardItem.update({
          where: { id: catItem.id },
          data: { imageUrl: savedAsset.publicUrl },
        });
        updatedCatalogIds.push(catItem.id);

        if (syncLinked && catItem.inventoryItemId && !updatedInventoryId) {
          await tx.inventoryItem
            .update({
              where: { id: catItem.inventoryItemId },
              data: { imageUrl: savedAsset.publicUrl },
            })
            .catch(() => null);
          updatedInventoryId = catItem.inventoryItemId;
        }

        await appendAuditLogTx(tx, {
          userId: auth.actor.userId,
          userDisplay: auth.actor.userDisplay || "موظف المبيعات",
          userRole: auth.actor.userRole,
          actionType: "PORTAL_CATALOG_IMAGE_UPDATED",
          entityReference: catItem.id,
          details: `تحديث صورة الصنف المنشور للعملاء: ${catItem.titleAr}`,
        });
      }
    });

    return NextResponse.json({
      success: true,
      imageUrl: savedAsset.publicUrl,
      mime: savedAsset.mime,
      sizeBytes: savedAsset.sizeBytes,
      updatedInventoryId,
      updatedCatalogIds,
      message: "✅ تم رفع وحفظ صورة الصنف بنجاح",
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "تعذر رفع صورة الصنف";
    return jsonError(msg, 400);
  }
});

/**
 * DELETE /api/inventory/item-image
 * Clears imageUrl on an InventoryItem and/or PortalCatalogBoardItem.
 */
export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const inventoryItemId =
      req.nextUrl.searchParams.get("inventoryItemId") || String(body.inventoryItemId || "").trim();
    const catalogItemId =
      req.nextUrl.searchParams.get("catalogItemId") || String(body.catalogItemId || "").trim();

    if (!inventoryItemId && !catalogItemId) {
      return jsonError("معرف الصنف مطلوب", 400);
    }

    const auth = await authorizeMediaStaff(
      body,
      req,
      Boolean(catalogItemId && !inventoryItemId)
    );
    if (!auth.ok) return auth.response;

    await prisma.$transaction(async (tx) => {
      if (inventoryItemId) {
        await tx.inventoryItem.update({
          where: { id: inventoryItemId },
          data: { imageUrl: null },
        });
      }
      if (catalogItemId) {
        await tx.portalCatalogBoardItem.update({
          where: { id: catalogItemId },
          data: { imageUrl: null },
        });
      }
    });

    return NextResponse.json({
      success: true,
      imageUrl: null,
      message: "تمت إزالة صورة الصنف",
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "تعذر إزالة صورة الصنف";
    return jsonError(msg, 400);
  }
});
