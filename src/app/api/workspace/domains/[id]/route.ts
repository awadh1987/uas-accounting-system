import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  enforceWorkspaceIsolation,
  ensureWorkspaceGovernanceTables,
  getPrimaryPlatformDomain,
  recordGovernanceAudit,
} from "@/lib/workspaceWebhooksDomains";

export const dynamic = "force-dynamic";

export const DELETE = withTenantRoute(async function DELETE(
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
      SELECT id, domain FROM workspace_custom_domains
      WHERE id = ${id} AND workspace_slug = ${slug} LIMIT 1
    `) as Record<string, unknown>[];
    if (!rows.length) return NextResponse.json({ error: "Custom domain not found" }, { status: 404 });

    const domain = String(rows[0].domain || "").toLowerCase();
    const primary = getPrimaryPlatformDomain();
    if (domain === primary || domain.endsWith(`.${primary}`)) {
      return NextResponse.json({ error: `Cannot unlink primary platform domain (${domain}).` }, { status: 400 });
    }

    await prisma.$executeRaw`DELETE FROM workspace_custom_domains WHERE id = ${id} AND workspace_slug = ${slug}`;
    await recordGovernanceAudit(auth.actor, "فك ربط نطاق مخصص / Unlink Custom Domain", `WorkspaceDomain:${id}`, `Unlinked custom domain ${domain} from ${slug}`);
    return NextResponse.json({ ok: true, unlinkedId: id, unlinkedDomain: domain });
  } catch (err) {
    console.error("DELETE /api/workspace/domains/[id] error:", err);
    return jsonError("Failed to unlink custom domain", 500);
  }
});
