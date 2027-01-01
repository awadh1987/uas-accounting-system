import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ensureCustomerWithAccountTx } from "@/lib/accounting/ledgerService";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { round2Decimal } from "@/lib/decimalMath";

export const WALKIN_CASH_GUEST_CODE = "WALKIN-CASH-GUEST";
export const WALKIN_CASH_GUEST_ACCOUNT_NAME = "عميل حضوري نقدي (سوق القات المباشر)";
export const WALKIN_CASH_GUEST_DEFAULT_LABEL = "عميل نقدي سريع";

export function normalizeWalkInPhone(raw?: string | null): string {
  const digits = String(raw || "")
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("00967")) return digits.slice(5);
  if (digits.startsWith("967") && digits.length >= 12) return digits.slice(3);
  if (digits.startsWith("0") && digits.length === 10) return digits.slice(1);
  return digits;
}

export function buildNormalizedPhoneVariants(rawPhone?: string | null): string[] {
  const base = normalizeWalkInPhone(rawPhone);
  if (!base) return [];
  const variants = new Set<string>([base]);
  if (base.length === 9 && base.startsWith("7")) {
    variants.add(`0${base}`);
    variants.add(`967${base}`);
    variants.add(`+967${base}`);
    variants.add(`00967${base}`);
  }
  return Array.from(variants);
}

export function isWalkInCashGuestIdentifier(raw?: {
  code?: string | null;
  name?: string | null;
}): boolean {
  const code = String(raw?.code || "").trim().toUpperCase();
  const name = String(raw?.name || "").trim();
  if (code === WALKIN_CASH_GUEST_CODE) return true;
  if (
    !name ||
    name === WALKIN_CASH_GUEST_ACCOUNT_NAME ||
    name === WALKIN_CASH_GUEST_DEFAULT_LABEL ||
    /^(?:عميل\s*نقدي|نقدي|walk-?in|cash\s*guest)$/i.test(name)
  ) {
    return true;
  }
  return false;
}

export async function ensureCanonicalWalkInCashGuestCustomerTx(
  tx: Prisma.TransactionClient,
  costCenterId?: string | null
) {
  const existingByCode = await tx.customer.findUnique({
    where: { code: WALKIN_CASH_GUEST_CODE },
  });
  if (existingByCode) return existingByCode;

  const created = await ensureCustomerWithAccountTx(tx, {
    name: WALKIN_CASH_GUEST_ACCOUNT_NAME,
    nameEn: "Walk-In Cash Guest (Direct Qat Market)",
    phone: "",
    costCenterId: costCenterId ?? null,
  });

  if (created.code !== WALKIN_CASH_GUEST_CODE) {
    return tx.customer.update({
      where: { id: created.id },
      data: { code: WALKIN_CASH_GUEST_CODE },
    });
  }
  return created;
}

export async function findExistingPermanentCustomersByPhoneTx(
  tx: Prisma.TransactionClient,
  rawPhone?: string | null
) {
  const variants = buildNormalizedPhoneVariants(rawPhone);
  if (variants.length === 0) return [];
  const rows = await tx.customer.findMany({
    where: {
      archivedAt: null,
      code: { not: WALKIN_CASH_GUEST_CODE },
      phone: { in: variants },
    },
    orderBy: { createdAt: "asc" },
    take: 5,
  });
  return rows;
}

export interface DirectSaleCustomerPolicyInput {
  customerId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  isWalkIn?: boolean;
  totalAmount: number;
  paidAmount: number;
  paymentMode?: "CASH" | "CREDIT" | "SPLIT";
  costCenterId?: string | null;
  actor?: {
    userId?: string | null;
    userDisplay: string;
    userRole: string;
  };
}

export interface DirectSaleCustomerPolicyResult {
  customer: Awaited<ReturnType<typeof ensureCustomerWithAccountTx>>;
  policyOutcome:
    | "EXPLICIT_PERMANENT"
    | "WALKIN_CASH_GUEST"
    | "CREDIT_MATCHED_EXISTING"
    | "CREDIT_AUTO_PROMOTED"
    | "NAMED_CUSTOMER";
  receiptBuyerName: string | null;
  receiptBuyerPhone: string | null;
  promotedToPermanent: boolean;
}

/**
 * Resolves customer policy for direct / harvest market sales:
 * - Fully paid CASH walk-in -> routes cleanly to canonical `WALKIN-CASH-GUEST` (keeping optional buyer name/phone on receipt).
 * - CREDIT (`آجل`) or SPLIT-deferred (`balanceDue > 0.005`) without a permanent customer ->
 *   matches existing permanent customer by phone or auto-promotes into a permanent Customer + Gen-6 AR account
 *   and logs `WALKIN_CREDIT_AUTO_PROMOTED` to `ImmutableAuditLog`.
 */
export async function resolveDirectSaleCustomerPolicyTx(
  tx: Prisma.TransactionClient,
  input: DirectSaleCustomerPolicyInput
): Promise<DirectSaleCustomerPolicyResult> {
  const total = round2Decimal(Math.max(0, input.totalAmount));
  const paid = round2Decimal(Math.max(0, input.paidAmount));
  const balanceDue = round2Decimal(Math.max(0, total - paid));
  const isDeferred =
    input.paymentMode === "CREDIT" ||
    input.paymentMode === "SPLIT" ||
    balanceDue > 0.005;

  const cleanName = String(input.customerName || "").trim();
  const cleanPhone = String(input.customerPhone || "").trim();
  const normPhone = normalizeWalkInPhone(cleanPhone);

  // 1) Explicit permanent customerId
  if (input.customerId) {
    const existing = await tx.customer.findUnique({ where: { id: input.customerId } });
    if (existing && existing.code !== WALKIN_CASH_GUEST_CODE) {
      return {
        customer: existing,
        policyOutcome: "EXPLICIT_PERMANENT",
        receiptBuyerName: cleanName || existing.nameAr,
        receiptBuyerPhone: cleanPhone || existing.phone || null,
        promotedToPermanent: false,
      };
    }
  }

  const wantsWalkIn =
    Boolean(input.isWalkIn) ||
    isWalkInCashGuestIdentifier({ name: cleanName });

  // 2) Fully paid CASH walk-in -> canonical WALKIN-CASH-GUEST
  if (!isDeferred && wantsWalkIn) {
    const guest = await ensureCanonicalWalkInCashGuestCustomerTx(tx, input.costCenterId);
    return {
      customer: guest,
      policyOutcome: "WALKIN_CASH_GUEST",
      receiptBuyerName:
        cleanName && !isWalkInCashGuestIdentifier({ name: cleanName }) ? cleanName : null,
      receiptBuyerPhone: cleanPhone || null,
      promotedToPermanent: false,
    };
  }

  // 3) CREDIT or SPLIT-deferred: MUST resolve or auto-promote a permanent AR customer
  if (isDeferred) {
    if (normPhone) {
      const matched = await findExistingPermanentCustomersByPhoneTx(tx, cleanPhone);
      if (matched.length > 0) {
        const picked = matched[0];
        if (input.actor) {
          await appendAuditLogTx(tx, {
            userId: input.actor.userId ?? null,
            userDisplay: input.actor.userDisplay,
            userRole: input.actor.userRole,
            actionType: "WALKIN_CREDIT_MATCHED_EXISTING_CUSTOMER",
            entityReference: `Customer:${picked.id}`,
            details: `مطابقة بيع آجل/مقسم (متبقي ${balanceDue}) مع العميل الدائم ${picked.nameAr} (${picked.code}) عبر رقم الجوال ${normPhone}`,
          });
        }
        return {
          customer: picked,
          policyOutcome: "CREDIT_MATCHED_EXISTING",
          receiptBuyerName: cleanName || picked.nameAr,
          receiptBuyerPhone: cleanPhone || picked.phone || null,
          promotedToPermanent: false,
        };
      }
    }

    if (!cleanName || isWalkInCashGuestIdentifier({ name: cleanName }) || normPhone.length < 7) {
      throw new Error(
        "CREDIT_REQUIRES_PERMANENT_CUSTOMER: البيع الآجل أو المقسم يتطلب اختيار عميل دائم أو إدخال اسم ورقم جوال المشتري للترقية التلقائية إلى حساب ذمم (112190xxx)."
      );
    }

    const promoted = await ensureCustomerWithAccountTx(tx, {
      name: cleanName,
      nameEn: cleanName,
      phone: normPhone,
      costCenterId: input.costCenterId ?? null,
    });

    if (input.actor) {
      await appendAuditLogTx(tx, {
        userId: input.actor.userId ?? null,
        userDisplay: input.actor.userDisplay,
        userRole: input.actor.userRole,
        actionType: "WALKIN_CREDIT_AUTO_PROMOTED",
        entityReference: `Customer:${promoted.id}`,
        details: `ترقية تلقائية لمشتري حضوري (${cleanName} / ${normPhone}) إلى عميل ذمم دائم (${promoted.code}) بسبب وجود رصيد آجل ${balanceDue}`,
      });
    }

    return {
      customer: promoted,
      policyOutcome: "CREDIT_AUTO_PROMOTED",
      receiptBuyerName: cleanName,
      receiptBuyerPhone: normPhone,
      promotedToPermanent: true,
    };
  }

  // 4) Fully paid named customer
  const named = await ensureCustomerWithAccountTx(tx, {
    name: cleanName,
    phone: cleanPhone || normPhone,
    costCenterId: input.costCenterId ?? null,
  });

  return {
    customer: named,
    policyOutcome: "NAMED_CUSTOMER",
    receiptBuyerName: cleanName,
    receiptBuyerPhone: cleanPhone || named.phone || null,
    promotedToPermanent: false,
  };
}

export async function promoteWalkInToPermanentCustomer(params: {
  fullName: string;
  phone: string;
  address?: string | null;
  costCenterId?: string | null;
  actor: {
    userId?: string | null;
    userDisplay: string;
    userRole: string;
  };
}) {
  const cleanName = String(params.fullName || "").trim();
  const normPhone = normalizeWalkInPhone(params.phone);
  if (!cleanName || isWalkInCashGuestIdentifier({ name: cleanName })) {
    throw new Error("يرجى إدخال الاسم الحقيقي للعميل الدائم");
  }
  if (normPhone.length < 7) {
    throw new Error("يرجى إدخال رقم جوال صالح للعميل الدائم");
  }

  return prisma.$transaction(async (tx) => {
    const existing = await findExistingPermanentCustomersByPhoneTx(tx, normPhone);
    if (existing.length > 0) return { customer: existing[0], created: false };

    const customer = await ensureCustomerWithAccountTx(tx, {
      name: cleanName,
      nameEn: cleanName,
      phone: normPhone,
      address: params.address || undefined,
      costCenterId: params.costCenterId ?? null,
    });

    await appendAuditLogTx(tx, {
      userId: params.actor.userId ?? null,
      userDisplay: params.actor.userDisplay,
      userRole: params.actor.userRole,
      actionType: "WALKIN_PROMOTED_TO_PERMANENT_CUSTOMER",
      entityReference: `Customer:${customer.id}`,
      details: `ترقية يدوية لمشتري حضوري إلى عميل دائم ${customer.nameAr} (${customer.code}) — جوال: ${normPhone}`,
    });

    return { customer, created: true };
  });
}
