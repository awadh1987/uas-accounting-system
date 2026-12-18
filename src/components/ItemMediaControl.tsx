"use client";

import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Film,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  Maximize2,
  Package,
  Play,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  filterPublicItemMedia,
  formatDurationBadge,
  normalizeItemMedia,
  type ItemMediaEntry,
} from "@/lib/itemMediaTypes";

import {
  getStoredSessionToken,
  getStoredTenantId,
  getStoredTenantSlug,
  isNativeAndroid,
} from "@/lib/apiClient";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";

function buildMediaAuthHeaders(includeJson = false): Record<string, string> {
  const headers: Record<string, string> = includeJson ? { "Content-Type": "application/json" } : {};
  const token = getStoredSessionToken();
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
    headers["x-uas-session-token"] = token;
  }
  const hostSub =
    !isNativeAndroid() && typeof window !== "undefined"
      ? extractSubdomainSlugFromHost(window.location.host)
      : null;
  const tid = hostSub || getStoredTenantSlug() || getStoredTenantId();
  if (tid && tid !== "default") {
    headers["x-uas-tenant-id"] = tid;
  }
  return headers;
}

const emptySubscribe = () => () => {};

function subscribeDesktopHover(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mq = window.matchMedia("(hover: hover) and (pointer: fine)");
  mq.addEventListener?.("change", onStoreChange);
  return () => mq.removeEventListener?.("change", onStoreChange);
}

function getDesktopHoverSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

export type ItemMediaSize =
  | "xs"
  | "sm"
  | "md"
  | "lg"
  | "xl"
  | "tile_sm"
  | "tile_md"
  | "tile_lg"
  | "card_banner";

export interface ItemMediaControlProps {
  imageUrl?: string | null;
  mediaGallery?: ItemMediaEntry[] | null;
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
  publicOnly?: boolean;
  itemName: string;
  sku?: string | null;
  unitLabel?: string | null;
  priceLabel?: string | null;
  stockLabel?: string | null;
  originLabel?: string | null;
  gradeLabel?: string | null;
  size?: ItemMediaSize;
  canUpload?: boolean;
  inventoryItemId?: string | null;
  catalogItemId?: string | null;
  onImageChange?: (nextUrl: string | null) => void;
  onToast?: (msg: string) => void;
  isAr?: boolean;
  className?: string;
  enableHoverZoom?: boolean;
  showUploadBadge?: boolean;
}

const SIZE_CLASSES: Record<ItemMediaSize, string> = {
  xs: "w-9 h-9 rounded-lg",
  sm: "w-11 h-11 rounded-xl",
  md: "w-14 h-14 rounded-xl",
  lg: "w-20 h-20 rounded-2xl",
  xl: "w-28 h-28 rounded-2xl",
  tile_sm: "w-full aspect-square rounded-xl",
  tile_md: "w-full aspect-[4/3] rounded-2xl",
  tile_lg: "w-full aspect-[16/10] rounded-2xl",
  card_banner: "w-full h-44 sm:h-48 rounded-2xl",
};

export function buildCleanItemDownloadName(params: {
  sku?: string | null;
  itemName: string;
  imageUrl?: string | null;
}): string {
  const cleanSku = String(params.sku || "")
    .trim()
    .replace(/[/\\?%*:|"<>]/g, "-")
    .replace(/\s+/g, "-");
  const cleanName = String(params.itemName || "item")
    .trim()
    .replace(/[/\\?%*:|"<>]/g, "-")
    .replace(/\s+/g, "-");

  const slugPart = cleanSku || cleanName.slice(0, 20) || "item";
  const combined =
    cleanSku && cleanName && cleanSku.toLowerCase() !== cleanName.toLowerCase()
      ? `${slugPart}-${cleanName}`
      : cleanName || slugPart;

  const urlWithoutQuery = String(params.imageUrl || "").split("?")[0];
  const extMatch = urlWithoutQuery.match(/\.(png|jpg|jpeg|webp|mp4|webm)$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : "jpg";
  return `${combined.replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 80)}.${ext}`;
}

export function buildItemDownloadHref(params: {
  imageUrl: string;
  sku?: string | null;
  itemName: string;
}): { href: string; downloadName: string } {
  const downloadName = buildCleanItemDownloadName(params);
  if (params.imageUrl.startsWith("/api/public/item-image/")) {
    const sep = params.imageUrl.includes("?") ? "&" : "?";
    return {
      href: `${params.imageUrl}${sep}download=1&name=${encodeURIComponent(downloadName)}`,
      downloadName,
    };
  }
  return {
    href: params.imageUrl,
    downloadName,
  };
}

export default function ItemMediaControl({
  imageUrl,
  mediaGallery,
  shortVideoUrl,
  videoPosterUrl,
  videoDurationSec,
  publicOnly = false,
  itemName,
  sku,
  unitLabel,
  priceLabel,
  stockLabel,
  originLabel,
  gradeLabel,
  size = "md",
  canUpload = false,
  inventoryItemId,
  catalogItemId,
  onImageChange,
  onToast,
  isAr = true,
  className = "",
  enableHoverZoom = true,
  showUploadBadge = true,
}: ItemMediaControlProps) {
  const inputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const supportsHover = useSyncExternalStore(
    subscribeDesktopHover,
    getDesktopHoverSnapshot,
    () => false
  );
  const [optimisticUrl, setOptimisticUrl] = useState<string | null | undefined>(undefined);
  const [prevImageUrl, setPrevImageUrl] = useState(imageUrl);
  if (prevImageUrl !== imageUrl) {
    setPrevImageUrl(imageUrl);
    setOptimisticUrl(undefined);
  }
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxTab, setLightboxTab] = useState<"photos" | "video">("photos");
  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [lightboxZoomed, setLightboxZoomed] = useState(false);

  // Desktop hover zoom state
  const [hoverActive, setHoverActive] = useState(false);
  const [zoomOrigin, setZoomOrigin] = useState<{ xPct: number; yPct: number }>({
    xPct: 50,
    yPct: 50,
  });
  const [popoverCoords, setPopoverCoords] = useState<{ top: number; left: number }>({
    top: 24,
    left: 24,
  });

  useEffect(() => {
    return () => {
      if (previewBlobUrl) URL.revokeObjectURL(previewBlobUrl);
    };
  }, [previewBlobUrl]);

  const baseImageUrl =
    previewBlobUrl || (optimisticUrl !== undefined ? optimisticUrl : imageUrl) || null;

  const resolvedMedia = React.useMemo(() => {
    const input = {
      imageUrl: baseImageUrl,
      mediaGallery: mediaGallery ?? undefined,
      shortVideoUrl: shortVideoUrl ?? null,
      videoPosterUrl: videoPosterUrl ?? null,
      videoDurationSec: videoDurationSec ?? null,
    };
    return publicOnly ? filterPublicItemMedia(input) : normalizeItemMedia(input);
  }, [baseImageUrl, mediaGallery, shortVideoUrl, videoPosterUrl, videoDurationSec, publicOnly]);

  const galleryImages = React.useMemo(() => {
    const imgs = resolvedMedia.mediaGallery.filter((m) => m.type === "image");
    if (imgs.length > 0) return imgs;
    if (resolvedMedia.imageUrl) {
      return [
        {
          id: "legacy-primary",
          url: resolvedMedia.imageUrl,
          type: "image" as const,
          isPrimary: true,
          sortOrder: 0,
          isPublic: true,
        },
      ];
    }
    return [];
  }, [resolvedMedia]);

  const effectiveUrl = previewBlobUrl || galleryImages[0]?.url || resolvedMedia.imageUrl || null;
  const effectiveVideoUrl = resolvedMedia.shortVideoUrl;
  const effectiveVideoDuration = resolvedMedia.videoDurationSec;
  const effectivePosterUrl = resolvedMedia.videoPosterUrl || galleryImages[0]?.url || undefined;
  const extraImageCount = Math.max(0, galleryImages.length - 1);
  const hasAnyMedia = Boolean(effectiveUrl || effectiveVideoUrl);
  const activeModalImageUrl =
    galleryImages[Math.min(activeImageIdx, Math.max(0, galleryImages.length - 1))]?.url ||
    effectiveUrl;

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setLightboxOpen(false);
        setLightboxZoomed(false);
      } else if (lightboxTab === "photos" && galleryImages.length > 1) {
        if (e.key === "ArrowRight") {
          setLightboxZoomed(false);
          setActiveImageIdx((idx) => (idx + 1) % galleryImages.length);
        } else if (e.key === "ArrowLeft") {
          setLightboxZoomed(false);
          setActiveImageIdx((idx) => (idx - 1 + galleryImages.length) % galleryImages.length);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxOpen, lightboxTab, galleryImages.length]);

  const notify = useCallback(
    (msg: string) => {
      onToast?.(msg);
    },
    [onToast]
  );

  const handleUploadFile = useCallback(
    async (file: File) => {
      if (!canUpload) return;
      setErrorMsg(null);

      const allowedTypes = ["image/png", "image/jpeg", "image/jpg", "image/webp"];
      if (file.type && !allowedTypes.includes(file.type.toLowerCase())) {
        const msg = isAr
          ? "صيغة غير مدعومة — يرجى اختيار صورة PNG أو JPG أو WEBP"
          : "Unsupported format — use PNG, JPG, or WEBP";
        setErrorMsg(msg);
        notify(msg);
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        const msg = isAr
          ? "حجم الصورة يتجاوز 5 ميجابايت"
          : "Image exceeds maximum size of 5 MB";
        setErrorMsg(msg);
        notify(msg);
        return;
      }

      const localPreview = URL.createObjectURL(file);
      setPreviewBlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return localPreview;
      });
      setUploading(true);

      try {
        const form = new FormData();
        form.append("file", file);
        if (inventoryItemId) form.append("inventoryItemId", inventoryItemId);
        if (catalogItemId) form.append("catalogItemId", catalogItemId);
        if (sku) form.append("sku", sku);

        const res = await fetch("/api/inventory/item-image", {
          method: "POST",
          headers: buildMediaAuthHeaders(false),
          credentials: "include",
          body: form,
        });
        const data = (await res.json().catch(() => ({}))) as {
          success?: boolean;
          imageUrl?: string;
          message?: string;
          error?: string;
        };

        if (!res.ok || !data.success || !data.imageUrl) {
          const err =
            data.error || (isAr ? "تعذر رفع صورة الصنف" : "Failed to upload item image");
          setErrorMsg(err);
          notify(err);
          setPreviewBlobUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return null;
          });
          return;
        }

        setPreviewBlobUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return null;
        });
        setOptimisticUrl(data.imageUrl);
        onImageChange?.(data.imageUrl);
        notify(
          data.message || (isAr ? "✅ تم تحديث صورة الصنف بنجاح" : "Item image updated")
        );
      } catch {
        const err = isAr ? "خطأ في الاتصال أثناء رفع الصورة" : "Network error uploading image";
        setErrorMsg(err);
        notify(err);
        setPreviewBlobUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return null;
        });
      } finally {
        setUploading(false);
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      }
    },
    [canUpload, catalogItemId, inventoryItemId, isAr, notify, onImageChange, sku]
  );

  const handleRemoveImage = useCallback(async () => {
    if (!canUpload) return;
    if (!inventoryItemId && !catalogItemId) {
      setOptimisticUrl(null);
      onImageChange?.(null);
      return;
    }
    setUploading(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/inventory/item-image", {
        method: "DELETE",
        headers: buildMediaAuthHeaders(true),
        credentials: "include",
        body: JSON.stringify({ inventoryItemId, catalogItemId }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
      };
      if (!res.ok || !data.success) {
        const err = data.error || (isAr ? "تعذر إزالة الصورة" : "Failed to remove image");
        setErrorMsg(err);
        notify(err);
        return;
      }
      setOptimisticUrl(null);
      onImageChange?.(null);
      notify(isAr ? "تمت إزالة صورة الصنف" : "Item image removed");
    } finally {
      setUploading(false);
    }
  }, [canUpload, catalogItemId, inventoryItemId, isAr, notify, onImageChange]);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!supportsHover || !enableHoverZoom || !effectiveUrl) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const xPct = Math.min(100, Math.max(0, ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100));
    const yPct = Math.min(100, Math.max(0, ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100));
    setZoomOrigin({ xPct, yPct });

    const popW = 300;
    const popH = 330;
    const gap = 14;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = rect.right + gap;
    if (left + popW > vw - 12) {
      left = rect.left - popW - gap;
    }
    if (left < 12) {
      left = Math.max(12, Math.min(vw - popW - 12, rect.left));
    }
    const top = Math.max(12, Math.min(vh - popH - 12, rect.top - 20));
    setPopoverCoords({ top, left });
  };

  const handlePrimaryClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    setHoverActive(false);
    if (hasAnyMedia) {
      setActiveImageIdx(0);
      setLightboxZoomed(false);
      setLightboxTab(!effectiveUrl && effectiveVideoUrl ? "video" : "photos");
      setLightboxOpen(true);
    } else if (canUpload) {
      fileInputRef.current?.click();
    }
  };

  const isCompact = size === "xs" || size === "sm";
  const isLargeTile =
    size === "tile_md" || size === "tile_lg" || size === "card_banner" || size === "xl";
  const downloadTargetUrl =
    lightboxOpen && lightboxTab === "video" && effectiveVideoUrl
      ? effectiveVideoUrl
      : lightboxOpen && activeModalImageUrl
        ? activeModalImageUrl
        : effectiveUrl;
  const downloadInfo = downloadTargetUrl
    ? buildItemDownloadHref({ imageUrl: downloadTargetUrl, sku, itemName })
    : null;

  return (
    <>
      <div
        ref={containerRef}
        data-testid="item-media-control"
        onClick={handlePrimaryClick}
        onMouseEnter={(e) => {
          if (supportsHover && enableHoverZoom && effectiveUrl) {
            handleMouseMove(e);
            setHoverActive(true);
          }
        }}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverActive(false)}
        onDragOver={(e) => {
          if (!canUpload) return;
          e.preventDefault();
          e.stopPropagation();
          setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (!canUpload) return;
          e.preventDefault();
          e.stopPropagation();
          setDragOver(false);
        }}
        onDrop={(e) => {
          if (!canUpload) return;
          e.preventDefault();
          e.stopPropagation();
          setDragOver(false);
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) void handleUploadFile(dropped);
        }}
        title={
          effectiveUrl
            ? isAr
              ? "انقر لعرض الصورة بالحجم الكامل أو التحميل"
              : "Click to view full image or download"
            : canUpload
            ? isAr
              ? "انقر أو اسحب صورة هنا لرفع صورة الصنف"
              : "Click or drop an image to upload"
            : itemName
        }
        className={`group relative shrink-0 overflow-hidden border transition select-none ${
          SIZE_CLASSES[size]
        } ${
          dragOver
            ? "border-emerald-500 ring-2 ring-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/40"
            : "border-slate-200/90 dark:border-slate-700/80 bg-slate-100/80 dark:bg-slate-800/70 hover:border-emerald-500/60"
        } ${effectiveUrl || canUpload ? "cursor-pointer" : "cursor-default"} ${className}`}
      >
        {canUpload && (
          <input
            id={inputId}
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleUploadFile(f);
            }}
          />
        )}

        {effectiveUrl ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={effectiveUrl}
              alt={itemName}
              loading="lazy"
              style={
                hoverActive && supportsHover
                  ? {
                      transformOrigin: `${zoomOrigin.xPct}% ${zoomOrigin.yPct}%`,
                      transform: "scale(1.45)",
                    }
                  : undefined
              }
              className="w-full h-full object-cover transition-transform duration-150 ease-out"
            />

            {/* Tiny non-intrusive media badges (+N photos, ▶ 0:15 video) */}
            {(extraImageCount > 0 || effectiveVideoUrl) && (
              <div
                dir="ltr"
                className="pointer-events-none absolute top-1 start-1 flex items-center gap-1 z-10"
              >
                {extraImageCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-md bg-slate-950/75 text-white text-[9px] leading-none font-extrabold shadow-sm">
                    +{extraImageCount}
                  </span>
                )}
                {effectiveVideoUrl && (
                  <span className="px-1.5 py-0.5 rounded-md bg-emerald-600/90 text-white text-[9px] leading-none font-extrabold inline-flex items-center gap-0.5 shadow-sm">
                    <Play className="w-2.5 h-2.5 fill-current" />
                    {!isCompact && <span>{formatDurationBadge(effectiveVideoDuration)}</span>}
                  </span>
                )}
              </div>
            )}

            {/* Subtle hover action overlay */}
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950/65 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end justify-between p-1.5 pointer-events-none">
              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-slate-900/80 text-white text-[10px] font-bold">
                <ZoomIn className="w-3 h-3" />
                {!isCompact && <span>{isAr ? "عرض" : "View"}</span>}
              </span>

              <div className="flex items-center gap-1 pointer-events-auto">
                {downloadInfo && !isCompact && (
                  <a
                    href={downloadInfo.href}
                    download={downloadInfo.downloadName}
                    onClick={(e) => e.stopPropagation()}
                    title={isAr ? "تحميل صورة الصنف" : "Download image"}
                    className="p-1 rounded-md bg-slate-900/80 hover:bg-emerald-600 text-white transition"
                  >
                    <Download className="w-3 h-3" />
                  </a>
                )}
                {canUpload && showUploadBadge && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      fileInputRef.current?.click();
                    }}
                    title={isAr ? "تغيير صورة الصنف" : "Change item image"}
                    className="p-1 rounded-md bg-emerald-600/95 hover:bg-emerald-500 text-white transition"
                  >
                    <Camera className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-1 p-1.5 text-slate-400 dark:text-slate-500">
            {effectiveVideoUrl ? (
              <>
                <Play className={isLargeTile ? "w-7 h-7 text-emerald-600 fill-emerald-600/20" : "w-4 h-4 text-emerald-600"} />
                {!isCompact && (
                  <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                    ▶ {formatDurationBadge(effectiveVideoDuration)}
                  </span>
                )}
              </>
            ) : canUpload ? (
              <>
                <ImagePlus
                  className={`${
                    isCompact ? "w-4 h-4" : isLargeTile ? "w-7 h-7" : "w-5 h-5"
                  } text-emerald-600/80 dark:text-emerald-400/80 group-hover:scale-110 transition-transform`}
                />
                {!isCompact && (
                  <span className="text-[9px] font-extrabold text-center leading-tight text-slate-500 dark:text-slate-400">
                    {isAr ? "رفع صورة" : "Add Photo"}
                  </span>
                )}
              </>
            ) : (
              <>
                <Package
                  className={`${
                    isCompact ? "w-4 h-4" : isLargeTile ? "w-8 h-8" : "w-5 h-5"
                  } opacity-55`}
                />
                {isLargeTile && (
                  <span className="text-[10px] font-bold opacity-70">
                    {isAr ? "بدون صورة مرفقة" : "No product photo"}
                  </span>
                )}
              </>
            )}
          </div>
        )}

        {uploading && (
          <div className="absolute inset-0 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center z-10">
            <Loader2 className="w-4 h-4 text-emerald-400 animate-spin" />
          </div>
        )}
      </div>

      {/* Desktop Floating High-Res Hover Zoom Popover (zero layout shift) */}
      {mounted &&
        supportsHover &&
        enableHoverZoom &&
        hoverActive &&
        effectiveUrl &&
        !lightboxOpen &&
        createPortal(
          <div
            style={{ top: popoverCoords.top, left: popoverCoords.left }}
            className="fixed z-[9990] w-[300px] rounded-2xl border border-slate-700/80 bg-slate-950/95 text-white shadow-2xl overflow-hidden pointer-events-none animate-in fade-in duration-100"
          >
            <div className="relative w-full h-[240px] overflow-hidden bg-slate-900">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={effectiveUrl}
                alt={itemName}
                style={{
                  transformOrigin: `${zoomOrigin.xPct}% ${zoomOrigin.yPct}%`,
                  transform: "scale(2.15)",
                }}
                className="w-full h-full object-cover transition-transform duration-75 ease-out"
              />
              <span className="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-slate-950/80 border border-white/15 text-[10px] font-bold inline-flex items-center gap-1">
                <Maximize2 className="w-2.5 h-2.5 text-emerald-400" />
                <span>{isAr ? "معاينة مكبرة" : "Live Zoom"}</span>
              </span>
            </div>
            <div className="p-2.5 space-y-1 text-xs" dir={isAr ? "rtl" : "ltr"}>
              <div className="font-black text-white truncate">{itemName}</div>
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-slate-300">
                {sku && (
                  <span className="font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-200" dir="ltr">
                    {sku}
                  </span>
                )}
                {priceLabel && (
                  <span className="font-black text-emerald-400">{priceLabel}</span>
                )}
                {stockLabel && (
                  <span className="text-[10px] text-amber-300 font-bold">{stockLabel}</span>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Full-Resolution Lightbox + Upload/Download Modal */}
      {mounted &&
        lightboxOpen &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={itemName}
            dir={isAr ? "rtl" : "ltr"}
            onClick={() => setLightboxOpen(false)}
            className="fixed inset-0 z-[9999] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              onDragOver={(e) => {
                if (!canUpload) return;
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={(e) => {
                if (!canUpload) return;
                e.preventDefault();
                setDragOver(false);
              }}
              onDrop={(e) => {
                if (!canUpload) return;
                e.preventDefault();
                setDragOver(false);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) void handleUploadFile(dropped);
              }}
              className="relative w-full max-w-3xl rounded-3xl border border-slate-700/80 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-800 bg-slate-950/70">
                <div className="min-w-0">
                  <h4 className="font-black text-sm sm:text-base text-white truncate flex items-center gap-2">
                    <Eye className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span className="truncate">{itemName}</span>
                  </h4>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px] text-slate-300">
                    {sku && (
                      <span
                        className="font-mono px-2 py-0.5 rounded-md bg-slate-800 text-slate-200 border border-slate-700"
                        dir="ltr"
                      >
                        {sku}
                      </span>
                    )}
                    {gradeLabel && (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-950/80 text-emerald-300 border border-emerald-800/70 font-bold">
                        {gradeLabel}
                      </span>
                    )}
                    {originLabel && (
                      <span className="px-2 py-0.5 rounded-md bg-amber-950/70 text-amber-200 border border-amber-800/60 font-bold">
                        {originLabel}
                      </span>
                    )}
                    {unitLabel && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-300 font-bold">
                        {unitLabel}
                      </span>
                    )}
                    {stockLabel && (
                      <span className="px-2 py-0.5 rounded-md bg-sky-950/70 text-sky-200 border border-sky-800/60 font-bold">
                        {stockLabel}
                      </span>
                    )}
                    {priceLabel && (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-600/25 text-emerald-300 font-black">
                        {priceLabel}
                      </span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setLightboxOpen(false)}
                  aria-label={isAr ? "إغلاق" : "Close"}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 transition shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Media Tabs (Photos vs 15s Video) */}
              {effectiveVideoUrl && (
                <div className="px-4 py-2 border-b border-slate-800 bg-slate-900 flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setLightboxTab("photos");
                      setLightboxZoomed(false);
                    }}
                    className={`px-3 py-1.5 rounded-xl font-bold inline-flex items-center gap-1.5 transition ${
                      lightboxTab === "photos"
                        ? "bg-emerald-600 text-white"
                        : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                    }`}
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>{isAr ? `الصور (${galleryImages.length})` : `Photos (${galleryImages.length})`}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setLightboxTab("video");
                      setLightboxZoomed(false);
                    }}
                    className={`px-3 py-1.5 rounded-xl font-bold inline-flex items-center gap-1.5 transition ${
                      lightboxTab === "video"
                        ? "bg-emerald-600 text-white"
                        : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                    }`}
                  >
                    <Film className="w-3.5 h-3.5" />
                    <span>
                      {isAr
                        ? `فيديو قصير (${formatDurationBadge(effectiveVideoDuration)})`
                        : `15s Video (${formatDurationBadge(effectiveVideoDuration)})`}
                    </span>
                  </button>
                </div>
              )}

              {/* Full-res Image Carousel or 15s Video Stage */}
              {lightboxTab === "video" && effectiveVideoUrl ? (
                <div className="relative flex-1 min-h-[260px] max-h-[62vh] bg-slate-950 flex flex-col items-center justify-center p-3">
                  <video
                    key={effectiveVideoUrl}
                    src={effectiveVideoUrl}
                    poster={effectivePosterUrl}
                    controls
                    playsInline
                    muted
                    preload="metadata"
                    className="max-h-[56vh] w-full rounded-xl bg-black object-contain"
                  />
                  <div className="mt-2 text-[11px] text-slate-300 flex items-center gap-1.5">
                    <Film className="w-3.5 h-3.5 text-emerald-400" />
                    <span>
                      {isAr
                        ? `فيديو تعريفي قصير (≤ 15 ثانية • ${formatDurationBadge(effectiveVideoDuration)})`
                        : `Short product clip (<= 15s • ${formatDurationBadge(effectiveVideoDuration)})`}
                    </span>
                  </div>
                </div>
              ) : (
                <>
                  <div
                    onClick={() => {
                      if (activeModalImageUrl) setLightboxZoomed((z) => !z);
                    }}
                    className={`relative flex-1 min-h-[260px] max-h-[58vh] bg-slate-950 flex items-center justify-center p-3 overflow-auto ${
                      activeModalImageUrl ? (lightboxZoomed ? "cursor-zoom-out" : "cursor-zoom-in") : ""
                    }`}
                  >
                    {activeModalImageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={activeModalImageUrl}
                        alt={itemName}
                        style={lightboxZoomed ? { transform: "scale(1.85)" } : undefined}
                        className="max-w-full max-h-[54vh] object-contain rounded-xl shadow-lg transition-transform duration-150"
                      />
                    ) : (
                      <div className="text-center space-y-2 py-12 text-slate-400">
                        <Package className="w-12 h-12 mx-auto opacity-50" />
                        <p className="text-xs font-bold">
                          {isAr ? "لا توجد صورة مرفوعة لهذا الصنف حالياً" : "No image uploaded yet"}
                        </p>
                      </div>
                    )}

                    {galleryImages.length > 1 && (
                      <>
                        <button
                          type="button"
                          aria-label={isAr ? "الصورة السابقة" : "Previous image"}
                          onClick={(e) => {
                            e.stopPropagation();
                            setLightboxZoomed(false);
                            setActiveImageIdx(
                              (idx) => (idx - 1 + galleryImages.length) % galleryImages.length
                            );
                          }}
                          className="absolute start-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-slate-900/80 hover:bg-slate-800 text-white border border-slate-700"
                        >
                          {isAr ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
                        </button>
                        <button
                          type="button"
                          aria-label={isAr ? "الصورة التالية" : "Next image"}
                          onClick={(e) => {
                            e.stopPropagation();
                            setLightboxZoomed(false);
                            setActiveImageIdx((idx) => (idx + 1) % galleryImages.length);
                          }}
                          className="absolute end-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-slate-900/80 hover:bg-slate-800 text-white border border-slate-700"
                        >
                          {isAr ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                        </button>
                        <div
                          dir="ltr"
                          className="absolute bottom-3 end-3 px-2.5 py-0.5 rounded-full bg-slate-900/80 text-white text-[11px] font-bold"
                        >
                          {activeImageIdx + 1} / {galleryImages.length}
                        </div>
                      </>
                    )}

                    {uploading && (
                      <div className="absolute inset-0 bg-slate-950/70 flex flex-col items-center justify-center gap-2">
                        <Loader2 className="w-7 h-7 text-emerald-400 animate-spin" />
                        <span className="text-xs font-bold text-emerald-200">
                          {isAr ? "جاري رفع ومعالجة الصورة..." : "Uploading image..."}
                        </span>
                      </div>
                    )}
                  </div>

                  {galleryImages.length > 1 && (
                    <div
                      dir="auto"
                      className="px-4 py-2 border-t border-slate-800 bg-slate-900/95 flex items-center gap-2 overflow-x-auto"
                    >
                      {galleryImages.map((img, idx) => (
                        <button
                          key={img.id || img.url}
                          type="button"
                          onClick={() => {
                            setLightboxZoomed(false);
                            setActiveImageIdx(idx);
                          }}
                          className={`w-12 h-12 rounded-lg overflow-hidden shrink-0 border-2 transition ${
                            idx === activeImageIdx
                              ? "border-emerald-500 ring-2 ring-emerald-500/30"
                              : "border-slate-700 opacity-75 hover:opacity-100"
                          }`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={img.url}
                            alt={`${itemName} ${idx + 1}`}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}

              {errorMsg && (
                <div className="px-4 py-2 bg-rose-950/80 border-t border-rose-800 text-rose-200 text-xs font-bold">
                  {errorMsg}
                </div>
              )}

              {/* Modal Actions Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-slate-800 bg-slate-950/80 text-xs">
                <div className="text-[11px] text-slate-400">
                  {canUpload
                    ? isAr
                      ? "اسحب وأفلت صورة جديدة (PNG / JPG / WEBP حتى 5MB) أو استخدم زر الرفع"
                      : "Drag & drop PNG/JPG/WEBP (up to 5MB) or click Upload"
                    : isAr
                    ? "اضغط Esc أو خارج النافذة للإغلاق"
                    : "Press Esc or click outside to close"}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {lightboxTab === "photos" && activeModalImageUrl && (
                    <button
                      type="button"
                      onClick={() => setLightboxZoomed((z) => !z)}
                      className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white font-bold inline-flex items-center gap-1.5 transition"
                    >
                      {lightboxZoomed ? <ZoomOut className="w-3.5 h-3.5" /> : <ZoomIn className="w-3.5 h-3.5" />}
                      <span>{lightboxZoomed ? (isAr ? "تصغير" : "Reset") : isAr ? "تكبير" : "Zoom"}</span>
                    </button>
                  )}
                  {downloadInfo && (
                    <a
                      href={downloadInfo.href}
                      download={downloadInfo.downloadName}
                      className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white font-extrabold inline-flex items-center gap-1.5 transition"
                    >
                      <Download className="w-3.5 h-3.5 text-emerald-400" />
                      <span>
                        {lightboxTab === "video"
                          ? isAr
                            ? "تنزيل الفيديو"
                            : "Download Video"
                          : isAr
                            ? "تنزيل الصورة"
                            : "Download Photo"}
                      </span>
                    </a>
                  )}

                  {canUpload && (
                    <>
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => fileInputRef.current?.click()}
                        className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold inline-flex items-center gap-1.5 transition disabled:opacity-50"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>
                          {effectiveUrl
                            ? isAr
                              ? "تغيير الصورة"
                              : "Replace Photo"
                            : isAr
                            ? "رفع صورة"
                            : "Upload Photo"}
                        </span>
                      </button>

                      {effectiveUrl && (
                        <button
                          type="button"
                          disabled={uploading}
                          onClick={() => void handleRemoveImage()}
                          className="px-3 py-2 rounded-xl border border-rose-700/70 bg-rose-950/50 hover:bg-rose-900/60 text-rose-200 font-bold inline-flex items-center gap-1 transition disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{isAr ? "حذف" : "Remove"}</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
