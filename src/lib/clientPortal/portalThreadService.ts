import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { dAdd, dMul, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { parseBulkOrderFileBuffer, type CatalogItemMatchSource } from "@/lib/clientPortal/bulkRequestParser";
import {
  inferThreadAttachmentKind,
  readTenantThreadAttachmentByUrl,
  type ThreadAttachmentKind,
} from "@/lib/clientPortal/threadAttachmentStorage";
import { emitNotification } from "@/lib/notifications/notificationService";
import { formatIsoToDmyTime } from "@/lib/uiFormatters";

type Tx = Prisma.TransactionClient;

export class PortalTradeError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    public readonly details?: unknown
  ) {
    super(`${code}: ${message}`);
  }
}

export function portalTradeErrorStatus(err: unknown): number {
  if (err instanceof PortalTradeError) return err.status;
  const msg = err instanceof Error ? err.message : String(err || "");
  if (msg.startsWith("[FORBIDDEN]") || msg.startsWith("FORBIDDEN")) return 403;
  if (msg.startsWith("NOT_FOUND")) return 404;
  return 400;
}

export type ClientLifecycleState =
  | "draft"
  | "submitted"
  | "under_review"
  | "confirmed"
  | "outbound_picking"
  | "dispatched"
  | "delivered"
  | "partially_delivered"
  | "cancelled";

export const CLIENT_LIFECYCLE_LABELS_AR: Record<ClientLifecycleState, string> = {
  draft: "مسودة",
  submitted: "مُرسل",
  under_review: "قيد المراجعة",
  confirmed: "مؤكد",
  outbound_picking: "قيد التجهيز والتعبئة",
  dispatched: "تم الشحن / في الطريق",
  delivered: "تم التسليم / التسوية",
  partially_delivered: "تسليم جزئي",
  cancelled: "ملغى",
};

const LIFECYCLE_LABELS_EN: Record<ClientLifecycleState, string> = {
  draft: "Draft",
  submitted: "Submitted",
  under_review: "Priced / Review",
  confirmed: "Reserved / Confirmed",
  outbound_picking: "Reserved & Picking",
  dispatched: "Dispatched",
  delivered: "Delivered / Settled",
  partially_delivered: "Partially Delivered",
  cancelled: "Cancelled",
};

export function deriveClientLifecycleStatus(req: {
  status: string;
  reviewedAt?: Date | null;
}): ClientLifecycleState {
  const status = String(req.status || "").toUpperCase();
  if (status === "DRAFT") return "draft";
  if (status === "CANCELLED" || status === "REJECTED") return "cancelled";
  if (status === "COMPLETED") return "delivered";
  if (status === "READY_FOR_PICKUP") return "outbound_picking";
  if (status === "CONFIRMED") return "confirmed";
  if (status === "RETURNED_TO_CLIENT" || req.reviewedAt) return "under_review";
  return "submitted";
}

export function buildLifecycleTimeline(req: {
  createdAt: Date;
  reviewedAt?: Date | null;
  approvedAt?: Date | null;
  readyAt?: Date | null;
  handedOverAt?: Date | null;
  current: ClientLifecycleState;
}) {
  const order: ClientLifecycleState[] = [
    "submitted",
    "under_review",
    "confirmed",
    "outbound_picking",
    "dispatched",
    "delivered",
  ];
  const stamps: Partial<Record<ClientLifecycleState, Date | null | undefined>> = {
    submitted: req.current !== "draft" ? req.createdAt : null,
    under_review: req.reviewedAt,
    confirmed: req.approvedAt,
    outbound_picking: req.readyAt,
    dispatched: req.readyAt,
    delivered: req.handedOverAt,
  };
  const currentIdx = order.indexOf(req.current);
  return order.map((state, idx) => {
    const ts = stamps[state] ?? null;
    const reached =
      req.current !== "cancelled" && req.current !== "draft" && (currentIdx >= idx || Boolean(ts));
    return {
      state,
      labelAr: CLIENT_LIFECYCLE_LABELS_AR[state],
      labelEn: LIFECYCLE_LABELS_EN[state],
      reached,
      isCurrent: state === req.current,
      at: ts ? ts.toISOString() : null,
      atDisplay: ts ? formatIsoToDmyTime(ts) : null,
    };
  });
}

export interface PortalClientContext {
  tenantSlug: string;
  account: {
    id: string;
    customerId: string | null;
    fullName: string;
    tradeName?: string | null;
    phone: string;
    status: string;
    clientType: string;
    mustChangePassword?: boolean | null;
    sectorMode?: string | null;
    preferredPickup?: string | null;
  };
}

export interface ThreadMessageMetaInput {
  skuRef?: string | null;
  itemRef?: string | null;
  returnRef?: string | null;
  orderRef?: string | null;
  actionTag?: string | null;
}

export interface PortalAttachmentRef {
  id?: string;
  name: string;
  url: string;
  downloadUrl?: string;
  mimeType?: string;
  sizeBytes?: number;
  kind?: ThreadAttachmentKind | "file";
  uploadedAt?: string;
}

function cleanText(raw: unknown, max = 500): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanMultiline(raw: unknown, max = 2000): string {
  return String(raw ?? "").replace(/\r\n/g, "\n").trim().slice(0, max);
}

function parseJsonObject(raw?: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const p = JSON.parse(raw);
    return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseJsonArray<T = unknown>(raw?: string | null): T[] {
  if (!raw) return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? (p as T[]) : [];
  } catch {
    return [];
  }
}

function isSafeAttachmentUrl(url: string): boolean {
  if (!url || url.length > 500) return false;
  if (/^(javascript|data|vbscript|file):/i.test(url)) return false;
  return url.startsWith("/api/portal/thread-file/") || url.startsWith("/api/public/") || /^https:\/\//i.test(url);
}

function normalizeAttachments(raw: unknown): PortalAttachmentRef[] {
  if (!Array.isArray(raw)) return [];
  const out: PortalAttachmentRef[] = [];
  for (const entry of raw.slice(0, 10)) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const url = String(rec.url || "").trim();
    if (!isSafeAttachmentUrl(url)) continue;
    const name = cleanText(rec.name, 140) || "attachment";
    const mimeType = cleanText(rec.mimeType, 100) || undefined;
    const sizeBytes = typeof rec.sizeBytes === "number" && Number.isFinite(rec.sizeBytes) && rec.sizeBytes >= 0
      ? Math.round(rec.sizeBytes)
      : undefined;
    const kind = inferThreadAttachmentKind(name, mimeType);
    const downloadUrl =
      typeof rec.downloadUrl === "string" && isSafeAttachmentUrl(rec.downloadUrl)
        ? rec.downloadUrl
        : url.startsWith("/api/portal/thread-file/")
          ? `${url}${url.includes("?") ? "&" : "?"}download=1&name=${encodeURIComponent(name)}`
          : url;
    out.push({
      ...(typeof rec.id === "string" && rec.id ? { id: cleanText(rec.id, 80) } : {}),
      name,
      url,
      downloadUrl,
      mimeType,
      sizeBytes,
      kind,
      uploadedAt: typeof rec.uploadedAt === "string" ? rec.uploadedAt : new Date().toISOString(),
    });
  }
  return out;
}

function normalizeMessageMeta(raw?: ThreadMessageMetaInput | null): ThreadMessageMetaInput | null {
  if (!raw || typeof raw !== "object") return null;
  const out: ThreadMessageMetaInput = {};
  if (raw.skuRef && cleanText(raw.skuRef, 120)) out.skuRef = cleanText(raw.skuRef, 120);
  if (raw.itemRef && cleanText(raw.itemRef, 120)) out.itemRef = cleanText(raw.itemRef, 120);
  if (raw.returnRef && cleanText(raw.returnRef, 80)) out.returnRef = cleanText(raw.returnRef, 80);
  if (raw.orderRef && cleanText(raw.orderRef, 80)) out.orderRef = cleanText(raw.orderRef, 80);
  if (raw.actionTag && cleanText(raw.actionTag, 80)) out.actionTag = cleanText(raw.actionTag, 80);
  return Object.keys(out).length > 0 ? out : null;
}

function ymdCompact(d = new Date()): string {
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

function randomSuffix(): string {
  return crypto.randomBytes(2).toString("hex").toUpperCase();
}

type ThreadRow = Prisma.ClientPortalThreadMessageGetPayload<Record<string, never>>;

function serializeThreadMessage(m: ThreadRow, audience: "CLIENT" | "STAFF") {
  let offer: Record<string, unknown> | null = null;
  let meta: Record<string, unknown> | null = null;
  if (m.messageType === "OFFER_CARD" && m.offerJson) {
    offer = parseJsonObject(m.offerJson);
  } else if (m.offerJson) {
    const parsed = parseJsonObject(m.offerJson);
    if (parsed.meta && typeof parsed.meta === "object" && !Array.isArray(parsed.meta)) {
      meta = parsed.meta as Record<string, unknown>;
    }
  }
  const attachments = parseJsonArray<PortalAttachmentRef>(m.attachmentsJson).map((a) => {
    const kind = a.kind || inferThreadAttachmentKind(a.name, a.mimeType);
    const downloadUrl =
      a.downloadUrl ||
      (a.url.startsWith("/api/portal/thread-file/")
        ? `${a.url}${a.url.includes("?") ? "&" : "?"}download=1&name=${encodeURIComponent(a.name)}`
        : a.url);
    return {
      ...a,
      kind,
      downloadUrl,
    };
  });
  const isReadByPeer =
    m.senderType === "CLIENT"
      ? Boolean(m.readByStaffAt)
      : m.senderType === "STAFF"
        ? Boolean(m.readByClientAt)
        : true;

  return {
    id: m.id,
    requestId: m.requestId,
    returnRequestId: m.returnRequestId,
    contextType: m.contextType,
    senderType: m.senderType,
    senderName: m.senderName,
    ...(audience === "STAFF" ? { senderId: m.senderId, clientAccountId: m.clientAccountId } : {}),
    messageType: m.messageType,
    body: m.body,
    attachments,
    offer,
    meta,
    offerStatus: m.offerStatus,
    offerRespondedAt: m.offerRespondedAt ? m.offerRespondedAt.toISOString() : null,
    isMine: audience === m.senderType,
    isReadByPeer,
    readByClientAt: m.readByClientAt ? m.readByClientAt.toISOString() : null,
    readByStaffAt: m.readByStaffAt ? m.readByStaffAt.toISOString() : null,
    createdAt: m.createdAt.toISOString(),
    createdAtDisplay: formatIsoToDmyTime(m.createdAt),
  };
}

export interface ThreadAttachmentSummaryItem {
  id: string;
  messageId: string;
  senderType: string;
  senderName: string;
  name: string;
  url: string;
  downloadUrl: string;
  mimeType: string | null;
  sizeBytes: number | null;
  kind: ThreadAttachmentKind | "file";
  createdAt: string;
  createdAtDisplay: string;
}

export function collectThreadAttachments(
  messages: Array<ReturnType<typeof serializeThreadMessage>>
): ThreadAttachmentSummaryItem[] {
  const list: ThreadAttachmentSummaryItem[] = [];
  for (const m of messages) {
    for (let idx = 0; idx < m.attachments.length; idx++) {
      const a = m.attachments[idx];
      list.push({
        id: a.id || `${m.id}_${idx}`,
        messageId: m.id,
        senderType: m.senderType,
        senderName: m.senderName,
        name: a.name,
        url: a.url,
        downloadUrl: a.downloadUrl || a.url,
        mimeType: a.mimeType || null,
        sizeBytes: typeof a.sizeBytes === "number" ? a.sizeBytes : null,
        kind: a.kind || inferThreadAttachmentKind(a.name, a.mimeType),
        createdAt: a.uploadedAt || m.createdAt,
        createdAtDisplay: m.createdAtDisplay,
      });
    }
  }
  return list.reverse();
}

async function buildThreadContextSummary(params: {
  tenantSlug: string;
  requestId?: string | null;
  returnRequestId?: string | null;
  clientAccountId?: string | null;
}) {
  const effectiveRequestId = params.requestId || null;
  let effectiveClientId = params.clientAccountId || null;

  let orderSummary: Record<string, unknown> | null = null;
  if (effectiveRequestId) {
    const ord = await prisma.clientGoodsRequest.findFirst({
      where: { id: effectiveRequestId, tenantSlug: params.tenantSlug },
      include: { lines: { orderBy: { lineOrder: "asc" } } },
    });
    if (ord) {
      effectiveClientId = effectiveClientId || ord.clientAccountId;
      const lc = deriveClientLifecycleStatus(ord);
      const itemIds = ord.lines.map((l) => l.itemId).filter((x): x is string => Boolean(x));
      const skuByItemId = new Map<string, string>();
      if (itemIds.length > 0) {
        const items = await prisma.inventoryItem.findMany({
          where: { id: { in: itemIds } },
          select: { id: true, sku: true },
        });
        for (const it of items) skuByItemId.set(it.id, it.sku);
      }
      orderSummary = {
        id: ord.id,
        requestNumber: ord.requestNumber,
        orderTypeLabelAr:
          ord.submissionType === "client_goods_registration" ? "تسجيل بضائع" : "طلب شراء",
        lifecycleStatus: lc,
        lifecycleLabelAr: CLIENT_LIFECYCLE_LABELS_AR[lc],
        timeline: buildLifecycleTimeline({
          createdAt: ord.createdAt,
          reviewedAt: ord.reviewedAt,
          approvedAt: ord.approvedAt,
          readyAt: ord.readyAt,
          handedOverAt: ord.handedOverAt,
          current: lc,
        }),
        totalEstimated: toDecimalNumber(ord.totalEstimated, 0),
        totalConfirmed: toDecimalNumber(ord.totalConfirmed, 0),
        currency: ord.currency,
        lines: ord.lines.map((l) => ({
          id: l.id,
          itemId: l.itemId,
          sku: l.itemId ? skuByItemId.get(l.itemId) || null : null,
          itemTitle: l.itemTitle,
          requestedQty: toDecimalNumber(l.requestedQty, 0),
          confirmedQty: l.confirmedQty !== null ? toDecimalNumber(l.confirmedQty, 0) : null,
          unitLabel: l.customUnitLabel || l.unitLabel,
          unitPrice: toDecimalNumber(l.unitPrice, 0),
          lineTotal: toDecimalNumber(l.lineTotal, 0),
        })),
      };
    }
  }

  let clientSummary: Record<string, unknown> | null = null;
  if (effectiveClientId) {
    const acc = await prisma.clientPortalAccount.findFirst({
      where: { id: effectiveClientId, tenantSlug: params.tenantSlug },
      select: { id: true, fullName: true, tradeName: true, phone: true, clientType: true },
    });
    if (acc) clientSummary = acc;
  }

  let recentOrderRefs: Array<{ id: string; requestNumber: string; lifecycleLabelAr: string }> = [];
  if (effectiveClientId) {
    const recentOrders = await prisma.clientGoodsRequest.findMany({
      where: { tenantSlug: params.tenantSlug, clientAccountId: effectiveClientId },
      orderBy: { createdAt: "desc" },
      take: 6,
      select: { id: true, requestNumber: true, status: true, reviewedAt: true },
    });
    recentOrderRefs = recentOrders.map((ro) => ({
      id: ro.id,
      requestNumber: ro.requestNumber,
      lifecycleLabelAr: CLIENT_LIFECYCLE_LABELS_AR[deriveClientLifecycleStatus(ro)],
    }));
  }

  const orderLines = Array.isArray(orderSummary?.lines)
    ? (orderSummary.lines as Array<Record<string, unknown>>)
    : [];

  return {
    kind: orderSummary ? "ORDER" : "GENERAL",
    requestId: (orderSummary?.id as string | undefined) || null,
    returnRequestId: params.returnRequestId || null,
    requestNumber: (orderSummary?.requestNumber as string | undefined) || null,
    returnNumber: null,
    referenceNumber: (orderSummary?.requestNumber as string | undefined) || null,
    lifecycleStatus: (orderSummary?.lifecycleStatus as string | undefined) || null,
    lifecycleLabelAr: (orderSummary?.lifecycleLabelAr as string | undefined) || null,
    clientName:
      (clientSummary?.tradeName as string | undefined) ||
      (clientSummary?.fullName as string | undefined) ||
      null,
    itemRefs: orderLines.map((l) => ({
      id: String(l.id || ""),
      itemId: l.itemId ? String(l.itemId) : null,
      itemName: String(l.itemTitle || ""),
      sku: l.sku ? String(l.sku) : null,
      qty: typeof l.requestedQty === "number" ? l.requestedQty : undefined,
      unitName: l.unitLabel ? String(l.unitLabel) : null,
    })),
    returnRefs: [],
    orderRefs: recentOrderRefs,
    order: orderSummary,
    returnRequest: null,
    client: clientSummary,
  };
}

async function assertThreadContextOwnedByClient(
  ctx: PortalClientContext,
  refs: { requestId?: string | null; returnRequestId?: string | null }
) {
  if (refs.requestId) {
    const r = await prisma.clientGoodsRequest.findFirst({
      where: { id: refs.requestId, tenantSlug: ctx.tenantSlug, clientAccountId: ctx.account.id },
      select: { id: true },
    });
    if (!r) throw new PortalTradeError("NOT_FOUND", "المحادثة غير موجودة ضمن حسابك", 404);
  }
}

export async function listClientThreadMessages(
  ctx: PortalClientContext,
  refs: { requestId?: string | null; returnRequestId?: string | null }
) {
  await ensurePortalSchemaReady(ctx.tenantSlug);
  await assertThreadContextOwnedByClient(ctx, refs);
  const where: Prisma.ClientPortalThreadMessageWhereInput = {
    tenantSlug: ctx.tenantSlug,
    clientAccountId: ctx.account.id,
    ...(refs.requestId ? { requestId: refs.requestId } : {}),
    ...(refs.returnRequestId ? { returnRequestId: refs.returnRequestId } : {}),
    ...(!refs.requestId && !refs.returnRequestId ? { contextType: "GENERAL" } : {}),
  };
  const rows = await prisma.clientPortalThreadMessage.findMany({
    where,
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  const unreadIds = rows.filter((m) => m.senderType !== "CLIENT" && !m.readByClientAt).map((m) => m.id);
  if (unreadIds.length) {
    await prisma.clientPortalThreadMessage.updateMany({
      where: { id: { in: unreadIds }, tenantSlug: ctx.tenantSlug, clientAccountId: ctx.account.id },
      data: { readByClientAt: new Date() },
    });
  }
  const serialized = rows.map((m) => serializeThreadMessage(m, "CLIENT"));
  const threadContext = await buildThreadContextSummary({
    tenantSlug: ctx.tenantSlug,
    requestId: refs.requestId,
    returnRequestId: refs.returnRequestId,
    clientAccountId: ctx.account.id,
  });
  return {
    messages: serialized,
    attachmentsSummary: collectThreadAttachments(serialized),
    threadContext,
  };
}

export async function getClientUnreadSummary(ctx: PortalClientContext) {
  await ensurePortalSchemaReady(ctx.tenantSlug);
  const unreadRows = await prisma.clientPortalThreadMessage.findMany({
    where: {
      tenantSlug: ctx.tenantSlug,
      clientAccountId: ctx.account.id,
      senderType: { not: "CLIENT" },
      readByClientAt: null,
    },
    select: { requestId: true },
  });
  const unreadByRequestId: Record<string, number> = {};
  for (const row of unreadRows) {
    if (row.requestId) {
      unreadByRequestId[row.requestId] = (unreadByRequestId[row.requestId] || 0) + 1;
    }
  }
  return { unreadTotal: unreadRows.length, unreadByRequestId };
}

export async function postClientThreadMessage(
  ctx: PortalClientContext,
  input: {
    requestId?: string | null;
    returnRequestId?: string | null;
    body?: string;
    attachments?: unknown;
    meta?: ThreadMessageMetaInput | null;
  }
) {
  await ensurePortalSchemaReady(ctx.tenantSlug);
  if (ctx.account.status !== "ACTIVE") {
    throw new PortalTradeError("ACCOUNT_NOT_ACTIVE", "حسابك بانتظار اعتماد إدارة المنشأة", 403);
  }
  const body = cleanMultiline(input.body, 2000);
  const attachments = normalizeAttachments(input.attachments);
  const cleanMeta = normalizeMessageMeta(input.meta);
  if (!body && attachments.length === 0) {
    throw new PortalTradeError("EMPTY_MESSAGE", "يرجى كتابة نص الرسالة", 400);
  }
  const refs = { requestId: input.requestId || null, returnRequestId: input.returnRequestId || null };
  await assertThreadContextOwnedByClient(ctx, refs);
  const msg = await prisma.clientPortalThreadMessage.create({
    data: {
      tenantSlug: ctx.tenantSlug,
      clientAccountId: ctx.account.id,
      requestId: refs.requestId,
      returnRequestId: refs.returnRequestId,
      contextType: refs.returnRequestId ? "RETURN" : refs.requestId ? "ORDER" : "GENERAL",
      senderType: "CLIENT",
      senderId: ctx.account.id,
      senderName: ctx.account.tradeName || ctx.account.fullName,
      messageType: "TEXT",
      body: body || "📎 مرفق",
      attachmentsJson: JSON.stringify(attachments),
      ...(cleanMeta ? { offerJson: JSON.stringify({ meta: cleanMeta }) } : {}),
    },
  });
  await emitNotification({
    eventType: "SYSTEM_ALERT",
    severity: "INFO",
    titleAr: `رسالة جديدة من العميل ${ctx.account.fullName}`,
    titleEn: `New client message (${ctx.account.fullName})`,
    messageAr: body.slice(0, 200) || "مرفق جديد",
    messageEn: "New portal message",
    targetTab: "customers",
    targetEntityType: refs.requestId ? "ClientGoodsRequest" : "ClientPortalAccount",
    targetEntityId: refs.requestId || ctx.account.id,
  }).catch(() => null);
  return { message: serializeThreadMessage(msg, "CLIENT") };
}

interface OfferCardLine {
  lineId: string;
  proposedUnitPrice?: number;
  proposedQty?: number;
}

async function postSystemThreadMessageTx(
  tx: Tx,
  params: {
    tenantSlug: string;
    clientAccountId: string;
    requestId?: string | null;
    returnRequestId?: string | null;
    body: string;
  }
) {
  await tx.clientPortalThreadMessage.create({
    data: {
      tenantSlug: params.tenantSlug,
      clientAccountId: params.clientAccountId,
      requestId: params.requestId || null,
      returnRequestId: params.returnRequestId || null,
      contextType: params.returnRequestId ? "RETURN" : params.requestId ? "ORDER" : "GENERAL",
      senderType: "SYSTEM",
      senderName: "النظام",
      messageType: "STATUS",
      body: params.body,
      readByClientAt: new Date(),
    },
  });
}

export async function respondToThreadOffer(
  ctx: PortalClientContext,
  input: { messageId: string; decision: string; note?: string }
) {
  await ensurePortalSchemaReady(ctx.tenantSlug);
  const decision = String(input.decision || "").trim().toUpperCase();
  if (decision !== "ACCEPT" && decision !== "REJECT") {
    throw new PortalTradeError("INVALID_DECISION", "القرار يجب أن يكون قبول أو رفض", 400);
  }
  const msg = await prisma.clientPortalThreadMessage.findFirst({
    where: { id: String(input.messageId || ""), tenantSlug: ctx.tenantSlug, clientAccountId: ctx.account.id },
  });
  if (!msg || msg.messageType !== "OFFER_CARD") {
    throw new PortalTradeError("NOT_FOUND", "بطاقة العرض غير موجودة ضمن حسابك", 404);
  }
  if (msg.offerStatus !== "PENDING") {
    throw new PortalTradeError("OFFER_ALREADY_RESOLVED", "تم الرد على هذا العرض مسبقاً", 409);
  }
  const offer = parseJsonObject(msg.offerJson);
  const now = new Date();

  const updatedMsg = await prisma.$transaction(async (tx) => {
    if (decision === "ACCEPT" && msg.requestId) {
      const req = await tx.clientGoodsRequest.findFirst({
        where: { id: msg.requestId, tenantSlug: ctx.tenantSlug, clientAccountId: ctx.account.id },
        include: { lines: true },
      });
      if (!req) throw new PortalTradeError("NOT_FOUND", "الطلب المرتبط غير موجود", 404);
      const lc = deriveClientLifecycleStatus(req);
      if (lc !== "submitted" && lc !== "under_review") {
        throw new PortalTradeError(
          "OFFER_NO_LONGER_APPLICABLE",
          "لم يعد العرض قابلاً للتطبيق بعد تغير حالة الطلب",
          409
        );
      }
      const lines = Array.isArray(offer.lines) ? (offer.lines as OfferCardLine[]) : [];
      for (const ol of lines) {
        const line = req.lines.find((l) => l.id === ol.lineId);
        if (!line) continue;
        const qty =
          ol.proposedQty !== undefined && Number(ol.proposedQty) > 0
            ? round4Decimal(Number(ol.proposedQty))
            : toDecimalNumber(line.requestedQty, 0);
        const price =
          ol.proposedUnitPrice !== undefined && Number(ol.proposedUnitPrice) >= 0
            ? round2Decimal(Number(ol.proposedUnitPrice))
            : toDecimalNumber(line.unitPrice, 0);
        await tx.clientGoodsRequestLine.update({
          where: { id: line.id },
          data: {
            requestedQty: qty,
            unitPrice: price,
            lineTotal: dMul(qty, price, 2),
          },
        });
      }
      const fresh = await tx.clientGoodsRequestLine.findMany({ where: { requestId: req.id } });
      const total = fresh.reduce((s, l) => dAdd(s, toDecimalNumber(l.lineTotal, 0), 2), 0);
      await tx.clientGoodsRequest.update({
        where: { id: req.id },
        data: {
          totalEstimated: total,
          clientResponseStatus: "CLIENT_APPROVED",
          clientRespondedAt: now,
        },
      });
    }
    const nextMsg = await tx.clientPortalThreadMessage.update({
      where: { id: msg.id },
      data: {
        offerStatus: decision === "ACCEPT" ? "ACCEPTED" : "REJECTED",
        offerRespondedAt: now,
        readByClientAt: msg.readByClientAt ?? now,
      },
    });
    await postSystemThreadMessageTx(tx, {
      tenantSlug: ctx.tenantSlug,
      clientAccountId: ctx.account.id,
      requestId: msg.requestId,
      returnRequestId: msg.returnRequestId,
      body:
        decision === "ACCEPT"
          ? `✅ قبل العميل العرض المقترح${input.note ? ` — ${cleanText(input.note, 300)}` : ""}`
          : `❌ رفض العميل العرض المقترح${input.note ? ` — ${cleanText(input.note, 300)}` : ""}`,
    });
    return nextMsg;
  });

  return {
    message: serializeThreadMessage(updatedMsg, "CLIENT"),
  };
}

export async function listStaffThreadMessages(params: {
  tenantSlug: string;
  requestId?: string | null;
  returnRequestId?: string | null;
  clientAccountId?: string | null;
}) {
  await ensurePortalSchemaReady(params.tenantSlug);
  if (!params.requestId && !params.returnRequestId && !params.clientAccountId) {
    const recent = await prisma.clientPortalThreadMessage.findMany({
      where: { tenantSlug: params.tenantSlug },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    const groups = new Map<
      string,
      {
        key: string;
        requestId: string | null;
        returnRequestId: string | null;
        clientAccountId: string;
        lastMessage: ReturnType<typeof serializeThreadMessage>;
        unreadFromClient: number;
        attachmentsCount: number;
      }
    >();
    for (const m of recent) {
      const key = m.requestId || m.returnRequestId || `client:${m.clientAccountId}`;
      const serialized = serializeThreadMessage(m, "STAFF");
      const g = groups.get(key);
      const unread = m.senderType === "CLIENT" && !m.readByStaffAt ? 1 : 0;
      const attCount = serialized.attachments.length;
      if (!g) {
        groups.set(key, {
          key,
          requestId: m.requestId,
          returnRequestId: m.returnRequestId,
          clientAccountId: m.clientAccountId,
          lastMessage: serialized,
          unreadFromClient: unread,
          attachmentsCount: attCount,
        });
      } else {
        g.unreadFromClient += unread;
        g.attachmentsCount += attCount;
      }
    }
    const list = Array.from(groups.values());
    const reqIds = list.map((x) => x.requestId).filter((x): x is string => Boolean(x));
    const cliIds = Array.from(new Set(list.map((x) => x.clientAccountId).filter(Boolean)));
    const [reqRows, cliRows] = await Promise.all([
      reqIds.length
        ? prisma.clientGoodsRequest.findMany({
            where: { id: { in: reqIds }, tenantSlug: params.tenantSlug },
            select: { id: true, requestNumber: true, status: true, reviewedAt: true },
          })
        : Promise.resolve([]),
      cliIds.length
        ? prisma.clientPortalAccount.findMany({
            where: { id: { in: cliIds }, tenantSlug: params.tenantSlug },
            select: { id: true, fullName: true, tradeName: true, phone: true },
          })
        : Promise.resolve([]),
    ]);
    const reqMap = new Map(reqRows.map((r) => [r.id, r]));
    const cliMap = new Map(cliRows.map((c) => [c.id, c]));

    return {
      threads: list.map((g) => {
        const rq = g.requestId ? reqMap.get(g.requestId) : null;
        const cl = cliMap.get(g.clientAccountId);
        const lc = rq ? deriveClientLifecycleStatus(rq) : null;
        return {
          ...g,
          requestNumber: rq?.requestNumber || null,
          returnNumber: null,
          lifecycleStatus: lc,
          lifecycleLabelAr: lc ? CLIENT_LIFECYCLE_LABELS_AR[lc] : null,
          clientName: cl?.tradeName || cl?.fullName || "عميل البوابة",
          clientPhone: cl?.phone || null,
        };
      }),
      messages: [],
      attachmentsSummary: [],
      threadContext: null,
    };
  }

  const rows = await prisma.clientPortalThreadMessage.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      ...(params.requestId ? { requestId: params.requestId } : {}),
      ...(params.returnRequestId ? { returnRequestId: params.returnRequestId } : {}),
      ...(params.clientAccountId && !params.requestId && !params.returnRequestId
        ? { clientAccountId: params.clientAccountId }
        : {}),
    },
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  const unreadIds = rows.filter((m) => m.senderType === "CLIENT" && !m.readByStaffAt).map((m) => m.id);
  if (unreadIds.length) {
    await prisma.clientPortalThreadMessage.updateMany({
      where: { id: { in: unreadIds }, tenantSlug: params.tenantSlug },
      data: { readByStaffAt: new Date() },
    });
  }
  const serialized = rows.map((m) => serializeThreadMessage(m, "STAFF"));
  const threadContext = await buildThreadContextSummary({
    tenantSlug: params.tenantSlug,
    requestId: params.requestId || rows[0]?.requestId || null,
    returnRequestId: params.returnRequestId || rows[0]?.returnRequestId || null,
    clientAccountId: params.clientAccountId || rows[0]?.clientAccountId || null,
  });
  return {
    threads: [],
    messages: serialized,
    attachmentsSummary: collectThreadAttachments(serialized),
    threadContext,
  };
}

export async function postStaffThreadMessage(params: {
  tenantSlug: string;
  actor: { userId?: string | null; userDisplay: string };
  requestId?: string | null;
  returnRequestId?: string | null;
  clientAccountId?: string | null;
  body?: string;
  attachments?: unknown;
  meta?: ThreadMessageMetaInput | null;
  offer?: { lines?: OfferCardLine[]; note?: string } | null;
}) {
  await ensurePortalSchemaReady(params.tenantSlug);
  const body = cleanMultiline(params.body, 2000);
  const attachments = normalizeAttachments(params.attachments);
  const cleanMeta = normalizeMessageMeta(params.meta);
  let clientAccountId = params.clientAccountId || null;
  let requestId: string | null = null;
  const returnRequestId: string | null = params.returnRequestId || null;
  let requestLineIds = new Set<string>();

  if (params.requestId) {
    const req = await prisma.clientGoodsRequest.findFirst({
      where: { id: params.requestId, tenantSlug: params.tenantSlug },
      include: { lines: { select: { id: true } } },
    });
    if (!req) throw new PortalTradeError("NOT_FOUND", "الطلب غير موجود ضمن نطاق المنشأة", 404);
    clientAccountId = req.clientAccountId;
    requestId = req.id;
    requestLineIds = new Set(req.lines.map((l) => l.id));
  } else if (clientAccountId) {
    const acc = await prisma.clientPortalAccount.findFirst({
      where: { id: clientAccountId, tenantSlug: params.tenantSlug },
      select: { id: true },
    });
    if (!acc) throw new PortalTradeError("NOT_FOUND", "العميل غير موجود ضمن نطاق المنشأة", 404);
  } else {
    throw new PortalTradeError("MISSING_CONTEXT", "يرجى تحديد الطلب أو العميل للمراسلة", 400);
  }

  let offerJson: string | null = null;
  if (params.offer) {
    if (!requestId) throw new PortalTradeError("OFFER_REQUIRES_ORDER", "بطاقة العرض يجب أن ترتبط بطلب", 400);
    const lines = (Array.isArray(params.offer.lines) ? params.offer.lines : []).filter((l) =>
      requestLineIds.has(String(l.lineId))
    );
    if (lines.length === 0) {
      throw new PortalTradeError("OFFER_LINES_REQUIRED", "يرجى تحديد سطر واحد على الأقل في العرض", 400);
    }
    for (const l of lines) {
      if (l.proposedUnitPrice !== undefined && !(Number(l.proposedUnitPrice) >= 0)) {
        throw new PortalTradeError("INVALID_PRICE", "السعر المقترح غير صالح", 400);
      }
      if (l.proposedQty !== undefined && !(Number(l.proposedQty) > 0)) {
        throw new PortalTradeError("INVALID_ORDER_QTY", "الكمية المقترحة غير صالحة", 400);
      }
    }
    offerJson = JSON.stringify({ lines, note: cleanText(params.offer.note, 500) });
  }
  if (!body && !offerJson && attachments.length === 0) {
    throw new PortalTradeError("EMPTY_MESSAGE", "يرجى كتابة نص الرسالة", 400);
  }

  const msg = await prisma.clientPortalThreadMessage.create({
    data: {
      tenantSlug: params.tenantSlug,
      clientAccountId: clientAccountId!,
      requestId,
      returnRequestId,
      contextType: returnRequestId ? "RETURN" : requestId ? "ORDER" : "GENERAL",
      senderType: "STAFF",
      senderId: params.actor.userId ?? null,
      senderName: params.actor.userDisplay || "فريق المنشأة",
      messageType: offerJson ? "OFFER_CARD" : "TEXT",
      body: body || (offerJson ? "عرض سعر / كمية مقترح للمراجعة" : "📎 مرفق"),
      attachmentsJson: JSON.stringify(attachments),
      offerJson: offerJson || (cleanMeta ? JSON.stringify({ meta: cleanMeta }) : null),
      offerStatus: offerJson ? "PENDING" : null,
      readByStaffAt: new Date(),
    },
  });
  return { message: serializeThreadMessage(msg, "STAFF") };
}

export type ThreadSpreadsheetImportTarget = "ORDER" | "RETURN" | "BILLING_DEDUCTION";

async function loadThreadAttachmentForSpreadsheetImport(params: {
  tenantSlug: string;
  messageId: string;
  attachmentUrl: string;
  importTarget: ThreadSpreadsheetImportTarget;
  requestId?: string | null;
}) {
  await ensurePortalSchemaReady(params.tenantSlug);
  const msg = await prisma.clientPortalThreadMessage.findFirst({
    where: { id: String(params.messageId || "").trim(), tenantSlug: params.tenantSlug },
  });
  if (!msg) {
    throw new PortalTradeError("NOT_FOUND", "الرسالة المرجعية غير موجودة ضمن نطاق المنشأة", 404);
  }
  const msgAttachments = parseJsonArray<PortalAttachmentRef>(msg.attachmentsJson);
  const cleanTargetUrl = String(params.attachmentUrl || "").trim().split("?")[0];
  const att = msgAttachments.find((a) => a.url.split("?")[0] === cleanTargetUrl);
  if (!att) {
    throw new PortalTradeError("ATTACHMENT_NOT_FOUND", "المرفق غير مرتبط بهذه الرسالة", 404);
  }
  if (inferThreadAttachmentKind(att.name, att.mimeType) !== "spreadsheet") {
    throw new PortalTradeError(
      "INVALID_SPREADSHEET",
      "الاستيراد المباشر يدعم ملفات Excel (.xlsx) و CSV فقط",
      400
    );
  }

  const loaded = readTenantThreadAttachmentByUrl(params.tenantSlug, att.url);
  if (!loaded) {
    throw new PortalTradeError(
      "ATTACHMENT_NOT_FOUND",
      "تعذر العثور على ملف الجدول في مساحة تخزين المنشأة",
      404
    );
  }

  const items = await prisma.inventoryItem.findMany({
    where: { isActive: true },
    select: {
      id: true,
      sku: true,
      nameAr: true,
      nameEn: true,
      wholesalePrice: true,
      retailPrice: true,
      baseUnit: { select: { code: true, nameAr: true } },
      conversions: {
        select: {
          unit: { select: { code: true } },
          sellPrice: true,
        },
      },
    },
    take: 500,
  });

  const catalogSources: CatalogItemMatchSource[] = items.map((it) => {
    const unitPrices: Record<string, number> = {};
    const baseSell = toDecimalNumber(it.wholesalePrice, 0) || toDecimalNumber(it.retailPrice, 0);
    if (it.baseUnit?.code && baseSell > 0) {
      unitPrices[it.baseUnit.code.toUpperCase()] = baseSell;
    }
    for (const conv of it.conversions) {
      const convPrice = toDecimalNumber(conv.sellPrice, 0);
      if (conv.unit?.code && convPrice > 0) {
        unitPrices[conv.unit.code.toUpperCase()] = convPrice;
      }
    }
    return {
      id: it.id,
      sku: it.sku,
      nameAr: it.nameAr,
      nameEn: it.nameEn,
      unitPrice: baseSell,
      unitPrices,
    };
  });

  const parsed = parseBulkOrderFileBuffer(loaded.buffer, att.name, { catalogItems: catalogSources });
  const skuById = new Map(items.map((c) => [c.id, c.sku]));
  const effectiveRequestId = String(params.requestId || msg.requestId || "").trim() || null;

  return { msg, att, parsed, skuById, effectiveRequestId };
}

export async function previewThreadSpreadsheetImport(params: {
  tenantSlug: string;
  messageId: string;
  attachmentUrl: string;
  importTarget?: string;
  requestId?: string | null;
}) {
  const rawTarget = String(params.importTarget || "ORDER").trim().toUpperCase();
  const importTarget: ThreadSpreadsheetImportTarget =
    rawTarget === "RETURN" || rawTarget === "BILLING_DEDUCTION" ? rawTarget : "ORDER";

  const { msg, att, parsed, skuById, effectiveRequestId } =
    await loadThreadAttachmentForSpreadsheetImport({
      tenantSlug: params.tenantSlug,
      messageId: params.messageId,
      attachmentUrl: params.attachmentUrl,
      importTarget,
      requestId: params.requestId,
    });

  return {
    fileName: att.name,
    importTarget,
    clientAccountId: msg.clientAccountId,
    requestId: effectiveRequestId,
    validRowsCount: parsed.validRowsCount,
    warningRowsCount: parsed.warningRowsCount,
    errorRowsCount: parsed.errorRowsCount,
    estimatedTotal: parsed.estimatedOrderTotal,
    rows: parsed.rows.map((r) => ({
      rowIndex: r.rowIndex,
      sku: r.itemId ? skuById.get(r.itemId) || null : null,
      itemId: r.itemId || null,
      itemTitle: r.itemTitle,
      requestedQty: r.requestedQty,
      unitCode: r.unitCode,
      unitLabel: r.displayUnitLabel,
      unitPrice: r.unitPrice,
      lineTotal: r.lineTotal,
      notes: r.notes,
      matchedFromCatalog: r.matchedFromCatalog,
      needsPriceConfirmation: r.needsPriceConfirmation,
      rowError: r.rowError,
    })),
  };
}

export async function commitThreadSpreadsheetImport(params: {
  tenantSlug: string;
  actor: { userId?: string | null; userDisplay: string };
  messageId: string;
  attachmentUrl: string;
  importTarget?: string;
  orderMode?: string;
  requestId?: string | null;
  reasonCode?: string;
  settlementPreference?: string;
  reasonNote?: string;
  fulfillmentPreference?: string;
  pickupLocation?: string;
  deliveryAddress?: string;
}) {
  const { msg, att, parsed } = await loadThreadAttachmentForSpreadsheetImport({
    tenantSlug: params.tenantSlug,
    messageId: params.messageId,
    attachmentUrl: params.attachmentUrl,
    importTarget: "ORDER",
    requestId: params.requestId,
  });

  const validRows = parsed.rows.filter((r) => !r.rowError && r.requestedQty > 0);
  if (validRows.length === 0) {
    throw new PortalTradeError("EMPTY_SPREADSHEET", "لم يتم العثور على صفوف صالحة للاستيراد في الملف", 400);
  }

  const acc = await prisma.clientPortalAccount.findFirst({
    where: { id: msg.clientAccountId, tenantSlug: params.tenantSlug },
  });
  if (!acc) {
    throw new PortalTradeError("NOT_FOUND", "حساب العميل غير موجود ضمن نطاق المنشأة", 404);
  }

  const isDraft = String(params.orderMode || "UNDER_REVIEW").trim().toUpperCase() === "DRAFT";
  const pref = String(params.fulfillmentPreference || "branch_pickup").trim() === "delivery" ? "delivery" : "branch_pickup";
  const addr = pref === "delivery" ? cleanText(params.deliveryAddress, 300) || "توصيل حسب الاتفاق" : null;
  const pickup =
    pref === "branch_pickup"
      ? cleanText(params.pickupLocation, 200) || acc.preferredPickup || "السوق / الفرع الرئيسي"
      : `توصيل: ${addr}`;
  const requestNumber = `CREQ-${ymdCompact()}-${randomSuffix()}${randomSuffix()}`;
  const now = new Date();
  const totalEstimated = validRows.reduce((s, r) => dAdd(s, r.lineTotal, 2), 0);

  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.clientGoodsRequest.create({
      data: {
        tenantSlug: params.tenantSlug,
        requestNumber,
        clientAccountId: acc.id,
        customerId: acc.customerId,
        sectorType: "COMMERCIAL",
        submissionType: "catalog_order",
        status: isDraft ? "DRAFT" : "PENDING_REVIEW",
        reviewedAt: isDraft ? null : now,
        reviewedByName: isDraft ? null : params.actor.userDisplay,
        pickupType: pref === "delivery" ? "OTHER" : "BRANCH",
        pickupLocation: pickup,
        pickupNotes: `مستورد من جدول المحادثة: ${att.name}`,
        customDataJson: JSON.stringify({
          portalChannel: "thread_spreadsheet_import",
          sourceMessageId: msg.id,
          sourceFileName: att.name,
        }),
        totalEstimated,
        totalConfirmed: 0,
        currency: "YER",
        lines: {
          create: validRows.map((r, idx) => ({
            lineOrder: idx + 1,
            itemId: r.itemId || null,
            itemTitle: r.itemTitle,
            requestedQty: r.requestedQty,
            unitCode: r.unitCode || "CARTON",
            unitLabel: r.unitLabel || r.displayUnitLabel || "كرتون",
            customUnitLabel: r.customUnitLabel || null,
            unitPrice: r.unitPrice,
            lineTotal: r.lineTotal,
            saleMode: "BULK",
            notes: r.notes || null,
          })),
        },
      },
      select: { id: true, requestNumber: true },
    });

    await postSystemThreadMessageTx(tx, {
      tenantSlug: params.tenantSlug,
      clientAccountId: acc.id,
      requestId: row.id,
      body: `📄 تم استيراد جدول البيانات (${att.name}) وإنشاء الطلب رقم ${row.requestNumber}`,
    });

    return row;
  });

  return { order: created };
}
