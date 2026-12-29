import { NextResponse } from "next/server";
import { defaultPrisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/**
 * QAT-HIGH-031: Lightweight liveness/readiness probe.
 * Returns no secrets, internal DSNs, or tenant data.
 */
export async function GET() {
  let dbStatus: "ok" | "error" = "error";
  try {
    await Promise.race([
      defaultPrisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => setTimeout(() => reject(new Error("DB_PING_TIMEOUT")), 2000)),
    ]);
    dbStatus = "ok";
  } catch {
    dbStatus = "error";
  }

  const healthy = dbStatus === "ok";
  return NextResponse.json(
    {
      ok: healthy,
      status: healthy ? "healthy" : "degraded",
      uptimeSec: Math.round(process.uptime()),
      db: dbStatus,
      timestamp: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503 }
  );
}
