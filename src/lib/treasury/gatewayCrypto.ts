import crypto from "node:crypto";

const EPHEMERAL_DEV_GW_SECRET_KEY = "__uasEphemeralDevGatewaySecret";
const ENC_PREFIX = "gcm1$";

function deriveGatewayCredentialKey(tenantSlug = "default"): Buffer {
  const configured =
    process.env.UAS_TENANT_INTEGRATION_KEY ||
    process.env.UAS_SESSION_SECRET ||
    process.env.SESSION_SECRET ||
    process.env.UAS_VENDOR_ADMIN_TOKEN ||
    "";
  let baseSecret = configured.trim();
  if (baseSecret.length < 16) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "SECURITY_MISCONFIGURATION: Required gateway credential encryption key (UAS_TENANT_INTEGRATION_KEY / UAS_SESSION_SECRET / SESSION_SECRET) is missing or shorter than 16 characters."
      );
    }
    const g = globalThis as Record<string, unknown>;
    if (typeof g[EPHEMERAL_DEV_GW_SECRET_KEY] !== "string") {
      g[EPHEMERAL_DEV_GW_SECRET_KEY] = crypto.randomBytes(32).toString("hex");
    }
    baseSecret = g[EPHEMERAL_DEV_GW_SECRET_KEY] as string;
  }
  return crypto
    .createHash("sha256")
    .update(`TREASURY_GW_V1|${tenantSlug.trim().toLowerCase() || "default"}|${baseSecret}`)
    .digest();
}

export function encryptGatewayCredentials(
  plaintext: string | null | undefined,
  tenantSlug = "default"
): string | null {
  if (!plaintext) return null;
  const trimmed = plaintext.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(ENC_PREFIX)) return trimmed;

  const iv = crypto.randomBytes(12);
  const key = deriveGatewayCredentialKey(tenantSlug);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(trimmed, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString("hex")}$${tag.toString("hex")}$${enc.toString("hex")}`;
}

export function decryptGatewayCredentials(
  stored: string | null | undefined,
  tenantSlug = "default"
): string {
  if (!stored) return "";
  const trimmed = stored.trim();
  if (!trimmed) return "";
  if (!trimmed.startsWith(ENC_PREFIX)) {
    // Legacy plaintext row compatibility until re-saved under AES-256-GCM
    return trimmed;
  }
  const parts = trimmed.split("$");
  if (parts.length !== 4) return "";
  try {
    const iv = Buffer.from(parts[1], "hex");
    const tag = Buffer.from(parts[2], "hex");
    const data = Buffer.from(parts[3], "hex");
    const key = deriveGatewayCredentialKey(tenantSlug);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}
