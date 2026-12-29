import { defaultPrisma } from "@/lib/prisma";
import { disconnectAllTenantClients } from "@/lib/tenant/tenantDbManager";

const globalForShutdown = globalThis as unknown as {
  __uasGracefulShutdownRegistered?: boolean;
  __uasShuttingDown?: boolean;
};

/**
 * QAT-HIGH-031: Graceful SIGTERM / SIGINT shutdown handler draining Prisma pools cleanly.
 */
export function registerGracefulShutdown(): void {
  if (typeof process === "undefined" || typeof process.once !== "function") return;
  if (globalForShutdown.__uasGracefulShutdownRegistered) return;
  globalForShutdown.__uasGracefulShutdownRegistered = true;

  const handleSignal = async (signal: string) => {
    if (globalForShutdown.__uasShuttingDown) return;
    globalForShutdown.__uasShuttingDown = true;
    try {
      await Promise.allSettled([
        disconnectAllTenantClients(),
        defaultPrisma.$disconnect(),
      ]);
    } catch {
      // ignore disconnect errors during exit
    } finally {
      console.info(`[UAS] Graceful shutdown completed on ${signal}`);
      process.exit(0);
    }
  };

  process.once("SIGTERM", () => void handleSignal("SIGTERM"));
  process.once("SIGINT", () => void handleSignal("SIGINT"));
}
