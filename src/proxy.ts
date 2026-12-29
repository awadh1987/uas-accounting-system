import { NextRequest, NextResponse } from "next/server";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";
import { buildCorsHeaders } from "@/lib/cors";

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
  const forwardedHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const corsHeaders = isApiRoute
    ? buildCorsHeaders(request.headers.get("origin"), forwardedHost)
    : {};
  const resolvedSlug =
    extractSubdomainSlugFromHost(request.headers.get("x-forwarded-host")) ||
    extractSubdomainSlugFromHost(request.headers.get("host"));

  if (isApiRoute && request.method === "OPTIONS") {
    return new NextResponse(null, { status: 204, headers: corsHeaders });
  }

  const requestHeaders = new Headers(request.headers);
  // Always strip spoofable client-supplied internal auth/identity headers.
  requestHeaders.delete("x-uas-resolved-tenant");
  requestHeaders.delete("x-uas-user-id");
  requestHeaders.delete("x-uas-role");
  requestHeaders.delete("x-uas-user-display");
  requestHeaders.delete("x-uas-session-tenant");

  if (resolvedSlug) {
    // Authoritatively bind subdomain slug from Host/X-Forwarded-Host so spoofed client headers cannot override it.
    requestHeaders.set("x-uas-resolved-tenant", resolvedSlug);
    requestHeaders.set("x-uas-tenant-id", resolvedSlug);
  } else {
    // On apex host, strip tenant-override headers so external callers cannot redirect requests to another tenant DB.
    requestHeaders.delete("x-uas-tenant-id");
    requestHeaders.delete("x-tenant-id");
    requestHeaders.delete("x-uas-company-id");
  }

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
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
    "/api/:path*",
    "/",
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
