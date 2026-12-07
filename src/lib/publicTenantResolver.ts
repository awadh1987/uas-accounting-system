import { NextRequest } from "next/server";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  extractSubdomainSlugFromHost,
  extractTenantResolutionFromRequest,
  findTenantBySlug,
  getTenantMetadata,
  resolveTenantBySlugAsync,
  syncTenantRegistryWithDb,
} from "@/lib/tenant";

export interface PublicTenantLookupResult {
  found: boolean;
  tenantId: string;
  resolvedSlug: string | null;
  resolutionSource: string;
  explicitQuerySlug: string;
}

export async function resolvePublicTenantFromRequest(
  req: NextRequest
): Promise<PublicTenantLookupResult> {
  if (isSqliteRuntime()) {
    await ensureSqliteDatabaseReady();
  } else {
    await syncTenantRegistryWithDb().catch(() => { });
  }

  const hostSubSlug =
    extractSubdomainSlugFromHost(req.headers.get("x-forwarded-host")) ||
    extractSubdomainSlugFromHost(req.headers.get("host")) ||
    extractSubdomainSlugFromHost(new URL(req.url, "http://localhost").host);

  const url = new URL(req.url, "http://localhost");
  const explicitQuerySlug = (url.searchParams.get("slug") || "").trim().toLowerCase();

  if (hostSubSlug) {
    const matchedHost = (await resolveTenantBySlugAsync(hostSubSlug)) || findTenantBySlug(hostSubSlug);
    if (!matchedHost || matchedHost.status !== "ACTIVE") {
      return {
        found: false,
        tenantId: "default",
        resolvedSlug: hostSubSlug,
        resolutionSource: "subdomain",
        explicitQuerySlug: explicitQuerySlug || hostSubSlug,
      };
    }
    return {
      found: true,
      tenantId: matchedHost.tenantId,
      resolvedSlug: matchedHost.slug || hostSubSlug,
      resolutionSource: "subdomain",
      explicitQuerySlug,
    };
  }

  if (!hostSubSlug && explicitQuerySlug) {
    if (explicitQuerySlug === "default") {
      return {
        found: true,
        tenantId: "default",
        resolvedSlug: null,
        resolutionSource: "query",
        explicitQuerySlug,
      };
    }

    const matched = (await resolveTenantBySlugAsync(explicitQuerySlug)) || findTenantBySlug(explicitQuerySlug);
    if (!matched || matched.status !== "ACTIVE") {
      return {
        found: false,
        tenantId: "default",
        resolvedSlug: explicitQuerySlug,
        resolutionSource: "query",
        explicitQuerySlug,
      };
    }

    return {
      found: true,
      tenantId: matched.tenantId,
      resolvedSlug: matched.slug || explicitQuerySlug,
      resolutionSource: "query",
      explicitQuerySlug,
    };
  }

  const resolution = extractTenantResolutionFromRequest(req);
  if (resolution.tenantId === "default") {
    return {
      found: true,
      tenantId: "default",
      resolvedSlug: null,
      resolutionSource: "default",
      explicitQuerySlug,
    };
  }

  const meta =
    (resolution.slug ? await resolveTenantBySlugAsync(resolution.slug) : null) ||
    getTenantMetadata(resolution.tenantId) ||
    (await resolveTenantBySlugAsync(resolution.tenantId));

  if (!meta || meta.status !== "ACTIVE") {
    if (resolution.source === "session") {
      return {
        found: true,
        tenantId: "default",
        resolvedSlug: null,
        resolutionSource: "default",
        explicitQuerySlug,
      };
    }
    return {
      found: false,
      tenantId: "default",
      resolvedSlug: resolution.slug || resolution.tenantId,
      resolutionSource: resolution.source,
      explicitQuerySlug: explicitQuerySlug || resolution.slug || resolution.tenantId,
    };
  }

  return {
    found: true,
    tenantId: meta.tenantId,
    resolvedSlug:
      resolution.slug || (meta.slug && meta.slug !== "default" ? meta.slug : null),
    resolutionSource: resolution.source,
    explicitQuerySlug,
  };
}
