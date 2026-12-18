import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  enforceWorkspaceIsolation,
  ensureWorkspaceGovernanceTables,
  getPrimaryPlatformDomain,
  recordGovernanceAudit,
  serializeDomainRow,
  validateCustomDomainHostname,
} from "@/lib/workspaceWebhooksDomains";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "system", action: "view" });
    if (!auth.ok) return auth.response;
    const blocked = enforceWorkspaceIsolation(auth.actor);
    if (blocked) return blocked;

    await ensureWorkspaceGovernanceTables();
    const slug = getActiveTenantSlug();
    const rows = (await prisma.$queryRaw`
      SELECT id, workspace_slug, domain, verification_token, status, ssl_status, is_primary,
             last_checked_at, verified_at, last_error, created_at, updated_at
      FROM workspace_custom_domains WHERE workspace_slug = ${slug} ORDER BY created_at DESC
    `) as Record<string, unknown>[];

    return NextResponse.json({
      ok: true,
      workspaceSlug: slug,
      primaryPlatformDomain: getPrimaryPlatformDomain(),
      subdomain: `${slug}.${getPrimaryPlatformDomain()}`,
      domains: rows.map(serializeDomainRow),
    });
  } catch (err) {
    console.error("GET /api/workspace/domains error:", err);
    return jsonError("Failed to load custom domains", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.clone().json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return jsonError("Invalid JSON payload", 400);
    const auth = await authorizeApiAction(body, req, { moduleId: "system", action: "edit" });
    if (!auth.ok) return auth.response;
    const blocked = enforceWorkspaceIsolation(auth.actor);
    if (blocked) return blocked;

    await ensureWorkspaceGovernanceTables();
    const slug = getActiveTenantSlug();
    const check = validateCustomDomainHostname(String(body.domain || body.customDomain || ""));
    if (!check.ok) return NextResponse.json({ error: check.error }, { status: 400 });

    const existing = (await prisma.$queryRaw`
      SELECT id, workspace_slug FROM workspace_custom_domains WHERE LOWER(domain) = ${check.domain} LIMIT 1
    `) as Record<string, unknown>[];
    if (existing.length > 0) {
      return NextResponse.json(
        { error: `Domain ${check.domain} is already linked.` },
        { status: 409 }
      );
    }

    const id = `dom_${crypto.randomBytes(8).toString("hex")}`;
    const token = `uas-verify=${crypto.randomBytes(12).toString("hex")}`;
    const now = new Date().toISOString();

    await prisma.$executeRaw`
      INSERT INTO workspace_custom_domains (
        id, workspace_slug, domain, verification_token, status, ssl_status,
        is_primary, last_error, created_at, updated_at
      ) VALUES (
        ${id}, ${slug}, ${check.domain}, ${token}, ${"PENDING_DNS"}, ${"PENDING"},
        ${1}, ${""}, ${now}, ${now}
      )
    `;
    await recordGovernanceAudit(auth.actor, "ربط نطاق مخصص / Link Custom Domain", `WorkspaceDomain:${id}`, `Linked custom domain ${check.domain} to ${slug}`);
    const saved = (await prisma.$queryRaw`
      SELECT id, workspace_slug, domain, verification_token, status, ssl_status, is_primary,
             last_checked_at, verified_at, last_error, created_at, updated_at
      FROM workspace_custom_domains WHERE id = ${id} LIMIT 1
    `) as Record<string, unknown>[];
    return NextResponse.json({ ok: true, domain: serializeDomainRow(saved[0] || {}) }, { status: 201 });
  } catch (err) {
    console.error("POST /api/workspace/domains error:", err);
    return jsonError("Failed to link custom domain", 500);
  }
});
