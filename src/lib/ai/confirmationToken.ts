import crypto from "node:crypto";
import type { ConfirmationPreviewCard } from "@/lib/ai/uasAgentTools";
import { getSessionSigningSecret } from "@/lib/authSession";

/**
 * QAT-HIGH-023: Server-signed, tenant/user-bound, single-use confirmation tokens
 * for AI Copilot `ConfirmationPreviewCard` execution.
 * Prevents forged/tampered/replayed `body.confirmAction` payloads.
 */
const TOKEN_TTL_MS = 15 * 60 * 1000;
const consumedTokens = new Map<string, number>();

function cleanupConsumedTokens(now: number): void {
  if (consumedTokens.size < 200) return;
  for (const [k, exp] of consumedTokens.entries()) {
    if (exp <= now) consumedTokens.delete(k);
  }
}

function canonicalizeCard(card: ConfirmationPreviewCard): string {
  const clone: Record<string, unknown> = {};
  for (const key of Object.keys(card as unknown as Record<string, unknown>).sort()) {
    if (key === "confirmationToken") continue;
    clone[key] = (card as unknown as Record<string, unknown>)[key];
  }
  return JSON.stringify(clone);
}

function getConfirmSecret(): string {
  const dedicated = (process.env.UAS_AI_CONFIRM_SECRET || "").trim();
  if (dedicated.length >= 16) return dedicated;
  return getSessionSigningSecret();
}

export function signConfirmationCard(
  card: ConfirmationPreviewCard,
  userId: string,
  tenantSlug: string,
  nowMs = Date.now()
): string {
  const exp = nowMs + TOKEN_TTL_MS;
  const nonce = crypto.randomBytes(12).toString("hex");
  const cardHash = crypto.createHash("sha256").update(canonicalizeCard(card)).digest("hex");
  const payload = `${exp}.${nonce}.${userId}.${tenantSlug}.${cardHash}`;
  const sig = crypto.createHmac("sha256", getConfirmSecret()).update(payload).digest("hex");
  return Buffer.from(`${payload}.${sig}`, "utf8").toString("base64url");
}

export function verifyAndConsumeConfirmationCard(
  card: ConfirmationPreviewCard,
  rawToken: string | null | undefined,
  userId: string,
  tenantSlug: string,
  nowMs = Date.now()
): { ok: true } | { ok: false; error: string } {
  cleanupConsumedTokens(nowMs);
  if (!rawToken || typeof rawToken !== "string") {
    return { ok: false, error: "MISSING_CONFIRMATION_TOKEN" };
  }
  let decoded = "";
  try {
    decoded = Buffer.from(rawToken, "base64url").toString("utf8");
  } catch {
    return { ok: false, error: "MALFORMED_CONFIRMATION_TOKEN" };
  }
  const parts = decoded.split(".");
  if (parts.length !== 6) {
    return { ok: false, error: "INVALID_CONFIRMATION_TOKEN_FORMAT" };
  }
  const [expStr, nonce, tokUser, tokTenant, tokCardHash, sigHex] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= nowMs) {
    return { ok: false, error: "CONFIRMATION_TOKEN_EXPIRED" };
  }
  if (tokUser !== userId || tokTenant !== tenantSlug) {
    return { ok: false, error: "CONFIRMATION_TOKEN_SCOPE_MISMATCH" };
  }
  const expectedCardHash = crypto.createHash("sha256").update(canonicalizeCard(card)).digest("hex");
  if (tokCardHash !== expectedCardHash) {
    return { ok: false, error: "CONFIRMATION_CARD_TAMPERED" };
  }
  const payload = `${expStr}.${nonce}.${tokUser}.${tokTenant}.${tokCardHash}`;
  const expectedSig = crypto.createHmac("sha256", getConfirmSecret()).update(payload).digest("hex");
  const sigBuf = Buffer.from(sigHex, "hex");
  const expBuf = Buffer.from(expectedSig, "hex");
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, error: "INVALID_CONFIRMATION_SIGNATURE" };
  }
  if (consumedTokens.has(nonce)) {
    return { ok: false, error: "CONFIRMATION_TOKEN_ALREADY_USED" };
  }
  consumedTokens.set(nonce, exp);
  return { ok: true };
}
