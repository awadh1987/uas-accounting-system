import { NextRequest, NextResponse } from "next/server";
import {
  extractSubdomainSlugFromHost,
  getActiveCustomDomainSlugFromMemory,
  resolveMarketplaceHostInfo,
} from "@/lib/tenant/edgeHostRouting";
import { buildCorsHeaders } from "@/lib/cors";

const TENANT_FAVICON_ROUTES = new Set<string>([
  "/apple-touch-icon.png",
  "/favicon-32x32.png",
  "/favicon-16x16.png",
]);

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

  const corsHeaders = isApiRoute
    ? buildCorsHeaders(request.headers.get("origin"), effectiveHost)
    : {};

  const customDomainSlug =
    getActiveCustomDomainSlugFromMemory(forwardedHost) ||
    getActiveCustomDomainSlugFromMemory(hostHeader);
  const marketHostInfo = resolveMarketplaceHostInfo(effectiveHost, "qat.world");
  const subSlug = marketHostInfo.isMarketplaceHost
    ? null
    : extractSubdomainSlugFromHost(forwardedHost, "qat.world") ||
      extractSubdomainSlugFromHost(hostHeader, "qat.world");
  const resolvedSlug = customDomainSlug || subSlug;

  if (isApiRoute && request.method === "OPTIONS") {
    return new NextResponse(null, { status: 204, headers: corsHeaders });
  }

  // Redirect market-<farm>.qat.world/portal* to <farm>.qat.world/portal* preserving query params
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

  if (resolvedSlug) {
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
  return response;
}

export const config = {
  matcher: [
    "/favicon-32x32.png",
    "/favicon-16x16.png",
    "/apple-touch-icon.png",
    "/api/:path*",
    "/",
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
