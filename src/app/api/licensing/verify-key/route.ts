import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { defaultPrisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { createPrismaSeatStore } from "@/lib/licensing/prismaSeatStore";
import { releaseKeySeat, verifyKeyRequest } from "@/lib/licensing/licenseAuthority";
import { isTenantAdminRole } from "@/lib/licensing/seatContext";
import { normalizeUserEmail } from "@/lib/licensing/seatService";
import { decodeLicenseInput, verifyLicenseSignature } from "@/lib/licensing/verifier";
import { evaluateLicenseGovernance } from "@/lib/controlPanel/governanceStore";
import {
  ensureTenantRegistered,
  findTenantBySlug,
  generateTenantSlug,
  getTenantPrisma,
  isPostgresRuntime,
  listExistingSlugs,
  normalizeTenantId,
  resolveTenantPostgresDbName,
} from "@/lib/tenant";

export const dynamic = "force-dynamic";

/**
 * Cloud license authority — https://qat.world/api/licensing/verify-key
 *
 * POST { key, company_name, user_email, platform, hwid, device_name? }
 *   → verifies the Ed25519-signed UASKEY, the company name and the seat quota
 *     (7 users × 1 Windows + 1 Android) in the shared LicenseDeviceBinding table.
 *
 * POST { action: "release", key, user_email, platform? }  + `Authorization: Bearer $UAS_VENDOR_ADMIN_TOKEN`
 *   → vendor-side seat release (disabled unless UAS_VENDOR_ADMIN_TOKEN is configured).
 *
 * CORS is applied globally by src/proxy.ts (the Android/Capacitor app calls this cross-origin).
 */

// Small per-IP rate limiter (best effort, in-memory)
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 60;
const hits = new Map<string, number[]>();

function rateLimited(ip: string, now = Date.now()): boolean {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (v.every((t) => now - t >= WINDOW_MS)) hits.delete(k);
  }
  return recent.length > MAX_PER_WINDOW;
}

function timingSafeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const ip = (req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "local").split(",")[0].trim();
    if (rateLimited(ip)) {
      return NextResponse.json(
        { success: false, code: "RATE_LIMITED", error: "محاولات كثيرة، حاول لاحقاً. / Too many requests, try again later." },
        { status: 429 }
      );
    }

    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const body = (await req.json()) as Record<string, unknown>;
    const store = createPrismaSeatStore();

    if (body.action === "release") {
      const adminToken = (process.env.UAS_VENDOR_ADMIN_TOKEN || "").trim();
      const auth = req.headers.get("authorization") || "";
      const presented = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
      if (!adminToken || !presented || !timingSafeEqual(adminToken, presented)) {
        return NextResponse.json(
          { success: false, code: "FORBIDDEN", error: "غير مصرح / Vendor admin authorization required." },
          { status: 403 }
        );
      }
      const out = await releaseKeySeat(body, { store });
      return NextResponse.json(out.body, { status: out.status });
    }

    const decodedPre = typeof body.key === "string" ? decodeLicenseInput(body.key) : null;
    if (decodedPre && verifyLicenseSignature(decodedPre)) {
      const existingBySlugPre = decodedPre.tenant_slug ? findTenantBySlug(decodedPre.tenant_slug) : null;
      const preGovCheck = evaluateLicenseGovernance({
        licenseId: decodedPre.license_id,
        slug: decodedPre.tenant_slug || existingBySlugPre?.slug || null,
        registryStatus: existingBySlugPre?.status || null,
        expiresAt: decodedPre.expires_at,
      });
      if (!preGovCheck.allowed) {
        return NextResponse.json(
          {
            success: false,
            code: preGovCheck.code || `LICENSE_${preGovCheck.status}`,
            status: preGovCheck.status,
            error: preGovCheck.error,
          },
          { status: 403 }
        );
      }
    }

    let targetUserRole: string | null = null;
    let targetUnlimitedDevices = false;
    const normalizedEmail = normalizeUserEmail(typeof body.user_email === "string" ? body.user_email : "");
    if (normalizedEmail) {
      try {
        const matchedUser = await defaultPrisma.user.findFirst({
          where: { email: normalizedEmail },
          select: { role: true, active: true, isActive: true, archivedAt: true },
        });
        if (matchedUser && matchedUser.active !== false && matchedUser.isActive !== false && !matchedUser.archivedAt) {
          targetUserRole = matchedUser.role;
          targetUnlimitedDevices = isTenantAdminRole(matchedUser.role);
        }
      } catch {
        // Non-fatal
      }
    }

    const out = await verifyKeyRequest(body, {
      store,
      userRole: targetUserRole,
      unlimitedDevices: targetUnlimitedDevices,
      userAgent: (req.headers.get("user-agent") || "").trim(),
      ipAddress: ip,
    });
    if (out.status === 200 && out.body.success && out.body.license) {
      const lic = out.body.license as {
        company_name?: string;
        customer_name?: string;
        license_id?: string;
        tenant_slug?: string;
        expires_at?: string;
        name_ar?: string;
        name_en?: string;
        max_users?: number;
        allowed_modes?: ("local" | "lan" | "cloud")[];
      };
      const existingBySlug = lic.tenant_slug ? findTenantBySlug(lic.tenant_slug) : null;
      const govCheck = evaluateLicenseGovernance({
        licenseId: lic.license_id,
        slug: lic.tenant_slug || existingBySlug?.slug || null,
        registryStatus: existingBySlug?.status || null,
        expiresAt: lic.expires_at || null,
      });
      if (!govCheck.allowed) {
        return NextResponse.json(
          {
            success: false,
            code: govCheck.code || `LICENSE_${govCheck.status}`,
            status: govCheck.status,
            error: govCheck.error,
          },
          { status: 403 }
        );
      }
      const companyName = (lic.company_name || lic.customer_name || "").trim();
      if (isPostgresRuntime() && (!existingBySlug || existingBySlug.status !== "ACTIVE")) {
        return NextResponse.json(
          {
            success: false,
            code: "TENANT_NOT_REGISTERED",
            error:
              "هذه المنشأة غير مسجلة على المنصة السحابية / Tenant workspace is not registered on the cloud platform.",
          },
          { status: 403 }
        );
      }
      if (companyName) {
        try {
          const derivedSlug =
            lic.tenant_slug ||
            existingBySlug?.slug ||
            generateTenantSlug(lic.name_en || companyName, {
              existingSlugs: listExistingSlugs(),
            }).slug;
          const tenantId = existingBySlug?.tenantId || normalizeTenantId(derivedSlug);
          const resolvedPgDb =
            existingBySlug?.postgresDb ||
            (isPostgresRuntime() && !existingBySlug?.schemaOrDb?.startsWith("tenant_")
              ? resolveTenantPostgresDbName(tenantId)
              : undefined);
          const meta = ensureTenantRegistered(tenantId, companyName, {
            slug: derivedSlug,
            nameAr: lic.name_ar || companyName,
            nameEn: lic.name_en || companyName,
            licenseId: lic.license_id,
            postgresDb: resolvedPgDb,
            sqliteDbPath: existingBySlug?.sqliteDbPath || `data/tenants/${derivedSlug}.db`,
            allowedModes: lic.allowed_modes,
            maxSeats: lic.max_users,
          });
          await getTenantPrisma(meta.tenantId);
          out.body.tenant_slug = meta.slug;
          out.body.tenant_url = meta.tenantUrl;
          out.body.tenant_id = meta.tenantId;
          out.body.allowed_modes = lic.allowed_modes;
        } catch (provErr) {
          console.warn("[Licensing verify-key] Non-fatal tenant DB provisioning notice:", provErr);
        }
      }
    }
    return NextResponse.json(out.body, { status: out.status });
  } catch (err) {
    console.error("[Licensing verify-key Error]:", err);
    return NextResponse.json(
      { success: false, code: "SERVER_ERROR", error: "تعذر التحقق من المفتاح. / Unable to verify key." },
      { status: 500 }
    );
  }
});
