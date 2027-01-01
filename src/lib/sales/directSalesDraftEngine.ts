import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { postCustomerReceipt, postSalesInvoice } from "@/lib/accounting/ledgerService";
import { resolveDirectSaleCustomerPolicyTx } from "@/lib/sales/walkInCustomerPolicy";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";

const DRAFT_META_MARKER = "[[UAS_DRAFT_META:";
const DRAFT_META_END = "]]";

export interface DraftSoftHoldLine {
  itemId: string;
  warehouseId: string;
  baseQty: number;
  label?: string;
}

export interface DraftSoftHoldMeta {
  holdEnabled: boolean;
  expiresAtIso: string | null;
  releasedAtIso?: string | null;
  lines: DraftSoftHoldLine[];
}

export interface DirectSalesDraftLineInput {
  itemId?: string | null;
  warehouseId?: string | null;
  unitId?: string | null;
  description: string;
  quantity: number;
  unitPrice: number;
  unitLabel?: string | null;
  grade?: string | null;
}

export interface DirectSalesDraftMetadata {
  version: 1;
  harvest?: string | null;
  grade?: string | null;
  dailyBatchLabel?: string | null;
  salesOfficerTitle?: string | null;
  paymentMode?: "CASH" | "CREDIT" | "SPLIT";
  paidNow?: number;
  tenderedCash?: number | null;
  softHold?: DraftSoftHoldMeta | null;
  userNotes?: string | null;
  updatedAtIso: string;
}

export interface DirectSalesDraftSummary {
  id: string;
  invoiceNumber: string;
  status: string;
  tenantSlug: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  projectId: string;
  projectName: string | null;
  subProjectId: string | null;
  harvestCycleId: string | null;
  harvestName: string | null;
  dailyBatchLabel: string | null;
  salesOfficerTitle: string | null;
  currency: string;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
  notes: string | null;
  meta: DirectSalesDraftMetadata | null;
  softHoldActive: boolean;
  softHoldExpiresAt: string | null;
  items: Array<{
    id: string;
    itemId: string | null;
    warehouseId: string | null;
    unitId: string | null;
    description: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  createdAt: string;
}

export function encodeNotesWithDraftMeta(
  userNotes: string | null | undefined,
  meta: DirectSalesDraftMetadata
): string {
  const cleanNotes = String(userNotes || "").trim();
  const payload = JSON.stringify({ ...meta, userNotes: cleanNotes || null });
  return cleanNotes
    ? `${cleanNotes}\n${DRAFT_META_MARKER}${payload}${DRAFT_META_END}`
    : `${DRAFT_META_MARKER}${payload}${DRAFT_META_END}`;
}

export function parseDirectSalesDraftMeta(
  raw: string | null | undefined
): DirectSalesDraftMetadata | null {
  if (!raw) return null;
  const start = raw.indexOf(DRAFT_META_MARKER);
  if (start === -1) return null;
  const jsonStart = start + DRAFT_META_MARKER.length;
  const end = raw.indexOf(DRAFT_META_END, jsonStart);
  if (end === -1) return null;
  try {
    const parsed = JSON.parse(raw.slice(jsonStart, end)) as Partial<DirectSalesDraftMetadata>;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      version: 1,
      harvest: parsed.harvest ?? null,
      grade: parsed.grade ?? null,
      dailyBatchLabel: parsed.dailyBatchLabel ?? null,
      salesOfficerTitle: parsed.salesOfficerTitle ?? null,
      paymentMode:
        parsed.paymentMode === "CREDIT" || parsed.paymentMode === "SPLIT"
          ? parsed.paymentMode
          : "CASH",
      paidNow: Number(parsed.paidNow) || 0,
      tenderedCash:
        parsed.tenderedCash !== null && parsed.tenderedCash !== undefined
          ? Number(parsed.tenderedCash)
          : null,
      softHold: parsed.softHold ?? null,
      userNotes: parsed.userNotes ?? null,
      updatedAtIso: parsed.updatedAtIso || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function stripDraftMetaFromNotes(raw: string | null | undefined): string {
  if (!raw) return "";
  const start = raw.indexOf(DRAFT_META_MARKER);
  if (start === -1) return raw.trim();
  return raw.slice(0, start).trim();
}

export function computeTenderedCashSummary(params: {
  totalAmount: number;
  paidNow: number;
  tenderedCash?: number | null;
}) {
  const total = Math.max(0, Number(params.totalAmount) || 0);
  const dueNow = Math.max(0, Math.min(total, Number(params.paidNow) || 0));
  const tendered =
    params.tenderedCash !== null && params.tenderedCash !== undefined
      ? Math.max(0, Number(params.tenderedCash) || 0)
      : null;
  const changeDue = tendered !== null ? Math.max(0, tendered - dueNow) : 0;
  const shortfall = tendered !== null ? Math.max(0, dueNow - tendered) : 0;
  return { total, dueNow, tendered, changeDue, shortfall };
}

function toDraftSummary(row: {
  id: string;
  invoiceNumber: string;
  status: string;
  tenantSlug: string;
  customerId: string;
  projectId: string;
  subProjectId: string | null;
  harvestCycleId: string | null;
  dailyBatchLabel: string | null;
  salesOfficerTitle: string | null;
  currency: string;
  totalAmount: Prisma.Decimal | number;
  paidAmount: Prisma.Decimal | number;
  balanceDue: Prisma.Decimal | number;
  notes: string | null;
  createdAt: Date;
  customer?: { nameAr: string; phone: string | null } | null;
  project?: { nameAr: string } | null;
  harvestCycle?: { name: string } | null;
  items: Array<{
    id: string;
    itemId: string | null;
    warehouseId: string | null;
    unitId: string | null;
    description: string;
    quantity: Prisma.Decimal | number;
    unitPrice: Prisma.Decimal | number;
    totalAmount: Prisma.Decimal | number;
  }>;
}): DirectSalesDraftSummary {
  const meta = parseDirectSalesDraftMeta(row.notes);
  const hold = meta?.softHold;
  const nowMs = Date.now();
  const expiresMs = hold?.expiresAtIso ? Date.parse(hold.expiresAtIso) : NaN;
  const softHoldActive = Boolean(
    hold?.holdEnabled &&
      !hold.releasedAtIso &&
      Number.isFinite(expiresMs) &&
      expiresMs > nowMs
  );

  return {
    id: row.id,
    invoiceNumber: row.invoiceNumber,
    status: row.status,
    tenantSlug: row.tenantSlug,
    customerId: row.customerId,
    customerName: row.customer?.nameAr || "عميل نقدي حضوري",
    customerPhone: row.customer?.phone ?? null,
    projectId: row.projectId,
    projectName: row.project?.nameAr ?? null,
    subProjectId: row.subProjectId,
    harvestCycleId: row.harvestCycleId,
    harvestName: row.harvestCycle?.name ?? meta?.harvest ?? null,
    dailyBatchLabel: row.dailyBatchLabel ?? meta?.dailyBatchLabel ?? null,
    salesOfficerTitle: row.salesOfficerTitle ?? meta?.salesOfficerTitle ?? null,
    currency: row.currency,
    totalAmount: Number(row.totalAmount),
    paidAmount: Number(row.paidAmount),
    balanceDue: Number(row.balanceDue),
    notes: stripDraftMetaFromNotes(row.notes) || null,
    meta,
    softHoldActive,
    softHoldExpiresAt: hold?.expiresAtIso ?? null,
    items: row.items.map((it) => ({
      id: it.id,
      itemId: it.itemId,
      warehouseId: it.warehouseId,
      unitId: it.unitId,
      description: it.description,
      quantity: Number(it.quantity),
      unitPrice: Number(it.unitPrice),
      lineTotal: Number(it.totalAmount),
    })),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function releaseExpiredDraftSoftHoldsTx(
  tx: Prisma.TransactionClient,
  tenantSlug?: string
): Promise<{ releasedCount: number; releasedDraftIds: string[] }> {
  const scopeSlug = tenantSlug || getActiveTenantSlug() || "default";
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const drafts = await tx.salesInvoice.findMany({
    where: {
      tenantSlug: scopeSlug,
      status: "DRAFT",
      notes: { contains: DRAFT_META_MARKER },
    },
    select: { id: true, notes: true },
  });

  const releasedDraftIds: string[] = [];
  for (const d of drafts) {
    const meta = parseDirectSalesDraftMeta(d.notes);
    const hold = meta?.softHold;
    if (!meta || !hold?.holdEnabled || hold.releasedAtIso) continue;
    const expMs = hold.expiresAtIso ? Date.parse(hold.expiresAtIso) : NaN;
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      const updatedMeta: DirectSalesDraftMetadata = {
        ...meta,
        softHold: { ...hold, holdEnabled: false, releasedAtIso: nowIso },
        updatedAtIso: nowIso,
      };
      await tx.salesInvoice.update({
        where: { id: d.id },
        data: { notes: encodeNotesWithDraftMeta(meta.userNotes, updatedMeta) },
      });
      releasedDraftIds.push(d.id);
    }
  }
  return { releasedCount: releasedDraftIds.length, releasedDraftIds };
}

export async function saveDraftSalesInvoice(params: {
  draftId?: string | null;
  projectId: string;
  subProjectId?: string | null;
  harvestCycleId?: string | null;
  harvest?: string | null;
  grade?: string | null;
  customerId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  currency?: string;
  dailyBatchLabel?: string | null;
  salesOfficerId?: string | null;
  salesOfficerTitle?: string | null;
  paymentMode?: "CASH" | "CREDIT" | "SPLIT";
  paidNow?: number;
  tenderedCash?: number | null;
  notes?: string | null;
  holdTtlMinutes?: number;
  enableSoftHold?: boolean;
  items: DirectSalesDraftLineInput[];
  actor: {
    userId?: string | null;
    userRole: string;
    userDisplay?: string;
  };
}): Promise<DirectSalesDraftSummary> {
  const tenantSlug = getActiveTenantSlug() || "default";
  const currency = String(params.currency || "YER").toUpperCase();
  const parsedItems = (params.items || [])
    .map((it) => {
      const qty = Math.max(0, Number(it.quantity) || 0) || 1;
      const price = Math.max(0, Number(it.unitPrice) || 0);
      const total = qty * price;
      return {
        description: String(it.description || "علاقية / صنف زراعي").trim(),
        quantity: qty,
        unitPrice: price,
        netAmount: total,
        totalAmount: total,
        itemId: it.itemId ? String(it.itemId).trim() : null,
        warehouseId: it.warehouseId ? String(it.warehouseId).trim() : null,
        unitId: it.unitId ? String(it.unitId).trim() : null,
      };
    })
    .filter((it) => it.description.length > 0);

  const totalAmount = parsedItems.reduce((s, it) => s + it.totalAmount, 0);
  const ttlMinutes = Math.max(0, Math.min(240, Number(params.holdTtlMinutes) || 0));
  const softHoldLines: DraftSoftHoldLine[] = params.enableSoftHold
    ? parsedItems
        .filter((it) => it.itemId && it.warehouseId)
        .map((it) => ({
          itemId: it.itemId as string,
          warehouseId: it.warehouseId as string,
          baseQty: it.quantity,
          label: it.description,
        }))
    : [];

  const meta: DirectSalesDraftMetadata = {
    version: 1,
    harvest: params.harvest ?? null,
    grade: params.grade ?? null,
    dailyBatchLabel: params.dailyBatchLabel ?? null,
    salesOfficerTitle: params.salesOfficerTitle ?? params.actor.userDisplay ?? "مسؤول المبيعات",
    paymentMode: params.paymentMode || "CASH",
    paidNow: Number(params.paidNow) || 0,
    tenderedCash: params.tenderedCash ?? null,
    softHold:
      params.enableSoftHold && ttlMinutes > 0
        ? {
            holdEnabled: true,
            expiresAtIso: new Date(Date.now() + ttlMinutes * 60_000).toISOString(),
            releasedAtIso: null,
            lines: softHoldLines,
          }
        : null,
    userNotes: params.notes ?? null,
    updatedAtIso: new Date().toISOString(),
  };

  const encodedNotes = encodeNotesWithDraftMeta(params.notes, meta);

  const saved = await prisma.$transaction(async (tx) => {
    let customerId = String(params.customerId || "").trim();
    if (!customerId) {
      const policy = await resolveDirectSaleCustomerPolicyTx(tx, {
        customerName: params.customerName ? String(params.customerName).trim() : null,
        customerPhone: params.customerPhone ? String(params.customerPhone).trim() : null,
        isWalkIn: true,
        totalAmount,
        paidAmount: totalAmount,
        paymentMode: "CASH",
        actor: {
          userId: params.actor.userId ?? null,
          userRole: params.actor.userRole,
          userDisplay: params.actor.userDisplay || "مسؤول المبيعات",
        },
      });
      customerId = policy.customer.id;
    }

    if (params.draftId) {
      const found = await tx.salesInvoice.findFirst({
        where: { id: params.draftId, tenantSlug, status: "DRAFT" },
      });
      if (found) {
        await tx.salesInvoiceItem.deleteMany({ where: { invoiceId: found.id } });
        return tx.salesInvoice.update({
          where: { id: found.id },
          data: {
            customerId,
            projectId: params.projectId,
            subProjectId: params.subProjectId ?? null,
            harvestCycleId: params.harvestCycleId ?? null,
            dailyBatchLabel: params.dailyBatchLabel ?? null,
            salesOfficerTitle: meta.salesOfficerTitle,
            currency,
            currencyCode: currency,
            subTotal: totalAmount,
            totalAmount,
            balanceDue: totalAmount,
            notes: encodedNotes,
            items: { create: parsedItems },
          },
          include: {
            items: true,
            customer: { select: { nameAr: true, phone: true } },
            project: { select: { nameAr: true } },
            harvestCycle: { select: { name: true } },
          },
        });
      }
    }

    const draftNumber = `DRF-${Date.now().toString(36).toUpperCase()}-${Math.floor(10 + Math.random() * 89)}`;
    return tx.salesInvoice.create({
      data: {
        tenantSlug,
        invoiceNumber: draftNumber,
        status: "DRAFT",
        documentStatus: "DRAFT",
        customerId,
        projectId: params.projectId,
        subProjectId: params.subProjectId ?? null,
        harvestCycleId: params.harvestCycleId ?? null,
        dailyBatchLabel: params.dailyBatchLabel ?? null,
        salesOfficerId: params.salesOfficerId ?? params.actor.userId ?? null,
        salesOfficerTitle: meta.salesOfficerTitle,
        currency,
        currencyCode: currency,
        subTotal: totalAmount,
        totalAmount,
        paidAmount: 0,
        balanceDue: totalAmount,
        notes: encodedNotes,
        items: { create: parsedItems },
      },
      include: {
        items: true,
        customer: { select: { nameAr: true, phone: true } },
        project: { select: { nameAr: true } },
        harvestCycle: { select: { name: true } },
      },
    });
  });

  return toDraftSummary(saved);
}

export async function listDraftSalesInvoices(params?: {
  projectId?: string | null;
  limit?: number;
}): Promise<DirectSalesDraftSummary[]> {
  const tenantSlug = getActiveTenantSlug() || "default";
  const take =
    params?.limit && Number.isFinite(params.limit) ? Math.min(Math.max(params.limit, 1), 200) : 100;

  const rows = await prisma.salesInvoice.findMany({
    take,
    where: {
      tenantSlug,
      status: "DRAFT",
      ...(params?.projectId && params.projectId !== "ALL" ? { projectId: params.projectId } : {}),
    },
    include: {
      items: true,
      customer: { select: { nameAr: true, phone: true } },
      project: { select: { nameAr: true } },
      harvestCycle: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return rows.map(toDraftSummary);
}

export async function getDraftSalesInvoice(draftId: string): Promise<DirectSalesDraftSummary | null> {
  const tenantSlug = getActiveTenantSlug() || "default";
  const row = await prisma.salesInvoice.findFirst({
    where: { id: draftId, tenantSlug, status: "DRAFT" },
    include: {
      items: true,
      customer: { select: { nameAr: true, phone: true } },
      project: { select: { nameAr: true } },
      harvestCycle: { select: { name: true } },
    },
  });
  return row ? toDraftSummary(row) : null;
}

export async function releaseDraftSoftHold(draftId: string): Promise<DirectSalesDraftSummary | null> {
  const tenantSlug = getActiveTenantSlug() || "default";
  return prisma.$transaction(async (tx) => {
    const existing = await tx.salesInvoice.findFirst({
      where: { id: draftId, tenantSlug, status: "DRAFT" },
      include: {
        items: true,
        customer: { select: { nameAr: true, phone: true } },
        project: { select: { nameAr: true } },
        harvestCycle: { select: { name: true } },
      },
    });
    if (!existing) return null;
    const meta = parseDirectSalesDraftMeta(existing.notes);
    if (!meta?.softHold) return toDraftSummary(existing);
    const updatedMeta: DirectSalesDraftMetadata = {
      ...meta,
      softHold: {
        ...meta.softHold,
        holdEnabled: false,
        releasedAtIso: new Date().toISOString(),
      },
      updatedAtIso: new Date().toISOString(),
    };
    const updated = await tx.salesInvoice.update({
      where: { id: existing.id },
      data: { notes: encodeNotesWithDraftMeta(meta.userNotes, updatedMeta) },
      include: {
        items: true,
        customer: { select: { nameAr: true, phone: true } },
        project: { select: { nameAr: true } },
        harvestCycle: { select: { name: true } },
      },
    });
    return toDraftSummary(updated);
  });
}

export async function deleteDraftSalesInvoice(draftId: string): Promise<boolean> {
  const tenantSlug = getActiveTenantSlug() || "default";
  return prisma.$transaction(async (tx) => {
    const existing = await tx.salesInvoice.findFirst({
      where: { id: draftId, tenantSlug, status: "DRAFT" },
      select: { id: true },
    });
    if (!existing) return false;
    await tx.salesInvoiceItem.deleteMany({ where: { invoiceId: existing.id } });
    await tx.salesInvoice.delete({ where: { id: existing.id } });
    return true;
  });
}

export async function convertDraftSalesInvoice(params: {
  draftId: string;
  paidAmount?: number;
  treasuryAccountId?: string | null;
  revenueAccountCode?: string | null;
  date?: string | Date;
  notes?: string | null;
  overrideCreditLimit?: boolean;
  actor: {
    userId?: string | null;
    userRole: string;
    userDisplay?: string;
  };
}) {
  const tenantSlug = getActiveTenantSlug() || "default";
  const draft = await prisma.salesInvoice.findFirst({
    where: { id: params.draftId, tenantSlug, status: "DRAFT" },
    include: { items: true },
  });
  if (!draft) {
    throw new Error("DRAFT_NOT_FOUND: المسودة غير موجودة أو تم تحويلها مسبقاً");
  }
  const amount = Number(draft.totalAmount);
  if (amount <= 0) {
    throw new Error("INVALID_DRAFT_TOTAL: قيمة المسودة يجب أن تكون أكبر من صفر");
  }

  const meta = parseDirectSalesDraftMeta(draft.notes);
  const cleanNotes =
    params.notes !== undefined
      ? params.notes
      : stripDraftMetaFromNotes(draft.notes) || undefined;
  const paidImmediate = Math.max(
    0,
    Math.min(
      amount,
      params.paidAmount !== undefined
        ? Number(params.paidAmount) || 0
        : Number(meta?.paidNow) || 0
    )
  );
  const saleDate = params.date ? new Date(params.date) : new Date();
  const canOverrideCredit =
    Boolean(params.overrideCreditLimit) &&
    (params.actor.userRole === "SUPER_ADMIN" || params.actor.userRole === "CHIEF_ACCOUNTANT");

  const posted = await postSalesInvoice({
    customerId: draft.customerId,
    projectId: draft.projectId,
    subProjectId: draft.subProjectId,
    harvestCycleId: draft.harvestCycleId,
    invoiceType: "INVOICE",
    items: draft.items.map((it) => ({
      description: it.description,
      quantity: Number(it.quantity),
      unitPrice: Number(it.unitPrice),
      itemId: it.itemId,
      warehouseId: it.warehouseId,
      unitId: it.unitId,
      taxCodeId: it.taxCodeId,
    })),
    amount,
    currency: draft.currency || "YER",
    date: saleDate,
    overrideCreditLimit: canOverrideCredit,
    creditPaidImmediate: paidImmediate,
    notes: cleanNotes || undefined,
    dailyBatchLabel: draft.dailyBatchLabel || undefined,
    salesOfficerId: draft.salesOfficerId || params.actor.userId || undefined,
    salesOfficerTitle: draft.salesOfficerTitle || params.actor.userDisplay || undefined,
    revenueAccountCode: params.revenueAccountCode || draft.revenueAccountCode || undefined,
    treasuryAccountId: params.treasuryAccountId || draft.treasuryAccountId || undefined,
    createdById: params.actor.userId ?? undefined,
  });

  if (paidImmediate > 0 && params.treasuryAccountId) {
    await postCustomerReceipt({
      customerId: draft.customerId,
      invoiceId: posted.invoice.id,
      projectId: draft.projectId,
      subProjectId: draft.subProjectId,
      treasuryId: params.treasuryAccountId,
      amount: paidImmediate,
      currency: draft.currency || "YER",
      date: saleDate,
      notes: `تحصيل عند تحويل المسودة ${draft.invoiceNumber}`,
      createdById: params.actor.userId ?? undefined,
    });
  }

  // Delete the converted draft so it never appears again in parked drafts
  await prisma.$transaction(async (tx) => {
    await tx.salesInvoiceItem.deleteMany({ where: { invoiceId: draft.id } });
    await tx.salesInvoice.delete({ where: { id: draft.id } });
  });

  return { ...posted, convertedFromDraftNumber: draft.invoiceNumber };
}
