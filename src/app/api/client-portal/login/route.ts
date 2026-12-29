import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import {
  attachClientSessionCookie,
  clearClientSessionCookie,
  issueClientPortalToken,
  resolveRequestTenantScope,
} from "@/lib/clientPortal/clientAuth";
import { checkSlidingWindowRateLimit, extractTrustedClientIp } from "@/lib/rateLimit";
import { authenticateClientPortalAccount, resolveClientSectorAccess } from "@/lib/clientPortal/portalService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const scope = resolveRequestTenantScope(req);
    await ensurePortalSchemaReady(scope.tenantSlug);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const identifier = String(body.identifier || body.phone || body.email || "");
    const password = String(body.password || "");

    const ip = extractTrustedClientIp(req);
    const idKey = identifier.trim().toLowerCase() || "anonymous";
    const ipLimit = checkSlidingWindowRateLimit(`portal-login:ip:${ip}`, 20, 15 * 60 * 1000);
    const idLimit = checkSlidingWindowRateLimit(`portal-login:id:${ip}:${idKey}`, 10, 15 * 60 * 1000);
    if (!ipLimit.allowed || !idLimit.allowed) {
      const retryAfter = Math.max(ipLimit.retryAfterSec, idLimit.retryAfterSec, 1);
      return NextResponse.json(
        {
          error: "تم تجاوز الحد المسموح لمحاولات تسجيل الدخول، يرجى الانتظار والمحاولة لاحقاً / Too many login attempts",
          code: "RATE_LIMITED",
        },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const { sessionVersion, ...baseAccount } = await authenticateClientPortalAccount({
      identifier,
      password,
      tenantSlug: scope.tenantSlug,
      tenantId: scope.tenantId,
    });
    const account = { ...baseAccount, ...(await resolveClientSectorAccess(baseAccount)) };
    const token = issueClientPortalToken({
      clientAccountId: account.id,
      globalClientId: account.globalClientId,
      customerId: account.customerId,
      tenantId: scope.tenantId,
      tenantSlug: scope.tenantSlug,
      phone: account.phone,
      displayName: account.fullName,
      sessionVersion,
    });

    const res = NextResponse.json({
      success: true,
      tenantSlug: scope.tenantSlug,
      account,
      token,
    });
    return attachClientSessionCookie(res, token, req, scope.tenantSlug);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "تعذر تسجيل الدخول";
    const status = msg.includes("رفض") || msg.includes("تعليق") ? 403 : 401;
    return jsonError(msg, status);
  }
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  const scope = resolveRequestTenantScope(req);
  const res = NextResponse.json({ success: true });
  return clearClientSessionCookie(res, req, scope.tenantSlug);
});
