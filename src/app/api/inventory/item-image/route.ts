import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { getActiveTenantId } from "@/lib/tenant/tenantContext";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import {
  detectVideoMimeFromMagicBytes,
  MAX_ITEM_IMAGE_BYTES,
  MAX_ITEM_VIDEO_BYTES,
  parseLocalItemMediaUrl,
  readItemImageFile,
  saveItemImageFile,
  saveItemVideoFile,
} from "@/lib/itemImageAssets";
import {
  isSafeItemMediaUrl,
  ItemMediaEntry,
  makeMediaId,
  MAX_ITEM_GALLERY_IMAGES,
  MAX_ITEM_RAW_VIDEO_UPLOAD_BYTES,
  normalizeItemMedia,
  normalizeMediaGallery,
  serializeMediaGallery,
} from "@/lib/itemMediaTypes";
import {
  compressVideoHdFirst,
  isFfmpegAvailable,
} from "@/lib/serverVideoCompressor";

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

interface MediaPatch {
  imageUrl?: string | null;
  mediaGalleryJson?: string;
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
}

async function loadExistingMedia(params: {
  inventoryItemId?: string;
  catalogItemId?: string;
}) {
  let invId = params.inventoryItemId?.trim() || "";
  const catId = params.catalogItemId?.trim() || "";
  let src: {
    imageUrl?: string | null;
    mediaGalleryJson?: string | null;
    shortVideoUrl?: string | null;
    videoPosterUrl?: string | null;
    videoDurationSec?: number | null;
  } | null = null;

  if (catId) {
    const cat = await prisma.portalCatalogBoardItem
      .findUnique({
        where: { id: catId },
        select: {
          id: true,
          inventoryItemId: true,
          imageUrl: true,
          mediaGalleryJson: true,
          shortVideoUrl: true,
          videoPosterUrl: true,
          videoDurationSec: true,
        },
      })
      .catch(() => null);
    if (cat) {
      src = cat;
      if (!invId && cat.inventoryItemId) invId = cat.inventoryItemId;
    }
  }
  if (invId) {
    const inv = await prisma.inventoryItem
      .findUnique({
        where: { id: invId },
        select: {
          id: true,
          imageUrl: true,
          mediaGalleryJson: true,
          shortVideoUrl: true,
          videoPosterUrl: true,
          videoDurationSec: true,
        },
      })
      .catch(() => null);
    if (inv) src = inv;
  }

  return {
    invId: invId || null,
    catId: catId || null,
    ...normalizeItemMedia({
      imageUrl: src?.imageUrl ?? null,
      mediaGalleryJson: src?.mediaGalleryJson ?? "[]",
      shortVideoUrl: src?.shortVideoUrl ?? null,
      videoPosterUrl: src?.videoPosterUrl ?? null,
      videoDurationSec: src?.videoDurationSec ?? null,
    }),
  };
}

async function persistMediaPatchTx(params: {
  inventoryItemId: string;
  catalogItemId: string;
  syncLinked: boolean;
  patch: MediaPatch;
  actor: { userId?: string | null; userDisplay?: string | null; userRole: string };
  auditDetails: string;
}) {
  let updatedInventoryId: string | null = null;
  let updatedCatalogIds: string[] = [];

  await prisma.$transaction(async (tx) => {
    if (params.inventoryItemId) {
      const inv = await tx.inventoryItem.findUnique({
        where: { id: params.inventoryItemId },
        select: { id: true, sku: true, nameAr: true },
      });
      if (!inv) {
        throw new Error("الصنف المخزني غير موجود");
      }
      await tx.inventoryItem.update({
        where: { id: inv.id },
        data: params.patch,
      });
      updatedInventoryId = inv.id;

      if (params.syncLinked) {
        const linkedCatalog = await tx.portalCatalogBoardItem.findMany({
          where: { inventoryItemId: inv.id },
          select: { id: true },
        });
        if (linkedCatalog.length > 0) {
          await tx.portalCatalogBoardItem.updateMany({
            where: { inventoryItemId: inv.id },
            data: params.patch,
          });
          updatedCatalogIds = linkedCatalog.map((c) => c.id);
        }
      }

      await appendAuditLogTx(tx, {
        userId: params.actor.userId,
        userDisplay: params.actor.userDisplay || "مستخدم النظام",
        userRole: params.actor.userRole,
        actionType: "ITEM_IMAGE_UPDATED",
        entityReference: `Item:${inv.sku}`,
        details: `${params.auditDetails}: ${inv.nameAr} (${inv.sku})`,
      });
    }

    if (params.catalogItemId && !updatedCatalogIds.includes(params.catalogItemId)) {
      const catItem = await tx.portalCatalogBoardItem.findUnique({
        where: { id: params.catalogItemId },
        select: { id: true, titleAr: true, inventoryItemId: true },
      });
      if (!catItem) {
        throw new Error("بطاقة الصنف في البوابة غير موجودة");
      }
      await tx.portalCatalogBoardItem.update({
        where: { id: catItem.id },
        data: params.patch,
      });
      updatedCatalogIds.push(catItem.id);

      if (params.syncLinked && catItem.inventoryItemId && !updatedInventoryId) {
        await tx.inventoryItem
          .update({
            where: { id: catItem.inventoryItemId },
            data: params.patch,
          })
          .catch(() => null);
        updatedInventoryId = catItem.inventoryItemId;
      }

      await appendAuditLogTx(tx, {
        userId: params.actor.userId,
        userDisplay: params.actor.userDisplay || "موظف المبيعات",
        userRole: params.actor.userRole,
        actionType: "PORTAL_CATALOG_IMAGE_UPDATED",
        entityReference: catItem.id,
        details: `${params.auditDetails}: ${catItem.titleAr}`,
      });
    }
  });

  return { updatedInventoryId, updatedCatalogIds };
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const contentType = (req.headers.get("content-type") || "").toLowerCase();

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const inventoryItemId = String(form.get("inventoryItemId") || form.get("itemId") || "").trim();
      const catalogItemId = String(form.get("catalogItemId") || form.get("boardItemId") || "").trim();
      const skuHint = String(form.get("sku") || form.get("itemHint") || form.get("scopeKey") || "").trim();
      const syncLinked = form.get("syncLinked") !== "false";
      const mediaKind = String(form.get("mediaKind") || "primary_image").trim().toLowerCase();
      const isPublic = form.get("isPublic") === null ? true : String(form.get("isPublic")).toLowerCase() !== "false";
      const setPrimary = String(form.get("setPrimary") || "").toLowerCase() === "true";
      const alt = form.get("alt") ? String(form.get("alt")).trim().slice(0, 160) : undefined;
      const uploaded = form.get("file");

      if (!(uploaded instanceof File)) {
        return jsonError("يرجى إرفاق ملف وسائط صالح / Media file is required", 400);
      }

      const auth = await authorizeMediaStaff({}, req, Boolean(catalogItemId && !inventoryItemId));
      if (!auth.ok) return auth.response;

      const scope = resolveRequestTenantScope(req);
      const tenantKey = scope.tenantSlug || getActiveTenantId() || "default";
      const fileBytes = Buffer.from(await uploaded.arrayBuffer());

      if (mediaKind === "short_video" || mediaKind === "video") {
        const compress = String(form.get("compress") || "").toLowerCase() === "true";
        const durRaw = form.get("durationSec");
        const clientDur = durRaw !== null && String(durRaw).trim() !== "" ? Number(durRaw) : null;
        const posterFileRaw = form.get("posterFile");
        const originalSizeRaw = form.get("originalSizeBytes");
        const compressionProfileRaw = form.get("compressionProfile");
        const widthRaw = form.get("width");
        const heightRaw = form.get("height");

        if (compress && !isFfmpegAvailable() && fileBytes.length > MAX_ITEM_VIDEO_BYTES) {
          return NextResponse.json(
            {
              success: false,
              code: "FFMPEG_UNAVAILABLE",
              error:
                "ضغط الخادم غير متاح وحجم الفيديو يتجاوز 5 ميجابايت — سيتم الضغط عبر المتصفح / Server compressor unavailable and video > 5 MB.",
            },
            { status: 400 }
          );
        }

        const sizeCap = compress && isFfmpegAvailable() ? MAX_ITEM_RAW_VIDEO_UPLOAD_BYTES : MAX_ITEM_VIDEO_BYTES;
        if (fileBytes.length > sizeCap) {
          return jsonError(
            compress
              ? "حجم الفيديو الأصلي يتجاوز حد المعالجة (35 ميجابايت) / Raw video exceeds 35 MB processing limit"
              : "حجم الفيديو يتجاوز الحد الأقصى المسموح (5 ميجابايت — فعّل ضغط HD-First) / Video exceeds 5 MB (enable HD-First compression)",
            400
          );
        }

        let finalBytes: Buffer = fileBytes;
        let finalDeclaredMime: string | null = uploaded.type || null;
        let finalDuration = Number.isFinite(clientDur) ? clientDur : null;
        let finalWidth = widthRaw && Number.isFinite(Number(widthRaw)) ? Math.floor(Number(widthRaw)) : null;
        let finalHeight = heightRaw && Number.isFinite(Number(heightRaw)) ? Math.floor(Number(heightRaw)) : null;
        let originalSizeBytes =
          originalSizeRaw && Number.isFinite(Number(originalSizeRaw)) && Number(originalSizeRaw) > 0
            ? Math.floor(Number(originalSizeRaw))
            : fileBytes.length;
        let compressionProfile = compressionProfileRaw
          ? String(compressionProfileRaw).trim().slice(0, 64)
          : null;
        let posterBytes: Buffer | null = null;
        let posterMime: string | null = null;

        if (posterFileRaw instanceof File && posterFileRaw.size > 0 && posterFileRaw.size <= MAX_ITEM_IMAGE_BYTES) {
          posterBytes = Buffer.from(await posterFileRaw.arrayBuffer());
          posterMime = posterFileRaw.type || "image/jpeg";
        }

        if (compress && isFfmpegAvailable()) {
          const detectedRaw = detectVideoMimeFromMagicBytes(fileBytes, MAX_ITEM_RAW_VIDEO_UPLOAD_BYTES);
          if (!detectedRaw) {
            return jsonError("صيغة الفيديو غير مدعومة (MP4 أو WEBM فقط) / Invalid MP4/WEBM video", 400);
          }
          const ext = detectedRaw === "video/webm" ? "webm" : "mp4";
          const compressed = await compressVideoHdFirst(fileBytes, ext);
          if (!compressed.ok) {
            return NextResponse.json(
              { success: false, error: compressed.error, code: compressed.code },
              { status: 400 }
            );
          }
          finalBytes = compressed.buffer;
          finalDeclaredMime = compressed.mimeType;
          finalDuration = compressed.durationSec ?? finalDuration;
          finalWidth = compressed.width;
          finalHeight = compressed.height;
          originalSizeBytes = compressed.originalSizeBytes;
          compressionProfile = compressed.compressionProfile;
          if (!posterBytes && compressed.posterBuffer) {
            posterBytes = compressed.posterBuffer;
            posterMime = "image/jpeg";
          }
        }

        const savedVid = saveItemVideoFile({
          tenantKey,
          bytes: finalBytes,
          declaredMime: finalDeclaredMime,
          clientDurationSec: finalDuration,
          itemHint: skuHint || catalogItemId || inventoryItemId || "item",
        });

        let savedPosterUrl: string | null = null;
        if (posterBytes && posterBytes.length > 0) {
          try {
            const savedPoster = saveItemImageFile({
              tenantKey,
              bytes: posterBytes,
              declaredMime: posterMime,
              itemHint: `${skuHint || catalogItemId || inventoryItemId || "item"}-poster`,
            });
            savedPosterUrl = savedPoster.publicUrl;
          } catch {
            // non-fatal poster error
          }
        }

        const videoEntry: ItemMediaEntry = {
          id: makeMediaId("vid"),
          url: savedVid.publicUrl,
          type: "video",
          isPrimary: false,
          sortOrder: MAX_ITEM_GALLERY_IMAGES,
          durationSec: savedVid.durationSec ?? undefined,
          mimeType: savedVid.mime,
          sizeBytes: savedVid.sizeBytes,
          ...(finalWidth ? { width: finalWidth } : {}),
          ...(finalHeight ? { height: finalHeight } : {}),
          ...(originalSizeBytes ? { originalSizeBytes } : {}),
          ...(compressionProfile ? { compressionProfile } : {}),
          isPublic,
        };

        let nextGallery: ItemMediaEntry[] = [videoEntry];
        let nextPosterUrl: string | null = savedPosterUrl;
        let persisted = { updatedInventoryId: null as string | null, updatedCatalogIds: [] as string[] };
        if (inventoryItemId || catalogItemId) {
          const existing = await loadExistingMedia({ inventoryItemId, catalogItemId });
          const existingImages = existing.mediaGallery.filter((m) => m.type === "image");
          if (existingImages.length === 0 && existing.imageUrl) {
            existingImages.push({
              id: makeMediaId("img"),
              url: existing.imageUrl,
              type: "image",
              isPrimary: true,
              sortOrder: 0,
              isPublic: true,
            });
          }
          nextPosterUrl = savedPosterUrl || existing.videoPosterUrl || null;
          nextGallery = normalizeMediaGallery([...existingImages, videoEntry]);
          persisted = await persistMediaPatchTx({
            inventoryItemId,
            catalogItemId,
            syncLinked,
            patch: {
              mediaGalleryJson: serializeMediaGallery(nextGallery),
              shortVideoUrl: savedVid.publicUrl,
              videoPosterUrl: nextPosterUrl,
              videoDurationSec: savedVid.durationSec,
            },
            actor: auth.actor,
            auditDetails: "رفع فيديو قصير للصنف",
          });
        }

        return NextResponse.json({
          success: true,
          url: savedVid.publicUrl,
          shortVideoUrl: savedVid.publicUrl,
          posterUrl: nextPosterUrl,
          videoPosterUrl: nextPosterUrl,
          durationSec: savedVid.durationSec,
          videoDurationSec: savedVid.durationSec,
          width: finalWidth,
          height: finalHeight,
          originalSizeBytes,
          sizeBytes: savedVid.sizeBytes,
          compressionProfile,
          mime: savedVid.mime,
          mimeType: savedVid.mime,
          mediaEntry: videoEntry,
          mediaGallery: nextGallery,
          ...persisted,
          message: "✅ تم رفع وحفظ الفيديو القصير بنجاح",
        });
      }

      if (uploaded.size <= 0) {
        return jsonError("ملف الصورة فارغ", 400);
      }
      if (uploaded.size > MAX_ITEM_IMAGE_BYTES) {
        return jsonError("حجم الصورة يتجاوز الحد الأقصى المسموح (5 ميجابايت)", 400);
      }

      if (mediaKind === "video_poster") {
        const savedPoster = saveItemImageFile({
          tenantKey,
          bytes: fileBytes,
          declaredMime: uploaded.type || null,
          itemHint: `${skuHint || catalogItemId || inventoryItemId || "item"}-poster`,
        });
        let persisted = { updatedInventoryId: null as string | null, updatedCatalogIds: [] as string[] };
        if (inventoryItemId || catalogItemId) {
          persisted = await persistMediaPatchTx({
            inventoryItemId,
            catalogItemId,
            syncLinked,
            patch: { videoPosterUrl: savedPoster.publicUrl },
            actor: auth.actor,
            auditDetails: "تحديث غلاف فيديو الصنف",
          });
        }
        return NextResponse.json({
          success: true,
          posterUrl: savedPoster.publicUrl,
          videoPosterUrl: savedPoster.publicUrl,
          ...persisted,
          message: "✅ تم تحديث غلاف الفيديو بنجاح",
        });
      }

      if (mediaKind === "replace_gallery_image") {
        const replaceMediaId = String(form.get("replaceMediaId") || "").trim();
        const savedAsset = saveItemImageFile({
          tenantKey,
          bytes: fileBytes,
          declaredMime: uploaded.type || null,
          itemHint: skuHint || catalogItemId || inventoryItemId || "item",
        });
        if (!inventoryItemId && !catalogItemId) {
          return NextResponse.json({
            success: true,
            imageUrl: savedAsset.publicUrl,
            uploadedUrl: savedAsset.publicUrl,
            mime: savedAsset.mime,
            sizeBytes: savedAsset.sizeBytes,
            mediaEntry: {
              id: replaceMediaId || makeMediaId("img"),
              url: savedAsset.publicUrl,
              type: "image",
              isPrimary: setPrimary,
              sortOrder: 0,
              mimeType: savedAsset.mime,
              sizeBytes: savedAsset.sizeBytes,
              isPublic,
            },
          });
        }
        const existing = await loadExistingMedia({ inventoryItemId, catalogItemId });
        const imgs = existing.mediaGallery.filter((m) => m.type === "image");
        const vids = existing.mediaGallery.filter((m) => m.type === "video");
        if (imgs.length === 0 && existing.imageUrl) {
          imgs.push({
            id: replaceMediaId || "legacy-img",
            url: existing.imageUrl,
            type: "image",
            isPrimary: true,
            sortOrder: 0,
            isPublic: true,
          });
        }
        let replaced = false;
        const updatedImgs = imgs.map((img) => {
          if (replaceMediaId && img.id === replaceMediaId) {
            replaced = true;
            return {
              ...img,
              url: savedAsset.publicUrl,
              mimeType: savedAsset.mime,
              sizeBytes: savedAsset.sizeBytes,
            };
          }
          return img;
        });
        if (!replaced) {
          updatedImgs.push({
            id: makeMediaId("img"),
            url: savedAsset.publicUrl,
            type: "image",
            isPrimary: updatedImgs.length === 0,
            sortOrder: updatedImgs.length,
            mimeType: savedAsset.mime,
            sizeBytes: savedAsset.sizeBytes,
            isPublic,
          });
        }
        const nextGallery = normalizeMediaGallery([...updatedImgs.slice(0, MAX_ITEM_GALLERY_IMAGES), ...vids]);
        const primaryUrl =
          nextGallery.find((m) => m.type === "image" && m.isPrimary)?.url || savedAsset.publicUrl;
        const persisted = await persistMediaPatchTx({
          inventoryItemId,
          catalogItemId,
          syncLinked,
          patch: {
            imageUrl: primaryUrl,
            mediaGalleryJson: serializeMediaGallery(nextGallery),
          },
          actor: auth.actor,
          auditDetails: "استبدال صورة في معرض الصنف",
        });
        return NextResponse.json({
          success: true,
          imageUrl: primaryUrl,
          uploadedUrl: savedAsset.publicUrl,
          mediaGallery: nextGallery,
          shortVideoUrl: existing.shortVideoUrl,
          videoPosterUrl: existing.videoPosterUrl,
          videoDurationSec: existing.videoDurationSec,
          ...persisted,
          message: "✅ تم استبدال الصورة بنجاح",
        });
      }

      const existing =
        inventoryItemId || catalogItemId
          ? await loadExistingMedia({ inventoryItemId, catalogItemId })
          : null;

      if (mediaKind === "gallery_image" && existing) {
        const curImgs = existing.mediaGallery.filter((m) => m.type === "image");
        const count = curImgs.length === 0 && existing.imageUrl ? 1 : curImgs.length;
        if (count >= MAX_ITEM_GALLERY_IMAGES) {
          return jsonError(
            `الحد الأقصى للصور هو ${MAX_ITEM_GALLERY_IMAGES} صور لكل صنف / Max ${MAX_ITEM_GALLERY_IMAGES} images per item`,
            400
          );
        }
      }

      const savedAsset = saveItemImageFile({
        tenantKey,
        bytes: fileBytes,
        declaredMime: uploaded.type || null,
        itemHint: skuHint || catalogItemId || inventoryItemId || "item",
      });

      const newEntry: ItemMediaEntry = {
        id: makeMediaId("img"),
        url: savedAsset.publicUrl,
        type: "image",
        isPrimary: mediaKind !== "gallery_image" || setPrimary,
        sortOrder: 0,
        alt,
        mimeType: savedAsset.mime,
        sizeBytes: savedAsset.sizeBytes,
        isPublic,
      };

      if (!existing) {
        return NextResponse.json({
          success: true,
          imageUrl: savedAsset.publicUrl,
          uploadedUrl: savedAsset.publicUrl,
          mime: savedAsset.mime,
          sizeBytes: savedAsset.sizeBytes,
          mediaEntry: newEntry,
          mediaGallery: [newEntry],
          updatedInventoryId: null,
          updatedCatalogIds: [],
          message: "✅ تم رفع وحفظ صورة الصنف بنجاح",
        });
      }

      let imgs = existing.mediaGallery.filter((m) => m.type === "image");
      const vids = existing.mediaGallery.filter((m) => m.type === "video");
      if (imgs.length === 0 && existing.imageUrl && mediaKind === "gallery_image") {
        imgs.push({
          id: makeMediaId("img"),
          url: existing.imageUrl,
          type: "image",
          isPrimary: !setPrimary,
          sortOrder: 0,
          isPublic: true,
        });
      }
      if (mediaKind === "gallery_image") {
        if (setPrimary || imgs.length === 0) {
          imgs = imgs.map((m) => ({ ...m, isPrimary: false }));
          newEntry.isPrimary = true;
        }
        newEntry.sortOrder = imgs.length;
        imgs = [...imgs, newEntry].slice(0, MAX_ITEM_GALLERY_IMAGES);
      } else {
        imgs = imgs.map((m) => ({ ...m, isPrimary: false }));
        imgs = [newEntry, ...imgs].slice(0, MAX_ITEM_GALLERY_IMAGES);
      }

      const nextGallery = normalizeMediaGallery([...imgs, ...vids]);
      const primaryUrl =
        nextGallery.find((m) => m.type === "image" && m.isPrimary)?.url || savedAsset.publicUrl;

      const persisted = await persistMediaPatchTx({
        inventoryItemId,
        catalogItemId,
        syncLinked,
        patch: {
          imageUrl: primaryUrl,
          mediaGalleryJson: serializeMediaGallery(nextGallery),
        },
        actor: auth.actor,
        auditDetails: "تحديث صور الصنف",
      });

      return NextResponse.json({
        success: true,
        imageUrl: primaryUrl,
        uploadedUrl: savedAsset.publicUrl,
        mime: savedAsset.mime,
        sizeBytes: savedAsset.sizeBytes,
        mediaEntry: newEntry,
        mediaGallery: nextGallery,
        shortVideoUrl: existing.shortVideoUrl,
        videoPosterUrl: existing.videoPosterUrl,
        videoDurationSec: existing.videoDurationSec,
        ...persisted,
        message: "✅ تم رفع وحفظ صورة الصنف بنجاح",
      });
    }

    // JSON actions: UPDATE_MEDIA_GALLERY, CLEAR_VIDEO, or legacy base64 upload
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "UPLOAD").trim().toUpperCase();
    const inventoryItemId = String(body.inventoryItemId || body.itemId || "").trim();
    const catalogItemId = String(body.catalogItemId || body.boardItemId || "").trim();
    const skuHint = String(body.sku || body.itemHint || body.scopeKey || "").trim();
    const syncLinked = body.syncLinked !== false;

    const auth = await authorizeMediaStaff(body, req, Boolean(catalogItemId && !inventoryItemId));
    if (!auth.ok) return auth.response;

    if (action === "RECOMPRESS_VIDEO") {
      if (!inventoryItemId && !catalogItemId) {
        return jsonError("معرف الصنف مطلوب", 400);
      }
      const existing = await loadExistingMedia({ inventoryItemId, catalogItemId });
      if (!existing.shortVideoUrl) {
        return jsonError("لا يوجد فيديو قصير لهذا الصنف لإعادة ضغطه / No short video to re-compress", 404);
      }
      const parsedLoc = parseLocalItemMediaUrl(existing.shortVideoUrl);
      if (!parsedLoc) {
        return jsonError(
          "لا يمكن إعادة ضغط فيديو خارجي — يرجى رفعه محلياً / External video cannot be re-compressed",
          400
        );
      }
      const stored = readItemImageFile(parsedLoc);
      if (!stored) {
        return jsonError("ملف الفيديو غير موجود على الخادم / Stored video file not found", 404);
      }
      const ext = stored.ext === "webm" ? "webm" : "mp4";
      const compressed = await compressVideoHdFirst(stored.bytes, ext);
      if (!compressed.ok) {
        return NextResponse.json(
          { success: false, error: compressed.error, code: compressed.code },
          { status: 400 }
        );
      }

      const scope = resolveRequestTenantScope(req);
      const tenantKey = scope.tenantSlug || getActiveTenantId() || "default";
      const savedVid = saveItemVideoFile({
        tenantKey,
        bytes: compressed.buffer,
        declaredMime: compressed.mimeType,
        clientDurationSec: compressed.durationSec,
        itemHint: skuHint || catalogItemId || inventoryItemId || "item",
      });

      let nextPosterUrl = existing.videoPosterUrl;
      if (!nextPosterUrl && compressed.posterBuffer) {
        try {
          const savedPoster = saveItemImageFile({
            tenantKey,
            bytes: compressed.posterBuffer,
            declaredMime: "image/jpeg",
            itemHint: `${skuHint || catalogItemId || inventoryItemId || "item"}-poster`,
          });
          nextPosterUrl = savedPoster.publicUrl;
        } catch {
          // non-fatal
        }
      }

      const existingVidEntry = existing.mediaGallery.find((m) => m.type === "video");
      const videoEntry: ItemMediaEntry = {
        id: existingVidEntry?.id || makeMediaId("vid"),
        url: savedVid.publicUrl,
        type: "video",
        isPrimary: false,
        sortOrder: MAX_ITEM_GALLERY_IMAGES,
        durationSec: compressed.durationSec ?? existing.videoDurationSec ?? undefined,
        mimeType: compressed.mimeType,
        sizeBytes: compressed.sizeBytes,
        width: compressed.width ?? undefined,
        height: compressed.height ?? undefined,
        originalSizeBytes: compressed.originalSizeBytes,
        compressionProfile: compressed.compressionProfile,
        isPublic: existingVidEntry ? existingVidEntry.isPublic !== false : true,
      };
      const existingImgs = existing.mediaGallery.filter((m) => m.type === "image");
      const nextGallery = normalizeMediaGallery([...existingImgs, videoEntry]);

      const persisted = await persistMediaPatchTx({
        inventoryItemId,
        catalogItemId,
        syncLinked,
        patch: {
          mediaGalleryJson: serializeMediaGallery(nextGallery),
          shortVideoUrl: savedVid.publicUrl,
          videoPosterUrl: nextPosterUrl ?? null,
          videoDurationSec: compressed.durationSec ?? existing.videoDurationSec ?? null,
        },
        actor: auth.actor,
        auditDetails: "إعادة ضغط فيديو الصنف (HD-First)",
      });

      return NextResponse.json({
        success: true,
        url: savedVid.publicUrl,
        shortVideoUrl: savedVid.publicUrl,
        posterUrl: nextPosterUrl ?? null,
        videoPosterUrl: nextPosterUrl ?? null,
        durationSec: compressed.durationSec ?? existing.videoDurationSec ?? null,
        videoDurationSec: compressed.durationSec ?? existing.videoDurationSec ?? null,
        width: compressed.width,
        height: compressed.height,
        originalSizeBytes: compressed.originalSizeBytes,
        sizeBytes: compressed.sizeBytes,
        compressionProfile: compressed.compressionProfile,
        mimeType: compressed.mimeType,
        mediaEntry: videoEntry,
        mediaGallery: nextGallery,
        ...persisted,
      });
    }

    if (action === "CLEAR_VIDEO" || action === "REMOVE_VIDEO") {
      if (!inventoryItemId && !catalogItemId) {
        return jsonError("معرف الصنف مطلوب", 400);
      }
      const existing = await loadExistingMedia({ inventoryItemId, catalogItemId });
      const withoutVideo = normalizeMediaGallery(existing.mediaGallery.filter((m) => m.type !== "video"));
      const persisted = await persistMediaPatchTx({
        inventoryItemId,
        catalogItemId,
        syncLinked,
        patch: {
          shortVideoUrl: null,
          videoPosterUrl: null,
          videoDurationSec: null,
          mediaGalleryJson: serializeMediaGallery(withoutVideo),
        },
        actor: auth.actor,
        auditDetails: "إزالة الفيديو القصير للصنف",
      });
      return NextResponse.json({
        success: true,
        shortVideoUrl: null,
        videoPosterUrl: null,
        videoDurationSec: null,
        mediaGallery: withoutVideo,
        ...persisted,
      });
    }

    if (action === "UPDATE_MEDIA_GALLERY" || action === "SYNC_MEDIA") {
      if (!inventoryItemId && !catalogItemId) {
        return jsonError("معرف الصنف مطلوب", 400);
      }
      const existing = await loadExistingMedia({ inventoryItemId, catalogItemId });
      const normalized = normalizeMediaGallery(body.mediaGallery ?? body.mediaGalleryJson ?? []);
      const primaryImg =
        normalized.find((m) => m.type === "image" && m.isPrimary)?.url ??
        normalized.find((m) => m.type === "image")?.url ??
        (body.imageUrl !== undefined ? isSafeItemMediaUrl(body.imageUrl) : null);
      const vidEntry = normalized.find((m) => m.type === "video") || null;
      const nextVideoUrl =
        body.shortVideoUrl === null
          ? null
          : body.shortVideoUrl !== undefined
            ? isSafeItemMediaUrl(body.shortVideoUrl)
            : vidEntry?.url ?? existing.shortVideoUrl;
      const nextVideoDur =
        body.videoDurationSec === null
          ? null
          : typeof body.videoDurationSec === "number" && Number.isFinite(body.videoDurationSec)
            ? Math.min(15, Math.max(0, Math.round(body.videoDurationSec * 10) / 10))
            : vidEntry?.durationSec ?? (nextVideoUrl ? existing.videoDurationSec : null);
      const nextPosterUrl =
        body.videoPosterUrl === null
          ? null
          : body.videoPosterUrl !== undefined
            ? isSafeItemMediaUrl(body.videoPosterUrl)
            : nextVideoUrl
              ? existing.videoPosterUrl
              : null;

      const persisted = await persistMediaPatchTx({
        inventoryItemId,
        catalogItemId,
        syncLinked,
        patch: {
          imageUrl: primaryImg,
          mediaGalleryJson: serializeMediaGallery(normalized),
          shortVideoUrl: nextVideoUrl ?? null,
          videoPosterUrl: nextPosterUrl ?? null,
          videoDurationSec: nextVideoDur ?? null,
        },
        actor: auth.actor,
        auditDetails: "تحديث معرض وسائط الصنف",
      });
      return NextResponse.json({
        success: true,
        imageUrl: primaryImg,
        mediaGallery: normalized,
        shortVideoUrl: nextVideoUrl ?? null,
        videoPosterUrl: nextPosterUrl ?? null,
        videoDurationSec: nextVideoDur ?? null,
        ...persisted,
      });
    }

    // Legacy JSON base64 single image upload
    const declaredMime = body.mimeType ? String(body.mimeType) : null;
    const rawB64 = String(body.dataBase64 || "").trim();
    if (!rawB64) {
      return jsonError("يرجى إرفاق بيانات الصورة / Missing image payload", 400);
    }
    const cleanedB64 = rawB64.replace(/^data:[^;]+;base64,/i, "");
    const fileBytes = Buffer.from(cleanedB64, "base64");
    const scope = resolveRequestTenantScope(req);
    const tenantKey = scope.tenantSlug || getActiveTenantId() || "default";

    const savedAsset = saveItemImageFile({
      tenantKey,
      bytes: fileBytes,
      declaredMime,
      itemHint: skuHint || catalogItemId || inventoryItemId || "item",
    });

    const persisted = await persistMediaPatchTx({
      inventoryItemId,
      catalogItemId,
      syncLinked,
      patch: { imageUrl: savedAsset.publicUrl },
      actor: auth.actor,
      auditDetails: "تحديث صورة الصنف",
    });

    return NextResponse.json({
      success: true,
      imageUrl: savedAsset.publicUrl,
      mime: savedAsset.mime,
      sizeBytes: savedAsset.sizeBytes,
      ...persisted,
      message: "✅ تم رفع وحفظ صورة الصنف بنجاح",
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "تعذر رفع وسائط الصنف";
    return jsonError(msg, 400);
  }
});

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
