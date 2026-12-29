/**
 * QAT-HIGH-017: Production DB Guard for Automated Tests.
 * Call `assertSafeTestDatabaseUrl()` at test startup so scripts/tests never pollute
 * live production databases (`uas_qat_prod` or any dedicated tenant DB).
 */

const BLOCKED_PROD_DB_NAMES = new Set([
  "uas_qat_prod",
  "uas_aljabri",
  "uas_yasser_albukli",
  "uas_alameri",
  "uas_slym",
  "postgres",
]);

export function assertSafeTestDatabaseUrl(rawUrl?: string | null): void {
  const url = String(rawUrl ?? process.env.DATABASE_URL ?? "").trim().replace(/^["']|["']$/g, "");
  if (!url) {
    throw new Error("UNSAFE_TEST_DATABASE: DATABASE_URL is empty.");
  }

  const lower = url.toLowerCase();
  if (lower.startsWith("file:")) {
    if (lower.includes(":memory:") || lower.includes("/tmp/") || lower.includes("\\temp\\") || lower.includes("_test")) {
      return;
    }
    throw new Error(
      `UNSAFE_TEST_DATABASE: SQLite test URL must point to :memory:, /tmp/, or *_test.db (got "${url}").`
    );
  }

  if (lower.startsWith("postgresql://") || lower.startsWith("postgres://")) {
    let dbName = "";
    try {
      const parsed = new URL(url);
      dbName = parsed.pathname.replace(/^\//, "").toLowerCase();
    } catch {
      throw new Error(`UNSAFE_TEST_DATABASE: Invalid PostgreSQL DATABASE_URL format.`);
    }
    if (BLOCKED_PROD_DB_NAMES.has(dbName)) {
      throw new Error(
        `UNSAFE_TEST_DATABASE: Refusing to run tests against live production database "${dbName}".`
      );
    }
    if (!dbName.endsWith("_test") && dbName !== "dummy") {
      throw new Error(
        `UNSAFE_TEST_DATABASE: PostgreSQL test database name "${dbName}" must end with "_test".`
      );
    }
    return;
  }

  throw new Error(`UNSAFE_TEST_DATABASE: Unsupported DATABASE_URL scheme.`);
}
