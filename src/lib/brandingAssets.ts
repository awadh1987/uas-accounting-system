import fs from "node:fs";
import path from "node:path";
import { getDynamicDataDirectory } from "@/lib/tenant/tenantRegistry";

export type TenantBrandAssetKind = "logo" | "favicon";

const MAX_BRAND_ASSET_BYTES = 1024 * 1024; // 1 MB

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
  "image/gif": "gif",
};

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  ico: "image/x-icon",
  gif: "image/gif",
};

const ALLOWED_PUBLIC_ASSET_EXTS = new Set(["png", "jpg", "jpeg", "webp", "ico", "gif"]);

export function hasValidRasterImageMagic(buffer: Buffer, ext: string): boolean {
  if (!buffer || buffer.length < 4) return false;
  const normalizedExt = ext.toLowerCase();
  if (normalizedExt === "png") {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (normalizedExt === "jpg" || normalizedExt === "jpeg") {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (normalizedExt === "gif") {
    const head = buffer.subarray(0, 6).toString("ascii");
    return head === "GIF87a" || head === "GIF89a";
  }
  if (normalizedExt === "webp") {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
      buffer.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  if (normalizedExt === "ico") {
    return buffer[0] === 0x00 && buffer[1] === 0x00 && buffer[2] === 0x01 && buffer[3] === 0x00;
  }
  return false;
}

export function isSafeBrandingUrl(rawUrl: string | null | undefined): boolean {
  if (rawUrl === null || rawUrl === undefined) return true;
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  if (trimmed.includes("\0") || trimmed.includes("\\")) return false;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false;
  if (trimmed.startsWith("/api/public/tenant/logo") || trimmed.startsWith("/api/public/tenant/favicon")) {
    return true;
  }
  if (/^data:image\/(png|jpeg|jpg|webp|gif|x-icon|vnd\.microsoft\.icon)(;charset=[^;,]+)?;base64,/i.test(trimmed)) {
    return true;
  }
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    let decoded = trimmed;
    try {
      decoded = decodeURIComponent(trimmed);
    } catch {
      return false;
    }
    if (decoded.includes("..") || decoded.includes("\\") || decoded.includes("\0")) return false;
    const cleanPath = decoded.split("?")[0].split("#")[0];
    const ext = path.extname(cleanPath).replace(/^\./, "").toLowerCase();
    return ALLOWED_PUBLIC_ASSET_EXTS.has(ext);
  }
  return false;
}

export function sanitizeTenantAssetKey(rawTenantKey?: string | null): string {
  const clean = String(rawTenantKey || "default")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "default";
}

function resolveProjectRoot(): string {
  const baseDir = getDynamicDataDirectory();
  const normalized = baseDir.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalized.endsWith("/.next/standalone")) {
    return path.resolve(/*turbopackIgnore: true*/ baseDir, "..", "..");
  }
  return baseDir;
}

export function resolveDataRootDirectory(): string {
  const envDir = (process.env.UAS_DATA_DIR || process.env.DATA_DIR || "").trim();
  if (envDir) {
    return path.resolve(/*turbopackIgnore: true*/ envDir);
  }
  return path.join(/*turbopackIgnore: true*/ resolveProjectRoot(), "data");
}

export function resolveTenantBrandingDir(tenantKey?: string | null): string {
  const safeKey = sanitizeTenantAssetKey(tenantKey);
  return path.join(/*turbopackIgnore: true*/ resolveDataRootDirectory(), "branding", safeKey);
}

function resolveStandaloneBrandingDir(tenantKey?: string | null): string | null {
  const safeKey = sanitizeTenantAssetKey(tenantKey);
  const projectRoot = resolveProjectRoot();
  const standaloneRoot = path.join(/*turbopackIgnore: true*/ projectRoot, ".next", "standalone");
  try {
    if (fs.existsSync(/*turbopackIgnore: true*/ standaloneRoot)) {
      const target = path.join(/*turbopackIgnore: true*/ standaloneRoot, "data", "branding", safeKey);
      if (path.resolve(target) !== path.resolve(resolveTenantBrandingDir(safeKey))) {
        return target;
      }
    }
  } catch {
    // Non-fatal
  }
  return null;
}

export function resolvePublicFilePath(relativePublicPath: string): string | null {
  if (!relativePublicPath || typeof relativePublicPath !== "string") return null;
  if (relativePublicPath.includes("\0") || relativePublicPath.includes("\\")) return null;
  let decoded = relativePublicPath;
  try {
    decoded = decodeURIComponent(relativePublicPath);
  } catch {
    return null;
  }
  if (
    decoded.includes("\0") ||
    decoded.includes("\\") ||
    decoded.includes("..") ||
    /[\x00-\x1f\x7f]/.test(decoded)
  ) {
    return null;
  }
  const withoutQuery = decoded.split("?")[0].split("#")[0];
  const cleanRel = withoutQuery.replace(/^\/+/, "");
  if (!cleanRel || cleanRel.includes("..")) return null;
  const ext = path.extname(cleanRel).replace(/^\./, "").toLowerCase();
  if (!ALLOWED_PUBLIC_ASSET_EXTS.has(ext)) return null;

  const projectRoot = resolveProjectRoot();
  const publicRoots = [
    path.resolve(/*turbopackIgnore: true*/ projectRoot, "public"),
    path.resolve(/*turbopackIgnore: true*/ process.cwd(), "public"),
    path.resolve(/*turbopackIgnore: true*/ projectRoot, ".next", "standalone", "public"),
  ];
  for (const rootDir of publicRoots) {
    try {
      const candidate = path.resolve(/*turbopackIgnore: true*/ rootDir, cleanRel);
      if (!candidate.startsWith(rootDir + path.sep)) continue;
      if (!fs.existsSync(/*turbopackIgnore: true*/ candidate)) continue;
      const realRoot = fs.realpathSync(/*turbopackIgnore: true*/ rootDir);
      const realCandidate = fs.realpathSync(/*turbopackIgnore: true*/ candidate);
      if (!realCandidate.startsWith(realRoot + path.sep)) continue;
      if (!fs.statSync(/*turbopackIgnore: true*/ realCandidate).isFile()) continue;
      return realCandidate;
    } catch {
      // Ignore
    }
  }
  return null;
}

export function decodeDataUrlAsset(
  dataUrl: string
): { buffer: Buffer; contentType: string; ext: string } | null {
  const trimmed = dataUrl.trim();
  const match = trimmed.match(/^data:(image\/[a-z0-9.+-]+)(?:;charset=[^;,]+)?(;base64)?,(.*)$/is);
  if (!match) return null;

  const contentType = match[1].toLowerCase();
  const ext = MIME_TO_EXT[contentType];
  if (!ext) return null;

  const isBase64 = Boolean(match[2]);
  const rawPayload = match[3] || "";

  let buffer: Buffer;
  if (isBase64) {
    buffer = Buffer.from(rawPayload, "base64");
  } else {
    try {
      buffer = Buffer.from(decodeURIComponent(rawPayload), "utf8");
    } catch {
      buffer = Buffer.from(rawPayload, "utf8");
    }
  }

  if (buffer.length === 0 || buffer.length > MAX_BRAND_ASSET_BYTES) {
    return null;
  }

  if (!hasValidRasterImageMagic(buffer, ext)) {
    return null;
  }

  return { buffer, contentType, ext };
}

export function normalizeAssetMimeType(
  mimeType?: string | null,
  filename?: string | null
): { contentType: string; ext: string } | null {
  const cleanMime = String(mimeType || "").trim().toLowerCase().split(";")[0];
  if (cleanMime && MIME_TO_EXT[cleanMime]) {
    return { contentType: cleanMime, ext: MIME_TO_EXT[cleanMime] };
  }
  const extFromName = path.extname(String(filename || "")).replace(/^\./, "").toLowerCase();
  if (extFromName && EXT_TO_MIME[extFromName]) {
    return { contentType: EXT_TO_MIME[extFromName], ext: extFromName === "jpeg" ? "jpg" : extFromName };
  }
  return null;
}

function removeKindFilesInDir(dir: string, kind: TenantBrandAssetKind): void {
  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) return;
    const entries = fs.readdirSync(/*turbopackIgnore: true*/ dir);
    for (const entry of entries) {
      if (entry.startsWith(`${kind}.`)) {
        try {
          fs.unlinkSync(/*turbopackIgnore: true*/ path.join(dir, entry));
        } catch {
          // Non-fatal
        }
      }
    }
  } catch {
    // Non-fatal
  }
}

export function saveTenantBrandAssetFile(params: {
  tenantKey: string;
  kind: TenantBrandAssetKind;
  buffer: Buffer;
  contentType: string;
  ext: string;
}): { filePath: string; publicUrl: string; version: number } {
  const safeKey = sanitizeTenantAssetKey(params.tenantKey);
  if (params.buffer.length === 0 || params.buffer.length > MAX_BRAND_ASSET_BYTES) {
    throw new Error("Brand asset file must be between 1 byte and 1 MB.");
  }
  if (!ALLOWED_PUBLIC_ASSET_EXTS.has(params.ext.toLowerCase()) || !hasValidRasterImageMagic(params.buffer, params.ext)) {
    throw new Error("Unsupported or invalid raster image asset.");
  }

  const primaryDir = resolveTenantBrandingDir(safeKey);
  fs.mkdirSync(/*turbopackIgnore: true*/ primaryDir, { recursive: true });
  removeKindFilesInDir(primaryDir, params.kind);

  const fileName = `${params.kind}.${params.ext}`;
  const filePath = path.join(/*turbopackIgnore: true*/ primaryDir, fileName);
  fs.writeFileSync(/*turbopackIgnore: true*/ filePath, params.buffer);

  const standaloneDir = resolveStandaloneBrandingDir(safeKey);
  if (standaloneDir) {
    try {
      fs.mkdirSync(/*turbopackIgnore: true*/ standaloneDir, { recursive: true });
      removeKindFilesInDir(standaloneDir, params.kind);
      fs.writeFileSync(/*turbopackIgnore: true*/ path.join(standaloneDir, fileName), params.buffer);
    } catch {
      // Non-fatal standalone mirror
    }
  }

  const version = Date.now();
  const slugPart = safeKey !== "default" ? `slug=${encodeURIComponent(safeKey)}&` : "";
  const publicUrl = `/api/public/tenant/${params.kind}?${slugPart}v=${version}`;
  return { filePath, publicUrl, version };
}

export function deleteTenantBrandAssetFile(
  tenantKey: string,
  kind: TenantBrandAssetKind | "all"
): void {
  const safeKey = sanitizeTenantAssetKey(tenantKey);
  const dirs = [resolveTenantBrandingDir(safeKey), resolveStandaloneBrandingDir(safeKey)].filter(
    (d): d is string => Boolean(d)
  );
  const kinds: TenantBrandAssetKind[] = kind === "all" ? ["logo", "favicon"] : [kind];
  for (const dir of dirs) {
    for (const k of kinds) {
      removeKindFilesInDir(dir, k);
    }
  }
}

export function readTenantBrandAssetFile(
  tenantKey: string,
  kind: TenantBrandAssetKind
): { buffer: Buffer; contentType: string; ext: string } | null {
  const safeKey = sanitizeTenantAssetKey(tenantKey);
  const dirs = [resolveTenantBrandingDir(safeKey), resolveStandaloneBrandingDir(safeKey)].filter(
    (d): d is string => Boolean(d)
  );
  for (const dir of dirs) {
    try {
      if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) continue;
      const entries = fs.readdirSync(/*turbopackIgnore: true*/ dir);
      const match = entries.find((e) => e.startsWith(`${kind}.`));
      if (!match) continue;
      const ext = path.extname(match).replace(/^\./, "").toLowerCase();
      const contentType = EXT_TO_MIME[ext];
      if (!contentType) continue;
      const buffer = fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, match));
      if (buffer.length > 0) {
        return { buffer, contentType, ext };
      }
    } catch {
      // Try next dir
    }
  }
  return null;
}

export function isSvgBufferSafe(buffer: Buffer): boolean {
  const full = buffer.toString("utf8").toLowerCase();
  return !(
    full.includes("<script") ||
    full.includes("<foreignobject") ||
    full.includes("<iframe") ||
    full.includes("<object") ||
    full.includes("<embed") ||
    full.includes("javascript:") ||
    full.includes("data:text/html") ||
    full.includes("xlink:href") ||
    /\bon[a-z]+\s*=/.test(full)
  );
}

/**
 * Universal server-side base64 logo resolver for UAS Accounting PDF/print engines.
 * Resolves data URIs, `/api/public/tenant/logo?...`, `/uploads/...`, `public/...`,
 * or full `https://<tenant>/...` URLs mapped back to confined local storage.
 */
export function resolveTenantLogoDataUri(
  tenantKey?: string | null,
  rawLogoUrl?: string | null
): string | null {
  const safeKey = sanitizeTenantAssetKey(tenantKey);
  const raw = String(rawLogoUrl || "").trim();

  if (raw.toLowerCase().startsWith("data:image/")) {
    const decoded = decodeDataUrlAsset(raw);
    if (decoded && (decoded.ext !== "svg" || isSvgBufferSafe(decoded.buffer))) {
      return `data:${decoded.contentType};base64,${decoded.buffer.toString("base64")}`;
    }
    return null;
  }

  const readConfinedFile = (absPath: string): string | null => {
    try {
      const resolved = path.resolve(absPath);
      const projectRoot = path.resolve(resolveProjectRoot());
      const dataRoot = path.resolve(resolveDataRootDirectory());
      if (
        !resolved.startsWith(projectRoot + path.sep) &&
        !resolved.startsWith(dataRoot + path.sep)
      ) {
        return null;
      }
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
      const ext = path.extname(resolved).replace(/^\./, "").toLowerCase();
      const contentType = EXT_TO_MIME[ext];
      if (!contentType) return null;
      const buffer = fs.readFileSync(resolved);
      if (buffer.length === 0 || buffer.length > MAX_BRAND_ASSET_BYTES) return null;
      if (ext === "svg" && !isSvgBufferSafe(buffer)) return null;
      return `data:${contentType};base64,${buffer.toString("base64")}`;
    } catch {
      return null;
    }
  };

  let normalizedPath = raw;
  let querySlug = safeKey;
  let queryKind: TenantBrandAssetKind = "logo";

  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      normalizedPath = parsed.pathname + parsed.search;
    } catch {
      normalizedPath = "";
    }
  }

  if (normalizedPath.startsWith("/api/public/tenant/")) {
    try {
      const parsed = new URL(normalizedPath, "http://localhost");
      const slugParam = parsed.searchParams.get("slug");
      if (slugParam) querySlug = sanitizeTenantAssetKey(slugParam);
      if (parsed.pathname.includes("/favicon")) queryKind = "favicon";
    } catch {
      // ignore
    }
    const diskAsset = readTenantBrandAssetFile(querySlug, queryKind);
    if (diskAsset) {
      return `data:${diskAsset.contentType};base64,${diskAsset.buffer.toString("base64")}`;
    }
  }

  if (normalizedPath.startsWith("/") && !normalizedPath.includes("..")) {
    const cleanRel = normalizedPath.split("?")[0].split("#")[0].replace(/^\/+/, "");
    const pubPath = resolvePublicFilePath(cleanRel);
    if (pubPath) {
      const encoded = readConfinedFile(pubPath);
      if (encoded) return encoded;
    }
    const dataCandidate = path.join(resolveDataRootDirectory(), cleanRel);
    const dataEncoded = readConfinedFile(dataCandidate);
    if (dataEncoded) return dataEncoded;
  }

  const directDisk = readTenantBrandAssetFile(safeKey, "logo");
  if (directDisk) {
    return `data:${directDisk.contentType};base64,${directDisk.buffer.toString("base64")}`;
  }
  return null;
}
