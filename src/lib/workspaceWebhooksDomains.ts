import crypto from "crypto";
import dns from "dns/promises";
import net from "net";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { getActiveTenantSlug } from "@/lib/tenant";

export const QAT_WEBHOOK_EVENTS = [
  "batch.created",
  "sale.posted",
  "claim.submitted",
  "payment.received",
  "client.registered",
  "domain.linked",
  "domain.verified",
  "domain.unlinked",
  "webhook.test",
] as const;

const PRIMARY_DOMAIN = (process.env.UAS_ROOT_DOMAIN || "qat.world").trim().toLowerCase();
const SERVER_IP_HINT = (process.env.UAS_SERVER_PUBLIC_IP || "155.138.221.119").trim();
const STRICT_FQDN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function enforceWorkspaceIsolation(actor: { userRole?: string | null; role?: string | null }): NextResponse | null {
  const slug = (getActiveTenantSlug() || "default").trim().toLowerCase();
  const roleUpper = String(actor.userRole || actor.role || "").trim().toUpperCase();
  if (slug === "default" || slug === "_platform" || roleUpper === "SUPER_ADMIN" || roleUpper === "PLATFORM_SUPER_ADMIN") {
    return NextResponse.json(
      {
        error:
          "عزل صارم: لا يملك المدير العام للمنصة صلاحية الوصول إلى نقاط الويب هوك أو أسرار أو نطاقات مساحات العمل / Strict isolation: Platform Super Admin cannot access isolated workspace webhooks, secrets, or domain bindings",
        code: "SUPER_ADMIN_WORKSPACE_ISOLATION_FORBIDDEN",
      },
      { status: 403 }
    );
  }
  return null;
}

export function maskWebhookSecret(secret: string): string {
  const clean = String(secret || "").trim();
  if (clean.length <= 8) return "whsec_••••••••";
  return `whsec_••••••••${clean.slice(-4)}`;
}

export function generateWebhookSecret(): string {
  return `whsec_${crypto.randomBytes(24).toString("hex")}`;
}

function isForbiddenIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isForbiddenIp(rawIp: string): boolean {
  const clean = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const ver = net.isIP(clean);
  if (ver === 4) return isForbiddenIpv4(clean);
  if (ver === 6) {
    if (clean === "::1" || clean === "::") return true;
    if (clean.startsWith("fe80:") || clean.startsWith("fc") || clean.startsWith("fd") || clean.startsWith("ff")) return true;
    if (clean.startsWith("::ffff:")) return isForbiddenIpv4(clean.slice(7));
  }
  return false;
}

export async function validateWebhookTargetUrl(rawUrl: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed || trimmed.length > 512) {
    return { ok: false, error: "يرجى إدخال رابط ويب هوك صالح / Valid webhook URL is required." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "تنسيق الرابط غير صالح / Invalid URL format." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "يجب استخدام https:// / Webhook URL must use https://." };
  }
  const host = parsed.hostname.trim().toLowerCase().replace(/\.$/, "");
  if (
    !host ||
    host === "localhost" ||
    host === "localhost.localdomain" ||
    host === "metadata.google.internal" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return { ok: false, error: "حماية SSRF: يتم رفض روابط localhost والشبكات الخاصة / SSRF guardrail: localhost and private hosts are rejected." };
  }
  if (net.isIP(host)) {
    if (isForbiddenIp(host)) {
      return { ok: false, error: "حماية SSRF: يتم رفض عناوين IP الخاصة أو المحلية / SSRF guardrail: private/loopback IP targets are rejected." };
    }
    return { ok: true, url: trimmed };
  }
  try {
    const records = await dns.lookup(host, { all: true });
    for (const rec of records) {
      if (isForbiddenIp(rec.address)) {
        return { ok: false, error: "حماية SSRF: النطاق يشير إلى عنوان IP خاص / SSRF guardrail: hostname resolves to a private/loopback IP." };
      }
    }
  } catch {
    // Allow unresolvable external hostnames at save time; dispatch re-validates
  }
  return { ok: true, url: trimmed };
}

export function validateCustomDomainHostname(raw: string): { ok: true; domain: string } | { ok: false; error: string } {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    .split(":")[0]
    .replace(/\.$/, "");
  if (!cleaned) return { ok: false, error: "يرجى إدخال اسم النطاق المخصص / Custom domain hostname is required." };
  if (
    cleaned === PRIMARY_DOMAIN ||
    cleaned === `www.${PRIMARY_DOMAIN}` ||
    cleaned.endsWith(`.${PRIMARY_DOMAIN}`)
  ) {
    return {
      ok: false,
      error: `لا يمكن ربط أو فك ربط نطاق المنصة الأساسي (${PRIMARY_DOMAIN}) / Primary platform domains (${PRIMARY_DOMAIN}) are protected.`,
    };
  }
  if (cleaned === "localhost" || cleaned.endsWith(".localhost") || cleaned.endsWith(".local") || cleaned.endsWith(".internal")) {
    return { ok: false, error: "لا يمكن ربط النطاقات المحلية / Local hostnames are not allowed." };
  }
  if (net.isIP(cleaned)) {
    return { ok: false, error: "أدخل اسم نطاق وليس عنوان IP / Enter a domain hostname, not an IP address." };
  }
  if (!STRICT_FQDN_RE.test(cleaned)) {
    return { ok: false, error: "تنسيق النطاق غير صالح (مثال: agri.example.com) / Invalid hostname format." };
  }
  return { ok: true, domain: cleaned };
}

export async function ensureWorkspaceGovernanceTables(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS workspace_webhooks (
      id TEXT PRIMARY KEY,
      workspace_slug TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      target_url TEXT NOT NULL,
      events_json TEXT NOT NULL DEFAULT '[]',
      signing_secret TEXT NOT NULL,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      last_status_code INTEGER,
      last_latency_ms INTEGER,
      last_error TEXT NOT NULL DEFAULT '',
      last_triggered_at TEXT,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS workspace_webhook_deliveries (
      id TEXT PRIMARY KEY,
      delivery_id TEXT NOT NULL,
      webhook_id TEXT NOT NULL,
      workspace_slug TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      response_status INTEGER,
      latency_ms INTEGER,
      error_message TEXT NOT NULL DEFAULT '',
      attempt_count INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS workspace_custom_domains (
      id TEXT PRIMARY KEY,
      workspace_slug TEXT NOT NULL,
      domain TEXT NOT NULL UNIQUE,
      verification_token TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING_DNS',
      ssl_status TEXT NOT NULL DEFAULT 'PENDING',
      is_primary INTEGER NOT NULL DEFAULT 1,
      last_checked_at TEXT,
      verified_at TEXT,
      last_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
}

export function serializeWebhookRow(row: Record<string, unknown>, plainSecret?: string) {
  let events: string[] = [];
  try {
    const parsed = JSON.parse(String(row.events_json || "[]"));
    if (Array.isArray(parsed)) events = parsed.map((e) => String(e));
  } catch {
    events = [];
  }
  return {
    id: String(row.id || ""),
    workspaceSlug: String(row.workspace_slug || ""),
    name: String(row.name || ""),
    description: String(row.description || ""),
    url: String(row.target_url || ""),
    events,
    maskedSecret: maskWebhookSecret(String(row.signing_secret || "")),
    ...(plainSecret ? { plainSecret } : {}),
    isEnabled: Number(row.is_enabled ?? 1) === 1 || row.is_enabled === true,
    lastStatusCode: row.last_status_code == null ? null : Number(row.last_status_code),
    lastLatencyMs: row.last_latency_ms == null ? null : Number(row.last_latency_ms),
    lastError: String(row.last_error || ""),
    lastTriggeredAt: row.last_triggered_at ? String(row.last_triggered_at) : null,
    createdBy: String(row.created_by || ""),
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || ""),
  };
}

export function serializeDeliveryRow(row: Record<string, unknown>) {
  return {
    id: String(row.id || ""),
    deliveryId: String(row.delivery_id || ""),
    webhookId: String(row.webhook_id || ""),
    workspaceSlug: String(row.workspace_slug || ""),
    eventType: String(row.event_type || ""),
    responseStatus: row.response_status == null ? null : Number(row.response_status),
    latencyMs: row.latency_ms == null ? null : Number(row.latency_ms),
    errorMessage: String(row.error_message || ""),
    attemptCount: Number(row.attempt_count || 1),
    status: String(row.status || "failed"),
    createdAt: String(row.created_at || ""),
  };
}

export function serializeDomainRow(row: Record<string, unknown>) {
  const domain = String(row.domain || "");
  const token = String(row.verification_token || "");
  return {
    id: String(row.id || ""),
    workspaceSlug: String(row.workspace_slug || ""),
    domain,
    verificationToken: token,
    status: String(row.status || "PENDING_DNS"),
    sslStatus: String(row.ssl_status || "PENDING"),
    isPrimary: Number(row.is_primary ?? 1) === 1 || row.is_primary === true,
    lastCheckedAt: row.last_checked_at ? String(row.last_checked_at) : null,
    verifiedAt: row.verified_at ? String(row.verified_at) : null,
    lastError: String(row.last_error || ""),
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || ""),
    dnsRecords: [
      { type: "CNAME", host: domain, value: PRIMARY_DOMAIN, ttl: "300 / Auto" },
      { type: "A", host: domain, value: SERVER_IP_HINT, ttl: "300 / Auto" },
      { type: "TXT", host: `_uas-verify.${domain}`, value: token, ttl: "300 / Auto" },
    ],
    nginxNote:
      "Domain state and DNS verification are saved safely. Server-level Nginx vhost + Certbot SSL issuance require a manual root Nginx/Certbot reload.",
  };
}

export async function dispatchSignedWebhook(params: {
  url: string;
  secret: string;
  eventType: string;
  payload: Record<string, unknown>;
  deliveryId: string;
}): Promise<{ ok: boolean; statusCode: number | null; latencyMs: number; errorMessage: string }> {
  const check = await validateWebhookTargetUrl(params.url);
  if (!check.ok) {
    return { ok: false, statusCode: null, latencyMs: 0, errorMessage: check.error };
  }
  const ts = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify(params.payload);
  const sig = crypto.createHmac("sha256", params.secret).update(`${ts}.${body}`).digest("hex");
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(check.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "QatWorld-Webhook-Dispatcher/1.0",
        "X-Platform-Signature": `t=${ts},v1=${sig}`,
        "X-Platform-Timestamp": ts,
        "X-Platform-Delivery-Id": params.deliveryId,
        "X-Platform-Event": params.eventType,
      },
      body,
      signal: controller.signal,
    });
    const latencyMs = Date.now() - t0;
    const ok = res.status >= 200 && res.status < 300;
    return {
      ok,
      statusCode: res.status,
      latencyMs,
      errorMessage: ok ? "" : `HTTP ${res.status} ${res.statusText || ""}`.trim(),
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: null,
      latencyMs: Date.now() - t0,
      errorMessage: err instanceof Error ? err.message.slice(0, 260) : "Request failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyDomainDnsLive(domain: string, expectedToken: string): Promise<{
  verified: boolean;
  resolvedIps: string[];
  txtMatched: boolean;
  note: string;
}> {
  let resolvedIps: string[] = [];
  let txtMatched = false;
  try {
    const ips = await dns.resolve4(domain);
    resolvedIps = Array.from(new Set(ips));
  } catch {
    try {
      const cnames = await dns.resolveCname(domain);
      if (cnames.length > 0) resolvedIps = cnames;
    } catch {
      resolvedIps = [];
    }
  }
  try {
    const txts = await dns.resolveTxt(`_uas-verify.${domain}`);
    txtMatched = txts.some((chunks) => chunks.join("").includes(expectedToken));
  } catch {
    txtMatched = false;
  }
  const verified = resolvedIps.length > 0 || txtMatched;
  const note = verified
    ? `DNS verified for ${domain} (${resolvedIps.slice(0, 2).join(", ") || "TXT matched"}). SSL certificate is pending manual Nginx/Certbot reload.`
    : `Pending DNS propagation for ${domain}. Point CNAME to ${PRIMARY_DOMAIN} or add the TXT verification record.`;
  return { verified, resolvedIps, txtMatched, note };
}

export async function recordGovernanceAudit(
  actor: { userId: string | null; userDisplay: string; userRole: string },
  actionType: string,
  entityReference: string,
  details: string
): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await appendAuditLogTx(tx, {
        userId: actor.userId ?? undefined,
        userDisplay: actor.userDisplay,
        userRole: actor.userRole,
        actionType,
        entityReference,
        details,
      });
    });
  } catch {
    // non-fatal audit fallback
  }
}

export function getPrimaryPlatformDomain(): string {
  return PRIMARY_DOMAIN;
}
