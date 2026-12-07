import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError, lockedError } from "@/lib/apiHelpers";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { createVendorWithAccountTx } from "@/lib/accounting/ledgerService";
import { provisionEntityGen6AccountAndCostCenter } from "@/lib/accountingCoreEngine";
import {
  AGRICULTURE_SECTOR_PROFILES,
  assertInternalSectorAccess,
  assertSameSectorIsolation,
  isAgricultureSectorCode,
  resolveSectorCostCenterCode,
  SectorIsolationError,
  type AgricultureSectorCode,
  type LivestockSpecies,
} from "@/lib/agriculture/agriSectorEngine";
import {
  assertProducerRoleMatchesSector,
  defaultProducerRoleForSector,
  FACILITY_KIND_LABELS,
  formatFacilityNotesMeta,
  formatProducerAddressMeta,
  formatSubUnitNotesMeta,
  HarvestCycleLockedError,
  parseFacilityNotesMeta,
  parseProducerAddressMeta,
  parseSubUnitNotesMeta,
  PRODUCER_ROLES,
  PRODUCTION_FACILITY_KINDS,
  PRODUCTION_SUBUNIT_KINDS,
  SECTOR_DEFAULT_FACILITY_KIND,
  type ProducerRole,
  type ProductionFacilityKind,
  type ProductionSubUnitKind,
} from "@/lib/agriculture/agriPhase2Engine";
import {
  assertCycleUnlockedTx,
  ensureSectorInfrastructureProvisionedTx,
  getActiveTenantSectorConfig,
  isHarvestLockedErrorLike,
} from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

function resolveRequiredSector(raw: unknown): AgricultureSectorCode {
  const s = String(raw || "").trim().toUpperCase();
  if (!isAgricultureSectorCode(s)) {
    throw new SectorIsolationError(`رمز القطاع الزراعي غير صالح: ${s || "EMPTY"}`, 400);
  }
  return s;
}

function defaultCyclePrefix(sectorCode: AgricultureSectorCode): string {
  switch (sectorCode) {
    case "QAT":
      return "قطفة";
    case "LIVESTOCK":
      return "دورة تسمين";
    case "DAIRY":
      return "دورة توريد حليب";
    default:
      return "دورة حصاد";
  }
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory" });
    if (!auth.ok) return auth.response;

    const sectorCfg = await getActiveTenantSectorConfig();
    const sectorCode = resolveRequiredSector(
      req.nextUrl.searchParams.get("sector") || sectorCfg.primarySector
    );
    assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_producers:GET");

    await prisma.$transaction((tx) => ensureSectorInfrastructureProvisionedTx(tx, [sectorCode]));
    const sectorCc = await prisma.costCenter.findUnique({
      where: { code: resolveSectorCostCenterCode(sectorCode) },
    });

    const [vendors, projects, treasuries, finSetting] = await Promise.all([
      prisma.vendor.findMany({
        where: { isActive: true },
        include: {
          account: { select: { id: true, code: true, nameAr: true } },
          ownedProjects: { where: { isActive: true }, select: { id: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.project.findMany({
        where: { isActive: true },
        include: {
          ownerVendor: { select: { id: true, code: true, nameAr: true, phone: true, address: true } },
          subProjects: { orderBy: { createdAt: "asc" } },
          harvestCycles: { orderBy: [{ sortOrder: "asc" }, { cycleNumber: "asc" }] },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.treasuryAccount.findMany({
        where: { isActive: true },
        select: { id: true, code: true, nameAr: true, currency: true, balance: true, accountId: true },
        orderBy: { code: "asc" },
      }),
      prisma.tenantIntegrationSetting
        .findUnique({ where: { id: `agri_p2_fin_${sectorCode.toLowerCase()}` } })
        .catch(() => null),
    ]);

    const openAdvancesByProducer = new Map<string, number>();
    if (finSetting?.configJson) {
      try {
        const parsed = JSON.parse(finSetting.configJson) as {
          advances?: Array<{ producerId?: string; remainingAmount?: number }>;
        };
        for (const adv of parsed.advances || []) {
          if (adv.producerId && Number(adv.remainingAmount || 0) > 0) {
            openAdvancesByProducer.set(
              adv.producerId,
              (openAdvancesByProducer.get(adv.producerId) || 0) + Number(adv.remainingAmount || 0)
            );
          }
        }
      } catch {
        // ignore invalid finance store json
      }
    }

    const producers = vendors
      .map((v) => {
        const parsed = parseProducerAddressMeta(v.address);
        const inferredSector =
          parsed.meta.sectorCode ||
          (sectorCc && v.costCenterId === sectorCc.id ? sectorCode : null);
        return {
          id: v.id,
          code: v.code,
          nameAr: v.nameAr,
          nameEn: v.nameEn,
          phone: v.phone,
          email: v.email,
          cleanAddress: parsed.cleanText,
          sectorCode: inferredSector,
          producerRole: parsed.meta.producerRole || defaultProducerRoleForSector(sectorCode),
          regionAr: parsed.meta.regionAr || "",
          commissionPct: Number(parsed.meta.commissionPct || 0),
          species: parsed.meta.species || null,
          dailyMilkQuotaLiters: Number(parsed.meta.dailyMilkQuotaLiters || 0),
          accountId: v.accountId,
          accountCode: v.account?.code || null,
          costCenterId: v.costCenterId,
          facilitiesCount: v.ownedProjects.length,
          openAdvancesTotal: Math.round((openAdvancesByProducer.get(v.id) || 0) * 100) / 100,
        };
      })
      .filter((p) => p.sectorCode === sectorCode);

    const facilities = projects
      .map((proj) => {
        const parsed = parseFacilityNotesMeta(proj.notes);
        const inferredSector =
          parsed.meta.sectorCode ||
          (sectorCc && proj.costCenterId === sectorCc.id ? sectorCode : null);
        const subUnits = proj.subProjects.map((sub) => {
          const spMeta = parseSubUnitNotesMeta(sub.notes);
          return {
            id: sub.id,
            code: sub.code,
            nameAr: sub.nameAr,
            nameEn: sub.nameEn,
            status: sub.status,
            vendorId: sub.vendorId,
            cleanNotes: spMeta.cleanText,
            subUnitKind: spMeta.meta.subUnitKind || "PLOT",
            areaOrCapacity: spMeta.meta.areaOrCapacity ?? null,
            waterDepthMeters: spMeta.meta.waterDepthMeters ?? null,
            capacityHeadsOrLiters: spMeta.meta.capacityHeadsOrLiters ?? null,
            species: spMeta.meta.species ?? null,
          };
        });
        return {
          id: proj.id,
          code: proj.code,
          nameAr: proj.nameAr,
          nameEn: proj.nameEn,
          status: proj.status,
          vendorId: proj.vendorId,
          ownerProducerNameAr: proj.ownerVendor?.nameAr || null,
          costCenterId: proj.costCenterId,
          sectorCode: inferredSector,
          facilityKind: parsed.meta.facilityKind || SECTOR_DEFAULT_FACILITY_KIND[sectorCode],
          regionAr: parsed.meta.regionAr || "",
          areaDonumOrFeddan: parsed.meta.areaDonumOrFeddan ?? null,
          cleanNotes: parsed.cleanText,
          subUnits,
          cycles: proj.harvestCycles.map((c) => ({
            id: c.id,
            cycleNumber: c.cycleNumber,
            name: c.name,
            isLocked: Boolean(c.isLocked),
            lockedAt: c.lockedAt ? c.lockedAt.toISOString() : null,
          })),
        };
      })
      .filter((f) => f.sectorCode === sectorCode);

    return NextResponse.json({
      success: true,
      sectorCode,
      profile: AGRICULTURE_SECTOR_PROFILES[sectorCode],
      ledgerCostCenterCode: resolveSectorCostCenterCode(sectorCode),
      producers,
      facilities,
      treasuries: treasuries.map((t) => ({
        ...t,
        balance: Number(t.balance),
      })),
    });
  } catch (err) {
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("GET /api/agriculture/producers error:", err);
    return jsonError("تعذر تحميل ملفات المنتجين والمزارع للقطاع", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      await ensureSqliteDatabaseReady();
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, r, {
        moduleId: "inventory",
        action: "create",
      });
      if (!auth.ok) return auth.response;

      const sectorCfg = await getActiveTenantSectorConfig();
      const sectorCode = resolveRequiredSector(body.sectorCode ?? sectorCfg.primarySector);
      assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_producers:POST");

      const action = String(body.action || "").trim().toUpperCase();
      if (!action) return jsonError("يرجى تحديد العملية المطلوبة (action)", 400);

      const result = await prisma.$transaction(async (tx) => {
        const infra = await ensureSectorInfrastructureProvisionedTx(tx, [sectorCode]);
        const sectorCc = infra.costCenters[0];

        if (body.harvestCycleId || (body.projectId && body.harvestName)) {
          await assertCycleUnlockedTx(
            tx,
            {
              harvestCycleId: body.harvestCycleId ? String(body.harvestCycleId) : null,
              projectId: body.projectId ? String(body.projectId) : null,
              harvestName: body.harvestName ? String(body.harvestName) : null,
            },
            `producers:${action}`
          );
        }

        // ------------------------------------------------------------------
        // 1. CREATE_PRODUCER (Farmer / Herder / Milk Supplier strictly bound to sector)
        // ------------------------------------------------------------------
        if (action === "CREATE_PRODUCER") {
          const nameAr = String(body.nameAr || "").trim();
          const phone = String(body.phone || "").trim();
          if (!nameAr) return { error: "يرجى إدخال اسم المزارع / المربي / المورد", status: 400 as const };

          const roleRaw = String(body.producerRole || defaultProducerRoleForSector(sectorCode))
            .trim()
            .toUpperCase();
          const producerRole: ProducerRole = (PRODUCER_ROLES as readonly string[]).includes(roleRaw)
            ? (roleRaw as ProducerRole)
            : defaultProducerRoleForSector(sectorCode);
          try {
            assertProducerRoleMatchesSector(producerRole, sectorCode);
          } catch (e) {
            return { error: e instanceof Error ? e.message : "تعارض بين صفة المنتج والقطاع", status: 400 as const };
          }

          const encodedAddress = formatProducerAddressMeta(
            body.address ? String(body.address) : "",
            {
              sectorCode,
              producerRole,
              regionAr: body.regionAr ? String(body.regionAr).trim() : "",
              commissionPct:
                body.commissionPct !== undefined ? Math.max(0, Number(body.commissionPct || 0)) : 0,
              defaultPayoutMethod: body.defaultPayoutMethod
                ? String(body.defaultPayoutMethod).trim()
                : "CASH",
              species: body.species
                ? (String(body.species).trim().toUpperCase() as LivestockSpecies)
                : undefined,
              dailyMilkQuotaLiters:
                body.dailyMilkQuotaLiters !== undefined
                  ? Math.max(0, Number(body.dailyMilkQuotaLiters || 0))
                  : undefined,
            }
          );

          const vendor = await createVendorWithAccountTx(tx, {
            nameAr,
            nameEn: body.nameEn ? String(body.nameEn).trim() : nameAr,
            phone: phone || "770000000",
            email: body.email ? String(body.email).trim() : undefined,
            address: encodedAddress,
            costCenterId: sectorCc.id,
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `إضافة ملف منتج قطاع (${sectorCode})`,
            entityReference: vendor.code,
            details: `${nameAr} | ${producerRole} | مركز ${sectorCc.code}`,
          });

          return {
            producer: {
              id: vendor.id,
              code: vendor.code,
              nameAr: vendor.nameAr,
              phone: vendor.phone,
              sectorCode,
              producerRole,
              accountId: vendor.accountId,
              costCenterId: vendor.costCenterId,
            },
          };
        }

        // ------------------------------------------------------------------
        // 2. CREATE_FACILITY (Farm / Ranch / Dairy Center + Initial Cycles)
        // ------------------------------------------------------------------
        if (action === "CREATE_FACILITY") {
          const nameAr = String(body.nameAr || "").trim();
          if (!nameAr) return { error: "يرجى إدخال اسم المزرعة / الحظيرة / المحطة", status: 400 as const };

          let producerVendorId: string | null = body.producerId
            ? String(body.producerId).trim()
            : body.vendorId
            ? String(body.vendorId).trim()
            : null;
          if (producerVendorId) {
            const v = await tx.vendor.findUnique({ where: { id: producerVendorId } });
            if (!v) return { error: "المنتج / المزارع المحدد غير موجود", status: 404 as const };
            const vMeta = parseProducerAddressMeta(v.address).meta;
            if (vMeta.sectorCode) {
              assertSameSectorIsolation(vMeta.sectorCode, sectorCode, `producer:${v.code}`);
            } else if (v.costCenterId && v.costCenterId !== sectorCc.id) {
              throw new SectorIsolationError(
                `SECTOR_ISOLATION_VIOLATION: المورد (${v.code}) لا ينتمي لقطاع ${sectorCode}`,
                403
              );
            }
            producerVendorId = v.id;
          }

          const kindRaw = String(body.facilityKind || SECTOR_DEFAULT_FACILITY_KIND[sectorCode])
            .trim()
            .toUpperCase();
          const facilityKind: ProductionFacilityKind = (
            PRODUCTION_FACILITY_KINDS as readonly string[]
          ).includes(kindRaw)
            ? (kindRaw as ProductionFacilityKind)
            : SECTOR_DEFAULT_FACILITY_KIND[sectorCode];

          const plannedCycles = Math.max(1, Math.min(12, Number(body.plannedCycles || 1)));
          const count = await tx.project.count();
          const code = `FRM-${sectorCode.slice(0, 3)}-${String(count + 1).padStart(3, "0")}-${Date.now()
            .toString()
            .slice(-3)}`;

          const created = await tx.project.create({
            data: {
              code,
              name: nameAr,
              nameAr,
              nameEn: body.nameEn ? String(body.nameEn).trim() : nameAr,
              type: FACILITY_KIND_LABELS[facilityKind].ar,
              vendorId: producerVendorId,
              costCenterId: sectorCc.id,
              plannedHarvestCount: plannedCycles,
              status: "ACTIVE",
              notes: formatFacilityNotesMeta(body.notes ? String(body.notes) : "", {
                sectorCode,
                facilityKind,
                regionAr: body.regionAr ? String(body.regionAr).trim() : "",
                areaDonumOrFeddan:
                  body.areaDonumOrFeddan !== undefined
                    ? Math.max(0, Number(body.areaDonumOrFeddan || 0))
                    : undefined,
                producerVendorId,
              }),
            },
          });

          const prov = await provisionEntityGen6AccountAndCostCenter(
            {
              entityType: "PROJECT",
              entityId: created.id,
              nameAr: created.nameAr,
              nameEn: created.nameEn,
              costCenterId: sectorCc.id,
            },
            tx
          ).catch(() => null);

          if (prov?.account?.id) {
            await tx.project.update({
              where: { id: created.id },
              data: { glAccountId: prov.account.id },
            });
          }

          const prefix = String(body.cyclePrefix || defaultCyclePrefix(sectorCode)).trim();
          const cycles = [];
          for (let i = 1; i <= plannedCycles; i++) {
            const c = await tx.harvestCycle.create({
              data: {
                projectId: created.id,
                cycleNumber: i,
                sortOrder: i,
                name: plannedCycles === 1 && body.initialCycleName ? String(body.initialCycleName).trim() : `${prefix} ${i}`,
                isLocked: false,
              },
            });
            cycles.push(c);
          }

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `إنشاء مزرعة/منشأة قطاع (${sectorCode})`,
            entityReference: created.code,
            details: `${nameAr} (${FACILITY_KIND_LABELS[facilityKind].ar}) | ${cycles.length} دورة`,
          });

          return { facility: { ...created, sectorCode, facilityKind, cycles } };
        }

        // ------------------------------------------------------------------
        // 3. CREATE_SUBUNIT (Plot / Well / Pen / Herd / Chiller Tank)
        // ------------------------------------------------------------------
        if (action === "CREATE_SUBUNIT") {
          const projectId = String(body.projectId || "").trim();
          const nameAr = String(body.nameAr || "").trim();
          if (!projectId || !nameAr) {
            return { error: "يرجى تحديد المنشأة/المزرعة واسم الوحدة الفرعية", status: 400 as const };
          }
          const project = await tx.project.findUnique({ where: { id: projectId } });
          if (!project) return { error: "المزرعة / المنشأة غير موجودة", status: 404 as const };
          const pMeta = parseFacilityNotesMeta(project.notes).meta;
          if (pMeta.sectorCode) {
            assertSameSectorIsolation(pMeta.sectorCode, sectorCode, `facility:${project.code}`);
          } else if (project.costCenterId && project.costCenterId !== sectorCc.id) {
            throw new SectorIsolationError(
              `SECTOR_ISOLATION_VIOLATION: المزرعة (${project.code}) خارج قطاع ${sectorCode}`,
              403
            );
          }

          const subKindRaw = String(body.subUnitKind || "PLOT").trim().toUpperCase();
          const subUnitKind: ProductionSubUnitKind = (
            PRODUCTION_SUBUNIT_KINDS as readonly string[]
          ).includes(subKindRaw)
            ? (subKindRaw as ProductionSubUnitKind)
            : "PLOT";

          const existingCount = await tx.subProject.count({ where: { projectId: project.id } });
          const subCode = `${subUnitKind.slice(0, 3)}-${String(existingCount + 1).padStart(2, "0")}-${Date.now()
            .toString()
            .slice(-3)}`;

          const sub = await tx.subProject.create({
            data: {
              projectId: project.id,
              code: subCode,
              nameAr,
              nameEn: body.nameEn ? String(body.nameEn).trim() : nameAr,
              vendorId: project.vendorId ?? null,
              status: "ACTIVE",
              notes: formatSubUnitNotesMeta(body.notes ? String(body.notes) : "", {
                sectorCode,
                subUnitKind,
                areaOrCapacity:
                  body.areaOrCapacity !== undefined
                    ? Math.max(0, Number(body.areaOrCapacity || 0))
                    : undefined,
                waterDepthMeters:
                  body.waterDepthMeters !== undefined
                    ? Math.max(0, Number(body.waterDepthMeters || 0))
                    : undefined,
                capacityHeadsOrLiters:
                  body.capacityHeadsOrLiters !== undefined
                    ? Math.max(0, Number(body.capacityHeadsOrLiters || 0))
                    : undefined,
                species: body.species
                  ? (String(body.species).trim().toUpperCase() as LivestockSpecies)
                  : undefined,
              }),
            },
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: `إضافة وحدة إنتاج (${subUnitKind})`,
            entityReference: `${project.code}/${sub.code}`,
            details: `${nameAr} في قطاع ${sectorCode}`,
          });

          return { subUnit: { ...sub, sectorCode, subUnitKind } };
        }

        // ------------------------------------------------------------------
        // 4. CREATE_CYCLE (Harvest / Picking / Grazing / Milking Cycle)
        // ------------------------------------------------------------------
        if (action === "CREATE_CYCLE") {
          const projectId = String(body.projectId || "").trim();
          const name = String(body.name || "").trim();
          if (!projectId || !name) {
            return { error: "يرجى تحديد المزرعة واسم القطفة / الدورة", status: 400 as const };
          }
          const project = await tx.project.findUnique({
            where: { id: projectId },
            include: { harvestCycles: true },
          });
          if (!project) return { error: "المزرعة / المنشأة غير موجودة", status: 404 as const };
          const pMeta = parseFacilityNotesMeta(project.notes).meta;
          if (pMeta.sectorCode) {
            assertSameSectorIsolation(pMeta.sectorCode, sectorCode, `facility:${project.code}`);
          }
          const nextNum =
            project.harvestCycles.reduce((m, c) => Math.max(m, c.cycleNumber), 0) + 1;

          const cycle = await tx.harvestCycle.create({
            data: {
              projectId: project.id,
              cycleNumber: nextNum,
              sortOrder: nextNum,
              name,
              isLocked: false,
            },
          });

          return { cycle };
        }

        return { error: `عملية غير مدعومة: ${action}`, status: 400 as const };
      });

      if (result && typeof result === "object" && "error" in result && result.error) {
        return jsonError(String(result.error), (result as { status?: number }).status || 400);
      }

      return NextResponse.json({ success: true, sectorCode, ...result }, { status: 201 });
    } catch (err) {
      if (err instanceof HarvestCycleLockedError || isHarvestLockedErrorLike(err)) {
        return lockedError();
      }
      if (err instanceof SectorIsolationError) {
        return jsonError(err.message, err.status);
      }
      console.error("POST /api/agriculture/producers error:", err);
      return jsonError("تعذر تنفيذ العملية في ملفات المنتجين والمزارع", 500);
    }
  });
});

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "inventory",
      action: "edit",
    });
    if (!auth.ok) return auth.response;

    const sectorCfg = await getActiveTenantSectorConfig();
    const sectorCode = resolveRequiredSector(body.sectorCode ?? sectorCfg.primarySector);
    assertInternalSectorAccess(sectorCfg.scope, sectorCode, "agriculture_producers:PATCH");

    const action = String(body.action || "TOGGLE_CYCLE_LOCK").trim().toUpperCase();

    const res = await prisma.$transaction(async (tx) => {
      if (action === "TOGGLE_CYCLE_LOCK") {
        const cycleId = String(body.cycleId || body.harvestCycleId || "").trim();
        if (!cycleId) return { error: "معرف الدورة مطلوب", status: 400 as const };
        const cycle = await tx.harvestCycle.findUnique({
          where: { id: cycleId },
          include: { project: true },
        });
        if (!cycle) return { error: "الدورة / القطفة غير موجودة", status: 404 as const };
        const pMeta = parseFacilityNotesMeta(cycle.project?.notes).meta;
        if (pMeta.sectorCode) {
          assertSameSectorIsolation(pMeta.sectorCode, sectorCode, `cycle:${cycle.name}`);
        }
        const lockState =
          body.isLocked !== undefined ? Boolean(body.isLocked) : !Boolean(cycle.isLocked);
        const updated = await tx.harvestCycle.update({
          where: { id: cycle.id },
          data: {
            isLocked: lockState,
            lockedAt: lockState ? new Date() : null,
            lockedByUserId: lockState ? auth.actor.userId : null,
          },
        });
        await appendAuditLogTx(tx, {
          ...auth.actor,
          actionType: lockState ? `إقفال دورة قطاع (${sectorCode})` : `فتح دورة قطاع (${sectorCode})`,
          entityReference: `${cycle.project?.code || ""}/${cycle.name}`,
          details: lockState ? "423 HARVEST_LOCKED مفعّل" : "تم فتح الدورة للعمليات",
        });
        return { cycle: updated };
      }

      if (action === "UPDATE_PRODUCER") {
        const producerId = String(body.producerId || "").trim();
        if (!producerId) return { error: "معرف المنتج مطلوب", status: 400 as const };
        if (body.harvestCycleId) {
          await assertCycleUnlockedTx(tx, { harvestCycleId: String(body.harvestCycleId) }, "update_producer");
        }
        const vendor = await tx.vendor.findUnique({ where: { id: producerId } });
        if (!vendor) return { error: "المنتج غير موجود", status: 404 as const };
        const parsed = parseProducerAddressMeta(vendor.address);
        if (parsed.meta.sectorCode) {
          assertSameSectorIsolation(parsed.meta.sectorCode, sectorCode, `producer:${vendor.code}`);
        }
        const updated = await tx.vendor.update({
          where: { id: vendor.id },
          data: {
            ...(body.nameAr ? { nameAr: String(body.nameAr).trim() } : {}),
            ...(body.phone ? { phone: String(body.phone).trim() } : {}),
            address: formatProducerAddressMeta(
              body.address !== undefined ? String(body.address) : parsed.cleanText,
              {
                sectorCode,
                producerRole:
                  (parsed.meta.producerRole as ProducerRole) ||
                  defaultProducerRoleForSector(sectorCode),
                regionAr:
                  body.regionAr !== undefined
                    ? String(body.regionAr).trim()
                    : parsed.meta.regionAr || "",
                commissionPct:
                  body.commissionPct !== undefined
                    ? Math.max(0, Number(body.commissionPct || 0))
                    : parsed.meta.commissionPct,
              }
            ),
          },
        });
        return { producer: updated };
      }

      return { error: `عملية غير مدعومة: ${action}`, status: 400 as const };
    });

    if (res && typeof res === "object" && "error" in res && res.error) {
      return jsonError(String(res.error), (res as { status?: number }).status || 400);
    }
    return NextResponse.json({ success: true, sectorCode, ...res });
  } catch (err) {
    if (err instanceof HarvestCycleLockedError || isHarvestLockedErrorLike(err)) {
      return lockedError();
    }
    if (err instanceof SectorIsolationError) {
      return jsonError(err.message, err.status);
    }
    console.error("PATCH /api/agriculture/producers error:", err);
    return jsonError("تعذر تحديث بيانات الدورة أو المنتج", 500);
  }
});
