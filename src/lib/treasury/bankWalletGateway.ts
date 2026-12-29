import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import {
  allocateLockedSequenceTx,
  getExchangeRateToYER,
  postJournalEntry,
} from "@/lib/accounting/ledgerService";
import { dAdd, dDiv, dMul, dSub } from "@/lib/decimalMath";
import { assertDateNotInClosedFiscalYear } from "@/lib/fiscalYearClosingEngine";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { getActiveTenantId } from "@/lib/tenant/tenantContext";
import { decryptGatewayCredentials } from "@/lib/treasury/gatewayCrypto";
import { safeOutboundFetch } from "@/lib/security/safeOutboundFetch";
import { escapeCsvCell, sanitizeSpreadsheetRows } from "@/lib/security/csvFormulaGuard";
import type {
  BankPayoutPayload,
  BankPayoutResult,
  GatewayProvider,
  UasBankPaymentDispatch,
} from "@/types/uas";
import * as XLSX from "xlsx";
import { resolveExportSignature, type ExportActorMeta } from "@/lib/uiFormatters";

// ---------------------------------------------------------------------------
// Provider Constants & Sandbox Simulation Identifiers
// ---------------------------------------------------------------------------
export const SUPPORTED_GATEWAY_PROVIDERS: GatewayProvider[] = [
  "MANUAL",
  "KURAIMI_API",
  "JAWALI_API",
  "JEEB_API",
  "ONECASH_API",
  "FLOOSAK_API",
  "CUSTOM_WEBHOOK",
];

export const PROVIDER_LABELS: Record<GatewayProvider, { ar: string; en: string; prefix: string }> = {
  MANUAL: { ar: "يدوي / تحويل بنكي تقليدي", en: "Manual Bank Transfer", prefix: "MAN" },
  KURAIMI_API: { ar: "بنك الكريمي (Kuraimi Express)", en: "Kuraimi Express API", prefix: "KRM" },
  JAWALI_API: { ar: "محفظة جوالي (Jawali / WeCash)", en: "Jawali Wallet API", prefix: "JWL" },
  JEEB_API: { ar: "محفظة جيب (Jeeb / CAC Bank)", en: "Jeeb Wallet API", prefix: "JEB" },
  ONECASH_API: { ar: "محفظة ون كاش (OneCash)", en: "OneCash Wallet API", prefix: "ONE" },
  FLOOSAK_API: { ar: "محفظة فلوسك (Floosak)", en: "Floosak Wallet API", prefix: "FLS" },
  CUSTOM_WEBHOOK: { ar: "رابط مخصص (Custom Webhook API)", en: "Custom Webhook API", prefix: "CST" },
};

export interface InboundWebhookInput {
  provider: string;
  payload: {
    eventId?: string;
    referenceId?: string;
    customerPhone?: string;
    customerCode?: string;
    invoiceNumber?: string;
    amount: number;
    currency?: string;
    treasuryAccountId?: string;
    notes?: string;
  };
  rawBody?: string;
  signatureHeader?: string | null;
  requireSignature?: boolean;
}

export function computeWebhookSignature(
  payload: Record<string, unknown> | string,
  secret: string
): string {
  const bodyStr = typeof payload === "string" ? payload : JSON.stringify(payload);
  return crypto.createHmac("sha256", secret).update(bodyStr, "utf8").digest("hex");
}

export function verifyWebhookSignature(
  payload: Record<string, unknown> | string,
  signatureHeader: string | null | undefined,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  const cleaned = signatureHeader
    .trim()
    .replace(/^sha256=/i, "")
    .replace(/^hmac-sha256=/i, "")
    .trim()
    .toLowerCase();
  if (!cleaned) return false;
  try {
    const expectedHex = computeWebhookSignature(payload, secret).toLowerCase();
    const gotBuf = Buffer.from(cleaned, "utf8");
    const expectedBuf = Buffer.from(expectedHex, "utf8");
    if (gotBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(gotBuf, expectedBuf);
  } catch {
    return false;
  }
}

function resolveSecretFromCredentialsEnc(enc: string | null | undefined): string | null {
  const decrypted = decryptGatewayCredentials(enc, getActiveTenantId());
  if (!decrypted) return null;
  try {
    const parsed = JSON.parse(decrypted) as Record<string, unknown>;
    const candidate = parsed.webhookSecret || parsed.hmacSecret || parsed.secret;
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  } catch {
    // Plain decrypted secret
  }
  return decrypted;
}

export interface StatementRowInput {
  date: string;
  referenceId?: string;
  description?: string;
  debit?: number;
  credit?: number;
  balance?: number;
}

export interface StatementReconcileResult {
  treasuryAccountId: string;
  statementTotalRows: number;
  matchedCount: number;
  unmatchedInUasCount: number;
  unmatchedInBankCount: number;
  totalStatementCredit: number;
  totalStatementDebit: number;
  totalMatchedAmount: number;
  matchedRows: Array<{
    statementRow: StatementRowInput;
    dispatchId?: string;
    dispatchNumber?: string;
    externalReferenceId?: string;
    matchedBy: "externalReferenceId" | "amount_and_date" | "exact_match";
  }>;
  unmatchedInUas: StatementRowInput[];
  unmatchedInBank: Array<{
    dispatchId: string;
    dispatchNumber: string;
    amount: number;
    beneficiaryName: string;
    externalReferenceId?: string | null;
    createdAt: string;
  }>;
}

// QAT-CRIT-020: NEVER auto-create SUPER_ADMIN users during treasury payouts or webhooks.
async function resolveExistingUserId(
  tx: Pick<typeof prisma, "user">,
  candidateUserId?: string
): Promise<string> {
  if (candidateUserId && candidateUserId !== "system") {
    const exists = await tx.user.findUnique({ where: { id: candidateUserId }, select: { id: true } });
    if (exists) return exists.id;
    throw new Error(`ACTOR_USER_NOT_FOUND: المستخدم (${candidateUserId}) غير موجود.`);
  }
  // Only system webhook contexts may resolve to the earliest existing account (never creating SUPER_ADMIN).
  const firstUser = await tx.user.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!firstUser) {
    throw new Error("ACTOR_USER_NOT_FOUND: لا يوجد مستخدم نظام لتوثيق العملية.");
  }
  return firstUser.id;
}

/**
 * Executes a single Bank or E-Wallet payout against a configured TreasuryAccount.
 * Supports Approval & Fiscal Year period locks, Daily Limits & Balances,
 * Transfer Fee calculations, Sandbox Simulation, and Atomic GL Posting.
 */
export async function executeBankOrWalletPayout(
  payload: BankPayoutPayload
): Promise<BankPayoutResult> {
  const {
    treasuryAccountId,
    sourceVoucherType,
    sourceVoucherId,
    beneficiaryName,
    beneficiaryAccountOrPhone,
    amount,
    currencyCode = "YER",
    exchangeRate = 1,
    costCenterId = null,
    idempotencyKey,
    actor = { userId: "system", userName: "System / Admin" },
  } = payload;

  if (!treasuryAccountId) throw new Error("TREASURY_ACCOUNT_ID_REQUIRED");
  if (!amount || amount <= 0) throw new Error("INVALID_PAYOUT_AMOUNT: Amount must be positive");
  if (!beneficiaryName?.trim()) throw new Error("BENEFICIARY_NAME_REQUIRED");
  if (!beneficiaryAccountOrPhone?.trim()) throw new Error("BENEFICIARY_ACCOUNT_OR_PHONE_REQUIRED");
  if (!idempotencyKey?.trim()) throw new Error("IDEMPOTENCY_KEY_REQUIRED");

  // 1. Idempotency Check: Return existing record if already dispatched
  const existing = await prisma.bankPaymentDispatch.findUnique({
    where: { idempotencyKey: idempotencyKey.trim() },
  });
  if (existing) {
    return {
      ok: true,
      dispatch: existing as unknown as UasBankPaymentDispatch,
      feeAmount: Number(existing.feeAmount),
      totalDebited: dAdd(existing.amount, existing.feeAmount, 4),
      externalReferenceId: existing.externalReferenceId,
      journalEntryId: existing.journalEntryId,
      messageAr: `تم استرجاع العملية مسبقاً (${existing.dispatchNumber}) - محصنة ضد التكرار.`,
      messageEn: `Idempotent execution: already dispatched (${existing.dispatchNumber}).`,
    };
  }

  const todayStr = new Date().toISOString().slice(0, 10);

  // =========================================================================
  // PHASE 1 (DB TX 1): Validate, reserve QUEUED dispatch row, release DB lock
  // QAT-CRIT-020: External HTTP calls MUST happen outside any DB transaction!
  // =========================================================================
  const prep = await prisma.$transaction(async (tx) => {
    await assertDateNotInClosedFiscalYear(tx, new Date());

    const treasury = await tx.treasuryAccount.findUnique({
      where: { id: treasuryAccountId },
      include: { account: true },
    });
    if (!treasury) throw new Error("TREASURY_ACCOUNT_NOT_FOUND");
    if (!treasury.isActive) throw new Error("TREASURY_ACCOUNT_INACTIVE");

    const provider = (treasury.gatewayProvider || "MANUAL") as GatewayProvider;
    const providerMeta = PROVIDER_LABELS[provider] || PROVIDER_LABELS.MANUAL;

    // Fail closed when live non-MANUAL provider has no configured gatewayEndpointUrl
    if (!treasury.isSandbox && provider !== "MANUAL" && !treasury.gatewayEndpointUrl?.trim()) {
      throw new Error(
        `GATEWAY_ENDPOINT_NOT_CONFIGURED: بوابة الدفع (${providerMeta.ar}) في الوضع الفعلي بدون رابط API مهيأ.`
      );
    }

    const rate =
      Number(exchangeRate) > 0
        ? Number(exchangeRate)
        : await getExchangeRateToYER(tx, currencyCode, new Date());
    const trCur = (treasury.currency || "YER").toUpperCase();
    const trRate = trCur === "YER" ? 1 : await getExchangeRateToYER(tx, trCur, new Date());

    // Fee & Decimal-safe multi-currency conversion into treasury currency
    const feePercent = Number(treasury.transferFeePercent) || 0;
    const feeAmount = feePercent > 0 ? dDiv(dMul(amount, feePercent, 6), 100, 4) : 0;
    const totalDebited = dAdd(amount, feeAmount, 4);
    const baseAmount = dMul(amount, rate, 4);
    const baseFeeAmount = dMul(feeAmount, rate, 4);
    const baseTotalDebited = dMul(totalDebited, rate, 4);
    const amountInTrCurr = dDiv(baseAmount, trRate, 4);
    const totalInTrCurr = dDiv(baseTotalDebited, trRate, 4);

    // Check if PAYMENT_VOUCHER already posted GL & deducted principal from treasury
    const existingPv =
      sourceVoucherType === "PAYMENT_VOUCHER"
        ? await tx.paymentVoucher.findFirst({
            where: { OR: [{ id: sourceVoucherId }, { voucherNumber: sourceVoucherId }] },
            select: { id: true, journalEntryId: true },
          })
        : null;
    const pvAlreadyPosted = Boolean(
      existingPv?.journalEntryId &&
        (await tx.journalEntry.findUnique({
          where: { id: existingPv.journalEntryId },
          select: { status: true },
        }))?.status === "POSTED"
    );

    // Daily Limit Guard (strictly in treasury currency)
    let dailyUsed = Number(treasury.dailyUsedAmount) || 0;
    if (treasury.lastDailyResetDate !== todayStr) {
      dailyUsed = 0;
    }
    const dailyLimit = Number(treasury.dailyLimit) || 0;
    if (dailyLimit > 0 && dAdd(dailyUsed, amountInTrCurr, 4) > dailyLimit + 0.01) {
      throw new Error(
        `DAILY_LIMIT_EXCEEDED: تجاوز مبلغ التحويل (${amountInTrCurr.toLocaleString()} ${trCur}) الحد اليومي المسموح به (${dailyLimit.toLocaleString()} ${trCur}).`
      );
    }

    // Balance Check (strictly in treasury currency; fee-only if PV already deducted principal)
    const currentBalance = Number(treasury.balance) || 0;
    const requiredBalanceCheck = pvAlreadyPosted ? dDiv(baseFeeAmount, trRate, 4) : totalInTrCurr;
    if (currentBalance < requiredBalanceCheck) {
      throw new Error(
        `INSUFFICIENT_TREASURY_BALANCE: رصيد الخزينة/المحفظة الحالي (${currentBalance.toLocaleString()} ${trCur}) غير كافٍ لتغطية العملية (${requiredBalanceCheck.toLocaleString()} ${trCur}).`
      );
    }

    const validUserId = await resolveExistingUserId(tx, actor.userId);
    const dispatchNumber = await allocateLockedSequenceTx(
      tx,
      "DSP",
      () => tx.bankPaymentDispatch.count(),
      new Date(),
      async (c) =>
        Boolean(await tx.bankPaymentDispatch.findUnique({ where: { dispatchNumber: c }, select: { id: true } }))
    );

    const queued = await tx.bankPaymentDispatch.create({
      data: {
        dispatchNumber,
        treasuryAccountId,
        sourceVoucherType,
        sourceVoucherId,
        beneficiaryName,
        beneficiaryAccountOrPhone,
        amount,
        feeAmount,
        currencyCode,
        exchangeRate: rate,
        baseAmount,
        provider,
        externalReferenceId: null,
        status: "QUEUED",
        rawResponseJson: JSON.stringify({ phase: "QUEUED" }),
        idempotencyKey: idempotencyKey.trim(),
        costCenterId,
        executedById: validUserId,
        executedByName: actor.userName,
      },
    });

    return {
      queuedId: queued.id,
      dispatchNumber,
      provider,
      providerMeta,
      isSandbox: treasury.isSandbox,
      gatewayMerchantId: treasury.gatewayMerchantId,
      gatewayEndpointUrl: treasury.gatewayEndpointUrl,
      gatewayCredentialsEnc: treasury.gatewayCredentialsEnc,
      treasuryAccountId: treasury.id,
      treasuryGlAccountId: treasury.accountId,
      trCur,
      trRate,
      rate,
      feeAmount,
      totalDebited,
      baseAmount,
      baseFeeAmount,
      baseTotalDebited,
      amountInTrCurr,
      totalInTrCurr,
      dailyUsed,
      validUserId,
      pvAlreadyPosted,
      existingPvJournalEntryId: existingPv?.journalEntryId ?? null,
    };
  });

  // =========================================================================
  // PHASE 2 (OUTSIDE DB TX): Execute external bank/wallet HTTP call safely
  // =========================================================================
  let externalReferenceId: string;
  let status: "EXECUTED" | "PENDING_OTP" | "FAILED" = "EXECUTED";
  let rawResponseJson = "";

  if (prep.isSandbox) {
    const randSuffix = Math.floor(1000 + Math.random() * 9000);
    const timeSlice = Date.now().toString().slice(-6);
    externalReferenceId = `${prep.providerMeta.prefix}-SBX-${timeSlice}-${randSuffix}`;
    status = "EXECUTED";
    rawResponseJson = JSON.stringify({
      mode: "SANDBOX_SIMULATOR",
      provider: prep.provider,
      externalReferenceId,
      merchantId: prep.gatewayMerchantId || "SBX_MERCHANT_DEFAULT",
      beneficiary: beneficiaryName,
      accountOrPhone: beneficiaryAccountOrPhone,
      amount,
      feeAmount: prep.feeAmount,
      currency: currencyCode,
      executedAt: new Date().toISOString(),
    });
  } else if (prep.provider === "MANUAL") {
    const timeSlice = Date.now().toString().slice(-6);
    externalReferenceId = `MAN-${timeSlice}-${Math.floor(1000 + Math.random() * 9000)}`;
    status = "EXECUTED";
    rawResponseJson = JSON.stringify({ mode: "MANUAL", externalReferenceId });
  } else {
    try {
      const apiHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Merchant-Id": prep.gatewayMerchantId || "",
      };
      if (prep.gatewayCredentialsEnc) {
        const decryptedCred = decryptGatewayCredentials(prep.gatewayCredentialsEnc, getActiveTenantId());
        if (decryptedCred) {
          apiHeaders["Authorization"] = `Bearer ${decryptedCred}`;
        }
      }
      const res = await safeOutboundFetch(
        prep.gatewayEndpointUrl!,
        {
          method: "POST",
          headers: apiHeaders,
          body: JSON.stringify({
            action: "PAYOUT",
            provider: prep.provider,
            sourceVoucherType,
            sourceVoucherId,
            beneficiaryName,
            beneficiaryAccountOrPhone,
            amount,
            currencyCode,
            idempotencyKey,
          }),
        },
        { timeoutMs: 10000 }
      );
      const data = await res.json();
      externalReferenceId = data.referenceId || data.transactionId || `${prep.providerMeta.prefix}-LIVE-${Date.now()}`;
      status = res.ok ? "EXECUTED" : "FAILED";
      rawResponseJson = JSON.stringify(data);
    } catch (apiErr: unknown) {
      externalReferenceId = `${prep.providerMeta.prefix}-ERR-${Date.now()}`;
      status = "FAILED";
      const errMsg = apiErr instanceof Error ? apiErr.message : "Gateway API timeout";
      rawResponseJson = JSON.stringify({ error: errMsg });
    }
  }

  if (status === "FAILED") {
    await prisma.bankPaymentDispatch.update({
      where: { id: prep.queuedId },
      data: {
        status: "FAILED",
        externalReferenceId,
        rawResponseJson,
      },
    });
    throw new Error(`GATEWAY_DISPATCH_FAILED: فشل تنفيذ التحويل عبر ${prep.providerMeta.ar}: ${rawResponseJson}`);
  }

  // =========================================================================
  // PHASE 3 (DB TX 2): Commit GL posting (no PAYMENT_VOUCHER double-post!)
  // & update treasury balances + audit log atomically
  // =========================================================================
  return await prisma.$transaction(async (tx) => {
    const treasury = await tx.treasuryAccount.findUniqueOrThrow({
      where: { id: prep.treasuryAccountId },
    });
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
    const feeAccountCode = controlAccounts.bankFeeAccount || "531201";
    const feeExpenseAccount = await tx.account.findUnique({ where: { code: feeAccountCode } });

    let finalJournalEntryId: string | null = prep.existingPvJournalEntryId;

    if (prep.pvAlreadyPosted) {
      // QAT-CRIT-020: Principal was already posted by PaymentVoucher — only post transfer fee if > 0!
      if (prep.feeAmount > 0 && feeExpenseAccount) {
        const feeJe = await postJournalEntry({
          tx,
          date: new Date(),
          costCenterId,
          reference: `FEE-${externalReferenceId}`,
          narrationAr: `عمولة تحويل بنكي آلي (${prep.providerMeta.ar}) - سند ${sourceVoucherId}`,
          narrationEn: `Bank Gateway Transfer Fee (${prep.providerMeta.en}) - ${sourceVoucherId}`,
          sourceType: "BANK_GATEWAY_PAYOUT",
          sourceId: sourceVoucherId,
          createdById: prep.validUserId,
          status: "POSTED",
          lines: [
            {
              accountId: feeExpenseAccount.id,
              debit: prep.feeAmount,
              currency: currencyCode,
              exchangeRate: prep.rate,
              costCenterId,
              memo: `عمولة تحويل بنكي (${prep.providerMeta.ar}) - ${beneficiaryName}`,
            },
            {
              accountId: prep.treasuryGlAccountId,
              credit: prep.feeAmount,
              currency: currencyCode,
              exchangeRate: prep.rate,
              costCenterId,
              memo: `خصم عمولة تحويل بنكي - ${externalReferenceId}`,
            },
          ],
        });
        finalJournalEntryId = feeJe.id;
      }
      const feeInTrCurr = dDiv(prep.baseFeeAmount, prep.trRate, 4);
      await tx.treasuryAccount.update({
        where: { id: treasuryAccountId },
        data: {
          balance: dSub(Number(treasury.balance), feeInTrCurr, 4),
          balanceYER: dSub(Number(treasury.balanceYER), prep.baseFeeAmount, 4),
          dailyUsedAmount: dAdd(prep.dailyUsed, prep.amountInTrCurr, 4),
          lastDailyResetDate: todayStr,
        },
      });
    } else {
      let targetDebitAccountId: string | undefined;
      if (sourceVoucherType === "WORKER_WAGE") {
        const wageRow = await tx.workerWageEntry.findUnique({
          where: { id: sourceVoucherId },
          include: { worker: { select: { accountId: true } } },
        });
        if (wageRow?.worker?.accountId) {
          targetDebitAccountId = wageRow.worker.accountId;
        } else {
          const workerAccount = await tx.account.findFirst({
            where: { code: { startsWith: "212190" }, isPostable: true },
          });
          targetDebitAccountId = workerAccount?.id;
        }
      } else if (sourceVoucherType === "VENDOR_BILL") {
        const billRow = await tx.vendorBill.findFirst({
          where: { OR: [{ id: sourceVoucherId }, { billNumber: sourceVoucherId }] },
          include: { vendor: { select: { accountId: true } } },
        });
        if (billRow?.vendor?.accountId) {
          targetDebitAccountId = billRow.vendor.accountId;
        }
      } else if (sourceVoucherType === "PAYMENT_VOUCHER") {
        const pvRow = await tx.paymentVoucher.findFirst({
          where: { OR: [{ id: sourceVoucherId }, { voucherNumber: sourceVoucherId }] },
          include: { vendor: { select: { accountId: true } } },
        });
        if (pvRow?.vendor?.accountId) {
          targetDebitAccountId = pvRow.vendor.accountId;
        } else {
          const vendorAccount = await tx.account.findFirst({
            where: { code: { startsWith: "211190" }, isPostable: true },
          });
          targetDebitAccountId = vendorAccount?.id;
        }
      }

      if (!targetDebitAccountId) {
        const fallbackCode =
          sourceVoucherType === "WORKER_WAGE"
            ? "212101"
            : sourceVoucherType === "VENDOR_BILL" || sourceVoucherType === "PAYMENT_VOUCHER"
              ? controlAccounts.apAccount || "211101"
              : controlAccounts.operatingExpenseAccount || "524101";
        const fallbackAcc = await tx.account.findUnique({ where: { code: fallbackCode } });
        targetDebitAccountId = fallbackAcc?.id ?? prep.treasuryGlAccountId;
      }

      const jeLines = [
        {
          accountId: prep.treasuryGlAccountId,
          credit: prep.totalDebited,
          currency: currencyCode,
          exchangeRate: prep.rate,
          costCenterId,
          memo: `صرف بنكي/محفظة (${prep.providerMeta.ar}) للمستفيد: ${beneficiaryName} - مرجع: ${externalReferenceId}`,
        },
        {
          accountId: targetDebitAccountId,
          debit: amount,
          currency: currencyCode,
          exchangeRate: prep.rate,
          costCenterId,
          memo: `حوالة مصرفية (${prep.providerMeta.ar}) إلى ${beneficiaryName} (${beneficiaryAccountOrPhone})`,
        },
        ...(prep.feeAmount > 0 && feeExpenseAccount
          ? [
            {
              accountId: feeExpenseAccount.id,
              debit: prep.feeAmount,
              currency: currencyCode,
              exchangeRate: prep.rate,
              costCenterId,
              memo: `عمولة تحويل بنكي (${prep.providerMeta.ar}) - ${beneficiaryName}`,
            },
          ]
          : []),
      ];

      const journalEntry = await postJournalEntry({
        tx,
        date: new Date(),
        costCenterId,
        reference: externalReferenceId,
        narrationAr: `تحويل بنكي آلي (${prep.providerMeta.ar}) - سند ${sourceVoucherType} #${sourceVoucherId}`,
        narrationEn: `Automated Bank Transfer (${prep.providerMeta.en}) - Voucher ${sourceVoucherType} #${sourceVoucherId}`,
        sourceType: "BANK_GATEWAY_PAYOUT",
        sourceId: sourceVoucherId,
        createdById: prep.validUserId,
        status: "POSTED",
        lines: jeLines,
      });
      finalJournalEntryId = journalEntry.id;

      await tx.treasuryAccount.update({
        where: { id: treasuryAccountId },
        data: {
          balance: dSub(Number(treasury.balance), prep.totalInTrCurr, 4),
          balanceYER: dSub(Number(treasury.balanceYER), prep.baseTotalDebited, 4),
          dailyUsedAmount: dAdd(prep.dailyUsed, prep.amountInTrCurr, 4),
          lastDailyResetDate: todayStr,
        },
      });
    }

    const dispatch = await tx.bankPaymentDispatch.update({
      where: { id: prep.queuedId },
      data: {
        status,
        externalReferenceId,
        rawResponseJson,
        journalEntryId: finalJournalEntryId,
        executedAt: new Date(),
      },
    });

    await appendAuditLogTx(tx, {
      userId: actor.userId,
      userDisplay: actor.userName,
      userRole: "TREASURY_OFFICER",
      actionType: "DISPATCH_EXECUTED",
      entityReference: `BankPaymentDispatch:${dispatch.id}`,
      details: JSON.stringify({
        dispatchNumber: prep.dispatchNumber,
        provider: prep.provider,
        amount,
        feeAmount: prep.feeAmount,
        currencyCode,
        externalReferenceId,
        beneficiary: beneficiaryName,
        journalEntryId: finalJournalEntryId,
        pvAlreadyPosted: prep.pvAlreadyPosted,
      }),
    });

    return {
      ok: true,
      dispatch: dispatch as unknown as UasBankPaymentDispatch,
      feeAmount: prep.feeAmount,
      totalDebited: prep.totalDebited,
      externalReferenceId,
      journalEntryId: finalJournalEntryId,
      messageAr: `تم تنفيذ التحويل البنكي بنجاح (${externalReferenceId}) عبر ${prep.providerMeta.ar}.`,
      messageEn: `Bank payout successfully dispatched (${externalReferenceId}) via ${prep.providerMeta.en}.`,
    };
  });
}

/**
 * Handles inbound collection webhooks from payment gateways and digital wallets.
 * Automatically matches customer invoices and reconciles without duplicate postings.
 */
export async function processInboundCollectionWebhook(
  input: InboundWebhookInput
): Promise<{ ok: boolean; duplicate?: boolean; dispatchId?: string; message: string }> {
  const { provider, payload } = input;

  const amount = Number(payload.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("INVALID_WEBHOOK_AMOUNT: Webhook amount must be a positive finite number");
  }

  if (input.requireSignature || input.signatureHeader) {
    const targetTreasury = payload.treasuryAccountId
      ? await prisma.treasuryAccount.findUnique({
        where: { id: payload.treasuryAccountId },
        select: { gatewayCredentialsEnc: true },
      })
      : await prisma.treasuryAccount.findFirst({
        where: { gatewayProvider: provider, isActive: true },
        select: { gatewayCredentialsEnc: true },
      });
    const secret =
      resolveSecretFromCredentialsEnc(targetTreasury?.gatewayCredentialsEnc) ||
      (process.env.UAS_WEBHOOK_SECRET || "").trim() ||
      null;
    if (!secret) {
      throw new Error("WEBHOOK_SECRET_NOT_CONFIGURED: Inbound webhook HMAC secret is not configured");
    }
    const verified =
      (input.rawBody && verifyWebhookSignature(input.rawBody, input.signatureHeader, secret)) ||
      verifyWebhookSignature(payload as Record<string, unknown>, input.signatureHeader, secret);
    if (!verified) {
      throw new Error("INVALID_WEBHOOK_SIGNATURE: Webhook HMAC signature verification failed");
    }
  }

  const eventId = payload.eventId || payload.referenceId;
  const idempotencyKey = `WH-${provider}-${eventId || Date.now()}`;

  // Check duplicate webhook delivery
  const existingDispatch = await prisma.bankPaymentDispatch.findUnique({
    where: { idempotencyKey },
  });
  if (existingDispatch) {
    return {
      ok: true,
      duplicate: true,
      dispatchId: existingDispatch.id,
      message: `Webhook event already processed and reconciled (${existingDispatch.dispatchNumber}).`,
    };
  }

  return await prisma.$transaction(async (tx) => {
    // Strictly match configured provider/account — never fall back to an unrelated active treasury.
    let treasury = payload.treasuryAccountId
      ? await tx.treasuryAccount.findUnique({ where: { id: payload.treasuryAccountId } })
      : null;

    if (!treasury) {
      treasury = await tx.treasuryAccount.findFirst({
        where: { gatewayProvider: provider, isActive: true },
      });
    }
    if (!treasury) {
      throw new Error("UNKNOWN_WEBHOOK_PROVIDER_TREASURY: No active treasury configured for provider");
    }

    const count = await tx.bankPaymentDispatch.count();
    const dispatchNumber = `DSP-${new Date().getFullYear()}-${String(count + 1).padStart(4, "0")}`;

    const currencyCode = (payload.currency || treasury.currencyCode || "YER").toUpperCase();
    const curRateRow =
      currencyCode === "YER"
        ? null
        : await tx.currencyRate.findUnique({ where: { currencyCode } });
    const fxRate =
      currencyCode === "YER"
        ? 1
        : Number(curRateRow?.rateToYER) || (currencyCode === "SAR" ? 425 : currencyCode === "USD" ? 1620 : 1);
    const baseAmount = dMul(amount, fxRate, 4);

    // Match SalesInvoice / Customer if supplied, otherwise post to Customer Advances (213101)
    const matchedInvoice = payload.invoiceNumber
      ? await tx.salesInvoice.findFirst({
        where: { invoiceNumber: payload.invoiceNumber },
        include: { customer: true },
      })
      : null;
    let matchedCustomer = matchedInvoice?.customer ?? null;
    if (!matchedCustomer && (payload.customerCode || payload.customerPhone)) {
      matchedCustomer = await tx.customer.findFirst({
        where: {
          OR: [
            ...(payload.customerCode ? [{ code: payload.customerCode }] : []),
            ...(payload.customerPhone ? [{ phone: payload.customerPhone }] : []),
          ],
        },
      });
    }

    const creditAccountSpec = matchedCustomer?.accountId
      ? { accountId: matchedCustomer.accountId }
      : { accountCode: "213101" };
    const validUserId = await resolveExistingUserId(tx, "system");

    const collectionJe =
      amount > 0
        ? await postJournalEntry({
          tx,
          date: new Date(),
          costCenterId: matchedInvoice?.costCenterId ?? matchedCustomer?.costCenterId ?? null,
          reference: payload.referenceId || eventId || dispatchNumber,
          narrationAr: `تحصيل إلكتروني وارد (${provider}) - ${matchedCustomer?.nameAr || payload.customerPhone || dispatchNumber}`,
          narrationEn: `Inbound Collection Webhook (${provider}) - ${payload.referenceId || dispatchNumber}`,
          sourceType: "BANK_GATEWAY_COLLECTION",
          sourceId: matchedInvoice?.id ?? matchedCustomer?.id ?? dispatchNumber,
          projectId: matchedInvoice?.projectId ?? null,
          createdById: validUserId,
          status: "POSTED",
          lines: [
            {
              accountId: treasury.accountId,
              debit: amount,
              currency: currencyCode,
              exchangeRate: fxRate,
              memo: `توريد تحصيل إلكتروني إلى ${treasury.nameAr}`,
            },
            {
              ...creditAccountSpec,
              credit: amount,
              currency: currencyCode,
              exchangeRate: fxRate,
              memo: matchedCustomer
                ? `تحصيل من العميل ${matchedCustomer.nameAr}`
                : `دفعة إلكترونية معلقة تحت الحساب (${provider})`,
            },
          ],
        })
        : null;

    if (matchedInvoice && amount > 0) {
      const invCur = (matchedInvoice.currency || "YER").toUpperCase();
      const invRateRow = invCur === "YER" ? null : await tx.currencyRate.findUnique({ where: { currencyCode: invCur } });
      const invRate = invCur === "YER" ? 1 : Number(invRateRow?.rateToYER) || (invCur === "SAR" ? 425 : 1620);
      const amountInInvCurr = dDiv(baseAmount, invRate, 4);
      const nextPaid = dAdd(matchedInvoice.paidAmount, amountInInvCurr, 4);
      const nextDue = Math.max(0, dSub(matchedInvoice.totalAmount, nextPaid, 4));
      await tx.salesInvoice.update({
        where: { id: matchedInvoice.id },
        data: {
          paidAmount: nextPaid,
          balanceDue: nextDue,
          status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
        },
      });
    }

    // Record reconciled dispatch
    const dispatch = await tx.bankPaymentDispatch.create({
      data: {
        dispatchNumber,
        treasuryAccountId: treasury.id,
        sourceVoucherType: "RECEIPT_VOUCHER",
        sourceVoucherId: payload.invoiceNumber || payload.referenceId || "COLLECTION",
        beneficiaryName: matchedCustomer?.nameAr || payload.customerCode || payload.customerPhone || "Inbound Payer",
        beneficiaryAccountOrPhone: payload.customerPhone || "N/A",
        amount,
        feeAmount: 0,
        currencyCode,
        exchangeRate: fxRate,
        baseAmount,
        provider,
        externalReferenceId: payload.referenceId || eventId,
        status: "RECONCILED",
        rawResponseJson: JSON.stringify(payload),
        idempotencyKey,
        journalEntryId: collectionJe?.id ?? null,
        executedById: validUserId,
        executedByName: `Gateway Webhook (${provider})`,
        executedAt: new Date(),
      },
    });

    // Update Treasury Account balance & balanceYER atomically in treasury native currency + base YER
    const trCur = (treasury.currency || "YER").toUpperCase();
    const trRateRow = trCur === "YER" ? null : await tx.currencyRate.findUnique({ where: { currencyCode: trCur } });
    const trRate = trCur === "YER" ? 1 : Number(trRateRow?.rateToYER) || fxRate;
    const balanceInc = dDiv(baseAmount, trRate, 4);
    await tx.treasuryAccount.update({
      where: { id: treasury.id },
      data: {
        balance: dAdd(treasury.balance, balanceInc, 4),
        balanceYER: dAdd(treasury.balanceYER, baseAmount, 4),
      },
    });

    return {
      ok: true,
      dispatchId: dispatch.id,
      message: `Inbound collection reconciled successfully (${dispatch.dispatchNumber}).`,
    };
  });
}

/**
 * Generates bulk bank/wallet transfer files (.xlsx / .csv) adhering to bank-specified batch templates.
 */
export function exportBulkBankTransferFile(input: {
  treasuryAccountId: string;
  treasuryName?: string;
  provider?: string;
  items: Array<{
    beneficiaryName: string;
    accountOrPhone: string;
    amount: number;
    currencyCode?: string;
    reference?: string;
    notes?: string;
  }>;
  format?: "xlsx" | "csv";
  tenantSlug?: string | null;
  exportedBy?: ExportActorMeta | null;
}): { filename: string; buffer: Buffer; count: number; totalAmount: number } {
  const { treasuryName = "UAS Bank", provider = "BANK", items, format = "xlsx" } = input;
  void treasuryName;
  const sig = resolveExportSignature({
    actor: input.exportedBy,
    tenantSlug: input.tenantSlug ?? input.exportedBy?.tenantSlug,
  });

  const rows = items.map((it, idx) => ({
    "رقم التسلسل / Serial": idx + 1,
    "اسم المستفيد / Beneficiary Name": it.beneficiaryName,
    "رقم الحساب أو المحفظة / IBAN or Account": it.accountOrPhone,
    "المبلغ / Amount": Number(it.amount) || 0,
    "العملة / Currency": it.currencyCode || "YER",
    "المرجع / Reference": it.reference || `BATCH-${Date.now().toString().slice(-4)}-${idx + 1}`,
    "البيان / Narration": it.notes || "مستحقات دفعات UAS",
  }));

  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };
  const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? sanitizeSpreadsheetRows(rows) : [{ "الحالة": "لا توجد عناصر" }]);
  ws["!views"] = [{ rightToLeft: true }];

  // Numeric formatting for amount column
  if (rows.length > 0) {
    const headers = Object.keys(rows[0]);
    const amtIdx = headers.indexOf("المبلغ / Amount");
    if (amtIdx !== -1) {
      for (let r = 1; r <= rows.length; r++) {
        const cellRef = XLSX.utils.encode_cell({ r, c: amtIdx });
        if (ws[cellRef]) ws[cellRef].z = "#,##0.00";
      }
    }
  }

  const timestamp = new Date().toISOString().slice(0, 10);
  const ext = format === "csv" ? "csv" : "xlsx";
  const filename = `UAS-${sig.tenantSlug}-PayoutBatch-${provider}-${timestamp}.${ext}`;

  if (format === "csv") {
    XLSX.utils.book_append_sheet(wb, ws, "Payout Batch");
    const csvBody = XLSX.utils.sheet_to_csv(ws);
    const footer = [
      "",
      "",
      escapeCsvCell("توقيع وبيانات المُصدِر / Export Issuer Signature"),
      `${escapeCsvCell("اسم المستخدم / Username")},${escapeCsvCell(sig.username)},${escapeCsvCell("الاسم / Display Name")},${escapeCsvCell(sig.displayName)}`,
      `${escapeCsvCell("المسمى / Title")},${escapeCsvCell(`${sig.titleAr} (${sig.titleEn})`)}`,
      `${escapeCsvCell("مساحة العمل / Workspace")},${escapeCsvCell(`${sig.tenantName} (${sig.tenantSlug})`)}`,
      `${escapeCsvCell("تاريخ ووقت التصدير / Exported At")},${escapeCsvCell(sig.exportedAtDisplay)}`,
    ].join("\n");
    const buf = Buffer.from(`\uFEFF${csvBody}\n${footer}\n`, "utf8");
    const totalAmount = items.reduce((acc, it) => acc + (Number(it.amount) || 0), 0);
    return { filename, buffer: buf, count: items.length, totalAmount };
  }

  XLSX.utils.sheet_add_aoa(
    ws,
    [
      ["توقيع وبيانات المُصدِر / Export Issuer Signature"],
      ["اسم المستخدم / Username", sig.username, "الاسم / Display Name", sig.displayName],
      ["المسمى / Title", `${sig.titleAr} (${sig.titleEn})`],
      ["مساحة العمل / Workspace", `${sig.tenantName} (${sig.tenantSlug})`],
      ["تاريخ ووقت التصدير / Exported At", sig.exportedAtDisplay],
    ],
    { origin: { r: Math.max(2, rows.length + 3), c: 0 } }
  );
  XLSX.utils.book_append_sheet(wb, ws, "Payout Batch");
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(sanitizeSpreadsheetRows([
      { "الحقل": "اسم المستخدم / Username", "القيمة": sig.username },
      { "الحقل": "الاسم / Display Name", "القيمة": sig.displayName },
      { "الحقل": "المسمى / Title", "القيمة": `${sig.titleAr} (${sig.titleEn})` },
      { "الحقل": "مساحة العمل / Workspace", "القيمة": `${sig.tenantName} (${sig.tenantSlug})` },
      { "الحقل": "تاريخ التصدير", "القيمة": sig.exportedAtDisplay },
    ])),
    "توقيع المُصدِر"
  );
  const buf = XLSX.write(wb, { bookType: "xlsx", type: "buffer" }) as Buffer;
  const totalAmount = items.reduce((acc, it) => acc + (Number(it.amount) || 0), 0);

  return {
    filename,
    buffer: buf,
    count: items.length,
    totalAmount,
  };
}

/**
 * Automatically reconciles bank/wallet statement rows against UAS posted entries & dispatches.
 */
export async function autoReconcileStatementRows(input: {
  treasuryAccountId: string;
  statementRows: StatementRowInput[];
}): Promise<StatementReconcileResult> {
  const { treasuryAccountId, statementRows } = input;

  const dispatches = await prisma.bankPaymentDispatch.findMany({
    where: { treasuryAccountId },
    orderBy: { createdAt: "desc" },
    take: 500,
  });

  const matchedRows: StatementReconcileResult["matchedRows"] = [];
  const unmatchedInUas: StatementRowInput[] = [];
  const matchedDispatchIds = new Set<string>();

  let totalStatementCredit = 0;
  let totalStatementDebit = 0;
  let totalMatchedAmount = 0;

  for (const row of statementRows) {
    const rowAmt = Number(row.credit || row.debit) || 0;
    if (row.credit) totalStatementCredit += Number(row.credit);
    if (row.debit) totalStatementDebit += Number(row.debit);

    // 1. Try matching by externalReferenceId
    let match = row.referenceId
      ? dispatches.find(
        (d) =>
          d.externalReferenceId &&
          d.externalReferenceId.toLowerCase() === row.referenceId!.toLowerCase() &&
          !matchedDispatchIds.has(d.id)
      )
      : null;

    if (match) {
      matchedDispatchIds.add(match.id);
      totalMatchedAmount = dAdd(totalMatchedAmount, match.amount, 4);
      matchedRows.push({
        statementRow: row,
        dispatchId: match.id,
        dispatchNumber: match.dispatchNumber,
        externalReferenceId: match.externalReferenceId || undefined,
        matchedBy: "externalReferenceId",
      });
      continue;
    }

    // 2. Try matching by exact amount
    match = dispatches.find(
      (d) => Math.abs(Number(d.amount) - rowAmt) < 0.01 && !matchedDispatchIds.has(d.id)
    );

    if (match) {
      matchedDispatchIds.add(match.id);
      totalMatchedAmount = dAdd(totalMatchedAmount, match.amount, 4);
      matchedRows.push({
        statementRow: row,
        dispatchId: match.id,
        dispatchNumber: match.dispatchNumber,
        externalReferenceId: match.externalReferenceId || undefined,
        matchedBy: "amount_and_date",
      });
    } else {
      unmatchedInUas.push(row);
    }
  }

  // Find dispatches in UAS that didn't appear in the bank statement
  const unmatchedInBank = dispatches
    .filter((d) => !matchedDispatchIds.has(d.id) && d.status === "EXECUTED")
    .map((d) => ({
      dispatchId: d.id,
      dispatchNumber: d.dispatchNumber,
      amount: Number(d.amount),
      beneficiaryName: d.beneficiaryName,
      externalReferenceId: d.externalReferenceId,
      createdAt: d.createdAt.toISOString(),
    }));

  return {
    treasuryAccountId,
    statementTotalRows: statementRows.length,
    matchedCount: matchedRows.length,
    unmatchedInUasCount: unmatchedInUas.length,
    unmatchedInBankCount: unmatchedInBank.length,
    totalStatementCredit,
    totalStatementDebit,
    totalMatchedAmount,
    matchedRows,
    unmatchedInUas,
    unmatchedInBank,
  };
}

