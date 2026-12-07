import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import {
  AGRICULTURE_SECTOR_CODES,
  AGRICULTURE_SECTOR_PROFILES,
  YEMENI_AGRI_UNITS,
  assertInternalSectorAccess,
  assertSameSectorIsolation,
  buildOnboardingSectorSelection,
  calculatePartialOrBulkPrice,
  convertBetweenAgriUnits,
  createInternalWorkspaceScope,
  listClientPortalCatalog,
  processDairyMilkConversion,
  recordLivestockMortalityAndHealth,
  recordShrinkageAndRepack,
  selectFefoLots,
  SectorIsolationError,
} from "../src/lib/agriculture/agriSectorEngine";
import { DEFAULT_TAB_TITLE, buildEnglishTabTitle } from "../src/lib/branding";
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
import { GET as sectorsGET } from "../src/app/api/agriculture/sectors/route";
import { GET as opsGET, POST as opsPOST } from "../src/app/api/agriculture/operations/route";
import { GET as itemsGET, POST as itemsPOST } from "../src/app/api/inventory/items/route";
import { GET as warehousesGET } from "../src/app/api/inventory/warehouses/route";
import { POST as movementsPOST } from "../src/app/api/inventory/movements/route";
import { GET as portalCatalogGET } from "../src/app/api/client-portal/catalog/route";
import { GET as portalMarketplaceGET } from "../src/app/api/client-portal/marketplace/route";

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

describe("Phase 1 — Agricultural Sectors, Yemeni Units, Strict Sector Isolation & Cross-Sector Client Portal", () => {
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

  it("verifies Python domain modules & TypeScript parity across all 7 sectors, 12 Yemeni units, FEFO, Livestock & Dairy", () => {
    const pyScript = `
import json, sys
from datetime import datetime, timedelta
from decimal import Decimal
sys.path.insert(0, ${JSON.stringify(path.join(process.cwd(), "src/lib"))})
from agriculture_py import (
  YEMENI_AGRI_UNITS, AGRICULTURE_SECTOR_PROFILES, AgricultureSectorCode,
  TenantBusinessType, MarketplaceParticipantRole, StorageClimateType,
  YemeniCropCategory, ProduceGrade, WarehouseTier, HarvestLotBatch,
  ClientPortalOfferItem, convert_between_agri_units, calculate_partial_or_bulk_price,
  select_fefo_lots, record_shrinkage_and_repack, record_livestock_mortality_and_health,
  process_dairy_milk_conversion, build_onboarding_sector_selection,
  create_internal_workspace_scope, assert_internal_sector_access,
  assert_same_sector_isolation, list_client_portal_catalog, SectorIsolationError
)

assert len(YEMENI_AGRI_UNITS) == 12
assert len(AGRICULTURE_SECTOR_PROFILES) == 7
assert AGRICULTURE_SECTOR_PROFILES[AgricultureSectorCode.QAT].priority_rank == 1
assert AGRICULTURE_SECTOR_PROFILES[AgricultureSectorCode.QAT].ar_name == "القات وتجارة القات"

assert convert_between_agri_units(2, "ALAQIYAH", "KG") == Decimal("8.0000")
assert convert_between_agri_units(1, "SACK", "KG") == Decimal("50.0000")
assert convert_between_agri_units(1, "QUFFAH", "KG") == Decimal("20.0000")
assert convert_between_agri_units(1, "CRATE", "KG") == Decimal("12.0000")

now = datetime(2026, 12, 7, 10, 0, 0)
l1 = HarvestLotBatch("L1", "I1", YemeniCropCategory.QAT_AND_CASH_CROPS, "مزرعة أ", "صباح", now, ProduceGrade.GRADE_A, WarehouseTier.MAIN, StorageClimateType.SHADED_VENTILATED, Decimal("30"), Decimal("5000"), expires_at=now + timedelta(days=2), partial_markup_pct=Decimal("10"))
l2 = HarvestLotBatch("L2", "I1", YemeniCropCategory.QAT_AND_CASH_CROPS, "مزرعة ب", "مساء", now - timedelta(hours=3), ProduceGrade.GRADE_A, WarehouseTier.MAIN, StorageClimateType.COLD_STORAGE, Decimal("50"), Decimal("5000"), expires_at=now + timedelta(days=1), partial_markup_pct=Decimal("10"))
allocs = select_fefo_lots([l1, l2], Decimal("60"))
assert allocs[0]["lot"].lot_id == "L2" and allocs[0]["allocated_kg"] == Decimal("50.000")
assert allocs[1]["lot"].lot_id == "L1" and allocs[1]["allocated_kg"] == Decimal("10.000")

partial_price = calculate_partial_or_bulk_price(l1, Decimal("10"))
assert partial_price["is_partial_sale"] is True
assert partial_price["effective_price_per_kg"] == Decimal("5500.00")

shrink = record_shrinkage_and_repack(available_kg=Decimal("30"), shrinkage_kg=Decimal("2.5"), reason_ar="ذبول", climate_type=StorageClimateType.SHADED_VENTILATED)
assert shrink["remaining_kg"] == Decimal("27.500")
assert shrink["requires_ledger_adjustment"] is True

liv = record_livestock_mortality_and_health(head_count=20, live_weight_kg=Decimal("900"), mortality_heads=2, quarantined_heads=1)
assert liv["remaining_heads"] == 18 and liv["healthy_heads"] == 17 and liv["remaining_live_weight_kg"] == Decimal("810.000")

dry = process_dairy_milk_conversion(input_liters=Decimal("500"), yield_ratio=Decimal("0.45"), spoilage_liters=Decimal("10"), chiller_temp_c=Decimal("4.0"))
assert dry["cold_chain_compliant"] is True and dry["net_chilled_liters"] == Decimal("490.000") and dry["converted_output_qty"] == Decimal("220.500")

qat_scope = create_internal_workspace_scope(tenant_id="qat_only", participant_role=MarketplaceParticipantRole.BROKER, business_type=TenantBusinessType.MARKET_COMMISSION_AGENT, selected_sectors=[AgricultureSectorCode.QAT])
assert qat_scope.is_specialized_single_sector is True
try:
    assert_internal_sector_access(qat_scope, AgricultureSectorCode.DAIRY)
    raise AssertionError("Expected SectorIsolationError")
except SectorIsolationError:
    pass

try:
    assert_same_sector_isolation(AgricultureSectorCode.QAT, AgricultureSectorCode.VEGETABLES, "transfer")
    raise AssertionError("Expected SectorIsolationError")
except SectorIsolationError:
    pass

offers = [
    ClientPortalOfferItem("o1", "t1", "بائع قات", MarketplaceParticipantRole.BROKER, AgricultureSectorCode.QAT, "قات", True, "ALAQIYAH", Decimal("12000"), True),
    ClientPortalOfferItem("o2", "t2", "مربي مواشي", MarketplaceParticipantRole.PRODUCER, AgricultureSectorCode.LIVESTOCK, "خروف", False, "HEAD", Decimal("85000"), True),
    ClientPortalOfferItem("o3", "t3", "معمل ألبان", MarketplaceParticipantRole.TENANT, AgricultureSectorCode.DAIRY, "حليب", True, "LITER", Decimal("900"), True),
]
assert len(list_client_portal_catalog(offers)) == 3
assert len(list_client_portal_catalog(offers, sector_code=AgricultureSectorCode.LIVESTOCK)) == 1
assert len(list_client_portal_catalog(offers, only_partial_supported=True)) == 2
print(json.dumps({"ok": True}))
`;
    const pyOut = execFileSync("python3", ["-B", "-c", pyScript], { encoding: "utf8" }).trim();
    assert.equal(JSON.parse(pyOut).ok, true);

    // TypeScript mirror assertions
    assert.equal(AGRICULTURE_SECTOR_CODES.length, 7);
    assert.equal(AGRICULTURE_SECTOR_CODES[0], "QAT");
    assert.equal(AGRICULTURE_SECTOR_PROFILES.QAT.arName, "القات وتجارة القات");
    assert.equal(Object.keys(YEMENI_AGRI_UNITS).length, 12);
    for (const arUnit of ["كجم", "طن", "علاقية", "ربطة", "صندوق", "كرتون", "جوال", "قفة", "رأس", "قطيع", "كجم وزن حي", "لتر"]) {
      assert.ok(
        Object.values(YEMENI_AGRI_UNITS).some((u) => u.arLabel === arUnit),
        `Missing Yemeni unit ${arUnit}`
      );
    }

    assert.equal(convertBetweenAgriUnits(3, "ALAQIYAH", "KG"), 12);
    assert.equal(convertBetweenAgriUnits(2, "QUFFAH", "KG"), 40);

    const fefo = selectFefoLots(
      [
        { id: "a", availableKg: 20, harvestedAt: "2026-12-06T08:00:00Z", expiresAt: "2026-12-12" },
        { id: "b", availableKg: 15, harvestedAt: "2026-12-06T09:00:00Z", expiresAt: "2026-12-09" },
      ],
      25
    );
    assert.equal(fefo[0].lot.id, "b");
    assert.equal(fefo[0].allocatedKg, 15);
    assert.equal(fefo[1].lot.id, "a");
    assert.equal(fefo[1].allocatedKg, 10);

    const priceRes = calculatePartialOrBulkPrice({ availableKg: 40, unitPricePerKg: 2000, partialMarkupPct: 10 }, 10, 100);
    assert.equal(priceRes.isPartialSale, true);
    assert.equal(priceRes.effectivePricePerKg, 2200);

    const shrink = recordShrinkageAndRepack({ availableKg: 40, shrinkageKg: 2, reasonAr: "ذبول", climateType: "SHADED_VENTILATED" });
    assert.equal(shrink.remainingKg, 38);

    const liv = recordLivestockMortalityAndHealth({ headCount: 10, liveWeightKg: 450, mortalityHeads: 1, quarantinedHeads: 2 });
    assert.equal(liv.remainingHeads, 9);
    assert.equal(liv.healthyHeads, 7);
    assert.equal(liv.remainingLiveWeightKg, 405);

    const dairy = processDairyMilkConversion({ inputLiters: 200, yieldRatio: 0.5, spoilageLiters: 10, chillerTempC: 4 });
    assert.equal(dairy.coldChainCompliant, true);
    assert.equal(dairy.convertedOutputQty, 95);

    const scope = createInternalWorkspaceScope({
      tenantId: "t_livestock",
      participantRole: "PRODUCER",
      businessType: "HERDER_LIVESTOCK_RANCH",
      selectedSectors: ["LIVESTOCK"],
    });
    assert.throws(() => assertInternalSectorAccess(scope, "QAT"), SectorIsolationError);
    assert.throws(() => assertSameSectorIsolation("QAT", "DAIRY", "test"), SectorIsolationError);
    assert.equal(
      listClientPortalCatalog([
        {
          offerId: "1",
          sellerTenantId: "t1",
          sellerDisplayName: "T1",
          sellerRole: "BROKER",
          sectorCode: "QAT",
          itemNameAr: "قات",
          allowsPartial: true,
          unitCode: "ALAQIYAH",
          unitLabelAr: "علاقية",
          unitPrice: 10000,
          currency: "YER",
          publishedToPortal: true,
          availabilityStatus: "AVAILABLE",
        },
        {
          offerId: "2",
          sellerTenantId: "t2",
          sellerDisplayName: "T2",
          sellerRole: "PRODUCER",
          sectorCode: "DAIRY",
          itemNameAr: "حليب",
          allowsPartial: true,
          unitCode: "LITER",
          unitLabelAr: "لتر",
          unitPrice: 800,
          currency: "YER",
          publishedToPortal: true,
          availabilityStatus: "AVAILABLE",
        },
      ]).length,
      2
    );

    const sel = buildOnboardingSectorSelection("INTEGRATED_AGRI_ENTERPRISE", ["DAIRY", "QAT"]);
    assert.deepEqual(sel.enabledSectors, ["QAT", "DAIRY"]);
    assert.equal(sel.primarySector, "QAT");
  });

  it("enforces tenant onboarding sector selection, strict internal isolation, sector ops, and cross-sector /client/portal browsing", async () => {
    let rootAdminId = "";
    await runWithTenant("default", async () => {
      const existing = await prisma.user.findFirst({ where: { role: "SUPER_ADMIN", active: true } });
      if (existing) {
        rootAdminId = existing.id;
      } else {
        const created = await prisma.user.create({
          data: {
            username: `p1_root_${Date.now()}`,
            name: "Root Admin",
            fullName: "Root Admin",
            email: `p1_root_${Date.now()}@qat.world`,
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

    const qatSlug = `p1qat-${Date.now().toString().slice(-5)}`;
    const dairySlug = `p1dry-${Date.now().toString().slice(-5)}`;
    const livestockSlug = `p1liv-${Date.now().toString().slice(-5)}`;
    const multiSlug = `p1mul-${Date.now().toString().slice(-5)}`;

    const qatTid = normalizeTenantId(qatSlug);
    const dairyTid = normalizeTenantId(dairySlug);
    const livestockTid = normalizeTenantId(livestockSlug);
    const multiTid = normalizeTenantId(multiSlug);
    createdTenantIds.push(qatTid, dairyTid, livestockTid, multiTid);

    // 1. Provision specialized Qat, Dairy, Livestock & multi-sector tenants + signed test licenses
    const privKey = crypto.createPrivateKey(
      fs.readFileSync(path.join(process.cwd(), "keys", "uas-license-private.pem"), "utf8")
    );
    const installTestLicense = (slug: string, name: string) => {
      const base = {
        license_id: `UAS-P1-${slug.toUpperCase()}`,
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
      { slug: qatSlug, name: "وكالة قات متخصصة", tenantType: "MARKET_COMMISSION_AGENT", participantRole: "BROKER", selectedSectors: ["QAT"] },
      { slug: dairySlug, name: "معمل ألبان متخصص", tenantType: "DAIRY_PROCESSOR", participantRole: "PRODUCER", selectedSectors: ["DAIRY"] },
      { slug: livestockSlug, name: "حظيرة مواشي متخصصة", tenantType: "HERDER_LIVESTOCK_RANCH", participantRole: "PRODUCER", selectedSectors: ["LIVESTOCK"] },
      { slug: multiSlug, name: "مؤسسة زراعية متكاملة", tenantType: "INTEGRATED_AGRI_ENTERPRISE", participantRole: "TENANT", selectedSectors: ["QAT", "VEGETABLES"] },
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
      assert.equal(provRes.status, 201, `Provision failed for ${cfg.slug}`);
      const provJson = await provRes.json();
      assert.deepEqual(provJson.onboarding?.enabledSectors, cfg.selectedSectors);
      installTestLicense(cfg.slug, cfg.name);
    }

    const issueTenantAdminToken = async (tid: string) => {
      let uid = "";
      await runWithTenant(tid, async () => {
        const u = await prisma.user.findFirstOrThrow({ where: { role: "SUPER_ADMIN" } });
        uid = u.id;
      });
      return issueSessionToken({ userId: uid, userRole: "SUPER_ADMIN", tenantId: tid, userDisplay: "Admin" });
    };

    const qatToken = await issueTenantAdminToken(qatTid);
    const dairyToken = await issueTenantAdminToken(dairyTid);
    const livestockToken = await issueTenantAdminToken(livestockTid);
    const multiToken = await issueTenantAdminToken(multiTid);

    // 2. Specialized Qat tenant sees ONLY QAT internally and gets 403 on DAIRY/LIVESTOCK
    const qatSectorsRes = await sectorsGET(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/sectors`, { host: `${qatSlug}.qat.world`, token: qatToken })
    );
    assert.equal(qatSectorsRes.status, 200);
    const qatSectorsJson = await qatSectorsRes.json();
    assert.equal(qatSectorsJson.scope.isSpecializedSingleSector, true);
    assert.deepEqual(qatSectorsJson.scope.allowedSectors, ["QAT"]);

    const qatBlockedDairy = await opsGET(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/operations?sector=DAIRY`, { host: `${qatSlug}.qat.world`, token: qatToken })
    );
    assert.equal(qatBlockedDairy.status, 403);

    const qatBlockedItemPost = await itemsPOST(
      makeReq(`https://${qatSlug}.qat.world/api/inventory/items`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: { nameAr: "حليب مخالف", sectorType: "DAIRY" },
      })
    );
    assert.equal(qatBlockedItemPost.status, 403);

    // 3. Multi-sector tenant cannot store/move a QAT item inside WH-SEC-VEGETABLES
    const multiWhRes = await warehousesGET(
      makeReq(`https://${multiSlug}.qat.world/api/inventory/warehouses`, { host: `${multiSlug}.qat.world`, token: multiToken })
    );
    const multiWhJson = await multiWhRes.json();
    const vegWh = multiWhJson.warehouses.find((w: { sectorCode?: string }) => w.sectorCode === "VEGETABLES");
    assert.ok(vegWh, "VEGETABLES warehouse must be provisioned for multi-sector tenant");

    const qatReceive = await opsPOST(
      makeReq(`https://${multiSlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${multiSlug}.qat.world`,
        token: multiToken,
        body: {
          action: "RECEIVE_LOT",
          sectorCode: "QAT",
          itemNameAr: "قات همداني فاخر",
          unitCode: "ALAQIYAH",
          quantity: 10,
          unitPricePerKg: 4000,
          climateType: "SHADED_VENTILATED",
        },
      })
    );
    assert.equal(qatReceive.status, 201);
    const qatReceiveJson = await qatReceive.json();
    assert.equal(qatReceiveJson.qtyKg, 40);

    const crossMoveBlocked = await movementsPOST(
      makeReq(`https://${multiSlug}.qat.world/api/inventory/movements`, {
        method: "POST",
        host: `${multiSlug}.qat.world`,
        token: multiToken,
        body: {
          itemId: qatReceiveJson.item.id,
          warehouseId: vegWh.id,
          movementType: "ADJUSTMENT_IN",
          enteredQty: 5,
        },
      })
    );
    assert.equal(crossMoveBlocked.status, 400);

    // 4. Qat tenant receives lot, allocates FEFO, records shrinkage, publishes offer to portal
    const qatOpRec = await opsPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "RECEIVE_LOT",
          sectorCode: "QAT",
          itemNameAr: "قات صوطي درجة أولى",
          unitCode: "ALAQIYAH",
          quantity: 10,
          unitPricePerKg: 5000,
          expiresAt: "2026-12-10",
          partialMarkupPct: 10,
        },
      })
    );
    assert.equal(qatOpRec.status, 201);
    const qatRecData = await qatOpRec.json();

    const qatFefoRes = await opsPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "ALLOCATE_FEFO",
          sectorCode: "QAT",
          itemId: qatRecData.item.id,
          quantity: 8,
          unitCode: "KG",
        },
      })
    );
    assert.equal(qatFefoRes.status, 201);
    const qatFefoJson = await qatFefoRes.json();
    assert.equal(qatFefoJson.totalAllocatedKg, 8);

    const qatPubRes = await opsPOST(
      makeReq(`https://${qatSlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${qatSlug}.qat.world`,
        token: qatToken,
        body: {
          action: "PUBLISH_OFFER_TO_PORTAL",
          sectorCode: "QAT",
          itemId: qatRecData.item.id,
          titleAr: "قات صوطي منشور للبوابة",
          unitCode: "ALAQIYAH",
          unitPrice: 20000,
          partialUnitPrice: 5500,
          allowsPartial: true,
        },
      })
    );
    assert.equal(qatPubRes.status, 201);

    // 5. Livestock tenant: intake + mortality/health + publish offer
    const livIntake = await opsPOST(
      makeReq(`https://${livestockSlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${livestockSlug}.qat.world`,
        token: livestockToken,
        body: {
          action: "LIVESTOCK_INTAKE",
          sectorCode: "LIVESTOCK",
          species: "SHEEP",
          headCount: 20,
          liveWeightKg: 900,
          unitPricePerLiveKg: 2500,
        },
      })
    );
    assert.equal(livIntake.status, 201);
    const livIntakeJson = await livIntake.json();

    const livHealth = await opsPOST(
      makeReq(`https://${livestockSlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${livestockSlug}.qat.world`,
        token: livestockToken,
        body: {
          action: "LIVESTOCK_MORTALITY_HEALTH",
          sectorCode: "LIVESTOCK",
          lotId: livIntakeJson.lot.id,
          mortalityHeads: 1,
          quarantinedHeads: 1,
        },
      })
    );
    assert.equal(livHealth.status, 201);
    const livHealthJson = await livHealth.json();
    assert.equal(livHealthJson.health.remainingHeads, 19);

    const livPub = await opsPOST(
      makeReq(`https://${livestockSlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${livestockSlug}.qat.world`,
        token: livestockToken,
        body: {
          action: "PUBLISH_OFFER_TO_PORTAL",
          sectorCode: "LIVESTOCK",
          itemId: livIntakeJson.item.id,
          titleAr: "أغنام بلدي حية",
          unitCode: "HEAD",
          unitPrice: 95000,
          allowsPartial: false,
        },
      })
    );
    assert.equal(livPub.status, 201);

    // 6. Dairy tenant: milk intake + processing conversion + publish offer
    const dryIntake = await opsPOST(
      makeReq(`https://${dairySlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${dairySlug}.qat.world`,
        token: dairyToken,
        body: {
          action: "DAIRY_MILK_INTAKE",
          sectorCode: "DAIRY",
          liters: 400,
          chillerTempC: 3.8,
          unitPricePerLiter: 700,
        },
      })
    );
    assert.equal(dryIntake.status, 201);
    const dryIntakeJson = await dryIntake.json();
    assert.equal(dryIntakeJson.coldChainCompliant, true);

    const dryConv = await opsPOST(
      makeReq(`https://${dairySlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${dairySlug}.qat.world`,
        token: dairyToken,
        body: {
          action: "DAIRY_PROCESS_CONVERSION",
          sectorCode: "DAIRY",
          lotId: dryIntakeJson.lot.id,
          yieldRatio: 0.5,
          spoilageLiters: 10,
          outputItemNameAr: "لبن طازج مبرد",
        },
      })
    );
    assert.equal(dryConv.status, 201);
    const dryConvJson = await dryConv.json();
    assert.equal(dryConvJson.conversion.convertedOutputQty, 195);

    const dryPub = await opsPOST(
      makeReq(`https://${dairySlug}.qat.world/api/agriculture/operations`, {
        method: "POST",
        host: `${dairySlug}.qat.world`,
        token: dairyToken,
        body: {
          action: "PUBLISH_OFFER_TO_PORTAL",
          sectorCode: "DAIRY",
          itemId: dryConvJson.outputItem.id,
          titleAr: "لبن طازج مبرد",
          unitCode: "LITER",
          unitPrice: 950,
          allowsPartial: true,
        },
      })
    );
    assert.equal(dryPub.status, 201);

    // 7. Cross-sector /client/portal marketplace returns offers from QAT, LIVESTOCK, and DAIRY
    const mktAll = await portalMarketplaceGET(
      makeReq("https://qat.world/api/client-portal/marketplace?crossTenant=true", { host: "qat.world" })
    );
    assert.equal(mktAll.status, 200);
    const mktAllJson = await mktAll.json();
    const offeredSectors = new Set((mktAllJson.offers as Array<{ sectorCode: string }>).map((o) => o.sectorCode));
    assert.ok(offeredSectors.has("QAT"));
    assert.ok(offeredSectors.has("LIVESTOCK"));
    assert.ok(offeredSectors.has("DAIRY"));

    const mktDairyOnly = await portalMarketplaceGET(
      makeReq("https://qat.world/api/client-portal/marketplace?crossTenant=true&sectorCode=DAIRY", { host: "qat.world" })
    );
    assert.equal(mktDairyOnly.status, 200);
    const mktDairyJson = await mktDairyOnly.json();
    assert.ok(mktDairyJson.offers.length >= 1);
    assert.ok(mktDairyJson.offers.every((o: { sectorCode: string }) => o.sectorCode === "DAIRY"));

    const catCheck = await portalCatalogGET(
      makeReq(`https://${qatSlug}.qat.world/api/client-portal/catalog?agricultureSector=QAT`, { host: `${qatSlug}.qat.world` })
    );
    assert.equal(catCheck.status, 200);

    // 8. Verify internal items isolation check on qatSlug returns only QAT items
    const qatItemsRes = await itemsGET(
      makeReq(`https://${qatSlug}.qat.world/api/inventory/items`, { host: `${qatSlug}.qat.world`, token: qatToken })
    );
    assert.equal(qatItemsRes.status, 200);
    const qatItemsJson = await qatItemsRes.json();
    assert.ok(qatItemsJson.items.every((i: { sectorType: string }) => i.sectorType === "QAT"));

    // 9. Preserve title invariant
    assert.equal(DEFAULT_TAB_TITLE, "UAS | Agriculture Online");
    assert.equal(buildEnglishTabTitle(null, "default"), "UAS | Agriculture Online");
  });
});
