import { NextRequest, NextResponse } from "next/server";
import {
  isAdminPortalEnforced,
  isAdminPortalPathAllowed,
  isAdminPortalRequestHeaders,
} from "@/lib/licensing/adminPortalHost";
import {
  SESSION_COOKIE_NAME,
  extractSubdomainSlugFromHost,
  getActiveCustomDomainSlugFromMemory,
  isApexCloudHost,
  readUnverifiedSessionTenantFromCookie,
  resolveMarketplaceHostInfo,
} from "@/lib/tenant/edgeHostRouting";
import { buildCorsHeaders } from "@/lib/cors";

const PROTECTED_ERP_PREFIXES = [
  "/dashboard",
  "/sales",
  "/inventory",
  "/accounting",
  "/procurement",
  "/customers",
  "/workers",
  "/expenses",
  "/reports",
  "/ledger",
  "/coa",
  "/system",
  "/audit",
  "/harvest",
  "/commercial",
  "/inbound-outbound",
  "/payments",
] as const;

function matchesPathPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

const TENANT_FAVICON_ROUTES = new Set<string>([
  "/apple-touch-icon.png",
  "/favicon-32x32.png",
  "/favicon-16x16.png",
]);

function applySensitiveAdminHeaders(res: NextResponse): NextResponse {
  res.headers.set("X-Robots-Tag", "noindex, nofollow");
  res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  return res;
}

export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const isApiRoute = pathname.startsWith("/api/");

  if (!isApiRoute && (request.headers.has("next-action") || request.method === "POST")) {
    return NextResponse.json(
      {
        ok: false,
        code: "STALE_SERVER_ACTION",
        error: "جلسة الصفحة قديمة، يرجى تحديث الصفحة / Page bundle updated; please reload.",
      },
      {
        status: 400,
        headers: { "Cache-Control": "no-store, must-revalidate" },
      }
    );
  }

  const forwardedHost = request.headers.get("x-forwarded-host");
  const hostHeader = request.headers.get("host");
  const effectiveHost = forwardedHost || hostHeader;

  // Dynamic per-tenant & per-storefront favicons (Edge-safe, zero fs/crypto)
  if (
    (request.method === "GET" || request.method === "HEAD") &&
    TENANT_FAVICON_ROUTES.has(pathname)
  ) {
    const iconSlug =
      getActiveCustomDomainSlugFromMemory(forwardedHost) ||
      getActiveCustomDomainSlugFromMemory(hostHeader) ||
      resolveMarketplaceHostInfo(forwardedHost, "qat.world").tenantSlug ||
      resolveMarketplaceHostInfo(hostHeader, "qat.world").tenantSlug ||
      extractSubdomainSlugFromHost(forwardedHost, "qat.world") ||
      extractSubdomainSlugFromHost(hostHeader, "qat.world");

    if (iconSlug && iconSlug !== "default") {
      const favUrl = request.nextUrl.clone();
      favUrl.protocol = "http:";
      favUrl.pathname = "/api/public/tenant/favicon";
      favUrl.searchParams.set("slug", iconSlug);
      const res = NextResponse.rewrite(favUrl);
      res.headers.set("Vary", "Host, X-Forwarded-Host");
      return res;
    }
    return NextResponse.next();
  }

  // Isolated platform admin portal host (`adminportal.qat.world`)
  const onAdminPortalHost = isAdminPortalRequestHeaders(request.headers);
  if (onAdminPortalHost) {
    if (pathname === "/") {
      return applySensitiveAdminHeaders(NextResponse.redirect(new URL("/control-panel", request.url)));
    }
    if (!isAdminPortalPathAllowed(pathname)) {
      return applySensitiveAdminHeaders(
        new NextResponse(JSON.stringify({ error: "Not found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        })
      );
    }
  }

  const corsHeaders = isApiRoute
    ? buildCorsHeaders(request.headers.get("origin"), effectiveHost)
    : {};

  const customDomainSlug =
    getActiveCustomDomainSlugFromMemory(forwardedHost) ||
    getActiveCustomDomainSlugFromMemory(hostHeader);
  const marketHostInfo = resolveMarketplaceHostInfo(effectiveHost, "qat.world");
  const subSlug = onAdminPortalHost || marketHostInfo.isMarketplaceHost
    ? null
    : extractSubdomainSlugFromHost(forwardedHost, "qat.world") ||
      extractSubdomainSlugFromHost(hostHeader, "qat.world");
  const resolvedSlug = customDomainSlug || subSlug;

  if (isApiRoute && request.method === "OPTIONS") {
    return new NextResponse(null, { status: 204, headers: corsHeaders });
  }

  // Never serve /admin on marketplace hosts; redirect to owning farm or apex /admin
  if (!isApiRoute && marketHostInfo.isMarketplaceHost && (pathname === "/admin" || pathname.startsWith("/admin/"))) {
    const destOrigin = marketHostInfo.tenantSlug
      ? `https://${marketHostInfo.tenantSlug}.${marketHostInfo.rootDomain}`
      : `https://${marketHostInfo.rootDomain}`;
    return applySensitiveAdminHeaders(NextResponse.redirect(`${destOrigin}/admin`, 307));
  }

  // Redirect market-<farm>.qat.world/portal* and /client/portal* to <farm>.qat.world<path><search>
  if (
    !isApiRoute &&
    marketHostInfo.isMarketplaceHost &&
    marketHostInfo.tenantSlug &&
    (pathname === "/portal" ||
      pathname.startsWith("/portal/") ||
      pathname === "/client/portal" ||
      pathname.startsWith("/client/portal/"))
  ) {
    const dest = `https://${marketHostInfo.tenantSlug}.${marketHostInfo.rootDomain}${pathname}${request.nextUrl.search}`;
    return NextResponse.redirect(dest, 307);
  }

  // Fail-closed 404 if /control-panel or /superadmin/* is requested on any tenant host
  const isTenantPlatformAdminAttempt =
    !isApiRoute &&
    Boolean(resolvedSlug) &&
    (pathname === "/control-panel" ||
      pathname.startsWith("/control-panel/") ||
      pathname === "/superadmin" ||
      pathname.startsWith("/superadmin/"));
  if (isTenantPlatformAdminAttempt) {
    return applySensitiveAdminHeaders(
      new NextResponse("Not Found", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8", Vary: "Host, X-Forwarded-Host" },
      })
    );
  }

  // Redirect apex /control-panel & /superadmin/* to https://adminportal.qat.world<path><search>
  const isApexPlatformConsolePath =
    !isApiRoute &&
    !onAdminPortalHost &&
    !resolvedSlug &&
    !marketHostInfo.isMarketplaceHost &&
    isApexCloudHost(effectiveHost) &&
    (pathname === "/control-panel" ||
      pathname.startsWith("/control-panel/") ||
      pathname === "/superadmin" ||
      pathname.startsWith("/superadmin/"));
  if (isApexPlatformConsolePath && isAdminPortalEnforced()) {
    const rootDomain = marketHostInfo.rootDomain || "qat.world";
    return applySensitiveAdminHeaders(
      NextResponse.redirect(`https://adminportal.${rootDomain}${pathname}${request.nextUrl.search}`, 307)
    );
  }

  // Unauthenticated access to deep ERP workspace routes
  const isProtectedErpPath = !isApiRoute && matchesPathPrefix(pathname, PROTECTED_ERP_PREFIXES);
  if (isProtectedErpPath) {
    const sessionCookieVal = request.cookies.get(SESSION_COOKIE_NAME)?.value || null;
    const sessionCookieTid = readUnverifiedSessionTenantFromCookie(sessionCookieVal);
    if (resolvedSlug) {
      const expectedSlug = resolvedSlug.toLowerCase();
      const matchesTenant = Boolean(
        sessionCookieVal &&
        sessionCookieTid &&
        sessionCookieTid !== "default" &&
        sessionCookieTid.replace(/_/g, "-") === expectedSlug
      );
      if (!matchesTenant) {
        return applySensitiveAdminHeaders(NextResponse.redirect(new URL("/admin", request.url), 307));
      }
    } else if (!marketHostInfo.isMarketplaceHost && isApexCloudHost(effectiveHost)) {
      return NextResponse.redirect(new URL("/", request.url), 307);
    }
  }

  const requestHeaders = new Headers(request.headers);
  // Always strip spoofable client-supplied internal auth/identity/routing headers.
  requestHeaders.delete("x-uas-resolved-tenant");
  requestHeaders.delete("x-uas-user-id");
  requestHeaders.delete("x-uas-role");
  requestHeaders.delete("x-uas-user-display");
  requestHeaders.delete("x-uas-session-tenant");
  requestHeaders.delete("x-uas-market-host");
  requestHeaders.delete("x-uas-market-tenant");

  if (marketHostInfo.isMarketplaceHost) {
    requestHeaders.set("x-uas-market-host", "1");
    if (marketHostInfo.tenantSlug) {
      requestHeaders.set("x-uas-market-tenant", marketHostInfo.tenantSlug);
    }
  }

  if (onAdminPortalHost) {
    requestHeaders.set("x-uas-resolved-tenant", "default");
  } else if (resolvedSlug) {
    // Authoritatively bind subdomain slug from Host/X-Forwarded-Host so spoofed client headers cannot override it.
    requestHeaders.set("x-uas-resolved-tenant", resolvedSlug);
    requestHeaders.set("x-uas-tenant-id", resolvedSlug);
    requestHeaders.delete("x-tenant-id");
    requestHeaders.delete("x-uas-company-id");
  } else {
    // On apex or marketplace hub host, strip tenant-override headers so callers cannot redirect requests to another tenant DB.
    requestHeaders.delete("x-uas-tenant-id");
    requestHeaders.delete("x-tenant-id");
    requestHeaders.delete("x-uas-company-id");
  }

  const isMarketStaticAsset =
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/icons/") ||
    pathname.startsWith("/og/") ||
    pathname.startsWith("/uploads/") ||
    pathname.startsWith("/downloads/") ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml" ||
    pathname === "/uas-logo.png" ||
    /\.(?:png|jpg|jpeg|webp|svg|ico|css|js|woff2?|ttf|json|webmanifest|txt|xml)$/i.test(pathname);

  let response: NextResponse;
  if (
    marketHostInfo.isMarketplaceHost &&
    !isApiRoute &&
    !isMarketStaticAsset &&
    (pathname === "/" || pathname === "")
  ) {
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.protocol = "http:";
    rewriteUrl.pathname = "/marketplace";
    if (
      marketHostInfo.tenantSlug &&
      !rewriteUrl.searchParams.get("tenant") &&
      !rewriteUrl.searchParams.get("tenantSlug")
    ) {
      rewriteUrl.searchParams.set("tenant", marketHostInfo.tenantSlug);
    }
    response = NextResponse.rewrite(rewriteUrl, {
      request: { headers: requestHeaders },
    });
  } else {
    response = NextResponse.next({
      request: { headers: requestHeaders },
    });
  }

  Object.entries(corsHeaders).forEach(([key, value]) => {
    response.headers.set(key, value);
  });
  response.headers.append("Vary", "Host, X-Forwarded-Host");
  if (resolvedSlug) {
    response.headers.set("x-uas-tenant-slug", resolvedSlug);
  }
  const isSensitiveAdminPath =
    onAdminPortalHost ||
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/control-panel" ||
    pathname.startsWith("/control-panel/") ||
    pathname === "/superadmin" ||
    pathname.startsWith("/superadmin/");
  if (isSensitiveAdminPath) {
    applySensitiveAdminHeaders(response);
  }
  return response;
}

export const config = {
  matcher: [
    "/favicon-32x32.png",
    "/favicon-16x16.png",
    "/apple-touch-icon.png",
    "/api/:path*",
    "/",
    "/admin",
    "/admin/:path*",
    "/marketplace",
    "/marketplace/:path*",
    "/portal",
    "/portal/:path*",
    "/client/portal",
    "/client/portal/:path*",
    "/harvest",
    "/commercial",
    "/inbound-outbound",
    "/payments",
    "/dashboard",
    "/sales",
    "/sales/:path*",
    "/inventory",
    "/customers",
    "/accounting",
    "/coa",
    "/ledger",
    "/procurement",
    "/reports",
    "/projects",
    "/expenses",
    "/workers",
    "/system",
    "/audit",
    "/((?!api|_next/static|_next/image|favicon.ico).*)",
  ],
};
