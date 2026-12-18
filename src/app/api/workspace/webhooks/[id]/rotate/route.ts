import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  enforceWorkspaceIsolation,
  ensureWorkspaceGovernanceTables,
  generateWebhookSecret,
  maskWebhookSecret,
  recordGovernanceAudit,
  serializeWebhookRow,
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
      SELECT id, name FROM workspace_webhooks WHERE id = ${id} AND workspace_slug = ${slug} LIMIT 1
    `) as Record<string, unknown>[];
    if (!rows.length) return NextResponse.json({ error: "Webhook not found" }, { status: 404 });

    const newSecret = generateWebhookSecret();
    const now = new Date().toISOString();
    await prisma.$executeRaw`
      UPDATE workspace_webhooks SET signing_secret = ${newSecret}, updated_at = ${now}
      WHERE id = ${id} AND workspace_slug = ${slug}
    `;
    await recordGovernanceAudit(auth.actor, "تدوير مفتاح ويب هوك / Rotate Secret", `WorkspaceWebhook:${id}`, `Rotated secret (${maskWebhookSecret(newSecret)}) in ${slug}`);
    const updated = (await prisma.$queryRaw`
      SELECT id, workspace_slug, name, description, target_url, events_json, signing_secret,
             is_enabled, last_status_code, last_latency_ms, last_error, last_triggered_at,
             created_by, created_at, updated_at
      FROM workspace_webhooks WHERE id = ${id} AND workspace_slug = ${slug} LIMIT 1
    `) as Record<string, unknown>[];
    return NextResponse.json({ ok: true, webhook: serializeWebhookRow(updated[0] || {}, newSecret) });
  } catch (err) {
    console.error("POST /api/workspace/webhooks/[id]/rotate error:", err);
    return jsonError("Failed to rotate secret", 500);
  }
});
