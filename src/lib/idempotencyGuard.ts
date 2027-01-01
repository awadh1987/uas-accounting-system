import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getActiveTenantId, normalizeTenantId } from "@/lib/tenant/tenantContext";

export const IDEMPOTENCY_HEADER = "x-idempotency-key";
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

interface InFlightEntry {
  status: number;
  bodyText: string;
  headers: Record<string, string>;
}

// In-process deduplication tracker keyed by tenant + user + method + endpoint + rawKey
const inFlightMap = new Map<string, Promise<InFlightEntry>>();

export function buildScopedIdempotencyKey(params: {
  tenantId: string;
  userId?: string | null;
  method: string;
  endpoint: string;
  rawKey: string;
}): string {
  const normTenant = normalizeTenantId(params.tenantId);
  const normUser = (params.userId || "anon").trim();
  const normMethod = params.method.trim().toUpperCase();
  const normEndpoint = params.endpoint.trim();
  const digest = crypto
    .createHash("sha256")
    .update(`${normTenant}|${normUser}|${normMethod}|${normEndpoint}|${params.rawKey.trim()}`, "utf8")
    .digest("hex");
  return `scoped:${digest}`;
}

function isCacheableIdempotentStatus(status: number): boolean {
  return (status >= 200 && status < 300) || status === 422;
}

/**
 * Extracts the idempotency key from request headers (case-insensitive).
 */
export function extractIdempotencyKey(req: NextRequest | Request): string | null {
  const key =
    req.headers.get("x-idempotency-key") ||
    req.headers.get("X-Idempotency-Key") ||
    req.headers.get("X-IDEMPOTENCY-KEY");
  const trimmed = key ? key.trim() : null;
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

/**
 * Executes a Next.js route handler guarded by a tenant/user/method/endpoint-scoped
 * `X-Idempotency-Key` so concurrent identical keys across tenants or endpoints never collide.
 */
export async function withIdempotency(
  req: NextRequest,
  handler: (req: NextRequest) => Promise<NextResponse>,
  opts?: {
    userId?: string | null;
    required?: boolean;
    failClosed?: boolean;
  }
): Promise<NextResponse> {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return handler(req);
  }

  const rawKey = extractIdempotencyKey(req);
  if (!rawKey) {
    if (opts?.required) {
      return NextResponse.json(
        {
          success: false,
          code: "IDEMPOTENCY_KEY_REQUIRED",
          error: "X-Idempotency-Key header is required for this mutation.",
        },
        { status: 400 }
      );
    }
    return handler(req);
  }

  const endpoint = req.nextUrl?.pathname || new URL(req.url, "http://localhost").pathname;
  const tenantId = normalizeTenantId(getActiveTenantId());
  const userId = opts?.userId ?? null;
  const scopedKey = buildScopedIdempotencyKey({
    tenantId,
    userId,
    method,
    endpoint,
    rawKey,
  });

  const executionPromise = inFlightMap.get(scopedKey);
  if (executionPromise) {
    try {
      const cached = await executionPromise;
      return new NextResponse(cached.bodyText, {
        status: cached.status,
        headers: {
          ...cached.headers,
          "Content-Type": "application/json",
          "X-Idempotency-Hit": "true",
          "X-Idempotency-Key": rawKey,
        },
      });
    } catch {
      // In-flight execution failed; fall through to run fresh
    }
  }

  const inFlight = (async (): Promise<InFlightEntry> => {
    try {
      const existing = await prisma.idempotencyRecord.findUnique({
        where: { idempotencyKey: scopedKey },
      });

      if (
        existing &&
        existing.expiresAt > new Date() &&
        existing.endpoint === endpoint &&
        existing.method === method &&
        (existing.userId ?? null) === userId
      ) {
        return {
          status: existing.statusCode,
          bodyText: existing.responseJson,
          headers: {
            "Content-Type": "application/json",
            "X-Idempotency-Hit": "true",
            "X-Idempotency-Key": rawKey,
          },
        };
      }
    } catch (err) {
      console.warn("[idempotencyGuard] DB lookup failed:", err);
      if (opts?.failClosed) {
        return {
          status: 503,
          bodyText: JSON.stringify({
            success: false,
            code: "IDEMPOTENCY_STORE_UNAVAILABLE",
            error: "تعذر التحقق من مفتاح عدم التكرار في قاعدة البيانات؛ يرجى المحاولة لاحقاً",
          }),
          headers: { "Content-Type": "application/json" },
        };
      }
    }

    const res = await handler(req);
    const status = res.status;
    let bodyText = "";
    try {
      bodyText = await res.clone().text();
    } catch {
      bodyText = JSON.stringify({ success: res.ok });
    }

    const headers: Record<string, string> = {};
    res.headers.forEach((val, k) => {
      headers[k] = val;
    });

    if (isCacheableIdempotentStatus(status)) {
      try {
        const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);
        await prisma.idempotencyRecord.upsert({
          where: { idempotencyKey: scopedKey },
          create: {
            idempotencyKey: scopedKey,
            endpoint,
            method,
            userId,
            statusCode: status,
            responseJson: bodyText,
            expiresAt,
          },
          update: {
            endpoint,
            method,
            userId,
            statusCode: status,
            responseJson: bodyText,
            expiresAt,
          },
        });
      } catch (dbErr) {
        console.warn("[idempotencyGuard] Failed to persist idempotency record:", dbErr);
      }
    }

    return { status, bodyText, headers };
  })();

  inFlightMap.set(scopedKey, inFlight);

  try {
    const entry = await inFlight;
    return new NextResponse(entry.bodyText, {
      status: entry.status,
      headers: {
        ...entry.headers,
        "X-Idempotency-Hit": "false",
        "X-Idempotency-Key": rawKey,
      },
    });
  } finally {
    inFlightMap.delete(scopedKey);
  }
}

const inFlightFnMap = new Map<string, Promise<{ statusCode: number; data: unknown; cached: boolean }>>();

/**
 * Functional wrapper for programmatic operations (e.g. within services/actions).
 */
export async function executeWithIdempotency<T>(
  key: string | null | undefined,
  meta: {
    endpoint: string;
    method: string;
    userId?: string | null;
    tenantId?: string | null;
  },
  fn: () => Promise<{ statusCode: number; data: T }>
): Promise<{ statusCode: number; data: T; cached: boolean }> {
  if (!key || !key.trim()) {
    const fresh = await fn();
    return { ...fresh, cached: false };
  }

  const rawKey = key.trim();
  const tenantId = normalizeTenantId(meta.tenantId || getActiveTenantId());
  const userId = meta.userId ?? null;
  const scopedKey = buildScopedIdempotencyKey({
    tenantId,
    userId,
    method: meta.method,
    endpoint: meta.endpoint,
    rawKey,
  });

  const existingInFlight = inFlightFnMap.get(scopedKey);
  if (existingInFlight) {
    try {
      const res = await existingInFlight;
      return { statusCode: res.statusCode, data: res.data as T, cached: true };
    } catch {
      // failed; fall through
    }
  }

  const promise = (async () => {
    try {
      const existing = await prisma.idempotencyRecord.findUnique({
        where: { idempotencyKey: scopedKey },
      });
      if (
        existing &&
        existing.expiresAt > new Date() &&
        existing.endpoint === meta.endpoint &&
        existing.method === meta.method &&
        (existing.userId ?? null) === userId
      ) {
        return {
          statusCode: existing.statusCode,
          data: JSON.parse(existing.responseJson) as T,
          cached: true,
        };
      }
    } catch (err) {
      console.warn("[executeWithIdempotency] DB lookup error:", err);
    }

    const result = await fn();

    if (isCacheableIdempotentStatus(result.statusCode)) {
      try {
        const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);
        await prisma.idempotencyRecord.upsert({
          where: { idempotencyKey: scopedKey },
          create: {
            idempotencyKey: scopedKey,
            endpoint: meta.endpoint,
            method: meta.method,
            userId,
            statusCode: result.statusCode,
            responseJson: JSON.stringify(result.data),
            expiresAt,
          },
          update: {
            endpoint: meta.endpoint,
            method: meta.method,
            userId,
            statusCode: result.statusCode,
            responseJson: JSON.stringify(result.data),
            expiresAt,
          },
        });
      } catch (err) {
        console.warn("[executeWithIdempotency] DB persist error:", err);
      }
    }

    return { ...result, cached: false };
  })();

  inFlightFnMap.set(scopedKey, promise);
  try {
    return (await promise) as { statusCode: number; data: T; cached: boolean };
  } finally {
    inFlightFnMap.delete(scopedKey);
  }
}
