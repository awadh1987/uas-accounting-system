import crypto from "node:crypto";

/**
 * QAT-HIGH-003: Dependency-free scrypt password hashing helper.
 * Extracted from serverBootstrap.ts to break circular imports with tenantDbManager.ts.
 * Uses exact `scrypt$<salt>$<hex>` format matching serverBootstrap.ts.
 */
const SCRYPT_PREFIX = "scrypt$";
const SCRYPT_KEYLEN = 64;

export function hashPassword(password: string, explicitSalt?: string): string {
  const salt = explicitSalt || crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `${SCRYPT_PREFIX}${salt}$${derived}`;
}

export function isLegacySha256Hash(storedHash: string | null | undefined): boolean {
  if (!storedHash || typeof storedHash !== "string") return false;
  return /^[a-f0-9]{64}$/i.test(storedHash.trim());
}

export function verifyPassword(
  password: string,
  storedHash: string | null | undefined
): boolean {
  if (!password || !storedHash || typeof storedHash !== "string") return false;
  const trimmed = storedHash.trim();
  if (!trimmed) return false;

  if (trimmed.startsWith(SCRYPT_PREFIX)) {
    const parts = trimmed.split("$");
    if (parts.length !== 3 || !parts[1] || !parts[2]) return false;
    const [, salt, expectedHex] = parts;
    try {
      const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
      const expected = Buffer.from(expectedHex, "hex");
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  if (isLegacySha256Hash(trimmed)) {
    try {
      const legacyDigest = crypto.createHash("sha256").update(password).digest();
      const expected = Buffer.from(trimmed, "hex");
      if (legacyDigest.length !== expected.length) return false;
      return crypto.timingSafeEqual(legacyDigest, expected);
    } catch {
      return false;
    }
  }

  return false;
}
