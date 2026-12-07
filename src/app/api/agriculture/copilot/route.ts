import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import {
  AGRICULTURE_SECTOR_PROFILES,
  assertInternalSectorAccess,
  isAgricultureSectorCode,
  parseLotGradeMeta,
  resolveSectorCostCenterCode,
  SectorIsolationError,
  type AgricultureSectorCode,
} from "@/lib/agriculture/agriSectorEngine";
import { parseDispatchManifestPayload } from "@/lib/agriculture/agriPhase2Engine";
import { evaluateSectorOperationalAlerts } from "@/lib/agriculture/agriPhase3Engine";
import {
  buildSectorAwareCopilotReply,
  type SectorCopilotSnapshot,
} from "@/lib/agriculture/agriCopilotOcrEngine";
import { readSectorPricingOfferStore } from "@/app/api/agriculture/pricing-offers/route";
import { getActiveTenantSectorConfig } from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

async function buildLiveSectorCopilotSnapshot(
  sectorCode: AgricultureSectorCode
): Promise<SectorCopilotSnapshot> {
  const sectorCc = await prisma.costCenter.findUnique({
    where: { code: resolveSectorCostCenterCode(sectorCode) },
    select: { id: true },
  });

  const [items, rawLots, vendors, pricingStore, finSetting, claimsSetting, manifests] =
    await Promise.all([
      prisma.inventoryItem.findMany({
        where: { sectorType: sectorCode, isActive: true },
        select: { id: true },
      }),
      prisma.inventoryLot.findMany({
        where: { currentQuantity: { gt: 0 } },
        take: 200,
      }),
      prisma.vendor.findMany({
        where: { isActive: true, ...(sectorCc ? { costCenterId: sectorCc.id } : {}) },
        select: { id: true },
      }),
      readSectorPricingOfferStore(prisma, sectorCode),
      prisma.tenantIntegrationSetting
        .findUnique({ where: { id: `agri_p2_fin_${sectorCode.toLowerCase()}` } })
        .catch(() => null),
      prisma.tenantIntegrationSetting
        .findUnique({ where: { id: `agri_p3_claims_${sectorCode.toLowerCase()}` } })
        .catch(() => null),
      prisma.commercialDispatchOrder.findMany({
        where: { sectorType: sectorCode },
        take: 50,
      }),
    ]);

  const itemIds = new Set(items.map((i) => i.id));
  const sectorLots = rawLots
    .map((l) => {
      const parsed = parseLotGradeMeta(l.grade);
      const lotSec = parsed.meta.sectorCode || (l.itemId && itemIds.has(l.itemId) ? sectorCode : null);
      if (lotSec !== sectorCode) return null;
      return {
        id: l.id,
        lotNumber: l.lotNumber,
        sectorCode,
        currentQuantity: Number(l.currentQuantity),
        initialQuantity: Number(l.initialQuantity),
        shrinkageCount: Number(l.shrinkageCount || 0),
        receivedDate: l.receivedDate,
        expiresAt: parsed.meta.expiresAt || null,
        climateType: parsed.meta.climateType,
        chillerTempC: parsed.meta.chillerTempC ?? null,
        acidityPh: parsed.meta.acidityPh ?? null,
        species: parsed.meta.species,
        headCount: parsed.meta.headCount ?? null,
        quarantinedHeads: parsed.meta.quarantinedHeads ?? null,
        healthStatus: parsed.meta.healthStatus ?? null,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  let openAdvancesTotal = 0;
  const openAdvances: Array<{
    id: string;
    advanceNumber: string;
    sectorCode: AgricultureSectorCode;
    producerNameAr: string;
    remainingAmount: number;
    createdAt: string;
  }> = [];
  if (finSetting?.configJson) {
    try {
      const parsed = JSON.parse(finSetting.configJson) as {
        advances?: Array<{
          id: string;
          advanceNumber: string;
          producerNameAr: string;
          remainingAmount: number;
          createdAt: string;
        }>;
      };
      for (const a of parsed.advances || []) {
        const rem = Number(a.remainingAmount || 0);
        if (rem > 0) {
          openAdvancesTotal += rem;
          openAdvances.push({
            id: a.id,
            advanceNumber: a.advanceNumber,
            sectorCode,
            producerNameAr: a.producerNameAr,
            remainingAmount: rem,
            createdAt: a.createdAt,
          });
        }
      }
    } catch {
      // ignore invalid json
    }
  }

  let claimsCount = 0;
  if (claimsSetting?.configJson) {
    try {
      const parsed = JSON.parse(claimsSetting.configJson) as { claims?: unknown[] };
      claimsCount = Array.isArray(parsed.claims) ? parsed.claims.length : 0;
    } catch {
      // ignore invalid json
    }
  }

  const alerts = evaluateSectorOperationalAlerts({
    sectorCode,
    lots: sectorLots,
    manifests: manifests.map((m) => ({
      id: m.id,
      dispatchNumber: m.dispatchNumber,
      sectorCode,
      tripStatus: m.tripStatus,
      chillerTempC: parseDispatchManifestPayload(m.itemsJson)?.chillerTempC ?? null,
    })),
    openAdvances,
  });

  const totalStockBaseQty = Math.round(
    sectorLots.reduce((sum, l) => sum + Number(l.currentQuantity || 0), 0) * 100
  ) / 100;

  return {
    sectorCode,
    openLotsCount: sectorLots.length,
    totalStockBaseQty,
    producersCount: vendors.length,
    openAdvancesTotal: Math.round(openAdvancesTotal * 100) / 100,
    alerts,
    pricingTiers: pricingStore.tiers,
    activeSpecialOffersCount: pricingStore.specialOffers.filter((o) => o.isActive).length,
    claimsCount,
  };
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory" });
    if (!auth.ok) return auth.response;

    const sectorCfg = await getActiveTenantSectorConfig();
    const rawSector = (req.nextUrl.searchParams.get("sector") || sectorCfg.primarySector)
      .trim()
      .toUpperCase();
    if (!isAgricultureSectorCode(rawSector)) {
      return jsonError(`رمز القطاع غير صالح: ${rawSector}`, 400);
    }
    assertInternalSectorAccess(sectorCfg.scope, rawSector, "agriculture_copilot:GET");

    const snapshot = await buildLiveSectorCopilotSnapshot(rawSector);
    const reply = buildSectorAwareCopilotReply({
      prompt: req.nextUrl.searchParams.get("lang") === "en" ? "sector summary" : "ملخص القطاع",
      lang: req.nextUrl.searchParams.get("lang") === "en" ? "en" : "ar",
      scope: sectorCfg.scope,
      sectorCode: rawSector,
      snapshot,
    });

    return NextResponse.json({
      success: true,
      enabledSectors: sectorCfg.enabledSectors,
      sectorCode: rawSector,
      profile: AGRICULTURE_SECTOR_PROFILES[rawSector],
      snapshot,
      ...reply,
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("GET /api/agriculture/copilot error:", err);
    return jsonError("تعذر تحميل المساعد الذكي للقطاع", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, { moduleId: "inventory" });
    if (!auth.ok) return auth.response;

    const sectorCfg = await getActiveTenantSectorConfig();
    const rawSector = String(body.sectorCode || sectorCfg.primarySector).trim().toUpperCase();
    if (!isAgricultureSectorCode(rawSector)) {
      return jsonError(`رمز القطاع غير صالح: ${rawSector}`, 400);
    }
    assertInternalSectorAccess(sectorCfg.scope, rawSector, "agriculture_copilot:POST");

    const prompt = String(body.prompt || body.query || "").trim() || "ملخص القطاع";
    const lang = body.lang === "en" ? "en" : body.lang === "ar" ? "ar" : undefined;

    const snapshot = await buildLiveSectorCopilotSnapshot(rawSector);
    const result = buildSectorAwareCopilotReply({
      prompt,
      lang,
      scope: sectorCfg.scope,
      sectorCode: rawSector,
      snapshot,
    });

    if (!result.allowed) {
      return NextResponse.json(
        {
          success: false,
          code: "SECTOR_ISOLATION_VIOLATION",
          error: result.answer,
          ...result,
        },
        { status: 403 }
      );
    }

    return NextResponse.json({
      success: true,
      enabledSectors: sectorCfg.enabledSectors,
      sectorCode: rawSector,
      snapshot,
      ...result,
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("POST /api/agriculture/copilot error:", err);
    return jsonError("تعذر معالجة استفسار المساعد الذكي للقطاع", 500);
  }
});
