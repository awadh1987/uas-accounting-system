import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { emitNotification } from "@/lib/notifications/notificationService";
import {
  assertInternalSectorAccess,
  isAgricultureSectorCode,
  parseLotGradeMeta,
  resolveSectorCostCenterCode,
  SectorIsolationError,
  type AgricultureSectorCode,
} from "@/lib/agriculture/agriSectorEngine";
import { parseDispatchManifestPayload } from "@/lib/agriculture/agriPhase2Engine";
import {
  evaluateSectorOperationalAlerts,
  type SectorOperationalAlert,
} from "@/lib/agriculture/agriPhase3Engine";
import { getActiveTenantSectorConfig } from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

async function collectAlertsForSectors(targetSectors: AgricultureSectorCode[]) {
  const [rawLots, sectorItems, manifests, costCenters] = await Promise.all([
    prisma.inventoryLot.findMany({
      where: { currentQuantity: { gt: 0 } },
      orderBy: [{ receivedDate: "asc" }],
      take: 300,
    }),
    prisma.inventoryItem.findMany({
      where: { sectorType: { in: targetSectors }, isActive: true },
      select: { id: true, sectorType: true },
    }),
    prisma.commercialDispatchOrder.findMany({
      where: { sectorType: { in: targetSectors } },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.costCenter.findMany({
      where: { code: { in: targetSectors.map(resolveSectorCostCenterCode) } },
      select: { id: true, code: true },
    }),
  ]);

  const itemSectorMap = new Map<string, AgricultureSectorCode>();
  for (const it of sectorItems) {
    if (isAgricultureSectorCode(it.sectorType)) {
      itemSectorMap.set(it.id, it.sectorType);
    }
  }
  const ccSectorMap = new Map<string, AgricultureSectorCode>();
  for (const cc of costCenters) {
    for (const sec of targetSectors) {
      if (cc.code === resolveSectorCostCenterCode(sec)) ccSectorMap.set(cc.id, sec);
    }
  }

  const allAlerts: SectorOperationalAlert[] = [];

  for (const sectorCode of targetSectors) {
    const sectorLots = rawLots
      .map((l) => {
        const parsed = parseLotGradeMeta(l.grade);
        const lotSec = parsed.meta.sectorCode || (l.itemId ? itemSectorMap.get(l.itemId) || null : null);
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

    const sectorManifests = manifests
      .filter((m) => m.sectorType === sectorCode)
      .map((m) => {
        const p = parseDispatchManifestPayload(m.itemsJson);
        return {
          id: m.id,
          dispatchNumber: m.dispatchNumber,
          sectorCode,
          tripStatus: m.tripStatus,
          chillerTempC: p?.chillerTempC ?? null,
        };
      });

    const finSetting = await prisma.tenantIntegrationSetting
      .findUnique({ where: { id: `agri_p2_fin_${sectorCode.toLowerCase()}` } })
      .catch(() => null);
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
          if (Number(a.remainingAmount || 0) > 0) {
            openAdvances.push({
              id: a.id,
              advanceNumber: a.advanceNumber,
              sectorCode,
              producerNameAr: a.producerNameAr,
              remainingAmount: Number(a.remainingAmount),
              createdAt: a.createdAt,
            });
          }
        }
      } catch {
        // ignore invalid json
      }
    }

    const sectorCcId = Array.from(ccSectorMap.entries()).find(([, s]) => s === sectorCode)?.[0];
    const unpaidBillsRaw = sectorCcId
      ? await prisma.vendorBill.findMany({
          where: { costCenterId: sectorCcId, balanceDue: { gt: 0.01 }, status: { not: "VOIDED" } },
          include: { vendor: { select: { nameAr: true } } },
          take: 50,
        })
      : [];

    const unpaidProducerBills = unpaidBillsRaw.map((b) => ({
      id: b.id,
      billNumber: b.billNumber,
      sectorCode,
      producerNameAr: b.vendor?.nameAr || "منتج",
      balanceDue: Number(b.balanceDue),
    }));

    allAlerts.push(
      ...evaluateSectorOperationalAlerts({
        sectorCode,
        lots: sectorLots,
        manifests: sectorManifests,
        openAdvances,
        unpaidProducerBills,
      })
    );
  }

  return allAlerts;
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory" });
    if (!auth.ok) return auth.response;

    const sectorCfg = await getActiveTenantSectorConfig();
    const rawSector = (req.nextUrl.searchParams.get("sector") || "ALL_ENABLED").trim().toUpperCase();

    let targetSectors: AgricultureSectorCode[];
    if (rawSector === "ALL_ENABLED" || rawSector === "") {
      targetSectors = sectorCfg.enabledSectors;
    } else {
      if (!isAgricultureSectorCode(rawSector)) {
        return jsonError(`رمز القطاع الزراعي غير صالح: ${rawSector}`, 400);
      }
      assertInternalSectorAccess(sectorCfg.scope, rawSector, "agriculture_alerts:GET");
      targetSectors = [rawSector];
    }

    const alerts = await collectAlertsForSectors(targetSectors);
    const countsByCategory = { COLD_CHAIN: 0, SHELF_LIFE: 0, PEN_HEALTH: 0, SETTLEMENT: 0 };
    const countsBySeverity = { INFO: 0, WARNING: 0, CRITICAL: 0 };
    for (const a of alerts) {
      countsByCategory[a.category] += 1;
      countsBySeverity[a.severity] += 1;
    }

    return NextResponse.json({
      success: true,
      enabledSectors: sectorCfg.enabledSectors,
      scannedSectors: targetSectors,
      alerts,
      countsByCategory,
      countsBySeverity,
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("GET /api/agriculture/alerts error:", err);
    return jsonError("تعذر فحص تنبيهات القطاعات الزراعية", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, { moduleId: "inventory", action: "create" });
    if (!auth.ok) return auth.response;

    const sectorCfg = await getActiveTenantSectorConfig();
    const rawSector = String(body.sectorCode || sectorCfg.primarySector).trim().toUpperCase();
    if (!isAgricultureSectorCode(rawSector)) {
      return jsonError(`رمز القطاع الزراعي غير صالح: ${rawSector}`, 400);
    }
    assertInternalSectorAccess(sectorCfg.scope, rawSector, "agriculture_alerts:POST");

    const alerts = await collectAlertsForSectors([rawSector]);
    let createdCount = 0;

    for (const a of alerts) {
      if (a.severity !== "WARNING" && a.severity !== "CRITICAL") continue;
      const existing = await prisma.notificationEvent
        .findFirst({
          where: {
            targetEntityId: a.alertId,
            isRead: false,
          },
          select: { id: true },
        })
        .catch(() => null);
      if (existing) continue;

      await emitNotification({
        eventType: "SYSTEM_ALERT",
        channel: a.category === "SETTLEMENT" ? "approvals" : "general",
        severity: a.severity,
        titleAr: a.titleAr,
        titleEn: a.titleEn,
        messageAr: `${a.detailAr} — ${a.recommendedActionAr}`,
        messageEn: `${a.detailEn} — ${a.recommendedActionEn}`,
        targetTab: "inventory",
        targetEntityType: `SECTOR_ALERT:${a.sectorCode}`,
        targetEntityId: a.alertId,
        actorUserId: auth.actor.userId ?? undefined,
        metadata: { sectorCode: a.sectorCode, category: a.category },
      }).catch(() => null);
      createdCount += 1;
    }

    return NextResponse.json({
      success: true,
      sectorCode: rawSector,
      createdCount,
      alertsCount: alerts.length,
      alerts,
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("POST /api/agriculture/alerts error:", err);
    return jsonError("تعذر مزامنة تنبيهات القطاع", 500);
  }
});
