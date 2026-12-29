import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { generateFinancialReports } from "@/lib/accounting/ledgerService";
import { jsonError } from "@/lib/apiHelpers";
import { checkSlidingWindowRateLimit, extractTrustedClientIp } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

function maskPartyLabel(raw: string | null | undefined): string {
  const clean = String(raw || "").trim();
  if (!clean) return "***";
  if (clean.length <= 3) return `${clean[0]}***`;
  return `${clean.slice(0, 3)}***`;
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const ip = extractTrustedClientIp(req);
    const limit = checkSlidingWindowRateLimit(`public-verify:${ip}`, 30, 10 * 60 * 1000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "تم تجاوز الحد المسموح للاستعلامات، يرجى الانتظار قليلاً / Rate limit exceeded" },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } }
      );
    }

    await ensureSqliteDatabaseReady();
    const { searchParams } = new URL(req.url);
    const q = searchParams.get("q")?.trim();

    if (!q) {
      const [profile, reports] = await Promise.all([
        prisma.enterpriseProfile.findUnique({
          where: { id: "default" },
          select: {
            legalNameAr: true,
            legalNameEn: true,
            brandColor: true,
            taglineAr: true,
            taglineEn: true,
            logoUrl: true,
            faviconUrl: true,
            showUasLogo: true,
            showEnterpriseLogo: true,
            enterpriseLogoStyle: true,
            enterpriseLogoCustomUrl: true,
            heroBadgeAr: true,
            heroBadgeEn: true,
            heroTitleAr: true,
            heroTitleEn: true,
            heroSubtitleAr: true,
            heroSubtitleEn: true,
            aboutMissionAr: true,
            aboutMissionEn: true,
            showPublicMetrics: true,
            showPublicVerify: true,
            ctaPrimaryTextAr: true,
            ctaPrimaryTextEn: true,
            welcomeNoticeAr: true,
            welcomeNoticeEn: true,
          },
        }),
        generateFinancialReports(),
      ]);

      return NextResponse.json(
        {
          profile,
          metrics: {
            isLedgerBalanced: reports.trialBalance.isBalanced,
          },
        },
        {
          headers: {
            "Cache-Control": "no-store, max-age=0",
          },
        }
      );
    }

    // Require an unguessable QR verification hash (forbid enumeration by sequential voucher/invoice numbers).
    if (q.length < 12) {
      return NextResponse.json(
        {
          verified: false,
          message: "يرجى إدخال رمز التحقق الكامل (QR Verification Hash) بدلاً من الرقم التسلسلي",
        },
        { status: 400 }
      );
    }

    const [installment, payment, receipt, invoice] = await Promise.all([
      prisma.installmentVoucher.findFirst({
        where: { qrVerificationHash: q },
        select: {
          type: true,
          targetName: true,
          paymentDate: true,
          qrVerificationHash: true,
        },
      }),
      prisma.paymentVoucher.findFirst({
        where: { qrVerificationHash: q },
        select: {
          date: true,
          qrVerificationHash: true,
          vendor: { select: { nameAr: true } },
        },
      }),
      prisma.receiptVoucher.findFirst({
        where: { qrVerificationHash: q },
        select: {
          date: true,
          qrVerificationHash: true,
          customer: { select: { nameAr: true } },
        },
      }),
      prisma.salesInvoice.findFirst({
        where: { qrVerificationHash: q },
        select: {
          date: true,
          status: true,
          qrVerificationHash: true,
          customer: { select: { nameAr: true } },
        },
      }),
    ]);

    if (installment) {
      return NextResponse.json({
        verified: true,
        documentType: installment.type === "CUSTOMER_RECEIPT" ? "سند قبض عميل" : "سند صرف عامل",
        party: maskPartyLabel(installment.targetName),
        date: installment.paymentDate,
        hashPrefix: installment.qrVerificationHash.slice(0, 10),
        status: "VERIFIED_IMMUTABLE",
      });
    }
    if (payment) {
      return NextResponse.json({
        verified: true,
        documentType: "سند صرف مورد (Payment Voucher)",
        party: maskPartyLabel(payment.vendor.nameAr),
        date: payment.date.toISOString().slice(0, 10),
        hashPrefix: (payment.qrVerificationHash || "").slice(0, 10),
        status: "POSTED_TO_GL",
      });
    }
    if (receipt) {
      return NextResponse.json({
        verified: true,
        documentType: "سند قبض مبيعات (Receipt Voucher)",
        party: maskPartyLabel(receipt.customer.nameAr),
        date: receipt.date.toISOString().slice(0, 10),
        hashPrefix: (receipt.qrVerificationHash || "").slice(0, 10),
        status: "POSTED_TO_GL",
      });
    }
    if (invoice) {
      return NextResponse.json({
        verified: true,
        documentType: "فاتورة مبيعات ضريبية (Sales Invoice)",
        party: maskPartyLabel(invoice.customer.nameAr),
        date: invoice.date.toISOString().slice(0, 10),
        hashPrefix: (invoice.qrVerificationHash || "").slice(0, 10),
        status: invoice.status,
      });
    }

    return NextResponse.json({
      verified: false,
      message: "لم يتم العثور على مستند مطابق لرمز التحقق",
    });
  } catch (error) {
    console.error("GET /api/public/verify error:", error);
    return jsonError("تعذر التحقق من المستند", 500);
  }
});
