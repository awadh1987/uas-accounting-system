import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  extractVideoDurationSeconds,
  MAX_ITEM_RAW_VIDEO_UPLOAD_BYTES,
  MAX_ITEM_VIDEO_DURATION_SEC,
  MAX_ITEM_VIDEO_DURATION_TOLERANCE_SEC,
  MAX_ITEM_VIDEO_SIZE_BYTES,
} from "@/lib/itemMediaTypes";

export const MAX_ITEM_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_ITEM_VIDEO_BYTES = MAX_ITEM_VIDEO_SIZE_BYTES; // 5 MB hard stored cap

export type AllowedImageMime = "image/png" | "image/jpeg" | "image/webp";
export type AllowedVideoMime = "video/mp4" | "video/webm";
export type AllowedMediaMime = AllowedImageMime | AllowedVideoMime;

const EXT_BY_MIME: Record<AllowedMediaMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

const MIME_BY_EXT: Record<string, AllowedMediaMime> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm",
};

function resolveProjectRootDir(): string {
  const cwd = process.cwd();
  const standaloneSuffix = `${path.sep}.next${path.sep}standalone`;
  if (cwd.endsWith(standaloneSuffix)) {
    return cwd.slice(0, -standaloneSuffix.length);
  }
  return cwd;
}

export function resolveItemImagesRoot(): string {
  const envDir = (process.env.UAS_ITEM_IMAGES_DIR || "").trim();
  if (envDir) return path.resolve(envDir);
  return path.join(resolveProjectRootDir(), "data", "item-images");
}

export function sanitizeTenantAssetFolder(tenantKey?: string | null): string {
  const cleaned = String(tenantKey || "default")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
  return cleaned || "default";
}

export function detectImageMimeFromMagicBytes(buf: Buffer): AllowedImageMime | null {
  if (buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  // WEBP: "RIFF" .... "WEBP"
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export function detectVideoMimeFromMagicBytes(
  buf: Buffer,
  maxBytes: number = MAX_ITEM_VIDEO_BYTES
): AllowedVideoMime | null {
  if (buf.length < 16 || buf.length > maxBytes) return null;
  if (buf.subarray(4, 8).toString("ascii") === "ftyp") {
    return "video/mp4";
  }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return "video/webm";
  }
  return null;
}

export function parseLocalItemMediaUrl(
  rawUrl?: string | null
): { tenantKey: string; filename: string } | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const clean = rawUrl.trim().split("?")[0];
  const match = clean.match(/^\/api\/public\/item-image\/([^/]+)\/([^/]+)$/);
  if (!match) return null;
  try {
    return {
      tenantKey: decodeURIComponent(match[1]),
      filename: decodeURIComponent(match[2]),
    };
  } catch {
    return null;
  }
}

export interface SavedItemVideoAsset {
  filename: string;
  mime: AllowedVideoMime;
  sizeBytes: number;
  durationSec: number | null;
  publicUrl: string;
}

export function saveItemVideoFile(params: {
  tenantKey?: string | null;
  bytes: Buffer;
  declaredMime?: string | null;
  clientDurationSec?: number | null;
  itemHint?: string | null;
}): SavedItemVideoAsset {
  const { bytes, declaredMime, clientDurationSec } = params;
  if (!bytes || bytes.length === 0) {
    throw new Error("ملف الفيديو فارغ / Empty video file");
  }
  if (bytes.length > MAX_ITEM_VIDEO_BYTES) {
    throw new Error(
      "حجم الفيديو يتجاوز الحد الأقصى المسموح (5 ميجابايت — فعّل ضغط HD-First) / Short video must be <= 5 MB (enable HD-First compression)"
    );
  }
  const detectedMime = detectVideoMimeFromMagicBytes(bytes);
  if (!detectedMime) {
    throw new Error("صيغة الفيديو غير مدعومة — يُسمح فقط بـ MP4 أو WEBM / Only MP4 and WEBM videos are supported");
  }
  if (declaredMime) {
    const cleanDeclared = declaredMime.trim().toLowerCase().split(";")[0];
    if (cleanDeclared && cleanDeclared !== "application/octet-stream" && cleanDeclared !== detectedMime) {
      throw new Error("نوع الفيديو المعلن لا يطابق محتوى الملف الفعلي / Declared video MIME mismatch");
    }
  }
  const parsedDuration = extractVideoDurationSeconds(bytes, detectedMime);
  const clientDur =
    typeof clientDurationSec === "number" && Number.isFinite(clientDurationSec) && clientDurationSec > 0
      ? clientDurationSec
      : null;
  const effectiveDuration = parsedDuration ?? clientDur;
  if (effectiveDuration !== null && effectiveDuration > MAX_ITEM_VIDEO_DURATION_TOLERANCE_SEC) {
    throw new Error(
      `الفيديو يتجاوز الحد الأقصى للمدة (${MAX_ITEM_VIDEO_DURATION_SEC} ثانية) / Video exceeds maximum ${MAX_ITEM_VIDEO_DURATION_SEC}-second limit (${Math.ceil(effectiveDuration)}s)`
    );
  }
  if (clientDur !== null && clientDur > MAX_ITEM_VIDEO_DURATION_TOLERANCE_SEC) {
    throw new Error(
      `الفيديو يتجاوز الحد الأقصى للمدة (${MAX_ITEM_VIDEO_DURATION_SEC} ثانية) / Video exceeds maximum ${MAX_ITEM_VIDEO_DURATION_SEC}-second limit`
    );
  }

  const safeTenant = sanitizeTenantAssetFolder(params.tenantKey);
  const safeHint = String(params.itemHint || "item")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 20) || "item";
  const ext = EXT_BY_MIME[detectedMime];
  const randomSuffix = crypto.randomBytes(8).toString("hex");
  const filename = `${safeHint}-vid-${Date.now()}-${randomSuffix}.${ext}`;

  const dir = path.join(resolveItemImagesRoot(), safeTenant);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), bytes);

  const roundedDuration =
    effectiveDuration !== null
      ? Math.min(MAX_ITEM_VIDEO_DURATION_SEC, Math.round(effectiveDuration * 10) / 10)
      : null;

  return {
    filename,
    mime: detectedMime,
    sizeBytes: bytes.length,
    durationSec: roundedDuration,
    publicUrl: `/api/public/item-image/${safeTenant}/${filename}`,
  };
}

export interface SavedItemImageAsset {
  filename: string;
  mime: AllowedImageMime;
  sizeBytes: number;
  publicUrl: string;
}

export function saveItemImageFile(params: {
  tenantKey?: string | null;
  bytes: Buffer;
  declaredMime?: string | null;
  itemHint?: string | null;
}): SavedItemImageAsset {
  const { bytes, declaredMime } = params;
  if (!bytes || bytes.length === 0) {
    throw new Error("ملف الصورة فارغ / Empty image file");
  }
  if (bytes.length > MAX_ITEM_IMAGE_BYTES) {
    throw new Error("حجم الصورة يتجاوز الحد الأقصى المسموح (5 ميجابايت) / Image exceeds 5 MB limit");
  }

  const detectedMime = detectImageMimeFromMagicBytes(bytes);
  if (!detectedMime) {
    throw new Error("صيغة الملف غير مدعومة — يُسمح فقط بـ PNG أو JPG أو WEBP");
  }
  if (declaredMime) {
    const normDeclared = declaredMime.trim().toLowerCase();
    const normNormalized = normDeclared === "image/jpg" ? "image/jpeg" : normDeclared;
    if (
      normNormalized &&
      normNormalized !== "application/octet-stream" &&
      normNormalized !== detectedMime
    ) {
      throw new Error("نوع الملف المعلن لا يطابق محتوى الصورة الفعلي");
    }
  }

  const safeTenant = sanitizeTenantAssetFolder(params.tenantKey);
  const safeHint = String(params.itemHint || "item")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 24) || "item";
  const ext = EXT_BY_MIME[detectedMime];
  const randomSuffix = crypto.randomBytes(8).toString("hex");
  const filename = `${safeHint}-${Date.now()}-${randomSuffix}.${ext}`;

  const dir = path.join(resolveItemImagesRoot(), safeTenant);
  fs.mkdirSync(dir, { recursive: true });
  const targetPath = path.join(dir, filename);
  fs.writeFileSync(targetPath, bytes);

  return {
    filename,
    mime: detectedMime,
    sizeBytes: bytes.length,
    publicUrl: `/api/public/item-image/${safeTenant}/${filename}`,
  };
}

export function resolveItemMediaFile(params: {
  tenantKey: string;
  filename: string;
}): { filePath: string; sizeBytes: number; mime: AllowedMediaMime; ext: string } | null {
  const safeTenant = sanitizeTenantAssetFolder(params.tenantKey);
  const rawName = String(params.filename || "").trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,96}\.(png|jpg|jpeg|webp|mp4|webm)$/i.test(rawName)) {
    return null;
  }
  const ext = (rawName.split(".").pop() || "").toLowerCase();
  const expectedMime = MIME_BY_EXT[ext];
  if (!expectedMime) return null;

  const candidateRoots = [
    resolveItemImagesRoot(),
    path.join(process.cwd(), "data", "item-images"),
  ];

  for (const root of candidateRoots) {
    const baseDir = path.resolve(root, safeTenant);
    const resolved = path.resolve(baseDir, rawName);
    if (!resolved.startsWith(baseDir + path.sep)) continue;
    if (!fs.existsSync(resolved)) continue;
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size <= 0) continue;
    return { filePath: resolved, sizeBytes: stat.size, mime: expectedMime, ext: EXT_BY_MIME[expectedMime] };
  }
  return null;
}

export function readItemImageFile(params: {
  tenantKey: string;
  filename: string;
}): { bytes: Buffer; mime: AllowedMediaMime; ext: string } | null {
  const loc = resolveItemMediaFile(params);
  if (!loc) return null;
  const bytes = fs.readFileSync(loc.filePath);
  const actualMime =
    detectImageMimeFromMagicBytes(bytes) ||
    detectVideoMimeFromMagicBytes(bytes, MAX_ITEM_RAW_VIDEO_UPLOAD_BYTES);
  if (!actualMime) return null;
  return { bytes, mime: actualMime, ext: EXT_BY_MIME[actualMime] };
}

export function buildContentDispositionAttachment(
  requestedName: string | null | undefined,
  fallbackExt: string
): string {
  const cleanExt = (fallbackExt || "jpg").replace(/[^a-z0-9]/gi, "").toLowerCase() || "jpg";
  const raw = String(requestedName || "")
    .trim()
    .replace(/[/\\?%*:|"<>]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  const strippedExt = raw.replace(/\.(png|jpg|jpeg|webp|mp4|webm)$/i, "");
  const utf8Base = (strippedExt || "item-image").slice(0, 90);
  const utf8Filename = `${utf8Base}.${cleanExt}`;

  const asciiSlug =
    utf8Base
      .normalize("NFKD")
      .replace(/[^\x20-\x7E]/g, "")
      .replace(/[^A-Za-z0-9._-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64) || "item-image";
  const asciiFilename = `${asciiSlug}.${cleanExt}`;

  return `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(utf8Filename)}`;
}
