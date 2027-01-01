import crypto from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { defaultPrisma, prisma, runWithTenant } from "@/lib/prisma";
import { normalizeClientEmail, normalizeClientPhone } from "@/lib/clientPortal/clientAuth";
import {
  ensureCentralPostgresRegistryReady,
  ensurePortalSchemaReady,
} from "@/lib/clientPortal/ensurePortalSchema";
import {
  ensureGlobalClientIdentityAndMembership,
  syncGlobalClientMembershipStatus,
} from "@/lib/clientPortal/globalClientService";
import { ensureCustomerWithAccountTx } from "@/lib/accounting/ledgerService";
import { hashPassword, verifyPassword } from "@/lib/passwordHash";
import {
  buildTenantWorkspaceUrl,
  findTenantBySlug,
  resolveTenantBySlugAsync,
} from "@/lib/tenant";

export const MARKETPLACE_COOKIE_NAME = "uas_marketplace_session";
export const MARKETPLACE_TOKEN_HEADER = "x-uas-marketplace-token";
export const MARKETPLACE_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

export interface MarketplaceSessionPayload {
  kind: "marketplace_buyer";
  gcid: string;
  phone: string;
  email: string;
  disp: string;
  sv: number;
  iat: number;
  exp: number;
}

export interface MarketplaceBuyerDto {
  globalClientId: string;
  fullName: string;
  tradeName: string | null;
  phone: string;
  email: string;
  avatarColor: string;
}

export interface MarketplaceSplitCartLineInput {
  tenantSlug: string;
  itemId: string;
  boardItemId?: string | null;
  unitCode?: string | null;
  quantity: number;
  notes?: string | null;
}

export interface MarketplaceSplitCheckoutOrderReceipt {
  tenantSlug: string;
  tenantNameAr: string;
  tenantNameEn: string;
  tenantUrl: string;
  clientAccountId: string;
  customerId: string | null;
  requestId: string;
  referenceCode: string;
  status: string;
  lifecycleStatus: string;
  totalAmount: number;
  currency: string;
  lineCount: number;
}

function getMarketplaceSecret(): string {
  const configured =
    process.env.UAS_CLIENT_PORTAL_SECRET ||
    process.env.UAS_SESSION_SECRET ||
    process.env.SESSION_SECRET ||
    process.env.UAS_VENDOR_ADMIN_TOKEN ||
    "";
  if (
    configured.trim().length < 16 &&
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    throw new Error(
      "SECURITY_CONFIG_ERROR: SESSION_SECRET or UAS_CLIENT_PORTAL_SECRET must be configured (>= 16 chars) in production."
    );
  }
  const base =
    configured.trim().length >= 16
      ? configured.trim()
      : "uas-qat-dev-hmac-marketplace-secret";
  return crypto
    .createHash("sha256")
    .update(`QAT_MARKETPLACE_BUYER_KEY_V1|${base}`)
    .digest("hex");
}

function signMarketplacePayloadB64(payloadB64: string): string {
  return crypto
    .createHmac("sha256", getMarketplaceSecret())
    .update(payloadB64, "utf8")
    .digest("base64url");
}

export function issueMarketplaceSessionToken(input: {
  globalClientId: string;
  phone: string;
  email: string;
  displayName: string;
  sessionVersion?: number;
  ttlMs?: number;
}): string {
  const now = Date.now();
  const ttl =
    Number.isFinite(input.ttlMs) && (input.ttlMs ?? 0) > 0
      ? Number(input.ttlMs)
      : MARKETPLACE_SESSION_TTL_MS;
  const payload: MarketplaceSessionPayload = {
    kind: "marketplace_buyer",
    gcid: input.globalClientId,
    phone: input.phone,
    email: input.email,
    disp: input.displayName,
    sv:
      Number.isFinite(input.sessionVersion) && Number(input.sessionVersion) > 0
        ? Number(input.sessionVersion)
        : 1,
    iat: now,
    exp: now + ttl,
  };
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signMarketplacePayloadB64(b64);
  return `${b64}.${sig}`;
}

export function verifyMarketplaceSessionToken(
  rawToken: string | null | undefined
): MarketplaceSessionPayload | null {
  const token = String(rawToken || "").trim();
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const b64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!b64 || !sig) return null;

  const expected = signMarketplacePayloadB64(b64);
  try {
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(b64, "base64url").toString("utf8")) as MarketplaceSessionPayload;
    if (parsed.kind !== "marketplace_buyer" || !parsed.gcid || !parsed.exp || parsed.exp <= Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function attachMarketplaceSessionCookie(
  res: NextResponse,
  token: string,
  req?: NextRequest | Request
): NextResponse {
  const isHttps =
    req?.headers.get("x-forwarded-proto") === "https" ||
    (req?.url ? req.url.startsWith("https://") : process.env.NODE_ENV === "production");
  res.cookies.set(MARKETPLACE_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps && process.env.NODE_ENV === "production",
    path: "/",
    maxAge: Math.floor(MARKETPLACE_SESSION_TTL_MS / 1000),
  });
  return res;
}

export function clearMarketplaceSessionCookie(
  res: NextResponse,
  req?: NextRequest | Request
): NextResponse {
  const isHttps =
    req?.headers.get("x-forwarded-proto") === "https" ||
    (req?.url ? req.url.startsWith("https://") : process.env.NODE_ENV === "production");
  res.cookies.set(MARKETPLACE_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps && process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return res;
}

function toBuyerDto(row: {
  id: string;
  fullName: string;
  tradeName: string | null;
  normalizedPhone: string;
  normalizedEmail: string;
  avatarColor: string;
}): MarketplaceBuyerDto {
  return {
    globalClientId: row.id,
    fullName: row.fullName,
    tradeName: row.tradeName ?? null,
    phone: row.normalizedPhone,
    email: row.normalizedEmail,
    avatarColor: row.avatarColor || "#059669",
  };
}

export async function registerMarketplaceBuyer(input: {
  fullName: string;
  tradeName?: string | null;
  phone: string;
  email: string;
  password: string;
}): Promise<{ buyer: MarketplaceBuyerDto; token: string }> {
  await ensureCentralPostgresRegistryReady();

  const fullName = String(input.fullName || "").trim();
  const tradeName = input.tradeName ? String(input.tradeName).trim() || null : null;
  if (fullName.length < 2) {
    throw new Error("يرجى إدخال الاسم الكامل (حرفين على الأقل)");
  }
  const phoneNorm = normalizeClientPhone(input.phone);
  if (!phoneNorm.valid) {
    throw new Error(phoneNorm.error || "رقم الجوال غير صالح");
  }
  const emailNorm = normalizeClientEmail(input.email);
  if (!emailNorm.valid) {
    throw new Error(emailNorm.error || "البريد الإلكتروني غير صالح");
  }
  const password = String(input.password || "");
  if (password.length < 6) {
    throw new Error("كلمة المرور يجب أن لا تقل عن 6 أحرف");
  }

  const existing = await defaultPrisma.globalClientIdentity.findFirst({
    where: {
      OR: [
        { normalizedPhone: phoneNorm.normalized },
        { normalizedEmail: emailNorm.normalized },
      ],
    },
    select: { id: true },
  });
  if (existing) {
    throw new Error("رقم الجوال أو البريد الإلكتروني مسجل مسبقاً — يرجى تسجيل الدخول");
  }

  const identity = await defaultPrisma.globalClientIdentity.create({
    data: {
      normalizedPhone: phoneNorm.normalized,
      normalizedEmail: emailNorm.normalized,
      fullName,
      tradeName,
      passwordHash: hashPassword(password),
      avatarColor: "#059669",
    },
  });

  const token = issueMarketplaceSessionToken({
    globalClientId: identity.id,
    phone: identity.normalizedPhone,
    email: identity.normalizedEmail,
    displayName: identity.fullName,
  });

  return { buyer: toBuyerDto(identity), token };
}

export async function authenticateMarketplaceBuyer(input: {
  identifier: string;
  password: string;
}): Promise<{ buyer: MarketplaceBuyerDto; token: string }> {
  await ensureCentralPostgresRegistryReady();

  const rawId = String(input.identifier || "").trim();
  const password = String(input.password || "");
  if (!rawId || !password) {
    throw new Error("يرجى إدخال رقم الجوال/البريد وكلمة المرور");
  }

  const isEmail = rawId.includes("@");
  const phoneNorm = !isEmail ? normalizeClientPhone(rawId) : null;
  const emailNorm = isEmail ? normalizeClientEmail(rawId) : null;

  const identity = await defaultPrisma.globalClientIdentity.findFirst({
    where: {
      OR: [
        ...(phoneNorm?.valid ? [{ normalizedPhone: phoneNorm.normalized }] : []),
        ...(emailNorm?.valid ? [{ normalizedEmail: emailNorm.normalized }] : []),
        { normalizedPhone: rawId },
        { normalizedEmail: rawId.toLowerCase() },
      ],
    },
  });

  if (!identity || !verifyPassword(password, identity.passwordHash)) {
    throw new Error("بيانات الدخول غير صحيحة");
  }

  await defaultPrisma.globalClientIdentity.update({
    where: { id: identity.id },
    data: { lastLoginAt: new Date() },
  });

  const token = issueMarketplaceSessionToken({
    globalClientId: identity.id,
    phone: identity.normalizedPhone,
    email: identity.normalizedEmail,
    displayName: identity.fullName,
  });

  return { buyer: toBuyerDto(identity), token };
}

export async function resolveAuthenticatedMarketplaceBuyer(req?: Request | NextRequest) {
  await ensureCentralPostgresRegistryReady();
  let rawToken: string | null = null;
  if (req) {
    rawToken = req.headers.get(MARKETPLACE_TOKEN_HEADER);
    if (!rawToken && "cookies" in req && typeof req.cookies?.get === "function") {
      rawToken = req.cookies.get(MARKETPLACE_COOKIE_NAME)?.value || null;
    }
    if (!rawToken) {
      const cookieHeader = req.headers.get("cookie") || "";
      const match = cookieHeader
        .split(";")
        .map((c) => c.trim())
        .find((c) => c.startsWith(`${MARKETPLACE_COOKIE_NAME}=`));
      if (match) {
        rawToken = decodeURIComponent(match.slice(MARKETPLACE_COOKIE_NAME.length + 1));
      }
    }
  }
  const payload = verifyMarketplaceSessionToken(rawToken);
  if (!payload) {
    return {
      ok: false as const,
      status: 401,
      error: "يرجى تسجيل الدخول إلى حساب السوق الزراعي أولاً",
    };
  }
  const identity = await defaultPrisma.globalClientIdentity.findUnique({
    where: { id: payload.gcid },
  });
  if (!identity) {
    return {
      ok: false as const,
      status: 401,
      error: "جلسة السوق غير صالحة أو تم حذف الحساب",
    };
  }
  return {
    ok: true as const,
    payload,
    identity,
    buyer: toBuyerDto(identity),
  };
}

export async function ensureTenantClientAccountForGlobalIdentity(
  tenantSlug: string,
  identity: {
    id: string;
    fullName: string;
    tradeName: string | null;
    normalizedPhone: string;
    normalizedEmail: string;
    passwordHash: string;
    avatarColor: string;
  }
) {
  const canonicalSlug = tenantSlug.trim().toLowerCase();
  const meta =
    findTenantBySlug(canonicalSlug) ||
    (await resolveTenantBySlugAsync(canonicalSlug).catch(() => null));
  if (!meta || meta.status !== "ACTIVE") {
    throw new Error(`الوكالة/المزرعة "${canonicalSlug}" غير نشطة حالياً`);
  }

  return runWithTenant(canonicalSlug, async () => {
    await ensurePortalSchemaReady(canonicalSlug);
    let account = await prisma.clientPortalAccount.findFirst({
      where: {
        tenantSlug: canonicalSlug,
        OR: [
          { globalClientId: identity.id },
          { normalizedPhone: identity.normalizedPhone },
          { normalizedEmail: identity.normalizedEmail },
        ],
      },
    });

    if (!account) {
      const customer = await prisma.$transaction(async (tx) =>
        ensureCustomerWithAccountTx(tx, {
          name: identity.tradeName || identity.fullName,
          nameEn: identity.tradeName || identity.fullName,
          phone: identity.normalizedPhone,
        })
      );
      account = await prisma.clientPortalAccount.create({
        data: {
          tenantSlug: canonicalSlug,
          globalClientId: identity.id,
          customerId: customer.id,
          fullName: identity.fullName,
          tradeName: identity.tradeName,
          phone: identity.normalizedPhone,
          normalizedPhone: identity.normalizedPhone,
          email: identity.normalizedEmail,
          normalizedEmail: identity.normalizedEmail,
          passwordHash: identity.passwordHash,
          avatarColor: identity.avatarColor || "#059669",
          clientType: "DIRECT_CLIENT",
          sectorMode: "INHERIT",
          status: "ACTIVE",
          approvedAt: new Date(),
          approvedByName: "Qat World Marketplace Auto-Join",
        },
      });
    } else if (account.status === "SUSPENDED" || account.status === "REJECTED") {
      throw new Error(`حسابك غير مفعل حالياً لدى "${meta.nameAr || canonicalSlug}"`);
    } else if (!account.globalClientId) {
      account = await prisma.clientPortalAccount.update({
        where: { id: account.id },
        data: { globalClientId: identity.id },
      });
    }

    await ensureGlobalClientIdentityAndMembership({
      normalizedPhone: identity.normalizedPhone,
      normalizedEmail: identity.normalizedEmail,
      fullName: identity.fullName,
      tradeName: identity.tradeName,
      rawPassword: "",
      passwordHash: identity.passwordHash,
      avatarColor: identity.avatarColor,
      tenantSlug: canonicalSlug,
      tenantId: meta.tenantId || canonicalSlug,
      tenantName: meta.nameAr || meta.companyName || canonicalSlug,
      clientAccountId: account.id,
      customerId: account.customerId,
      status: account.status,
      skipPasswordVerification: true,
    }).catch(() => undefined);

    await syncGlobalClientMembershipStatus({
      globalClientId: identity.id,
      tenantSlug: canonicalSlug,
      tenantId: meta.tenantId || canonicalSlug,
      tenantName: meta.nameAr || meta.companyName || canonicalSlug,
      clientAccountId: account.id,
      customerId: account.customerId,
      normalizedPhone: identity.normalizedPhone,
      normalizedEmail: identity.normalizedEmail,
      status: account.status,
    }).catch(() => undefined);

    return { account, meta };
  });
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export async function executeMarketplaceSplitCheckout(params: {
  identity: {
    id: string;
    fullName: string;
    tradeName: string | null;
    normalizedPhone: string;
    normalizedEmail: string;
    passwordHash: string;
    avatarColor: string;
  };
  lines: MarketplaceSplitCartLineInput[];
  fulfillmentPreference?: "delivery" | "branch_pickup";
  deliveryAddress?: string | null;
  pickupLocation?: string | null;
  clientNotes?: string | null;
}): Promise<{
  orderCount: number;
  grandTotal: number;
  currency: string;
  orders: MarketplaceSplitCheckoutOrderReceipt[];
}> {
  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    throw new Error("السلة فارغة — يرجى إضافة صنف واحد على الأقل");
  }
  if (params.lines.length > 100) {
    throw new Error("الحد الأقصى 100 سطر في الطلب الواحد");
  }

  const grouped = new Map<string, MarketplaceSplitCartLineInput[]>();
  for (const raw of params.lines) {
    const slug = String(raw.tenantSlug || "").trim().toLowerCase();
    const qty = Number(raw.quantity);
    if (!slug || slug === "default") {
      throw new Error("كل صنف يجب أن يرتبط بمزرعة أو وكالة قات صالحة");
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error("الكمية يجب أن تكون أكبر من صفر");
    }
    const list = grouped.get(slug) || [];
    list.push({ ...raw, tenantSlug: slug, quantity: qty });
    grouped.set(slug, list);
  }

  const orders: MarketplaceSplitCheckoutOrderReceipt[] = [];
  for (const [slug, groupLines] of grouped.entries()) {
    const { account, meta } = await ensureTenantClientAccountForGlobalIdentity(slug, params.identity);

    const created = await runWithTenant(slug, async () => {
      const resolvedLines: Array<{
        lineOrder: number;
        itemId: string | null;
        catalogBoardItemId: string | null;
        itemTitle: string;
        requestedQty: number;
        unitCode: string;
        unitLabel: string;
        unitPrice: number;
        lineTotal: number;
        saleMode: string;
        notes: string | null;
      }> = [];

      let idx = 1;
      for (const l of groupLines) {
        const board = l.boardItemId
          ? await prisma.portalCatalogBoardItem.findFirst({
              where: { id: l.boardItemId, isPublished: true },
            })
          : null;
        const inv = l.itemId
          ? await prisma.inventoryItem.findFirst({
              where: { id: l.itemId, isActive: true, archivedAt: null },
              include: {
                baseUnit: true,
                conversions: { include: { unit: true } },
              },
            })
          : null;

        if (!board && !inv) {
          throw new Error(`الصنف غير متاح حالياً لدى "${meta.nameAr || slug}"`);
        }

        const matchedConv =
          inv && l.unitCode
            ? inv.conversions.find(
                (c) => (c.unit?.code || "").toUpperCase() === l.unitCode!.trim().toUpperCase()
              )
            : null;

        const unitCode =
          l.unitCode?.trim().toUpperCase() ||
          matchedConv?.unit?.code ||
          board?.unitCode ||
          inv?.baseUnit?.code ||
          "QAT_BUNCH";
        const unitLabel =
          matchedConv?.customUnitLabel ||
          matchedConv?.unit?.nameAr ||
          board?.unitLabel ||
          inv?.baseUnit?.nameAr ||
          "علاقية قات";
        const unitPrice = round2(
          Number(matchedConv?.sellPrice || 0) ||
            Number(board?.unitPrice || 0) ||
            Number(inv?.retailPrice || inv?.wholesalePrice || 0) *
              Math.max(0.0001, Number(matchedConv?.factorToBase || 1))
        );
        const lineTotal = round2(unitPrice * l.quantity);

        resolvedLines.push({
          lineOrder: idx++,
          itemId: inv?.id || board?.inventoryItemId || null,
          catalogBoardItemId: board?.id || null,
          itemTitle: board?.titleAr || inv?.nameAr || "صنف زراعي",
          requestedQty: l.quantity,
          unitCode,
          unitLabel,
          unitPrice,
          lineTotal,
          saleMode: Number(matchedConv?.factorToBase || board?.multiplierToBase || 1) > 1 ? "BULK" : "PARTIAL",
          notes: l.notes?.trim() || null,
        });
      }

      const totalEstimated = round2(resolvedLines.reduce((s, r) => s + r.lineTotal, 0));
      const count = await prisma.clientGoodsRequest.count();
      const requestNumber = `MKT-${new Date().getFullYear()}-${String(count + 1).padStart(4, "0")}-${Date.now().toString().slice(-3)}`;

      const reqRow = await prisma.clientGoodsRequest.create({
        data: {
          tenantSlug: slug,
          requestNumber,
          clientAccountId: account.id,
          customerId: account.customerId,
          status: "PENDING_REVIEW",
          pickupType: params.fulfillmentPreference === "delivery" ? "OTHER" : "MARKET",
          pickupLocation:
            params.fulfillmentPreference === "delivery"
              ? params.deliveryAddress?.trim() || "توصيل للعميل"
              : params.pickupLocation?.trim() || "السوق",
          pickupNotes: params.clientNotes?.trim() || "طلب عبر سوق قات وورلد المفتوح",
          totalEstimated,
          totalConfirmed: 0,
          currency: "YER",
          sectorType: "HARVEST",
          submissionType: "catalog_order",
          lines: {
            create: resolvedLines,
          },
        },
        include: { lines: true },
      });

      return reqRow;
    });

    orders.push({
      tenantSlug: slug,
      tenantNameAr: meta.nameAr || meta.companyName || slug,
      tenantNameEn: meta.nameEn || meta.companyName || slug,
      tenantUrl: buildTenantWorkspaceUrl(slug, "qat.world"),
      clientAccountId: account.id,
      customerId: account.customerId,
      requestId: created.id,
      referenceCode: created.requestNumber,
      status: created.status,
      lifecycleStatus: created.status,
      totalAmount: Number(created.totalEstimated || 0),
      currency: created.currency || "YER",
      lineCount: created.lines.length,
    });
  }

  return {
    orderCount: orders.length,
    grandTotal: round2(orders.reduce((s, o) => s + o.totalAmount, 0)),
    currency: orders[0]?.currency || "YER",
    orders,
  };
}

export async function getMarketplaceBuyerDashboard(identity: {
  id: string;
  fullName: string;
  tradeName: string | null;
  normalizedPhone: string;
  normalizedEmail: string;
  avatarColor: string;
}) {
  await ensureCentralPostgresRegistryReady();
  const memberships = await defaultPrisma.globalClientMembership.findMany({
    where: { globalClientId: identity.id },
    orderBy: { lastSyncedAt: "desc" },
  });

  const orders: Array<{
    tenantSlug: string;
    tenantNameAr: string;
    tenantUrl: string;
    requestId: string;
    referenceCode: string;
    status: string;
    totalEstimated: number;
    currency: string;
    lineCount: number;
    createdAt: string;
  }> = [];

  for (const m of memberships) {
    const slug = m.tenantSlug.trim().toLowerCase();
    const meta = findTenantBySlug(slug);
    if (!meta || meta.status !== "ACTIVE") continue;
    try {
      const tenantOrders = await runWithTenant(slug, async () => {
        return prisma.clientGoodsRequest.findMany({
          where: {
            clientAccountId: m.clientAccountId,
            isHiddenByClient: false,
          },
          orderBy: { createdAt: "desc" },
          take: 25,
          include: { _count: { select: { lines: true } } },
        });
      });
      for (const o of tenantOrders) {
        orders.push({
          tenantSlug: slug,
          tenantNameAr: m.tenantName || meta.nameAr || slug,
          tenantUrl: buildTenantWorkspaceUrl(slug, "qat.world"),
          requestId: o.id,
          referenceCode: o.requestNumber,
          status: o.status,
          totalEstimated: Number(o.totalEstimated || 0),
          currency: o.currency || "YER",
          lineCount: o._count.lines,
          createdAt: o.createdAt.toISOString(),
        });
      }
    } catch {
      // Skip temporarily unavailable farm DB
    }
  }

  orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return {
    buyer: toBuyerDto(identity),
    memberships: memberships.map((m) => ({
      tenantSlug: m.tenantSlug,
      tenantName: m.tenantName,
      status: m.status,
      balance: Number(m.balance || 0),
      creditLimit: Number(m.creditLimit || 0),
      tenantUrl: buildTenantWorkspaceUrl(m.tenantSlug, "qat.world"),
    })),
    orders,
  };
}
