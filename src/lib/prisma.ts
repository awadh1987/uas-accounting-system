import { PrismaClient } from "@prisma/client";
import { getTenantContext } from "./tenant/tenantContext";
import { applyPgBouncerParams, cleanEnvDatabaseUrl, isPostgresRuntime } from "./tenant/dbUrlHelper";

const globalForPrisma = globalThis as unknown as {
  defaultPrisma: PrismaClient | undefined;
};

function createDefaultPrismaClient(): PrismaClient {
  const rawUrl = cleanEnvDatabaseUrl(process.env.DATABASE_URL);
  const url = rawUrl && isPostgresRuntime() ? applyPgBouncerParams(rawUrl) : undefined;
  return new PrismaClient({
    ...(url ? { datasources: { db: { url } } } : {}),
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });
}

// QAT-HIGH-002: Cache defaultPrisma unconditionally on globalThis (including production)
// so Next.js route chunks and standalone modules always share a single primary pool.
export const defaultPrisma =
  globalForPrisma.defaultPrisma ?? createDefaultPrismaClient();
globalForPrisma.defaultPrisma = defaultPrisma;

/**
 * Dynamic multi-tenant PrismaClient proxy.
 * When executed within a `runWithTenant(...)` or `withTenantRoute(...)` context,
 * all queries, transactions, and delegates dynamically route to the isolated tenant DB.
 * When executed outside tenant context, transparently delegates to `defaultPrisma`.
 */
export const prisma = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const tenantContext = getTenantContext();
    const activeClient = tenantContext?.prisma ?? defaultPrisma;
    const value = Reflect.get(activeClient, prop, activeClient);
    if (typeof value === "function") {
      return value.bind(activeClient);
    }
    return value;
  },
});

export { getTenantPrisma, runWithTenant, withTenantRoute } from "./tenant";
