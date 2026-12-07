import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { DEFAULT_TAB_TITLE } from "../src/lib/branding";
import {
  HarvestCycleLockedError,
  assertHarvestCycleUnlocked,
  calculateProducerSettlement,
  planBulkOrPartialBuyerTrade,
} from "../src/lib/agriculture/agriPhase2Engine";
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
import { POST as opsPOST } from "../src/app/api/agriculture/operations/route";
import { GET as producersGET, POST as producersPOST, PATCH as producersPATCH } from "../src/app/api/agriculture/producers/route";
import { GET as advStlGET, POST as advStlPOST } from "../src/app/api/agriculture/advances-settlements/route";
import { GET as tdGET, POST as tdPOST, PATCH as tdPATCH } from "../src/app/api/agriculture/trading-dispatch/route";
import { GET as portalAdminCatalogGET, POST as portalAdminCatalogPOST } from "../src/app/api/portal-admin/catalog/route";
import { GET as clientPortalCatalogGET } from "../src/app/api/client-portal/catalog/route";
import { GET as clientPortalConfigGET } from "../src/app/api/client-portal/config/route";
import { GET as clientPortalMarketplaceGET } from "../src/app/api/client-portal/marketplace/route";

const createdTenantIds: string[] = [];

function makeReq(url: string, opts: { method?: string; host: string; token?: string; body?: unknown }) {
  const headers: Record<string, string> = { host: opts.host };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(url, {
    method: opts.method || "GET",
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

describe("Phase 2 — Producers, Farms/Pens/Herds/Cycles, Advances & Settlements, Buyer Trading, Dispatch & /client/portal Filtering", () => {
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

  it("verifies Python and TypeScript Phase 2 engine parity (settlements, bulk/partial trade, dispatch & 423 HARVEST_LOCKED)", () => {
    const pyScript = `
import json, sys
from datetime import datetime
from decimal import Decimal
sys.path.insert(0, ${JSON.stringify(path.join(process.cwd(), "src/lib"))})
from agriculture_py import (
  AgricultureSectorCode,
  HarvestCycleLockedError,
  HarvestLotBatch,
  ProduceGrade,
  StorageClimateType,
  WarehouseTier,
  YemeniCropCategory,
  assert_harvest_cycle_unlocked,
  build_dispatch_manifest_summary,
  calculate_producer_settlement,
  plan_bulk_or_partial_buyer_trade,
)

stl = calculate_producer_settlement(
  sector_code=AgricultureSectorCode.QAT,
  gross_supply_amount=Decimal("250000"),
  commission_pct=Decimal("5"),
  transport_cost=Decimal("5000"),
  sorting_handling_cost=Decimal("2500"),
  loss_deduction=Decimal("5000"),
  open_advances=[{"id": "a1", "remaining_amount": "40000"}, {"id": "a2", "remaining_amount": "30000"}],
)
assert stl["commission_amount"] == Decimal("12500.00")
assert stl["net_payable_before_advances"] == Decimal("225000.00")
assert stl["advances_deducted"] == Decimal("70000.00")
assert stl["final_net_payout"] == Decimal("155000.00")

now = datetime(2026, 12, 7, 10, 0, 0)
dairy_lot = HarvestLotBatch("DL1", "I1", YemeniCropCategory.DAIRY, "مركز تبريد", "صباح", now, ProduceGrade.GRADE_A, WarehouseTier.MAIN, StorageClimateType.MILK_CHILLER, Decimal("500"), Decimal("800"), partial_markup_pct=Decimal("10"))
trade = plan_bulk_or_partial_buyer_trade(
  sector_code=AgricultureSectorCode.DAIRY,
  sale_mode="PARTIAL",
  requested_qty=Decimal("50"),
  unit_code="LITER",
  lots=[dairy_lot],
)
assert trade["lot_base_unit"] == "LITER"
assert trade["total_allocated_base_qty"] == Decimal("50")
assert trade["total_amount"] == Decimal("44000.00")

try:
  assert_harvest_cycle_unlocked(True, "قطفة 1", "test")
  raise AssertionError("Expected HarvestCycleLockedError")
except HarvestCycleLockedError as err:
  assert err.status == 423 and err.code == "HARVEST_LOCKED"

dsp = build_dispatch_manifest_summary(
  sector_code=AgricultureSectorCode.QAT,
  origin_kind="FIELD_PLOT",
  destination_market_ar="سوق القات",
  driver_name="سائق",
  lines=[{"itemNameAr": "قات", "quantity": 10}],
  cycle_is_locked=False,
)
assert dsp["status"] == "PENDING_PICK"
print(json.dumps({"ok": True}))
`;
    const pyOut = execFileSync("python3", ["-B", "-c", pyScript], { encoding: "utf8" }).trim();
    assert.equal(JSON.parse(pyOut).ok, true);

    const tsStl = calculateProducerSettlement({
      sectorCode: "QAT",
      grossSupplyAmount: 250000,
      commissionPct: 5,
      transportCost: 5000,
      sortingHandlingCost: 2500,
      shrinkageMortalitySpoilageDeduction: 5000,
      openAdvances: [
        { id: "a1", remainingAmount: 40000 },
        { id: "a2", remainingAmount: 30000 },
      ],
    });
    assert.equal(tsStl.commissionAmount, 12500);
    assert.equal(tsStl.netPayableBeforeAdvances, 225000);
    assert.equal(tsStl.advancesDeducted, 70000);
    assert.equal(tsStl.finalNetPayout, 155000);

    // Rejects fractional quantity for non-splittable HEAD unit
    assert.throws(() =>
      planBulkOrPartialBuyerTrade({
        sectorCode: "LIVESTOCK",
        saleMode: "PARTIAL",
        requestedQty: 1.5,
        unitCode: "HEAD",
        lots: [],
      })
    );

    // Rejects locked cycle with 423 HARVEST_LOCKED
    assert.throws(
      () => assertHarvestCycleUnlocked({ id: "c1", name: "قطفة مغلقة", isLocked: true }, "unit_test"),
      (err: unknown) => err instanceof HarvestCycleLockedError && err.status === 423 && err.code === "HARVEST_LOCKED"
    );

    assert.equal(DEFAULT_TAB_TITLE, "UAS | Agriculture Online");
  });

  it("enforces full Phase 2 sector-isolated supply chain, 423 HARVEST_LOCKED guards, and /client/portal internal vs cross-sector filtering", async () => {
    let rootAdminId = "";
    await runWithTenant("default", async () => {
      const existing = await prisma.user.findFirst({ where: { role: "SUPER_ADMIN", active: true } });
      if (existing) {
        rootAdminId = existing.id;
      } else {
        const created = await prisma.user.create({
          data: {
            username: `p2_root_${Date.now()}`,
            name: "Root Admin",
            fullName: "Root Admin",
            email: `p2_root_${Date.now()}@qat.world`,
            passwordHash: hashPassword("RootPass#2026"),
            role: "SUPER_ADMIN",
            active: true,
            isActive: true,
          },
        });
        rootAdminId = created.id;
      }
    });

    const rootToken = issueSessionToken({
      userId: rootAdminId,
      userRole: "SUPER_ADMIN",
      tenantId: "default",
      userDisplay: "Root Admin",
    });

    const tsTag = Date.now().toString().slice(-5);
    const qatSlug = `p2qat-${tsTag}`;
    const livSlug = `p2liv-${tsTag}`;
    const drySlug = `p2dry-${tsTag}`;
    const vegSlug = `p2veg-${tsTag}`;

    const qatTid = normalizeTenantId(qatSlug);
    const livTid = normalizeTenantId(livSlug);
    const dryTid = normalizeTenantId(drySlug);
    const vegTid = normalizeTenantId(vegSlug);
    createdTenantIds.push(qatTid, livTid, dryTid, vegTid);

    const privKey = crypto.createPrivateKey(
      fs.readFileSync(path.join(process.cwd(), "keys", "uas-license-private.pem"), "utf8")
    );
    const installTestLicense = (slug: string, name: string) => {
      const base = {
        license_id: `UAS-P2-${slug.toUpperCase()}`,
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
        max_users: 7,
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
      { slug: qatSlug, name: "وكالة قات مرحلة 2", tenantType: "MARKET_COMMISSION_AGENT", participantRole: "BROKER", selectedSectors: ["QAT"] },
      { slug: livSlug, name: "حظيرة مواشي مرحلة 2", tenantType: "HERDER_LIVESTOCK_RANCH", participantRole: "PRODUCER", selectedSectors: ["LIVESTOCK"] },
      { slug: drySlug, name: "معمل ألبان مرحلة 2", tenantType: "DAIRY_PROCESSOR", participantRole: "PRODUCER", selectedSectors: ["DAIRY"] },
      { slug: vegSlug, name: "شركة خضار وحبوب مرحلة 2", tenantType: "INTEGRATED_AGRI_ENTERPRISE", participantRole: "TRADER", selectedSectors: ["VEGETABLES", "CROPS_GRAINS"] },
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

    const issueAdminToken = async (tid: string) => {
      let uid = "";
      await runWithTenant(tid, async () => {
        const u = await prisma.user.findFirstOrThrow({ where: { role: "SUPER_ADMIN" } });
        uid = u.id;
      });
      return issueSessionToken({ userId: uid, userRole: "SUPER_ADMIN", tenantId: tid, userDisplay: "Admin" });
    };

    const qatToken = await issueAdminToken(qatTid);
    const livToken = await issueAdminToken(livTid);
    const dryToken = await issueAdminToken(dryTid);
    const vegToken = await issueAdminToken(vegTid);

    // ------------------------------------------------------------------
    // A. QAT SECTOR: Producer, Farm/Plot/Well/Cycle, Advances, Settlements, Trading, Dispatch & 423 HARVEST_LOCKED
    // ------------------------------------------------------------------
    // Cross-sector producer GET blocked (403)
    const qatForbiddenLiv = await producersGET(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/producers?sector=LIVESTOCK`, {
        host: `${qatSlug}.qat.world`,
        token: qatToken,
      })
    );
    assert.equal(qatForbiddenLiv.status, 403);

    // Mismatched producer role rejected (400)
    const badRoleRes = await producersPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/producers`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: { action: "CREATE_PRODUCER", sectorCode: "QAT", nameAr: "مربي خطأ", producerRole: "LIVESTOCK_HERDER" },
      })
    );
    assert.equal(badRoleRes.status, 400);

    // Create Qat farmer, farm, plot, well & cycle
    const qatProdRes = await producersPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/producers`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "CREATE_PRODUCER",
          sectorCode: "QAT",
          nameAr: "المزارع يحيى الهمداني",
          phone: "777100200",
          producerRole: "QAT_FARMER",
          regionAr: "همدان",
          commissionPct: 5,
        },
      })
    );
    assert.equal(qatProdRes.status, 201);
    const qatProducerId = (await qatProdRes.json()).producer.id as string;

    const qatFacRes = await producersPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/producers`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "CREATE_FACILITY",
          sectorCode: "QAT",
          nameAr: "مزرعة وادي همدان للقات",
          producerId: qatProducerId,
          facilityKind: "QAT_FARM",
          plannedCycles: 1,
          initialCycleName: "قطفة الصيف الأولى",
        },
      })
    );
    assert.equal(qatFacRes.status, 201);
    const qatFacJson = await qatFacRes.json();
    const qatProjectId = qatFacJson.facility.id as string;
    const qatCycleId = qatFacJson.facility.cycles[0].id as string;

    // Add Plot & Well sub-units
    for (const sub of [
      { subUnitKind: "PLOT", nameAr: "جربة البئر الشرقي", areaOrCapacity: 12 },
      { subUnitKind: "WELL", nameAr: "بئر الارتواز رقم 1", waterDepthMeters: 180 },
    ]) {
      const subRes = await producersPOST(
        makeReq(`https://${qatSlug}.qat.world/api/agriculture/producers`, {
          method: "POST",
          host: `${qatSlug}.qat.world`,
          token: qatToken,
          body: { action: "CREATE_SUBUNIT", sectorCode: "QAT", projectId: qatProjectId, ...sub },
        })
      );
      assert.equal(subRes.status, 201);
    }

    // Issue Advance (سلفة) on open cycle
    const qatAdvRes = await advStlPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/advances-settlements`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "ISSUE_ADVANCE",
          sectorCode: "QAT",
          producerId: qatProducerId,
          projectId: qatProjectId,
          harvestCycleId: qatCycleId,
          advanceKind: "CASH",
          amount: 40000,
          notes: "سلفة تسميد وسقي",
        },
      })
    );
    assert.equal(qatAdvRes.status, 201);
    const qatAdvJson = await qatAdvRes.json();
    assert.equal(qatAdvJson.advance.amount, 40000);
    assert.equal(qatAdvJson.journalEntry.status, "POSTED");

    // Settle cycle with auto-deduction of advance
    const qatStlRes = await advStlPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/advances-settlements`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "SETTLE_PRODUCER_CYCLE",
          sectorCode: "QAT",
          producerId: qatProducerId,
          projectId: qatProjectId,
          harvestCycleId: qatCycleId,
          grossSupplyAmount: 200000,
          commissionPct: 5,
          transportCost: 5000,
          lossDeduction: 5000,
          payoutNow: false,
        },
      })
    );
    assert.equal(qatStlRes.status, 201);
    const qatStlJson = await qatStlRes.json();
    assert.equal(qatStlJson.settlement.commissionAmount, 10000);
    assert.equal(qatStlJson.settlement.netPayableBeforeAdvances, 180000);
    assert.equal(qatStlJson.settlement.advancesDeducted, 40000);
    assert.equal(qatStlJson.settlement.finalNetPayout, 140000);

    // Verify advance marked SETTLED in GET
    const qatAdvGet = await advStlGET(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/advances-settlements?sector=QAT`, {
        host: `${qatSlug}.qat.world`,
        token: qatToken,
      })
    );
    const qatAdvGetJson = await qatAdvGet.json();
    assert.equal(qatAdvGetJson.advances[0].status, "SETTLED");
    assert.equal(qatAdvGetJson.advances[0].remainingAmount, 0);

    // Receive Qat lot linked to qatProjectId & qatCycleId (50 ALAQIYAH = 200 KG @ 5000/KG)
    const qatLotRes = await opsPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "RECEIVE_LOT",
          sectorCode: "QAT",
          projectId: qatProjectId,
          harvestCycleId: qatCycleId,
          itemNameAr: "قات صوطي درجة أولى",
          unitCode: "ALAQIYAH",
          quantity: 50,
          unitPricePerKg: 5000,
          climateType: "SHADED_VENTILATED",
          partialMarkupPct: 10,
        },
      })
    );
    assert.equal(qatLotRes.status, 201);
    const qatLotJson = await qatLotRes.json();
    const qatItemId = qatLotJson.item.id as string;
    const qatLotId = qatLotJson.lot.id as string;

    // Publish Qat offer to /client/portal
    const qatPubRes = await opsPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "PUBLISH_OFFER_TO_PORTAL",
          sectorCode: "QAT",
          itemId: qatItemId,
          unitCode: "ALAQIYAH",
          unitPrice: 20000,
          allowsPartial: true,
        },
      })
    );
    assert.equal(qatPubRes.status, 201);

    // Bulk Buyer Trade (30 ALAQIYAH = 120 KG) & Partial Buyer Trade (5 ALAQIYAH = 20 KG w/ 10% markup)
    const bulkTradeRes = await tdPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/trading-dispatch`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "EXECUTE_BUYER_TRADE",
          sectorCode: "QAT",
          itemId: qatItemId,
          saleMode: "BULK",
          unitCode: "ALAQIYAH",
          quantity: 30,
          buyerName: "مشتري جملة قات",
        },
      })
    );
    assert.equal(bulkTradeRes.status, 201);
    const bulkTradeJson = await bulkTradeRes.json();
    assert.equal(bulkTradeJson.trade.totalAllocatedBaseQty, 120);
    assert.equal(bulkTradeJson.trade.totalAmount, 600000);

    const partialTradeRes = await tdPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/trading-dispatch`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "EXECUTE_BUYER_TRADE",
          sectorCode: "QAT",
          itemId: qatItemId,
          saleMode: "PARTIAL",
          unitCode: "ALAQIYAH",
          quantity: 5,
          buyerName: "مشتري تجزئة قات",
        },
      })
    );
    assert.equal(partialTradeRes.status, 201);
    const partialTradeJson = await partialTradeRes.json();
    assert.equal(partialTradeJson.trade.totalAllocatedBaseQty, 20);
    assert.equal(partialTradeJson.trade.totalAmount, 110000); // 20kg * 5500 (10% partial markup)

    // Field/Plot-to-Market Dispatch Manifest
    const qatDspRes = await tdPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/trading-dispatch`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "CREATE_DISPATCH_MANIFEST",
          sectorCode: "QAT",
          originKind: "FIELD_PLOT",
          destinationKind: "CENTRAL_MARKET",
          destinationMarketAr: "سوق قات صنعاء المركزي",
          driverName: "أحمد السائق",
          vehicleInfo: "هايلكس 2024",
          projectId: qatProjectId,
          harvestCycleId: qatCycleId,
          lines: [{ lotId: qatLotId, itemId: qatItemId, itemNameAr: "قات صوطي", quantity: 10, unitCode: "ALAQIYAH" }],
        },
      })
    );
    assert.equal(qatDspRes.status, 201);
    const qatManifestId = (await qatDspRes.json()).manifest.id as string;

    // Lock the Qat HarvestCycle and verify 423 HARVEST_LOCKED across ALL protected operations
    const lockRes = await producersPATCH(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/producers`, {
        method: "PATCH",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: { action: "TOGGLE_CYCLE_LOCK", sectorCode: "QAT", cycleId: qatCycleId, isLocked: true },
      })
    );
    assert.equal(lockRes.status, 200);

    const lockedAdvance = await advStlPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/advances-settlements`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: { action: "ISSUE_ADVANCE", sectorCode: "QAT", producerId: qatProducerId, harvestCycleId: qatCycleId, amount: 1000 },
      })
    );
    assert.equal(lockedAdvance.status, 423);
    assert.equal((await lockedAdvance.json()).code, "HARVEST_LOCKED");

    const lockedSettle = await advStlPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/advances-settlements`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: { action: "SETTLE_PRODUCER_CYCLE", sectorCode: "QAT", producerId: qatProducerId, harvestCycleId: qatCycleId, grossSupplyAmount: 10000 },
      })
    );
    assert.equal(lockedSettle.status, 423);

    const lockedTrade = await tdPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/trading-dispatch`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: { action: "EXECUTE_BUYER_TRADE", sectorCode: "QAT", itemId: qatItemId, saleMode: "PARTIAL", unitCode: "ALAQIYAH", quantity: 1 },
      })
    );
    assert.equal(lockedTrade.status, 423);

    const lockedCreateDispatch = await tdPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/trading-dispatch`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "CREATE_DISPATCH_MANIFEST",
          sectorCode: "QAT",
          originKind: "FIELD_PLOT",
          destinationMarketAr: "السوق",
          driverName: "سائق",
          harvestCycleId: qatCycleId,
          lines: [{ itemNameAr: "قات", quantity: 2, unitCode: "ALAQIYAH" }],
        },
      })
    );
    assert.equal(lockedCreateDispatch.status, 423);

    const lockedPatchDispatch = await tdPATCH(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/trading-dispatch`, {
        method: "PATCH",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: { sectorCode: "QAT", id: qatManifestId, tripStatus: "IN_TRANSIT" },
      })
    );
    assert.equal(lockedPatchDispatch.status, 423);
    assert.equal((await lockedPatchDispatch.json()).code, "HARVEST_LOCKED");

    const lockedShrink = await opsPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: { action: "RECORD_SHRINKAGE", sectorCode: "QAT", lotId: qatLotId, shrinkageKg: 1 },
      })
    );
    assert.equal(lockedShrink.status, 423);

    // Unlock and complete manifest delivery
    const unlockRes = await producersPATCH(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/producers`, {
        method: "PATCH",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: { action: "TOGGLE_CYCLE_LOCK", sectorCode: "QAT", cycleId: qatCycleId, isLocked: false },
      })
    );
    assert.equal(unlockRes.status, 200);

    const deliverRes = await tdPATCH(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/trading-dispatch`, {
        method: "PATCH",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: { sectorCode: "QAT", id: qatManifestId, tripStatus: "DELIVERED" },
      })
    );
    assert.equal(deliverRes.status, 200);
    assert.equal((await deliverRes.json()).manifest.tripStatus, "DELIVERED");

    // ------------------------------------------------------------------
    // B. LIVESTOCK, DAIRY & VEGETABLES/CROPS FULL SUPPLY CHAIN + CROSS-SECTOR ISOLATION
    // ------------------------------------------------------------------
    const livProdRes = await producersPOST(
      makeReq(`https://${livSlug}.qat.world/api/agriculture/producers`, {
        method: "POST",
        host: `${livSlug}.qat.world`,
        token: livToken,
        body: { action: "CREATE_PRODUCER", sectorCode: "LIVESTOCK", nameAr: "مربي أغنام تهامة", producerRole: "LIVESTOCK_HERDER", species: "SHEEP" },
      })
    );
    assert.equal(livProdRes.status, 201);
    const livProducerId = (await livProdRes.json()).producer.id as string;

    const livFacRes = await producersPOST(
      makeReq(`https://${livSlug}.qat.world/api/agriculture/producers`, {
        method: "POST",
        host: `${livSlug}.qat.world`,
        token: livToken,
        body: { action: "CREATE_FACILITY", sectorCode: "LIVESTOCK", nameAr: "حظيرة تهامة الرئيسية", producerId: livProducerId, facilityKind: "LIVESTOCK_RANCH" },
      })
    );
    assert.equal(livFacRes.status, 201);
    const livProjectId = (await livFacRes.json()).facility.id as string;

    assert.equal(
      (
        await advStlPOST(
          makeReq(`https://${livSlug}.qat.world/api/agriculture/advances-settlements`, {
            method: "POST",
            host: `${livSlug}.qat.world`,
            token: livToken,
            body: { action: "ISSUE_ADVANCE", sectorCode: "LIVESTOCK", producerId: livProducerId, projectId: livProjectId, advanceKind: "INKIND_INPUTS", amount: 30000 },
          })
        )
      ).status,
      201
    );
    assert.equal(
      (
        await advStlPOST(
          makeReq(`https://${livSlug}.qat.world/api/agriculture/advances-settlements`, {
            method: "POST",
            host: `${livSlug}.qat.world`,
            token: livToken,
            body: { action: "SETTLE_PRODUCER_CYCLE", sectorCode: "LIVESTOCK", producerId: livProducerId, projectId: livProjectId, grossSupplyAmount: 180000, lossDeduction: 10000 },
          })
        )
      ).status,
      201
    );

    const livIntakeRes = await opsPOST(
      makeReq(`https://${livSlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${livSlug}.qat.world`,
        token: livToken,
        body: { action: "LIVESTOCK_INTAKE", sectorCode: "LIVESTOCK", species: "SHEEP", headCount: 10, liveWeightKg: 450, unitPricePerLiveKg: 2500 },
      })
    );
    assert.equal(livIntakeRes.status, 201);
    const livItemId = (await livIntakeRes.json()).item.id as string;

    const livTradeRes = await tdPOST(
      makeReq(`https://${livSlug}.qat.world/api/agriculture/trading-dispatch`, {
        method: "POST",
        host: `${livSlug}.qat.world`,
        token: livToken,
        body: { action: "EXECUTE_BUYER_TRADE", sectorCode: "LIVESTOCK", itemId: livItemId, saleMode: "PARTIAL", unitCode: "HEAD", quantity: 2, buyerName: "تاجر مواشي" },
      })
    );
    assert.equal(livTradeRes.status, 201);

    assert.equal(
      (
        await opsPOST(
          makeReq(`https://${livSlug}.qat.world/api/agriculture/operations`, {
            method: "POST",
            host: `${livSlug}.qat.world`,
            token: livToken,
            body: { action: "PUBLISH_OFFER_TO_PORTAL", sectorCode: "LIVESTOCK", itemId: livItemId, unitCode: "HEAD", unitPrice: 112500, allowsPartial: false },
          })
        )
      ).status,
      201
    );

    // Dairy supplier + settlement + trade + portal publish
    const dryProdRes = await producersPOST(
      makeReq(`https://${drySlug}.qat.world/api/agriculture/producers`, {
        method: "POST",
        host: `${drySlug}.qat.world`,
        token: dryToken,
        body: { action: "CREATE_PRODUCER", sectorCode: "DAIRY", nameAr: "مزرعة ألبان الحديدة", producerRole: "DAIRY_SUPPLIER", dailyMilkQuotaLiters: 400 },
      })
    );
    assert.equal(dryProdRes.status, 201);
    const dryProducerId = (await dryProdRes.json()).producer.id as string;
    assert.equal(
      (
        await advStlPOST(
          makeReq(`https://${drySlug}.qat.world/api/agriculture/advances-settlements`, {
            method: "POST",
            host: `${drySlug}.qat.world`,
            token: dryToken,
            body: { action: "SETTLE_PRODUCER_CYCLE", sectorCode: "DAIRY", producerId: dryProducerId, deliveredQty: 400, unitPrice: 700 },
          })
        )
      ).status,
      201
    );
    const dryIntake = await opsPOST(
      makeReq(`https://${drySlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${drySlug}.qat.world`,
        token: dryToken,
        body: { action: "DAIRY_MILK_INTAKE", sectorCode: "DAIRY", liters: 300, chillerTempC: 3.8, unitPricePerLiter: 900 },
      })
    );
    assert.equal(dryIntake.status, 201);
    const dryItemId = (await dryIntake.json()).item.id as string;
    const dryTrade = await tdPOST(
      makeReq(`https://${drySlug}.qat.world/api/agriculture/trading-dispatch`, {
        method: "POST",
        host: `${drySlug}.qat.world`,
        token: dryToken,
        body: { action: "EXECUTE_BUYER_TRADE", sectorCode: "DAIRY", itemId: dryItemId, saleMode: "PARTIAL", unitCode: "LITER", quantity: 50, buyerName: "بقالة الألبان" },
      })
    );
    assert.equal(dryTrade.status, 201);
    assert.equal((await dryTrade.json()).trade.totalAllocatedBaseQty, 50);

    await opsPOST(
      makeReq(`https://${drySlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${drySlug}.qat.world`,
        token: dryToken,
        body: { action: "PUBLISH_OFFER_TO_PORTAL", sectorCode: "DAIRY", itemId: dryItemId, unitCode: "LITER", unitPrice: 950, allowsPartial: true },
      })
    );

    // Multi-sector Vegetables + Crops isolation between VEGETABLES and CROPS_GRAINS
    const vegProdRes = await producersPOST(
      makeReq(`https://${vegSlug}.qat.world/api/agriculture/producers`, {
        method: "POST",
        host: `${vegSlug}.qat.world`,
        token: vegToken,
        body: { action: "CREATE_PRODUCER", sectorCode: "VEGETABLES", nameAr: "مزارع طماطم ذمار", producerRole: "PRODUCE_FARMER" },
      })
    );
    assert.equal(vegProdRes.status, 201);
    const vegProducerId = (await vegProdRes.json()).producer.id as string;
    const crossSecAdv = await advStlPOST(
      makeReq(`https://${vegSlug}.qat.world/api/agriculture/advances-settlements`, {
        method: "POST",
        host: `${vegSlug}.qat.world`,
        token: vegToken,
        body: { action: "ISSUE_ADVANCE", sectorCode: "CROPS_GRAINS", producerId: vegProducerId, amount: 5000 },
      })
    );
    assert.equal(crossSecAdv.status, 400);

    // ------------------------------------------------------------------
    // C. /client/portal INTERNAL SECTOR FILTERING vs CROSS-SECTOR BUYER BROWSING
    // ------------------------------------------------------------------
    // Staff on Qat-only tenant blocked from publishing DAIRY item (403)
    const staffForbiddenPub = await portalAdminCatalogPOST(
      makeReq(`https://${qatSlug}.qat.world/api/portal-admin/catalog`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "UPSERT",
          titleAr: "حليب غير مسموح",
          sectorType: "DAIRY",
          unitCode: "LITER",
          unitLabel: "لتر",
          unitPrice: 900,
          isPublished: true,
        },
      })
    );
    assert.equal(staffForbiddenPub.status, 403);

    // Verify internal portal-admin & tenant catalog/config on p2qat-* expose ONLY QAT
    const qatAdminCat = await portalAdminCatalogGET(
      makeReq(`https://${qatSlug}.qat.world/api/portal-admin/catalog`, { host: `${qatSlug}.qat.world`, token: qatToken })
    );
    assert.equal(qatAdminCat.status, 200);
    const qatAdminJson = await qatAdminCat.json();
    assert.deepEqual(qatAdminJson.enabledSectors, ["QAT"]);
    assert.ok(qatAdminJson.items.every((it: { sectorType: string }) => ["QAT", "HARVEST"].includes(it.sectorType)));

    const qatPublicCat = await clientPortalCatalogGET(
      makeReq(`https://${qatSlug}.qat.world/api/client-portal/catalog`, { host: `${qatSlug}.qat.world` })
    );
    assert.equal(qatPublicCat.status, 200);
    const qatPublicJson = await qatPublicCat.json();
    assert.deepEqual(qatPublicJson.enabledSectors, ["QAT"]);
    assert.ok(qatPublicJson.items.every((it: { sectorType: string }) => ["QAT", "HARVEST"].includes(it.sectorType)));

    const qatConfigRes = await clientPortalConfigGET(
      makeReq(`https://${qatSlug}.qat.world/api/client-portal/config`, { host: `${qatSlug}.qat.world` })
    );
    assert.equal(qatConfigRes.status, 200);
    assert.deepEqual((await qatConfigRes.json()).enabledSectors, ["QAT"]);

    // Verify GET trading-dispatch lists Qat manifests & trades cleanly
    const tdListRes = await tdGET(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/trading-dispatch?sector=QAT`, {
        host: `${qatSlug}.qat.world`,
        token: qatToken,
      })
    );
    assert.equal(tdListRes.status, 200);
    const tdListJson = await tdListRes.json();
    assert.ok(tdListJson.manifests.length >= 1);
    assert.ok(tdListJson.trades.length >= 2);

    // Cross-sector buyer marketplace allows browsing ALL active sellers across QAT, LIVESTOCK & DAIRY
    const mktRes = await clientPortalMarketplaceGET(
      makeReq("https://qat.world/api/client-portal/marketplace?crossTenant=true", { host: "qat.world" })
    );
    assert.equal(mktRes.status, 200);
    const mktJson = await mktRes.json();
    const seenSectors = new Set((mktJson.offers as Array<{ sectorCode: string }>).map((o) => o.sectorCode));
    assert.ok(seenSectors.has("QAT"));
    assert.ok(seenSectors.has("LIVESTOCK"));
    assert.ok(seenSectors.has("DAIRY"));
  });
});
