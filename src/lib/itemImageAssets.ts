import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MAX_ITEM_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

export type AllowedImageMime = "image/png" | "image/jpeg" | "image/webp";

const EXT_BY_MIME: Record<AllowedImageMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const MIME_BY_EXT: Record<string, AllowedImageMime> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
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

export function readItemImageFile(params: {
  tenantKey: string;
  filename: string;
}): { bytes: Buffer; mime: AllowedImageMime; ext: string } | null {
  const safeTenant = sanitizeTenantAssetFolder(params.tenantKey);
  const rawName = String(params.filename || "").trim();
  // Strict filename allowlist preventing path traversal
  if (!/^[a-z0-9][a-z0-9._-]{1,96}\.(png|jpg|jpeg|webp)$/i.test(rawName)) {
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
    const bytes = fs.readFileSync(resolved);
    const actualMime = detectImageMimeFromMagicBytes(bytes);
    if (!actualMime) return null;
    return { bytes, mime: actualMime, ext: EXT_BY_MIME[actualMime] };
  }

  return null;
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

  const strippedExt = raw.replace(/\.(png|jpg|jpeg|webp)$/i, "");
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
