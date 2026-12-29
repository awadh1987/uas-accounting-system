/**
 * QAT-HIGH-003: Zero-dependency database URL & PgBouncer parameter helpers.
 * Extracted from tenantDbManager.ts to break the prisma.ts <-> tenantDbManager.ts <-> serverBootstrap.ts cycle.
 */

export function cleanEnvDatabaseUrl(raw?: string | null): string {
  return (raw || "").trim().replace(/^["']|["']$/g, "");
}

export function isPostgresRuntime(): boolean {
  const url = cleanEnvDatabaseUrl(process.env.DATABASE_URL).toLowerCase();
  return url.startsWith("postgresql://") || url.startsWith("postgres://");
}

export function applyPgBouncerParams(
  rawUrl: string,
  options?: { pgbouncer?: boolean; connectionLimit?: number }
): string {
  const usePgBouncer =
    options?.pgbouncer === true ||
    process.env.UAS_PGBOUNCER_ENABLED === "true" ||
    Boolean(process.env.UAS_PGBOUNCER_URL?.trim()) ||
    rawUrl.includes("pgbouncer=true");
  const defaultLimit = usePgBouncer ? 2 : 5;
  const connLimit =
    options?.connectionLimit ??
    Number(process.env.UAS_PRISMA_CONNECTION_LIMIT || defaultLimit);
  const poolBase = process.env.UAS_PGBOUNCER_URL?.trim() || rawUrl;

  try {
    const url = new URL(poolBase);
    if (usePgBouncer) {
      url.searchParams.set("pgbouncer", "true");
    }
    if (!url.searchParams.has("connection_limit") && Number.isFinite(connLimit) && connLimit > 0) {
      url.searchParams.set("connection_limit", String(Math.floor(connLimit)));
    }
    return url.toString();
  } catch {
    return poolBase;
  }
}

export function replacePostgresDatabaseName(
  rawUrl: string,
  dbName: string,
  schemaName = "public"
): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(dbName)) {
    throw new Error(`Invalid PostgreSQL database identifier: "${dbName}"`);
  }
  const base = applyPgBouncerParams(rawUrl);
  try {
    const url = new URL(base);
    url.pathname = `/${dbName}`;
    if (schemaName) {
      url.searchParams.set("schema", schemaName);
    }
    return url.toString();
  } catch {
    return base;
  }
}
