import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { DEFAULT_TAB_TITLE } from "../src/lib/branding";
import {
  DEFAULT_SECTOR_PRICING_TIERS,
  calculateClaimFinancialImpact,
  evaluateLotFreshnessAndClearance,
  evaluateSectorOperationalAlerts,
  evaluateTieredLotPrice,
  formatCatalogOfferValidityNote,
  parseCatalogOfferValidityNote,
} from "../src/lib/agriculture/agriPhase3Engine";
import {
  buildSectorAwareCopilotReply,
  parseAgriOcrDocumentText,
} from "../src/lib/agriculture/agriCopilotOcrEngine";
import { createInternalWorkspaceScope } from "../src/lib/agriculture/agriSectorEngine";
import {
  normalizeTenantId,
  resetRegistryForTests,
  resetTenantClientsForTests,
  resolveTenantDbFilePath,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import { prisma } from "../src/lib/prisma";
import { issueSessionToken } from "../src/lib/authSession";
import { hashPassword } from "../src/lib/serverBootstrap";
import { canonicalizeLicensePayload, type UasSignedLicense } from "../src/lib/licensing/licenseSchema";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { POST as provisionPOST } from "../src/app/api/tenants/provision/route";
import { GET as opsGET, POST as opsPOST } from "../src/app/api/agriculture/operations/route";
import { POST as producersPOST, PATCH as producersPATCH } from "../src/app/api/agriculture/producers/route";
import { POST as tdPOST } from "../src/app/api/agriculture/trading-dispatch/route";
import { GET as pricingGET, POST as pricingPOST } from "../src/app/api/agriculture/pricing-offers/route";
import { GET as claimsGET, POST as claimsPOST } from "../src/app/api/agriculture/claims-returns/route";
import { GET as alertsGET, POST as alertsPOST } from "../src/app/api/agriculture/alerts/route";
import { GET as copilotGET, POST as copilotPOST } from "../src/app/api/agriculture/copilot/route";
import { POST as ocrPOST } from "../src/app/api/agriculture/ocr/route";
import { GET as clientCatalogGET } from "../src/app/api/client-portal/catalog/route";
import { GET as devicesGET, POST as devicesPOST, PATCH as devicesPATCH } from "../src/app/api/devices/route";
import { PATCH as deviceReviewPATCH } from "../src/app/api/devices/[deviceId]/route";

const createdTenantIds: string[] = [];

function makeReq(
  url: string,
  opts: { method?: string; host: string; token?: string; body?: unknown; headers?: Record<string, string> }
) {
  const headers: Record<string, string> = {
    host: opts.host,
    ...(opts.headers || {}),
  };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(url, {
    method: opts.method || "GET",
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

describe("Phase 3 — Tiered Pricing, Clearance Offers, Claims/Returns, Alerts, Device Approvals & Copilot/OCR", () => {
  after(async () => {
    for (const tid of createdTenantIds) {
      unregisterTenant(tid);
      const dbPath = resolveTenantDbFilePath(tid);
      if (dbPath) {
        for (const f of [dbPath, `${dbPath}-shm`, `${dbPath}-wal`, `${dbPath}-journal`]) {
          if (fs.existsSync(f)) {
            try {
              fs.unlinkSync(f);
            } catch {}
          }
        }
      }
    }
    await resetTenantClientsForTests();
    resetRegistryForTests();
  });

  it("verifies Python and TypeScript Phase 3 engine parity, branding title preservation, and OCR math verification", () => {
    assert.equal(DEFAULT_TAB_TITLE, "UAS | Agriculture Online");

    // 1. TypeScript tiered pricing: BULK vs PARTIAL
    const bulkQuote = evaluateTieredLotPrice({
      sectorCode: "QAT",
      saleMode: "BULK",
      requestedQty: 120,
      unitCode: "KG",
      baseUnitPricePerBase: 4000,
    });
    const partialQuote = evaluateTieredLotPrice({
      sectorCode: "QAT",
      saleMode: "PARTIAL",
      requestedQty: 3,
      unitCode: "KG",
      baseUnitPricePerBase: 4000,
    });
    assert.ok(bulkQuote.finalPricePerBase < partialQuote.finalPricePerBase);
    assert.equal(bulkQuote.appliedTierCode, "BULK_TIER_1");
    assert.equal(partialQuote.appliedTierCode, "PARTIAL_RETAIL");

    // 2. Freshness clearance evaluation & ||AGRI_OFFER: catalog note round-trip
    const qatFresh = evaluateLotFreshnessAndClearance({
      sectorCode: "QAT",
      receivedAt: new Date(Date.now() - 12 * 3600 * 1000),
    });
    assert.equal(qatFresh.freshnessState, "SAME_DAY_CLEARANCE");
    assert.equal(qatFresh.recommendedDiscountPct, 20);
    assert.equal(qatFresh.isSalable, true);

    const encodedNote = formatCatalogOfferValidityNote("قطفة الصباح الباكر", {
      offerKind: "SAME_DAY_QAT_CLEARANCE",
      discountPct: 20,
      originalUnitPrice: 4000,
      bulkTierPrice: 3000,
      bulkMinQty: 50,
      clearanceLabelAr: "تصفية قات طازج (-20%)",
    });
    const parsedNote = parseCatalogOfferValidityNote(encodedNote);
    assert.equal(parsedNote.cleanNote, "قطفة الصباح الباكر");
    assert.equal(parsedNote.offerMeta?.discountPct, 20);
    assert.equal(parsedNote.offerMeta?.originalUnitPrice, 4000);
    assert.equal(parsedNote.offerMeta?.bulkTierPrice, 3000);

    // 3. Claims math
    const buyerClaim = calculateClaimFinancialImpact({
      sectorCode: "QAT",
      claimType: "BUYER_SALES_RETURN",
      counterpartyKind: "BUYER",
      claimedQty: 5,
      unitCode: "KG",
      unitPricePerEnteredUnit: 4000,
      disposition: "RESTOCK_SALABLE",
    });
    assert.equal(buyerClaim.approvedAmount, 20000);
    assert.equal(buyerClaim.accountingAction, "ISSUE_SALES_CREDIT_NOTE");
    assert.equal(buyerClaim.restockBaseQty, 5);

    const producerClaim = calculateClaimFinancialImpact({
      sectorCode: "LIVESTOCK",
      claimType: "LIVESTOCK_MORTALITY_CLAIM",
      counterpartyKind: "PRODUCER",
      claimedQty: 2,
      unitCode: "HEAD",
      unitPricePerEnteredUnit: 80000,
    });
    assert.equal(producerClaim.approvedAmount, 160000);
    assert.equal(producerClaim.accountingAction, "ISSUE_VENDOR_DEBIT_NOTE");

    // 4. Sector-scoped operational alerts
    const dairyAlerts = evaluateSectorOperationalAlerts({
      sectorCode: "DAIRY",
      lots: [
        {
          id: "lot-d1",
          lotNumber: "LOT-DAIRY-1",
          sectorCode: "DAIRY",
          currentQuantity: 200,
          initialQuantity: 200,
          receivedDate: new Date(),
          chillerTempC: 9.5,
        },
      ],
    });
    assert.equal(dairyAlerts.some((a) => a.category === "COLD_CHAIN" && a.severity === "CRITICAL"), true);

    // 5. Python parity check
    const pyScript = `
import json, sys
from datetime import datetime, timedelta, timezone
from decimal import Decimal
sys.path.insert(0, ${JSON.stringify(path.join(process.cwd(), "src/lib"))})
from agriculture_py import (
  AgricultureSectorCode,
  calculate_claim_financial_impact,
  evaluate_lot_freshness_and_clearance,
  evaluate_tiered_lot_price,
)

bulk = evaluate_tiered_lot_price(
  sector_code=AgricultureSectorCode.QAT,
  sale_mode="BULK",
  requested_qty=Decimal("120"),
  unit_code="KG",
  base_unit_price_per_base=Decimal("4000"),
)
part = evaluate_tiered_lot_price(
  sector_code=AgricultureSectorCode.QAT,
  sale_mode="PARTIAL",
  requested_qty=Decimal("3"),
  unit_code="KG",
  base_unit_price_per_base=Decimal("4000"),
)
fresh = evaluate_lot_freshness_and_clearance(
  sector_code=AgricultureSectorCode.QAT,
  received_at=datetime.now(timezone.utc) - timedelta(hours=12),
)
clm = calculate_claim_financial_impact(
  sector_code=AgricultureSectorCode.QAT,
  claim_type="BUYER_SALES_RETURN",
  counterparty_kind="BUYER",
  claimed_qty=Decimal("5"),
  unit_code="KG",
  unit_price=Decimal("4000"),
  disposition="RESTOCK_SALABLE",
)
print(json.dumps({
  "bulk_final": str(bulk["final_price_per_base"]),
  "part_final": str(part["final_price_per_base"]),
  "fresh_state": fresh["freshness_state"],
  "fresh_disc": str(fresh["recommended_discount_pct"]),
  "claim_amt": str(clm["approved_amount"]),
  "stock_delta": str(clm["restock_base_qty"]),
}))
`;
    const pyOut = JSON.parse(execFileSync("python3", ["-c", pyScript], { encoding: "utf8" }).trim());
    assert.equal(Number(pyOut.bulk_final), bulkQuote.finalPricePerBase);
    assert.equal(Number(pyOut.part_final), partialQuote.finalPricePerBase);
    assert.equal(pyOut.fresh_state, "SAME_DAY_CLEARANCE");
    assert.equal(Number(pyOut.fresh_disc), 20);
    assert.equal(Number(pyOut.claim_amt), 20000);
    assert.equal(Number(pyOut.stock_delta), 5);

    // 6. Bilingual AR/EN Copilot + OCR Arabic-Indic digit normalization & net weight check
    const scope = createInternalWorkspaceScope({
      tenantId: "qat-test-scope",
      participantRole: "BROKER",
      businessType: "MARKET_COMMISSION_AGENT",
      selectedSectors: ["QAT"],
    });
    const copEn = buildSectorAwareCopilotReply({
      prompt: "Show alerts and open advances summary",
      lang: "en",
      scope,
      sectorCode: "QAT",
      snapshot: {
        sectorCode: "QAT",
        openLotsCount: 4,
        totalStockBaseQty: 350,
        producersCount: 2,
        openAdvancesTotal: 80000,
        alerts: [],
        pricingTiers: DEFAULT_SECTOR_PRICING_TIERS.QAT,
        activeSpecialOffersCount: 1,
        claimsCount: 1,
      },
    });
    assert.equal(copEn.allowed, true);
    assert.equal(copEn.lang, "en");
    assert.match(copEn.answer, /Qat Trading/i);

    const ocr = parseAgriOcrDocumentText({
      ocrText: "تذكرة وزن رقم WB-٩٠١ | الوزن القائم ١٥٠ كجم | الفارغ ٢٠ كجم | صافي الوزن ١٢٥ كجم | سعر ٤٠٠٠ ريال",
      explicitSectorCode: "QAT",
    });
    assert.equal(ocr.ticketOrReceiptNumber, "WB-901");
    assert.equal(ocr.grossWeightKg, 150);
    assert.equal(ocr.tareWeightKg, 20);
    // Expected net is 130, printed says 125 -> discrepancy warning emitted
    assert.equal(ocr.payableNetWeightKg, 130);
    assert.equal(ocr.weightArithmeticMismatch, true);
  });

  it("enforces Phase 3 E2E workflows: pricing tiers/offers -> /client/portal, claims + 423 locks, sector alerts, device PENDING_APPROVAL + unlimited admins, Copilot & OCR", async () => {
    const rootAdminId = await runWithTenant("default", async () => {
      const existing = await prisma.user.findFirst({ where: { role: "SUPER_ADMIN", isActive: true } });
      if (existing) return existing.id;
      const u = await prisma.user.create({
        data: {
          username: `p3root_${Date.now()}`,
          email: `p3-root-${Date.now()}@qat.world`,
          name: "Root Admin",
          fullName: "Root Admin",
          passwordHash: hashPassword("Admin123456!"),
          role: "SUPER_ADMIN",
          active: true,
          isActive: true,
        },
      });
      return u.id;
    });

    const rootToken = issueSessionToken({
      userId: rootAdminId,
      userRole: "SUPER_ADMIN",
      tenantId: "default",
      userDisplay: "Root Admin",
    });

    const tsTag = Date.now().toString().slice(-5);
    const qatSlug = `p3qat-${tsTag}`;
    const drySlug = `p3dry-${tsTag}`;
    createdTenantIds.push(normalizeTenantId(qatSlug), normalizeTenantId(drySlug));

    const privKey = crypto.createPrivateKey(
      fs.readFileSync(path.join(process.cwd(), "keys", "uas-license-private.pem"), "utf8")
    );
    const installTestLicense = (slug: string, name: string) => {
      const base = {
        license_id: `UAS-P3-${slug.toUpperCase()}`,
        customer_name: name,
        company_name: name,
        name_ar: name,
        name_en: slug,
        tenant_slug: slug,
        tenant_url: `https://${slug}.qat.world`,
        hwid: "*",
        allowed_modes: ["local" as const, "lan" as const, "cloud" as const],
        max_branches: 3,
        max_lan_seats: 10,
        max_users: 5,
        per_user_devices: { windows: 1, android: 1 },
        issued_at: new Date(Date.now() - 60_000).toISOString(),
        expires_at: new Date(Date.now() + 86400_000 * 30).toISOString(),
      };
      const signature = crypto
        .sign(null, Buffer.from(canonicalizeLicensePayload(base), "utf8"), privKey)
        .toString("base64");
      const signed: UasSignedLicense = { ...base, signature };
      saveInstalledLicense(signed, normalizeTenantId(slug));
    };

    for (const cfg of [
      { slug: qatSlug, name: "سوق القات المرحلة 3", tenantType: "MARKET_COMMISSION_AGENT", participantRole: "BROKER", selectedSectors: ["QAT"] },
      { slug: drySlug, name: "ألبان المرحلة 3", tenantType: "DAIRY_PROCESSOR", participantRole: "PRODUCER", selectedSectors: ["DAIRY"] },
    ]) {
      const provRes = await provisionPOST(
        makeReq("https://qat.world/api/tenants/provision", {
          method: "POST",
          host: "qat.world",
          token: rootToken,
          body: {
            slug: cfg.slug,
            companyName: cfg.name,
            tenantType: cfg.tenantType,
            participantRole: cfg.participantRole,
            selectedSectors: cfg.selectedSectors,
          },
        })
      );
      assert.equal(provRes.status, 201);
      installTestLicense(cfg.slug, cfg.name);
    }

    const qatHost = `${qatSlug}.qat.world`;
    const dryHost = `${drySlug}.qat.world`;

    const setupTenantUsers = async (slug: string, hostLabel: string) =>
      runWithTenant(normalizeTenantId(slug), async () => {
        let admin = await prisma.user.findFirst({ where: { role: "SUPER_ADMIN" } });
        if (!admin) {
          admin = await prisma.user.create({
            data: {
              username: `admin_${slug.replace(/[^a-z0-9]/gi, "_")}`,
              email: `admin@${hostLabel}`,
              name: "مدير المنشأة",
              fullName: "مدير المنشأة",
              passwordHash: hashPassword("Pass123456!"),
              role: "SUPER_ADMIN",
              active: true,
              isActive: true,
            },
          });
        }
        const cashier = await prisma.user.create({
          data: {
            username: `staff_${slug.replace(/[^a-z0-9]/gi, "_")}`,
            email: `procurement@${hostLabel}`,
            name: "مسؤول مبيعات ومشتريات",
            fullName: "مسؤول مبيعات ومشتريات",
            passwordHash: hashPassword("Pass123456!"),
            role: "PROCUREMENT_OFFICER",
            active: true,
            isActive: true,
          },
        });
        return { adminId: admin.id, adminEmail: admin.email, cashierId: cashier.id, cashierEmail: cashier.email };
      });

    const qatUsers = await setupTenantUsers(qatSlug, qatHost);
    const dryUsers = await setupTenantUsers(drySlug, dryHost);

    const qatAdminToken = issueSessionToken({
      userId: qatUsers.adminId,
      userRole: "SUPER_ADMIN",
      tenantId: normalizeTenantId(qatSlug),
      userDisplay: "Qat Admin",
    });
    const qatCashierToken = issueSessionToken({
      userId: qatUsers.cashierId,
      userRole: "PROCUREMENT_OFFICER",
      tenantId: normalizeTenantId(qatSlug),
      userDisplay: "Qat Staff",
    });
    const dryAdminToken = issueSessionToken({
      userId: dryUsers.adminId,
      userRole: "SUPER_ADMIN",
      tenantId: normalizeTenantId(drySlug),
      userDisplay: "Dairy Admin",
    });

    // ------------------------------------------------------------------
    // 1. Unlimited Admin Devices + Mandatory PENDING_APPROVAL for non-admin
    // ------------------------------------------------------------------
    const policyRes = await devicesPATCH(
      makeReq(`https://${qatHost}/api/devices`, {
        method: "PATCH",
        host: qatHost,
        token: qatAdminToken,
        body: { action: "SET_APPROVAL_POLICY", requireDeviceApproval: true },
      })
    );
    assert.equal(policyRes.status, 200);
    const policyData = await policyRes.json();
    assert.equal(policyData.requireDeviceApproval, true);
    assert.equal(policyData.unlimitedAdminDevices, true);

    // Admin registers 3 distinct devices — ALL must immediately be ACTIVE
    for (const devId of ["admin-win-1", "admin-win-2", "admin-android-3"]) {
      const regRes = await devicesPOST(
        makeReq(`https://${qatHost}/api/devices`, {
          method: "POST",
          host: qatHost,
          token: qatAdminToken,
          body: {
            deviceId: devId,
            deviceLabel: `Admin Device ${devId}`,
            platform: devId.includes("android") ? "android" : "windows",
            userId: qatUsers.adminId,
            userEmail: qatUsers.adminEmail,
          },
        })
      );
      assert.equal(regRes.status, 200);
      const regData = await regRes.json();
      assert.equal(regData.device.status, "ACTIVE");
    }

    // Standard non-admin user registers a device -> goes into PENDING_APPROVAL and is blocked from ERP routes
    const cashierDevId = `cashier-win-${tsTag}`;
    const cashierRegRes = await devicesPOST(
      makeReq(`https://${qatHost}/api/devices`, {
        method: "POST",
        host: qatHost,
        token: qatCashierToken,
        body: {
          deviceId: cashierDevId,
          deviceLabel: "جهاز المحاسب الفرعي",
          platform: "windows",
          userId: qatUsers.cashierId,
          userEmail: qatUsers.cashierEmail,
        },
      })
    );
    assert.equal(cashierRegRes.status, 200);
    const cashierRegData = await cashierRegRes.json();
    assert.equal(cashierRegData.device.status, "PENDING_APPROVAL");

    // Verify list shows unlimitedAdminDevices + pending device
    const listDevRes = await devicesGET(
      makeReq(`https://${qatHost}/api/devices`, { host: qatHost, token: qatAdminToken })
    );
    assert.equal(listDevRes.status, 200);
    const listDevData = await listDevRes.json();
    assert.equal(listDevData.unlimitedAdminDevices, true);
    assert.equal(listDevData.requireDeviceApproval, true);

    // Cashier calling ERP route with x-uas-device-id is blocked with 403 DEVICE_PENDING_APPROVAL
    const blockedOpsRes = await opsGET(
      makeReq(`https://${qatHost}/api/agriculture/operations?sector=QAT`, {
        host: qatHost,
        token: qatCashierToken,
        headers: { "x-uas-device-id": cashierDevId },
      })
    );
    assert.equal(blockedOpsRes.status, 403);
    const blockedBody = await blockedOpsRes.json();
    assert.equal(blockedBody.code, "DEVICE_PENDING_APPROVAL");

    // Admin is NEVER blocked on any device
    const adminOpsCheck = await opsGET(
      makeReq(`https://${qatHost}/api/agriculture/operations?sector=QAT`, {
        host: qatHost,
        token: qatAdminToken,
        headers: { "x-uas-device-id": "admin-win-2" },
      })
    );
    assert.equal(adminOpsCheck.status, 200);

    // Admin approves cashier device -> cashier immediately unblocked
    const approveRes = await deviceReviewPATCH(
      makeReq(`https://${qatHost}/api/devices/${encodeURIComponent(cashierDevId)}`, {
        method: "PATCH",
        host: qatHost,
        token: qatAdminToken,
        body: { action: "APPROVE" },
      }),
      { params: Promise.resolve({ deviceId: cashierDevId }) }
    );
    assert.equal(approveRes.status, 200);

    const unblockedOpsRes = await opsGET(
      makeReq(`https://${qatHost}/api/agriculture/operations?sector=QAT`, {
        host: qatHost,
        token: qatCashierToken,
        headers: { "x-uas-device-id": cashierDevId },
      })
    );
    assert.equal(unblockedOpsRes.status, 200);

    // ------------------------------------------------------------------
    // 2. Pricing Tiers, Freshness/Clearance Offers, /client/portal & Tiered Trade
    // ------------------------------------------------------------------
    const intakeRes = await opsPOST(
      makeReq(`https://${qatHost}/api/agriculture/operations`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          action: "RECEIVE_LOT",
          sectorCode: "QAT",
          itemNameAr: "قات صوطي درجة أولى",
          unitCode: "ALAQIYAH",
          quantity: 100,
          unitPrice: 4000,
          climateType: "SHADED_VENTILATED",
        },
      })
    );
    assert.equal(intakeRes.status, 201);
    const intakeData = await intakeRes.json();
    const qatItemId = intakeData.item.id as string;
    const qatLotId = intakeData.lot.id as string;

    const quoteRes = await pricingPOST(
      makeReq(`https://${qatHost}/api/agriculture/pricing-offers`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          action: "QUOTE_TIERED_PRICE",
          sectorCode: "QAT",
          saleMode: "BULK",
          quantity: 60,
          unitCode: "ALAQIYAH",
          itemId: qatItemId,
        },
      })
    );
    assert.equal(quoteRes.status, 201);
    const quoteData = await quoteRes.json();
    assert.ok(quoteData.quote);
    assert.equal(quoteData.quote.appliedTierCode, "BULK_TIER_1");

    const offerRes = await pricingPOST(
      makeReq(`https://${qatHost}/api/agriculture/pricing-offers`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          action: "CREATE_SPECIAL_OFFER",
          sectorCode: "QAT",
          lotId: qatLotId,
          itemId: qatItemId,
          offerKind: "SAME_DAY_QAT_CLEARANCE",
          discountPct: 20,
          titleAr: "تصفية قات طازج مسائي -20%",
          originalUnitPrice: 4000,
          bulkMinQty: 25,
          bulkTierPrice: 2800,
          publishToPortal: true,
        },
      })
    );
    assert.equal(offerRes.status, 201);
    const offerData = await offerRes.json();
    assert.equal(offerData.specialOffer.discountPct, 20);
    assert.ok(offerData.catalogBoardItemId);

    // Verify GET pricing-offers & quote comparison
    const pGetRes = await pricingGET(
      makeReq(`https://${qatHost}/api/agriculture/pricing-offers?sector=QAT`, {
        host: qatHost,
        token: qatAdminToken,
      })
    );
    assert.equal(pGetRes.status, 200);
    const pGetData = await pGetRes.json();
    assert.ok(pGetData.tiers.length >= 2);
    assert.ok(pGetData.specialOffers.length >= 1);

    // Verify /client/portal catalog shows the published offer metadata
    const portalRes = await clientCatalogGET(
      makeReq(`https://${qatHost}/api/client-portal/catalog`, { host: qatHost })
    );
    assert.equal(portalRes.status, 200);
    const portalData = await portalRes.json();
    const offerItem = (portalData.items || []).find((x: { titleAr: string }) =>
      x.titleAr.includes("تصفية قات")
    );
    assert.ok(offerItem, "Published Qat clearance offer should appear in /client/portal catalog");
    const parsedPortalOffer = parseCatalogOfferValidityNote(offerItem.validityNote);
    assert.equal(parsedPortalOffer.offerMeta?.discountPct, 20);
    assert.equal(parsedPortalOffer.offerMeta?.originalUnitPrice, 4000);

    // Execute trade with applyPricingTiers: true -> picks tiered + clearance pricing
    const tradeRes = await tdPOST(
      makeReq(`https://${qatHost}/api/agriculture/trading-dispatch`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          action: "EXECUTE_BUYER_TRADE",
          sectorCode: "QAT",
          itemId: qatItemId,
          saleMode: "BULK",
          unitCode: "ALAQIYAH",
          quantity: 10,
          buyerNameAr: "تاجر الجملة الأولى",
          applyPricingTiers: true,
        },
      })
    );
    assert.ok([200, 201].includes(tradeRes.status));
    const tradeData = await tradeRes.json();
    assert.equal(Number(tradeData.invoice.totalAmount), 128000);
    const tradeInvoiceId = tradeData.invoice.id as string;

    // ------------------------------------------------------------------
    // 3. Producer Setup, Claims & Returns (CREDIT_NOTE / DEBIT_NOTE) + 423 Lock
    // ------------------------------------------------------------------
    const prodCreateRes = await producersPOST(
      makeReq(`https://${qatHost}/api/agriculture/producers`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          action: "CREATE_PRODUCER",
          sectorCode: "QAT",
          nameAr: "المزارع قاسم الشامي",
          phone: "777444555",
          producerRole: "QAT_FARMER",
          commissionPct: 5,
        },
      })
    );
    assert.equal(prodCreateRes.status, 201);
    const producerId = (await prodCreateRes.json()).producer.id as string;

    const facRes = await producersPOST(
      makeReq(`https://${qatHost}/api/agriculture/producers`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          action: "CREATE_FACILITY",
          sectorCode: "QAT",
          nameAr: "مزرعة قات المرحلة 3",
          producerId,
          facilityKind: "QAT_FARM",
        },
      })
    );
    assert.equal(facRes.status, 201);
    const facData = await facRes.json();
    const cycleId = facData.facility.cycles[0].id as string;

    // Buyer Return (CREDIT_NOTE + RESTOCK_SALABLE)
    const buyerClaimRes = await claimsPOST(
      makeReq(`https://${qatHost}/api/agriculture/claims-returns`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          action: "PROCESS_BUYER_CLAIM_OR_RETURN",
          sectorCode: "QAT",
          originalInvoiceId: tradeInvoiceId,
          lotId: qatLotId,
          claimType: "BUYER_SALES_RETURN",
          disposition: "RESTOCK_SALABLE",
          claimedQty: 2,
          unitCode: "ALAQIYAH",
          claimAmount: 4000,
          reasonAr: "إرجاع علاقيات زائدة عن الطلب",
        },
      })
    );
    assert.equal(buyerClaimRes.status, 201);
    const buyerClaimData = await buyerClaimRes.json();
    assert.equal(buyerClaimData.claim.accountingAction, "ISSUE_SALES_CREDIT_NOTE");
    assert.equal(buyerClaimData.creditNote.invoiceType, "CREDIT_NOTE");

    // Producer Deduction Claim (DEBIT_NOTE)
    const prodClaimRes = await claimsPOST(
      makeReq(`https://${qatHost}/api/agriculture/claims-returns`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          action: "PROCESS_PRODUCER_DEDUCTION_CLAIM",
          sectorCode: "QAT",
          producerId,
          lotId: qatLotId,
          claimType: "WEIGHT_SHORTAGE_CLAIM",
          claimedQty: 3,
          unitCode: "KG",
          claimAmount: 9000,
          reasonAr: "عجز وزن عند تفريغ الميزان",
        },
      })
    );
    assert.equal(prodClaimRes.status, 201);
    const prodClaimData = await prodClaimRes.json();
    assert.equal(prodClaimData.claim.accountingAction, "ISSUE_VENDOR_DEBIT_NOTE");
    assert.equal(prodClaimData.debitNote.billType, "DEBIT_NOTE");

    const claimsListRes = await claimsGET(
      makeReq(`https://${qatHost}/api/agriculture/claims-returns?sector=QAT`, {
        host: qatHost,
        token: qatAdminToken,
      })
    );
    assert.equal(claimsListRes.status, 200);
    assert.equal((await claimsListRes.json()).claims.length, 2);

    // ------------------------------------------------------------------
    // 4. OCR Weigh-Ticket EXTRACT -> CONFIRM_AND_POST + 423 HARVEST_LOCKED
    // ------------------------------------------------------------------
    const ocrExtractRes = await ocrPOST(
      makeReq(`https://${qatHost}/api/agriculture/ocr`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          mode: "EXTRACT",
          sectorCode: "QAT",
          ocrText: "تذكرة وزن رقم WB-332 | قات همداني فاخر | الوزن القائم 65 كجم | الفارغ 5 كجم | صافي الوزن 60 كجم | سعر 3500 ريال",
          harvestCycleId: cycleId,
        },
      })
    );
    assert.equal(ocrExtractRes.status, 200);
    const ocrExtractData = await ocrExtractRes.json();
    assert.equal(ocrExtractData.extraction.payableNetWeightKg, 60);
    assert.equal(ocrExtractData.extraction.ticketOrReceiptNumber, "WB-332");

    // Lock harvest cycle -> Special Offer, Claims & OCR CONFIRM_AND_POST must return 423 HARVEST_LOCKED!
    const lockRes = await producersPATCH(
      makeReq(`https://${qatHost}/api/agriculture/producers`, {
        method: "PATCH",
        host: qatHost,
        token: qatAdminToken,
        body: { sectorCode: "QAT", harvestCycleId: cycleId, isLocked: true },
      })
    );
    assert.equal(lockRes.status, 200);

    const lockedOfferRes = await pricingPOST(
      makeReq(`https://${qatHost}/api/agriculture/pricing-offers`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          action: "CREATE_SPECIAL_OFFER",
          sectorCode: "QAT",
          harvestCycleId: cycleId,
          discountPct: 10,
        },
      })
    );
    assert.equal(lockedOfferRes.status, 423);
    assert.equal((await lockedOfferRes.json()).code, "HARVEST_LOCKED");

    const lockedClaimRes = await claimsPOST(
      makeReq(`https://${qatHost}/api/agriculture/claims-returns`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          action: "PROCESS_PRODUCER_DEDUCTION_CLAIM",
          sectorCode: "QAT",
          harvestCycleId: cycleId,
          producerId,
          claimAmount: 5000,
        },
      })
    );
    assert.equal(lockedClaimRes.status, 423);
    assert.equal((await lockedClaimRes.json()).code, "HARVEST_LOCKED");

    const lockedOcrPost = await ocrPOST(
      makeReq(`https://${qatHost}/api/agriculture/ocr`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          mode: "CONFIRM_AND_POST",
          sectorCode: "QAT",
          harvestCycleId: cycleId,
          confirmedDraft: ocrExtractData.draftPayload,
        },
      })
    );
    assert.equal(lockedOcrPost.status, 423);
    assert.equal((await lockedOcrPost.json()).code, "HARVEST_LOCKED");

    // Unlock cycle & post OCR draft -> succeeds
    await producersPATCH(
      makeReq(`https://${qatHost}/api/agriculture/producers`, {
        method: "PATCH",
        host: qatHost,
        token: qatAdminToken,
        body: { sectorCode: "QAT", harvestCycleId: cycleId, isLocked: false },
      })
    );
    const ocrPostRes = await ocrPOST(
      makeReq(`https://${qatHost}/api/agriculture/ocr`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: {
          mode: "CONFIRM_AND_POST",
          sectorCode: "QAT",
          harvestCycleId: cycleId,
          confirmedDraft: ocrExtractData.draftPayload,
        },
      })
    );
    assert.equal(ocrPostRes.status, 201);
    const ocrPostData = await ocrPostRes.json();
    assert.equal(ocrPostData.sectorCode, "QAT");
    assert.ok(ocrPostData.lot?.id);

    // ------------------------------------------------------------------
    // 5. Sector-Aware Copilot AR/EN + Cross-Sector 403 Blocking
    // ------------------------------------------------------------------
    const copArRes = await copilotPOST(
      makeReq(`https://${qatHost}/api/agriculture/copilot`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: { sectorCode: "QAT", lang: "ar", prompt: "اعطني حالة المخزون والمطالبات" },
      })
    );
    assert.equal(copArRes.status, 200);
    const copArData = await copArRes.json();
    assert.equal(copArData.lang, "ar");
    assert.match(copArData.answer, /القات/);

    const copGetEn = await copilotGET(
      makeReq(`https://${qatHost}/api/agriculture/copilot?sector=QAT&lang=en`, {
        host: qatHost,
        token: qatAdminToken,
      })
    );
    assert.equal(copGetEn.status, 200);
    assert.equal((await copGetEn.json()).lang, "en");

    // Cross-sector Copilot query -> 403
    const crossCopRes = await copilotPOST(
      makeReq(`https://${qatHost}/api/agriculture/copilot`, {
        method: "POST",
        host: qatHost,
        token: qatAdminToken,
        body: { sectorCode: "LIVESTOCK", prompt: "كم رأس مواشي متاح؟" },
      })
    );
    assert.equal(crossCopRes.status, 403);

    // ------------------------------------------------------------------
    // 6. DAIRY Tenant: Cold-Chain Alerts & Cross-Sector Alert Isolation
    // ------------------------------------------------------------------
    const dairyLotRes = await opsPOST(
      makeReq(`https://${dryHost}/api/agriculture/operations`, {
        method: "POST",
        host: dryHost,
        token: dryAdminToken,
        body: {
          action: "DAIRY_MILK_INTAKE",
          sectorCode: "DAIRY",
          itemNameAr: "حليب بقري طازج مبرد",
          liters: 300,
          unitPricePerLiter: 700,
          chillerTempC: 9.2,
        },
      })
    );
    assert.equal(dairyLotRes.status, 201);

    const dryAlertsGet = await alertsGET(
      makeReq(`https://${dryHost}/api/agriculture/alerts?sector=DAIRY`, {
        host: dryHost,
        token: dryAdminToken,
      })
    );
    assert.equal(dryAlertsGet.status, 200);
    const dryAlertsData = await dryAlertsGet.json();
    assert.ok(
      dryAlertsData.alerts.some(
        (a: { sectorCode: string; category: string; severity: string }) =>
          a.sectorCode === "DAIRY" && a.category === "COLD_CHAIN" && a.severity === "CRITICAL"
      )
    );

    const dryAlertsSync = await alertsPOST(
      makeReq(`https://${dryHost}/api/agriculture/alerts`, {
        method: "POST",
        host: dryHost,
        token: dryAdminToken,
        body: { sectorCode: "DAIRY" },
      })
    );
    assert.equal(dryAlertsSync.status, 200);
    assert.ok((await dryAlertsSync.json()).createdCount >= 1);

    // Asking QAT alerts on DAIRY-only tenant -> 403
    const crossAlertsRes = await alertsGET(
      makeReq(`https://${dryHost}/api/agriculture/alerts?sector=QAT`, {
        host: dryHost,
        token: dryAdminToken,
      })
    );
    assert.equal(crossAlertsRes.status, 403);
  });
});
