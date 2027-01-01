import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { extractSubdomainSlugFromHost, resolveMarketplaceHostInfo } from "@/lib/tenant/tenantSlug";

const PRODUCTION_BASE_ORIGINS = new Set([
  "capacitor://localhost",
  "https://qat.world",
  "https://www.qat.world",
  "https://market.qat.world",
]);

const DEV_LOCAL_ORIGINS = new Set([
  "https://localhost",
  "http://localhost",
]);

function getConfiguredAllowedOrigins(): Set<string> {
  const set = new Set<string>(PRODUCTION_BASE_ORIGINS);
  const raw = process.env.ALLOWED_ORIGINS || "";
  for (const part of raw.split(",")) {
    const clean = part.trim().replace(/\/+$/, "");
    if (clean) set.add(clean);
  }
  return set;
}

function isLanOrDevAllowed(): boolean {
  if (process.env.NODE_ENV !== "production") return true;
  const runtimeMode = (process.env.UAS_RUNTIME_MODE || "").trim().toLowerCase();
  return runtimeMode === "lan" || runtimeMode === "local";
}

function normalizeHost(raw?: string | null): string {
  if (!raw) return "";
  return raw.split(",")[0].trim().toLowerCase().replace(/:\d+$/, "");
}

export function isAllowedCorsOrigin(
  origin: string | null,
  requestHost?: string | null
): boolean {
  if (!origin) return false;
  const normalizedOrigin = origin.trim().replace(/\/+$/, "");
  const allowed = getConfiguredAllowedOrigins();
  if (allowed.has(normalizedOrigin)) return true;

  const allowDevOrLan = isLanOrDevAllowed();
  if (allowDevOrLan && DEV_LOCAL_ORIGINS.has(normalizedOrigin)) return true;

  try {
    const parsed = new URL(normalizedOrigin);
    const host = parsed.hostname.toLowerCase();

    if (
      allowDevOrLan &&
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (host === "localhost" ||
        host === "127.0.0.1" ||
        host.endsWith(".localhost") ||
        host.endsWith(".local") ||
        /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
        /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
        /^172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host))
    ) {
      return true;
    }

    if (parsed.protocol === "https:" && host.endsWith(".qat.world")) {
      const mInfo = resolveMarketplaceHostInfo(parsed.host, "qat.world");
      if (!mInfo.isMarketplaceHost && !extractSubdomainSlugFromHost(parsed.host)) return false;
      // Strict same-host match when requestHost is provided; prevents cross-tenant credentialed CORS.
      if (requestHost) {
        return host === normalizeHost(requestHost);
      }
      return false;
    }
  } catch {
    return false;
  }
  return false;
}

export function buildCorsHeaders(
  origin: string | null,
  requestHost?: string | null
): Record<string, string> {
  const trustedOrigin = Boolean(origin && isAllowedCorsOrigin(origin, requestHost));
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-Requested-With, x-uas-seat-token, x-uas-device-name, x-uas-device-id, x-uas-platform, x-uas-app-version, x-uas-os-version, x-uas-tenant-id, x-tenant-id, x-uas-company-id, x-uas-session-tenant, x-uas-session-token, x-uas-client-token, x-uas-marketplace-token, x-uas-license-key, x-idempotency-key",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin, Host, X-Forwarded-Host",
  };
  if (trustedOrigin && origin) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
  } else if (!origin) {
    headers["Access-Control-Allow-Origin"] = "https://qat.world";
  }
  return headers;
}

export function corsOptionsResponse(req: NextRequest | Request): NextResponse {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  return new NextResponse(null, {
    status: 204,
    headers: buildCorsHeaders(req.headers.get("origin"), host),
  });
}
