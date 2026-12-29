import fs from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { runWithTenant } from "@/lib/tenant";
import { resolvePublicTenantFromRequest } from "@/lib/publicTenantResolver";
import { resolveCustomFaviconUrl, resolveCustomLogoUrl } from "@/lib/branding";
import {
  decodeDataUrlAsset,
  readTenantBrandAssetFile,
  resolvePublicFilePath,
} from "@/lib/brandingAssets";

export const dynamic = "force-dynamic";

const ASSET_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
};

function serveFallbackUasFavicon(headers: Record<string, string>) {
  const candidates = ["favicon-32x32.png", "favicon.ico", "uas-logo.png"];
  for (const rel of candidates) {
    const filePath = resolvePublicFilePath(rel);
    if (filePath) {
      const buf = fs.readFileSync(filePath);
      const contentType = rel.endsWith(".ico") ? "image/x-icon" : "image/png";
      return new NextResponse(buf, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=60, must-revalidate",
          ...ASSET_SECURITY_HEADERS,
          ...headers,
        },
      });
    }
  }
  return new NextResponse(null, { status: 404, headers: { ...ASSET_SECURITY_HEADERS, ...headers } });
}

function tryServeUrlOrFile(
  urlValue: string | null,
  tenantKey: string,
  diskKind: "favicon" | "logo",
  headers: Record<string, string>
): NextResponse | null {
  if (!urlValue) return null;

  if (urlValue.startsWith("data:")) {
    const decoded = decodeDataUrlAsset(urlValue);
    if (decoded) {
      return new NextResponse(new Uint8Array(decoded.buffer), {
        status: 200,
        headers: {
          "Content-Type": decoded.contentType,
          "Cache-Control": "public, max-age=60, must-revalidate",
          ...ASSET_SECURITY_HEADERS,
          ...headers,
        },
      });
    }
  }

  if (urlValue.startsWith("/api/public/tenant/")) {
    const file = readTenantBrandAssetFile(tenantKey, diskKind);
    if (file && file.contentType !== "image/svg+xml" && file.ext !== "svg") {
      return new NextResponse(new Uint8Array(file.buffer), {
        status: 200,
        headers: {
          "Content-Type": file.contentType,
          "Cache-Control": "public, max-age=60, must-revalidate",
          ...ASSET_SECURITY_HEADERS,
          ...headers,
        },
      });
    }
  }

  if (urlValue.startsWith("/")) {
    const pubPath = resolvePublicFilePath(urlValue);
    if (pubPath) {
      const buf = fs.readFileSync(pubPath);
      const ext = pubPath.split(".").pop()?.toLowerCase() || "";
      const contentType =
        ext === "ico"
          ? "image/x-icon"
          : ext === "webp"
          ? "image/webp"
          : ext === "jpg" || ext === "jpeg"
          ? "image/jpeg"
          : ext === "gif"
          ? "image/gif"
          : "image/png";
      return new NextResponse(buf, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=60, must-revalidate",
          ...ASSET_SECURITY_HEADERS,
          ...headers,
        },
      });
    }
  }

  return null;
}

export async function GET(req: NextRequest) {
  try {
    const lookup = await resolvePublicTenantFromRequest(req);
    const tenantId = lookup.found ? lookup.tenantId : "default";
    const tenantKey = lookup.resolvedSlug || tenantId;
    const tenantHeaders: Record<string, string> = {
      "x-uas-tenant-id": tenantId,
      ...(lookup.resolvedSlug ? { "x-uas-tenant-slug": lookup.resolvedSlug } : {}),
    };

    const profile = await runWithTenant(tenantId, async () =>
      prisma.enterpriseProfile.findUnique({ where: { id: "default" } })
    );

    const customFavicon = resolveCustomFaviconUrl(profile);
    if (customFavicon) {
      const direct = tryServeUrlOrFile(customFavicon, tenantKey, "favicon", tenantHeaders);
      if (direct) return direct;
    }

    // Derive favicon from tenant's custom logo if no separate favicon was uploaded
    const customLogo = resolveCustomLogoUrl(profile);
    if (customLogo) {
      const fromDisk = readTenantBrandAssetFile(tenantKey, "favicon") || readTenantBrandAssetFile(tenantKey, "logo");
      if (fromDisk && fromDisk.contentType !== "image/svg+xml" && fromDisk.ext !== "svg") {
        return new NextResponse(new Uint8Array(fromDisk.buffer), {
          status: 200,
          headers: {
            "Content-Type": fromDisk.contentType,
            "Cache-Control": "public, max-age=60, must-revalidate",
            ...ASSET_SECURITY_HEADERS,
            ...tenantHeaders,
          },
        });
      }
      const fromUrl = tryServeUrlOrFile(customLogo, tenantKey, "logo", tenantHeaders);
      if (fromUrl) return fromUrl;
    }

    return serveFallbackUasFavicon(tenantHeaders);
  } catch (err) {
    console.error("GET /api/public/tenant/favicon error:", err);
    return serveFallbackUasFavicon({});
  }
}
