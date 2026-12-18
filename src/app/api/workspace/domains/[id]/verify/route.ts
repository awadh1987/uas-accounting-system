import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  enforceWorkspaceIsolation,
  ensureWorkspaceGovernanceTables,
  recordGovernanceAudit,
  serializeDomainRow,
  verifyDomainDnsLive,
} from "@/lib/workspaceWebhooksDomains";

export const dynamic = "force-dynamic";

export const POST = withTenantRoute(async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const body = (await req.clone().json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, { moduleId: "system", action: "edit" });
    if (!auth.ok) return auth.response;
    const blocked = enforceWorkspaceIsolation(auth.actor);
    if (blocked) return blocked;

    await ensureWorkspaceGovernanceTables();
    const slug = getActiveTenantSlug();
    const { id } = await context.params;
    const rows = (await prisma.$queryRaw`
      SELECT id, domain, verification_token FROM workspace_custom_domains
      WHERE id = ${id} AND workspace_slug = ${slug} LIMIT 1
    `) as Record<string, unknown>[];
    if (!rows.length) return NextResponse.json({ error: "Custom domain not found" }, { status: 404 });

    const domain = String(rows[0].domain || "");
    const token = String(rows[0].verification_token || "");
    const check = await verifyDomainDnsLive(domain, token);
    const now = new Date().toISOString();
    const nextStatus = check.verified ? "VERIFIED" : "PENDING_DNS";
    const nextSsl = check.verified ? "SSL_PENDING" : "PENDING";

    await prisma.$executeRaw`
      UPDATE workspace_custom_domains
      SET status = ${nextStatus}, ssl_status = ${nextSsl}, last_checked_at = ${now},
          verified_at = ${check.verified ? now : null},
          last_error = ${check.verified ? "" : check.note}, updated_at = ${now}
      WHERE id = ${id} AND workspace_slug = ${slug}
    `;
    await recordGovernanceAudit(auth.actor, "فحص DNS للنطاق / Verify Custom Domain", `WorkspaceDomain:${id}`, `Verified ${domain}: ${nextStatus} (${nextSsl})`);
    const updated = (await prisma.$queryRaw`
      SELECT id, workspace_slug, domain, verification_token, status, ssl_status, is_primary,
             last_checked_at, verified_at, last_error, created_at, updated_at
      FROM workspace_custom_domains WHERE id = ${id} LIMIT 1
    `) as Record<string, unknown>[];
    return NextResponse.json({ ok: true, verified: check.verified, note: check.note, domain: serializeDomainRow(updated[0] || {}) });
  } catch (err) {
    console.error("POST /api/workspace/domains/[id]/verify error:", err);
    return jsonError("Failed to verify custom domain", 500);
  }
});
