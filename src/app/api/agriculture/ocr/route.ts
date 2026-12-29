import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError, lockedError } from "@/lib/apiHelpers";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { computeWeightedAverageCost } from "@/lib/multiUnitInventoryEngine";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";
import { validateVisionImagePayload } from "@/lib/ai/copilotVisionTypes";
import {
  AGRICULTURE_SECTOR_PROFILES,
  assertInternalSectorAccess,
  convertBetweenAgriUnits,
  formatLotGradeMeta,
  isAgricultureSectorCode,
  SectorIsolationError,
  YEMENI_AGRI_UNITS,
  type AgricultureSectorCode,
} from "@/lib/agriculture/agriSectorEngine";
import { HarvestCycleLockedError } from "@/lib/agriculture/agriPhase2Engine";
import {
  parseAgriOcrDocumentText,
  validateOcrAgainstTenantSectors,
} from "@/lib/agriculture/agriCopilotOcrEngine";
import {
  assertCycleUnlockedTx,
  ensureSectorInfrastructureProvisionedTx,
  ensureYemeniUnitsSeededTx,
  getActiveTenantSectorConfig,
  isHarvestLockedErrorLike,
} from "@/lib/agriculture/sectorWorkspaceServer";

export const dynamic = "force-dynamic";

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      await ensureSqliteDatabaseReady();
      const contentType = (r.headers.get("content-type") || "").toLowerCase();
      let body: Record<string, unknown> = {};
      let imageBase64 = "";
      let mimeType = "";
      let fileName = "";

      if (contentType.includes("multipart/form-data")) {
        const fd = await r.formData();
        const file = fd.get("file");
        if (file instanceof File) {
          if (file.size > 10 * 1024 * 1024) {
            return jsonError("حجم الصورة يتجاوز الحد الأقصى المسموح به (10MB) / File exceeds 10MB limit", 413);
          }
          const buf = Buffer.from(await file.arrayBuffer());
          imageBase64 = buf.toString("base64");
          mimeType = file.type || "";
          fileName = file.name || "";
        }
        body = {
          mode: fd.get("mode") ? String(fd.get("mode")) : "EXTRACT",
          sectorCode: fd.get("sectorCode") ? String(fd.get("sectorCode")) : undefined,
          ocrText: fd.get("ocrText") ? String(fd.get("ocrText")) : "",
          lang: fd.get("lang") ? String(fd.get("lang")) : "ar",
          projectId: fd.get("projectId") ? String(fd.get("projectId")) : undefined,
          harvestCycleId: fd.get("harvestCycleId") ? String(fd.get("harvestCycleId")) : undefined,
        };
      } else {
        body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
        imageBase64 = String(body.imageBase64 || "");
        mimeType = String(body.mimeType || "");
        fileName = String(body.fileName || "");
      }

      const mode = String(body.mode || "EXTRACT").trim().toUpperCase();
      const auth = await authorizeApiAction(body, r, {
        moduleId: "inventory",
        action: mode === "CONFIRM_AND_POST" ? "create" : undefined,
      });
      if (!auth.ok) return auth.response;

      const sectorCfg = await getActiveTenantSectorConfig();
      const explicitSectorRaw = body.sectorCode ? String(body.sectorCode).trim().toUpperCase() : "";
      let requestedSector: AgricultureSectorCode | null = null;
      if (explicitSectorRaw) {
        if (!isAgricultureSectorCode(explicitSectorRaw)) {
          return jsonError(`رمز القطاع غير صالح: ${explicitSectorRaw}`, 400);
        }
        assertInternalSectorAccess(sectorCfg.scope, explicitSectorRaw, "agriculture_ocr");
        requestedSector = explicitSectorRaw;
      }

      if (imageBase64) {
        const imgCheck = validateVisionImagePayload({ imageBase64, mimeType });
        if (!imgCheck.ok) {
          return NextResponse.json(
            { success: false, code: imgCheck.code, error: imgCheck.errorAr },
            { status: imgCheck.status }
          );
        }
      }

      const ocrText = String(body.ocrText || body.text || body.prompt || "").trim();
      const requestedProjectId = body.projectId ? String(body.projectId).trim() : null;
      const requestedCycleId = body.harvestCycleId ? String(body.harvestCycleId).trim() : null;

      // ------------------------------------------------------------------
      // MODE 1: EXTRACT (Weighbridge Ticket / Producer Receipt / Claim Slip)
      // ------------------------------------------------------------------
      if (mode !== "CONFIRM_AND_POST") {
        if (!ocrText && !imageBase64) {
          return jsonError("يرجى إدخال نص تذكرة الميزان/الإيصال (ocrText) أو إرفاق صورة", 400);
        }
        const extraction = parseAgriOcrDocumentText({
          ocrText:
            ocrText ||
            `سند وزن ${requestedSector ? AGRICULTURE_SECTOR_PROFILES[requestedSector].arName : "زراعي"}`,
          explicitSectorCode: requestedSector,
          fileName,
        });
        validateOcrAgainstTenantSectors(extraction, sectorCfg.scope, requestedSector);

        let cycleLockedWarning = false;
        if (requestedCycleId) {
          const cycle = await prisma.harvestCycle.findUnique({
            where: { id: requestedCycleId },
            select: { isLocked: true },
          });
          cycleLockedWarning = Boolean(cycle?.isLocked);
        }

        return NextResponse.json({
          success: true,
          mode: "EXTRACT",
          sectorCode: extraction.detectedSectorCode,
          requiresConfirmation: true,
          cycleLockedWarning,
          extraction,
          draftPayload: {
            workflow: extraction.suggestedWorkflow,
            sectorCode: extraction.detectedSectorCode,
            itemNameAr: extraction.itemNameAr,
            quantity: extraction.quantity,
            unitCode: extraction.unitCode,
            unitPrice: extraction.unitPrice,
            headCount: extraction.headCount,
            chillerTempC: extraction.chillerTempC,
            payableNetWeightKg: extraction.payableNetWeightKg,
            ticketOrReceiptNumber: extraction.ticketOrReceiptNumber,
            partyName: extraction.partyName,
          },
        });
      }

      // ------------------------------------------------------------------
      // MODE 2: CONFIRM_AND_POST (Commits Confirmed OCR Draft to Sector Warehouse/Lot)
      // ------------------------------------------------------------------
      const draft = (
        body.confirmedDraft && typeof body.confirmedDraft === "object"
          ? body.confirmedDraft
          : parseAgriOcrDocumentText({
              ocrText,
              explicitSectorCode: requestedSector || sectorCfg.primarySector,
              fileName,
            })
      ) as Record<string, unknown>;

      const sectorRaw = String(
        draft.sectorCode || draft.detectedSectorCode || requestedSector || sectorCfg.primarySector
      )
        .trim()
        .toUpperCase();
      if (!isAgricultureSectorCode(sectorRaw)) {
        return jsonError(`رمز القطاع غير صالح في المسودة: ${sectorRaw}`, 400);
      }
      assertInternalSectorAccess(sectorCfg.scope, sectorRaw, "agriculture_ocr:CONFIRM");

      const postRes = await prisma.$transaction(async (tx) => {
        await ensureYemeniUnitsSeededTx(tx);
        const infra = await ensureSectorInfrastructureProvisionedTx(tx, [sectorRaw]);
        const defaultWh = infra.warehouses[0];
        const sectorCc = infra.costCenters[0];
        const profile = AGRICULTURE_SECTOR_PROFILES[sectorRaw];

        const { cycle } = await assertCycleUnlockedTx(
          tx,
          { harvestCycleId: requestedCycleId, projectId: requestedProjectId },
          "ocr_confirm_and_post"
        );

        const unitCode = String(draft.unitCode || profile.defaultUnits[0] || "KG")
          .trim()
          .toUpperCase();
        const unitSpec = YEMENI_AGRI_UNITS[unitCode] || YEMENI_AGRI_UNITS.KG;
        const rawQty = Number(draft.payableNetWeightKg ?? draft.quantity ?? 0);
        if (!Number.isFinite(rawQty) || rawQty <= 0) {
          return { error: "كمية التذكرة المستخرجة يجب أن تكون موجبة", status: 400 as const };
        }

        const lotBaseUnit = sectorRaw === "DAIRY" ? "LITER" : "KG";
        const baseQty =
          unitSpec.code === lotBaseUnit
            ? rawQty
            : convertBetweenAgriUnits(rawQty, unitSpec.code, lotBaseUnit);
        const itemNameAr = String(draft.itemNameAr || `${profile.arName} — وارد تذكرة ميزان`).trim();
        const unitPrice = Math.max(0, Number(draft.unitPrice || 0));

        const kgUom = await tx.unitOfMeasure.findUnique({ where: { code: lotBaseUnit } });
        const enteredUom = await tx.unitOfMeasure.findUnique({ where: { code: unitSpec.code } });
        const fallbackUom = await tx.unitOfMeasure.findFirstOrThrow();

        const item = await tx.inventoryItem.create({
          data: {
            sku: `OCR-${sectorRaw.slice(0, 3)}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
            nameAr: itemNameAr,
            nameEn: itemNameAr,
            itemType: "STOCKABLE",
            sectorType: sectorRaw,
            grade: "GRADE_A",
            baseUnitId: kgUom?.id || fallbackUom.id,
            defaultWarehouseId: defaultWh.id,
            purchasePrice: unitPrice,
            wholesalePrice: unitPrice,
            retailPrice: unitPrice,
            isActive: true,
          },
        });

        const lot = await tx.inventoryLot.create({
          data: {
            lotNumber: `LOT-OCR-${sectorRaw.slice(0, 3)}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
            projectId: cycle?.projectId || requestedProjectId,
            harvestCycleId: cycle?.id || requestedCycleId,
            itemId: item.id,
            warehouseId: defaultWh.id,
            grade: formatLotGradeMeta("GRADE_A", {
              sectorCode: sectorRaw,
              climateType: profile.allowedStorageClimates[0],
              unitCode: unitSpec.code,
              ...(draft.chillerTempC !== undefined && draft.chillerTempC !== null
                ? { chillerTempC: Number(draft.chillerTempC) }
                : {}),
              ...(draft.headCount !== undefined && draft.headCount !== null
                ? { headCount: Math.round(Number(draft.headCount)), liveWeightKg: baseQty }
                : {}),
            }),
            initialQuantity: baseQty,
            currentQuantity: baseQty,
            unitCost: unitPrice,
            receivedDate: new Date(),
          },
        });

        const existingBal = await tx.stockBalance.findUnique({
          where: { itemId_warehouseId: { itemId: item.id, warehouseId: defaultWh.id } },
        });
        const wac = computeWeightedAverageCost({
          prevQtyBase: Number(existingBal?.qtyOnHandBase ?? 0),
          prevAvgCostBase: Number(existingBal?.avgUnitCostBase ?? unitPrice),
          incomingQtyBase: baseQty,
          incomingUnitCostBase: unitPrice,
        });
        await tx.stockBalance.upsert({
          where: { itemId_warehouseId: { itemId: item.id, warehouseId: defaultWh.id } },
          update: { qtyOnHandBase: wac.newQtyBase, avgUnitCostBase: wac.newAvgCostBase },
          create: {
            itemId: item.id,
            warehouseId: defaultWh.id,
            qtyOnHandBase: wac.newQtyBase,
            avgUnitCostBase: wac.newAvgCostBase,
          },
        });

        const movement = await tx.stockMovement.create({
          data: {
            itemId: item.id,
            warehouseId: defaultWh.id,
            movementType: "PURCHASE_IN",
            enteredQty: rawQty,
            enteredUnitId: enteredUom?.id || item.baseUnitId,
            factorToBase: rawQty > 0 ? baseQty / rawQty : 1,
            baseQtyDelta: baseQty,
            unitCostBase: unitPrice,
            referenceType: `OCR_TICKET_${sectorRaw}`,
            referenceId: lot.id,
            costCenterId: sectorCc.id,
            notes: `[OCR ${sectorRaw}] ${String(draft.ticketOrReceiptNumber || lot.lotNumber)}: ${rawQty} ${unitSpec.code} (${baseQty} ${lotBaseUnit})`,
          },
        });

        await syncPublishedCatalogStockTx(tx).catch(() => null);

        await appendAuditLogTx(tx, {
          ...auth.actor,
          actionType: `ترحيل تذكرة ميزان/إيصال OCR (${sectorRaw})`,
          entityReference: lot.lotNumber,
          details: `${itemNameAr} | ${baseQty} ${lotBaseUnit} | مستودع ${defaultWh.code} | مركز ${sectorCc.code}`,
        });

        return { lot, item, movement, baseQty, lotBaseUnit };
      });

      if (postRes && typeof postRes === "object" && "error" in postRes && postRes.error) {
        return jsonError(String(postRes.error), (postRes as { status?: number }).status || 400);
      }

      return NextResponse.json(
        { success: true, mode: "CONFIRM_AND_POST", sectorCode: sectorRaw, ...postRes },
        { status: 201 }
      );
    } catch (err) {
      if (err instanceof HarvestCycleLockedError || isHarvestLockedErrorLike(err)) {
        return lockedError();
      }
      if (err instanceof SectorIsolationError) {
        return jsonError(err.message, err.status);
      }
      console.error("POST /api/agriculture/ocr error:", err);
      return jsonError("تعذر تحليل أو ترحيل مستند الميزان/الإيصال", 500);
    }
  });
});
