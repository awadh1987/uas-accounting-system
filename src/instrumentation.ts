/**
 * QAT-HIGH-031: Next.js instrumentation hook registering graceful shutdown on Node runtime.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerGracefulShutdown } = await import("@/lib/runtimeShutdown");
    registerGracefulShutdown();
  }
}
