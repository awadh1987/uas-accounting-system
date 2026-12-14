import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "uq-dual-mode-"));

describe("uas-qat dual-mode registration (trial_30d vs paid_permanent)", () => {
  let sub: typeof import("../src/lib/billing/subscriptionService");
  let createRoute: typeof import("../src/app/api/public/subscriptions/route");
  const issued: Record<string, unknown>[] = [];

  before(async () => {
    process.env.TRADING_YE_BILLING_DIR = path.join(tmp, "billing");
    process.env.TRADING_YE_PRICING_FILE = path.join(tmp, "pricing.json");
    process.env.TRADING_YE_ATTACHMENTS_DIR = path.join(tmp, "att");
    sub = await import("../src/lib/billing/subscriptionService");
    createRoute = await import("../src/app/api/public/subscriptions/route");
    sub.setSubscriptionDepsForTests({
      isSlugTaken: async () => false,
      issueLicense: async (input) => {
        issued.push(input);
        return {
          licenseId: `LIC-${String(input.slug)}`,
          slug: String(input.slug),
          workspaceUrl: `https://${String(input.slug)}.qat.world`,
        };
      },
    });
  });

  after(() => {
    sub.setSubscriptionDepsForTests(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("activates 30-day free trial immediately when registration_mode is omitted or trial_30d", async () => {
    const req = new NextRequest("https://qat.world/api/public/subscriptions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "uq-dual-trial-default-001",
      },
      body: JSON.stringify({
        companyName: "مؤسسة القمة للتجارة",
        preferredSlug: "alqimmah-trial",
        contactEmail: "owner@alqimmah.ye",
        adminName: "محمد القمة",
        contactPhone: "+967771234567",
      }),
    });
    const res = await createRoute.POST(req);
    assert.equal(res.status, 201);
    const body = (await res.json()) as Record<string, unknown>;
    const order = body.order as Record<string, unknown>;

    assert.equal(body.success, true);
    assert.equal(body.registration_mode, "trial_30d");
    assert.equal(body.plan_tier, "starter");
    assert.equal(body.billing_cycle, "monthly");
    assert.equal(body.billing_status, "trial");
    assert.equal(body.payment_method, "none");
    assert.equal(body.payment_reference, null);
    assert.equal(typeof body.trial_ends_at, "string");
    assert.equal(order.status, "LICENSE_ISSUED");
    assert.equal(order.amount, 0);
    assert.equal(order.validityDays, 30);
    assert.equal(issued.some((x) => x.slug === "alqimmah-trial" && x.validityDays === 30), true);
  });

  it("registers paid_permanent with Kuraimi, annual cycle normalized to yearly, SAR, and payment_reference", async () => {
    const req = new NextRequest("https://qat.world/api/public/subscriptions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "uq-dual-paid-kuraimi-001",
      },
      body: JSON.stringify({
        registration_mode: "paid_permanent",
        plan_tier: "pro",
        billing_cycle: "annual",
        default_currency: "SAR",
        payment_method: "kuraimi",
        payment_reference: "KRM-UQ-9901",
        companyName: "شركة الوادي التجاري",
        preferredSlug: "alwadi-paid",
        contactEmail: "wadi@example.ye",
        adminName: "صالح الوادي",
      }),
    });
    const res = await createRoute.POST(req);
    assert.equal(res.status, 201);
    const body = (await res.json()) as Record<string, unknown>;
    const order = body.order as Record<string, unknown>;

    assert.equal(body.success, true);
    assert.equal(body.registration_mode, "paid_permanent");
    assert.equal(body.plan_tier, "pro");
    assert.equal(body.billing_cycle, "yearly");
    assert.equal(body.billing_status, "paid_pending_verification");
    assert.equal(body.payment_method, "kuraimi");
    assert.equal(body.payment_reference, "KRM-UQ-9901");
    assert.equal(body.trial_ends_at, null);
    assert.equal(body.default_currency, "SAR");
    assert.equal(order.status, "PENDING_VERIFICATION");
    assert.equal(order.amount, 2175);
  });

  it("registers paid_permanent with cash and no reference as active", async () => {
    const req = new NextRequest("https://qat.world/api/public/subscriptions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "uq-dual-paid-cash-001",
      },
      body: JSON.stringify({
        registration_mode: "paid_permanent",
        plan_tier: "enterprise",
        billing_cycle: "monthly",
        default_currency: "USD",
        payment_method: "cash",
        companyName: "مجموعة الخليج التجارية",
        preferredSlug: "gulf-group-cash",
        contactEmail: "gulf@example.ye",
        adminName: "عادل الحضرمي",
      }),
    });
    const res = await createRoute.POST(req);
    assert.equal(res.status, 201);
    const body = (await res.json()) as Record<string, unknown>;
    const order = body.order as Record<string, unknown>;

    assert.equal(body.registration_mode, "paid_permanent");
    assert.equal(body.plan_tier, "enterprise");
    assert.equal(body.billing_cycle, "monthly");
    assert.equal(body.billing_status, "active");
    assert.equal(body.payment_method, "cash");
    assert.equal(body.payment_reference, null);
    assert.equal(body.trial_ends_at, null);
    assert.equal(order.status, "PENDING_PAYMENT");
    assert.equal(order.amount, 115);
  });

  it("supports single-sector, multi-sector, backward-compatible default, and rejects invalid sectors", async () => {
    const reqSingle = new NextRequest("https://qat.world/api/public/subscriptions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "uq-sector-single-001",
      },
      body: JSON.stringify({
        companyName: "مزرعة الفواكه الحديثة",
        preferredSlug: "modern-fruits-co",
        contactEmail: "fruits@example.ye",
        selected_sectors: ["fruits"],
      }),
    });
    const resSingle = await createRoute.POST(reqSingle);
    assert.equal(resSingle.status, 201);
    const bodySingle = (await resSingle.json()) as Record<string, unknown>;
    assert.deepEqual(bodySingle.selected_sectors, ["FRUITS"]);
    assert.deepEqual(bodySingle.enabled_sectors, ["FRUITS"]);
    assert.equal(bodySingle.primary_sector, "FRUITS");
    assert.equal(
      issued.some(
        (x) =>
          x.slug === "modern-fruits-co" &&
          Array.isArray(x.selectedSectors) &&
          (x.selectedSectors as string[]).length === 1 &&
          (x.selectedSectors as string[])[0] === "FRUITS"
      ),
      true
    );

    const reqMulti = new NextRequest("https://qat.world/api/public/subscriptions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "uq-sector-multi-001",
      },
      body: JSON.stringify({
        registration_mode: "paid_permanent",
        plan_tier: "pro",
        billing_cycle: "monthly",
        default_currency: "YER",
        payment_method: "kuraimi",
        payment_reference: "KRM-MULTI-001",
        companyName: "مجمع السلة المتكاملة",
        preferredSlug: "basket-multi-co",
        contactEmail: "multi@example.ye",
        selected_sectors: ["vegetables", "fruits", "dairy"],
      }),
    });
    const resMulti = await createRoute.POST(reqMulti);
    assert.equal(resMulti.status, 201);
    const bodyMulti = (await resMulti.json()) as Record<string, unknown>;
    assert.deepEqual(bodyMulti.selected_sectors, ["VEGETABLES", "FRUITS", "DAIRY"]);
    assert.deepEqual(bodyMulti.enabled_sectors, ["VEGETABLES", "FRUITS", "DAIRY"]);
    assert.equal(bodyMulti.primary_sector, "VEGETABLES");

    const reqDefault = new NextRequest("https://qat.world/api/public/subscriptions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "uq-sector-default-001",
      },
      body: JSON.stringify({
        companyName: "مؤسسة الافتراضي للقات",
        preferredSlug: "default-qat-co",
        contactEmail: "defqat@example.ye",
      }),
    });
    const resDefault = await createRoute.POST(reqDefault);
    assert.equal(resDefault.status, 201);
    const bodyDefault = (await resDefault.json()) as Record<string, unknown>;
    assert.deepEqual(bodyDefault.selected_sectors, ["QAT"]);
    assert.equal(bodyDefault.primary_sector, "QAT");

    const reqBad = new NextRequest("https://qat.world/api/public/subscriptions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "uq-sector-bad-001",
      },
      body: JSON.stringify({
        companyName: "شركة قطاع خاطئ",
        preferredSlug: "bad-sector-co",
        contactEmail: "bad@example.ye",
        selected_sectors: ["unknown_sector"],
      }),
    });
    const resBad = await createRoute.POST(reqBad);
    assert.equal(resBad.status, 400);

    const getRes = await createRoute.GET();
    const getBody = (await getRes.json()) as { sectors?: Array<{ code: string }> };
    assert.equal(Array.isArray(getBody.sectors) && getBody.sectors.length, 7);
  });

  it("provisions WH-SEC and CC-SEC infrastructure for selected and newly added sectors without deleting prior data", async () => {
    const { prisma } = await import("../src/lib/prisma");
    const { ensureSectorInfrastructureProvisionedTx } = await import(
      "../src/lib/agriculture/sectorWorkspaceServer"
    );

    const initial = await prisma.$transaction((tx) =>
      ensureSectorInfrastructureProvisionedTx(tx, ["VEGETABLES", "DAIRY"])
    );
    assert.deepEqual(
      initial.warehouses.map((w) => w.code),
      ["WH-SEC-VEGETABLES", "WH-SEC-DAIRY"]
    );
    assert.deepEqual(
      initial.costCenters.map((c) => c.code),
      ["CC-SEC-VEGETABLES", "CC-SEC-DAIRY"]
    );

    const expanded = await prisma.$transaction((tx) =>
      ensureSectorInfrastructureProvisionedTx(tx, ["VEGETABLES", "DAIRY", "FRUITS"])
    );
    assert.deepEqual(
      expanded.warehouses.map((w) => w.code),
      ["WH-SEC-VEGETABLES", "WH-SEC-DAIRY", "WH-SEC-FRUITS"]
    );

    const whCount = await prisma.warehouse.count({
      where: { code: { in: ["WH-SEC-VEGETABLES", "WH-SEC-DAIRY", "WH-SEC-FRUITS"] } },
    });
    assert.equal(whCount, 3);
  });

  it("resolves all 7 starter sector catalog presets and loads items idempotently without overwriting", async () => {
    const { AGRICULTURE_SECTOR_CODES, getStarterSectorCatalogPreset } = await import(
      "../src/lib/agriculture/agriSectorEngine"
    );
    const { DEFAULT_UOMS } = await import("../src/lib/multiUnitInventoryEngine");
    const validUnitCodes = new Set(DEFAULT_UOMS.map((u) => u.code.toUpperCase()));

    assert.equal(AGRICULTURE_SECTOR_CODES.length, 7);
    for (const sector of AGRICULTURE_SECTOR_CODES) {
      const pack = getStarterSectorCatalogPreset(sector);
      assert.equal(pack.sectorCode, sector);
      assert.ok(pack.items.length >= 3, `Expected >= 3 starter items for ${sector}`);
      for (const item of pack.items) {
        assert.ok(item.sku.startsWith("STARTER-"));
        assert.ok(item.nameAr.length > 0 && item.nameEn.length > 0);
        assert.ok(
          validUnitCodes.has(item.unitCode.toUpperCase()),
          `Invalid unitCode ${item.unitCode} for ${sector}`
        );
      }
    }

    const { prisma } = await import("../src/lib/prisma");
    const { loadStarterSectorCatalogTx } = await import(
      "../src/lib/agriculture/sectorWorkspaceServer"
    );

    const targetSectors = ["QAT", "VEGETABLES", "DAIRY"] as const;
    const expectedTotal = targetSectors.reduce(
      (acc, sec) => acc + getStarterSectorCatalogPreset(sec).items.length,
      0
    );

    const firstPass = await prisma.$transaction((tx) =>
      loadStarterSectorCatalogTx(tx, [...targetSectors])
    );
    assert.equal(firstPass.createdCount, expectedTotal);
    assert.equal(firstPass.skippedCount, 0);

    // Verify idempotency: second run creates 0 and skips all existing SKUs
    const secondPass = await prisma.$transaction((tx) =>
      loadStarterSectorCatalogTx(tx, [...targetSectors])
    );
    assert.equal(secondPass.createdCount, 0);
    assert.equal(secondPass.skippedCount, expectedTotal);

    const dbCount = await prisma.inventoryItem.count({
      where: {
        sku: {
          in: targetSectors.flatMap((sec) =>
            getStarterSectorCatalogPreset(sec).items.map((it) => it.sku)
          ),
        },
      },
    });
    assert.equal(dbCount, expectedTotal);
    await prisma.$disconnect();
  });
});
