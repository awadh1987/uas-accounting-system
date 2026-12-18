import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  dispatchSignedWebhook,
  enforceWorkspaceIsolation,
  ensureWorkspaceGovernanceTables,
  recordGovernanceAudit,
  serializeDeliveryRow,
} from "@/lib/workspaceWebhooksDomains";

export const dynamic = "force-dynamic";

export const POST = withTenantRoute(async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string; deliveryId: string }> }
) {
  try {
    const body = (await req.clone().json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, { moduleId: "system", action: "edit" });
    if (!auth.ok) return auth.response;
    const blocked = enforceWorkspaceIsolation(auth.actor);
    if (blocked) return blocked;

    await ensureWorkspaceGovernanceTables();
    const slug = getActiveTenantSlug();
    const { id, deliveryId } = await context.params;
    const whRows = (await prisma.$queryRaw`
      SELECT id, target_url, signing_secret FROM workspace_webhooks
      WHERE id = ${id} AND workspace_slug = ${slug} LIMIT 1
    `) as Record<string, unknown>[];
    if (!whRows.length) return NextResponse.json({ error: "Webhook not found" }, { status: 404 });

    const prevRows = (await prisma.$queryRaw`
      SELECT id, delivery_id, event_type, payload_json, attempt_count
      FROM workspace_webhook_deliveries
      WHERE (delivery_id = ${deliveryId} OR id = ${deliveryId}) AND webhook_id = ${id} AND workspace_slug = ${slug}
      ORDER BY created_at DESC LIMIT 1
    `) as Record<string, unknown>[];
    if (!prevRows.length) return NextResponse.json({ error: "Delivery not found" }, { status: 404 });

    const prev = prevRows[0];
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(String(prev.payload_json || "{}"));
    } catch {
      payload = {};
    }
    const origDeliveryId = String(prev.delivery_id || deliveryId);
    const nextAttempt = Number(prev.attempt_count || 1) + 1;
    const eventType = String(prev.event_type || "webhook.test");

    const result = await dispatchSignedWebhook({
      url: String(whRows[0].target_url || ""),
      secret: String(whRows[0].signing_secret || ""),
      eventType,
      payload,
      deliveryId: origDeliveryId,
    });
    const status = result.ok ? "delivered" : "failed";
    const rowId = `wdr_${crypto.randomBytes(8).toString("hex")}`;
    const now = new Date().toISOString();

    await prisma.$executeRaw`
      INSERT INTO workspace_webhook_deliveries (
        id, delivery_id, webhook_id, workspace_slug, event_type, payload_json,
        response_status, latency_ms, error_message, attempt_count, status, created_at
      ) VALUES (
        ${rowId}, ${origDeliveryId}, ${id}, ${slug}, ${eventType}, ${JSON.stringify(payload)},
        ${result.statusCode}, ${result.latencyMs}, ${result.errorMessage}, ${nextAttempt}, ${status}, ${now}
      )
    `;
    await recordGovernanceAudit(auth.actor, "إعادة إرسال ويب هوك / Retry Webhook", `WorkspaceWebhook:${id}`, `Retried ${origDeliveryId} (#${nextAttempt}) -> ${status}`);
    const saved = (await prisma.$queryRaw`
      SELECT id, delivery_id, webhook_id, workspace_slug, event_type, response_status,
             latency_ms, error_message, attempt_count, status, created_at
      FROM workspace_webhook_deliveries WHERE id = ${rowId} LIMIT 1
    `) as Record<string, unknown>[];
    return NextResponse.json({ ok: true, delivered: result.ok, delivery: serializeDeliveryRow(saved[0] || {}) });
  } catch (err) {
    console.error("POST /api/workspace/webhooks/[id]/deliveries/[deliveryId]/retry error:", err);
    return jsonError("Failed to retry webhook delivery", 500);
  }
});
