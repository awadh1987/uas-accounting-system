import { prisma } from "@/lib/prisma";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { dAdd, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import {
  detectBarcodeSymbology,
  generateBarcodeValue,
  stripScanAffixes,
  validateBarcode,
  type BarcodeSymbology,
} from "@/lib/barcode/barcodeEngine";

function normalizeBarcodeInput(raw: string | null | undefined): string {
  return stripScanAffixes(String(raw || "")).cleaned;
}

export type BarcodeWorkbenchFilter =
  | "ALL"
  | "MISSING"
  | "ALIAS"
  | "LOT_TRACKED"
  | "EXPIRING"
  | "LOW_STOCK";

export type BarcodeScanOperationMode =
  | "LOOKUP_ONLY"
  | "GRN_RECEIVE"
  | "PICK_PACK"
  | "DISPATCH_POD"
  | "RETURN_QC"
  | "POS_SALE_LOOKUP"
  | "STOCK_ADJUST_IN"
  | "STOCK_ADJUST_OUT";

export interface BarcodeActor {
  userId: string;
  userDisplay: string;
  userRole: string;
}

export async function listBarcodeWorkbenchOverview(params: {
  tenantSlug: string;
  filter?: BarcodeWorkbenchFilter;
  search?: string | null;
  includeCost?: boolean;
}) {
  const slug = params.tenantSlug.trim().toLowerCase() || "default";
  const q = String(params.search || "").trim().toLowerCase();
  const filter = params.filter || "ALL";

  const [items, recentAudit] = await Promise.all([
    prisma.inventoryItem.findMany({
      where: { isActive: true, archivedAt: null },
      orderBy: [{ updatedAt: "desc" }, { nameAr: "asc" }],
      include: {
        category: { select: { nameAr: true } },
        baseUnit: { select: { code: true, nameAr: true } },
        defaultWarehouse: { select: { id: true, nameAr: true } },
        conversions: {
          include: { unit: { select: { id: true, code: true, nameAr: true } } },
        },
        balances: {
          select: { qtyOnHandBase: true, avgUnitCostBase: true },
        },
        barcodeAliases: {
          where: { tenantSlug: slug, isActive: true },
          orderBy: { createdAt: "desc" },
        },
      },
    }),
    prisma.immutableAuditLog.findMany({
      where: {
        actionType: {
          in: [
            "BARCODE_ISSUED",
            "BARCODE_RECODED",
            "BARCODE_BULK_ISSUED",
            "BARCODE_ALIAS_ADDED",
            "BARCODE_ALIAS_DEACTIVATED",
            "BARCODE_SCAN_EXECUTED",
          ],
        },
      },
      orderBy: { createdAt: "desc" },
      take: 40,
    }),
  ]);

  let rows = items.map((it) => {
    let onHand = 0;
    let totalCostValue = 0;
    for (const b of it.balances) {
      const qty = toDecimalNumber(b.qtyOnHandBase, 0);
      onHand = dAdd(onHand, qty, 4);
      totalCostValue = dAdd(totalCostValue, qty * toDecimalNumber(b.avgUnitCostBase, 0), 4);
    }
    const avgCost = onHand > 0 ? round4Decimal(totalCostValue / onHand) : 0;
    const symbology = it.barcode ? detectBarcodeSymbology(it.barcode) : null;
    const expiryIso = it.expiryDate || null;
    const daysRemaining = expiryIso
      ? Math.ceil((new Date(expiryIso).getTime() - Date.now()) / 86_400_000)
      : null;
    const expiryStatus =
      daysRemaining === null
        ? "NONE"
        : daysRemaining < 0
          ? "EXPIRED"
          : daysRemaining <= 3
            ? "CRITICAL"
            : daysRemaining <= 14
              ? "SOON"
              : "OK";
    const hasMissingBarcode =
      !it.barcode || it.conversions.some((c) => !c.barcode);
    const hasCollisionOrAlias = it.barcodeAliases.length > 0;

    return {
      id: it.id,
      sku: it.sku,
      barcode: it.barcode ?? null,
      symbology,
      nameAr: it.nameAr,
      nameEn: it.nameEn,
      categoryName: it.category?.nameAr ?? null,
      baseUnitCode: it.baseUnit?.code || "QAT_BUNCH",
      baseUnitLabel: it.baseUnit?.nameAr || "علاقية قات",
      defaultWarehouseId: it.defaultWarehouseId ?? null,
      defaultWarehouseName: it.defaultWarehouse?.nameAr ?? null,
      locationPath: it.origin || it.defaultWarehouse?.nameAr || null,
      wholesalePrice: round2Decimal(toDecimalNumber(it.wholesalePrice, 0)),
      retailPrice: round2Decimal(toDecimalNumber(it.retailPrice, 0)),
      ...(params.includeCost
        ? {
            purchasePrice: round2Decimal(toDecimalNumber(it.purchasePrice, 0)),
            avgUnitCostBase: avgCost,
          }
        : {}),
      onHandBaseQty: round4Decimal(onHand),
      reservedBaseQty: 0,
      outboundStagedBaseQty: 0,
      availableBaseQty: round4Decimal(Math.max(0, onHand)),
      trackBatchOrLot: Boolean(it.productionDate || it.sectorType === "HARVEST"),
      trackExpiry: Boolean(it.expiryDate),
      nearestBatchCode: it.productionDate ? `LOT-${it.productionDate.replace(/-/g, "")}` : null,
      nearestExpiresAt: expiryIso,
      pickDate: it.productionDate || null,
      farmSlug: slug,
      expiryStatus,
      daysRemaining,
      hasMissingBarcode,
      hasCollisionOrAlias,
      conversions: it.conversions.map((c) => ({
        id: c.id,
        unitId: c.unitId,
        unitCode: c.unit?.code || "QAT_BUNCH",
        unitLabel: c.customUnitLabel || c.unit?.nameAr || "وحدة",
        multiplierToBase: Math.max(0.0001, toDecimalNumber(c.factorToBase, 1)),
        barcode: c.barcode ?? null,
        symbology: c.barcode ? detectBarcodeSymbology(c.barcode) : null,
        bulkUnitPrice: c.sellPrice !== null ? round2Decimal(toDecimalNumber(c.sellPrice, 0)) : null,
        partialUnitPrice: c.sellPrice !== null ? round2Decimal(toDecimalNumber(c.sellPrice, 0)) : null,
      })),
      aliases: it.barcodeAliases.map((a) => ({
        id: a.id,
        barcode: a.barcode,
        aliasType: a.aliasType,
        symbology: a.symbology,
        conversionId: a.conversionId ?? null,
        note: a.note ?? null,
        createdAt: a.createdAt.toISOString(),
        createdByName: a.createdByName ?? null,
      })),
    };
  });

  if (filter === "MISSING") rows = rows.filter((r) => r.hasMissingBarcode);
  else if (filter === "ALIAS") rows = rows.filter((r) => r.hasCollisionOrAlias);
  else if (filter === "LOT_TRACKED") rows = rows.filter((r) => r.trackBatchOrLot);
  else if (filter === "EXPIRING") rows = rows.filter((r) => r.expiryStatus === "EXPIRED" || r.expiryStatus === "CRITICAL" || r.expiryStatus === "SOON");
  else if (filter === "LOW_STOCK") rows = rows.filter((r) => r.availableBaseQty <= 5);

  if (q) {
    rows = rows.filter((r) =>
      [r.sku, r.barcode, r.nameAr, r.nameEn, r.categoryName, r.nearestBatchCode]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)) ||
      r.aliases.some((a) => a.barcode.toLowerCase().includes(q)) ||
      r.conversions.some((c) => c.barcode?.toLowerCase().includes(q))
    );
  }

  return {
    summary: {
      totalItems: items.length,
      withBarcode: items.filter((it) => Boolean(it.barcode)).length,
      missingBarcode: items.filter((it) => !it.barcode).length,
      totalAliases: items.reduce((s, it) => s + it.barcodeAliases.length, 0),
    },
    items: rows,
    audit: recentAudit.map((a) => ({
      id: a.id,
      timestamp: a.timestamp,
      actionType: a.actionType,
      entityReference: a.entityReference,
      userDisplay: a.userDisplay,
      userRole: a.userRole,
      details: a.details,
      sha256Hash: a.sha256Hash,
      createdAt: a.createdAt.toISOString(),
    })),
  };
}

export async function lookupBarcode(params: { tenantSlug: string; rawCode: string }) {
  const slug = params.tenantSlug.trim().toLowerCase() || "default";
  const code = normalizeBarcodeInput(params.rawCode);
  if (!code) return { found: false as const, code: "", matches: [] };

  const [directItems, convMatches, aliasMatches] = await Promise.all([
    prisma.inventoryItem.findMany({
      where: { isActive: true, archivedAt: null, OR: [{ barcode: code }, { sku: code }] },
      include: { baseUnit: true, conversions: { include: { unit: true } }, balances: true },
    }),
    prisma.itemUnitConversion.findMany({
      where: { barcode: code, item: { isActive: true, archivedAt: null } },
      include: {
        unit: true,
        item: { include: { baseUnit: true, balances: true } },
      },
    }),
    prisma.barcodeAlias.findMany({
      where: { tenantSlug: slug, barcode: code, isActive: true, item: { isActive: true, archivedAt: null } },
      include: {
        conversion: { include: { unit: true } },
        item: { include: { baseUnit: true, balances: true } },
      },
    }),
  ]);

  const matches = [
    ...directItems.map((it) => ({
      matchType: it.barcode === code ? "ITEM_PRIMARY" : "SKU",
      itemId: it.id,
      sku: it.sku,
      barcode: it.barcode || code,
      nameAr: it.nameAr,
      nameEn: it.nameEn,
      unitId: it.baseUnitId,
      unitCode: it.baseUnit?.code || "QAT_BUNCH",
      unitLabel: it.baseUnit?.nameAr || "علاقية قات",
      multiplierToBase: 1,
      wholesalePrice: round2Decimal(toDecimalNumber(it.wholesalePrice, 0)),
      retailPrice: round2Decimal(toDecimalNumber(it.retailPrice, 0)),
      availableBaseQty: round4Decimal(
        Math.max(0, it.balances.reduce((s, b) => dAdd(s, toDecimalNumber(b.qtyOnHandBase, 0), 4), 0))
      ),
      pickDate: it.productionDate || null,
      farmSlug: slug,
    })),
    ...convMatches.map((c) => ({
      matchType: "UNIT_CONVERSION",
      itemId: c.item.id,
      sku: c.item.sku,
      barcode: c.barcode || code,
      nameAr: c.item.nameAr,
      nameEn: c.item.nameEn,
      unitId: c.unitId,
      unitCode: c.unit?.code || "QAT_BUNCH",
      unitLabel: c.customUnitLabel || c.unit?.nameAr || "وحدة",
      multiplierToBase: Math.max(0.0001, toDecimalNumber(c.factorToBase, 1)),
      wholesalePrice: round2Decimal(
        toDecimalNumber(c.sellPrice, 0) ||
          toDecimalNumber(c.item.wholesalePrice, 0) * toDecimalNumber(c.factorToBase, 1)
      ),
      retailPrice: round2Decimal(
        toDecimalNumber(c.sellPrice, 0) ||
          toDecimalNumber(c.item.retailPrice, 0) * toDecimalNumber(c.factorToBase, 1)
      ),
      availableBaseQty: round4Decimal(
        Math.max(0, c.item.balances.reduce((s, b) => dAdd(s, toDecimalNumber(b.qtyOnHandBase, 0), 4), 0))
      ),
      pickDate: c.item.productionDate || null,
      farmSlug: slug,
    })),
    ...aliasMatches.map((a) => ({
      matchType: `ALIAS_${a.aliasType}`,
      itemId: a.item.id,
      sku: a.item.sku,
      barcode: a.barcode,
      nameAr: a.item.nameAr,
      nameEn: a.item.nameEn,
      unitId: a.conversion?.unitId || a.item.baseUnitId,
      unitCode: a.conversion?.unit?.code || a.item.baseUnit?.code || "QAT_BUNCH",
      unitLabel: a.conversion?.customUnitLabel || a.conversion?.unit?.nameAr || a.item.baseUnit?.nameAr || "علاقية قات",
      multiplierToBase: a.conversion ? Math.max(0.0001, toDecimalNumber(a.conversion.factorToBase, 1)) : 1,
      wholesalePrice: round2Decimal(toDecimalNumber(a.item.wholesalePrice, 0)),
      retailPrice: round2Decimal(toDecimalNumber(a.item.retailPrice, 0)),
      availableBaseQty: round4Decimal(
        Math.max(0, a.item.balances.reduce((s, b) => dAdd(s, toDecimalNumber(b.qtyOnHandBase, 0), 4), 0))
      ),
      pickDate: a.item.productionDate || null,
      farmSlug: slug,
    })),
  ];

  return {
    found: matches.length > 0,
    ambiguous: matches.length > 1,
    code,
    matches,
  };
}

export async function issueOrRecodeBarcode(params: {
  tenantSlug: string;
  itemId: string;
  conversionId?: string | null;
  newBarcode?: string | null;
  symbology?: BarcodeSymbology;
  reason?: string;
  keepLegacyAlias?: boolean;
  actor: BarcodeActor;
}) {
  const slug = params.tenantSlug.trim().toLowerCase() || "default";
  const sym = params.symbology || "EAN13";
  return prisma.$transaction(async (tx) => {
    const item = await tx.inventoryItem.findUnique({ where: { id: params.itemId } });
    if (!item) throw new Error("الصنف غير موجود");

    const conversion = params.conversionId
      ? await tx.itemUnitConversion.findFirst({ where: { id: params.conversionId, itemId: item.id } })
      : null;

    const oldBarcode = conversion ? conversion.barcode : item.barcode;
    let nextBarcode = params.newBarcode ? normalizeBarcodeInput(params.newBarcode) : "";
    if (!nextBarcode) {
      nextBarcode = generateBarcodeValue({
        symbology: sym === "ITF14" ? "ITF14" : sym,
        tenantSlug: slug,
        sku: item.sku,
        seed: `${slug}|${item.sku}|${Date.now()}|${Math.random()}`,
      });
    } else {
      const check = validateBarcode(nextBarcode, sym);
      if (!check.valid) throw new Error(check.errorMessageAr || "الباركود غير صالح");
      nextBarcode = check.normalized;
    }

    const dupItem = await tx.inventoryItem.findFirst({
      where: { barcode: nextBarcode, id: { not: item.id }, archivedAt: null },
      select: { sku: true, nameAr: true },
    });
    if (dupItem) {
      throw new Error(`الباركود مستخدم مسبقاً للصنف ${dupItem.nameAr} (${dupItem.sku})`);
    }

    if (params.keepLegacyAlias && oldBarcode && oldBarcode !== nextBarcode) {
      await tx.barcodeAlias.create({
        data: {
          tenantSlug: slug,
          itemId: item.id,
          conversionId: conversion?.id ?? null,
          barcode: oldBarcode,
          symbology: detectBarcodeSymbology(oldBarcode),
          aliasType: "LEGACY",
          note: params.reason || "استبدال باركود مع حفظ القديم",
          createdById: params.actor.userId,
          createdByName: params.actor.userDisplay,
        },
      });
    }

    if (conversion) {
      await tx.itemUnitConversion.update({
        where: { id: conversion.id },
        data: { barcode: nextBarcode },
      });
    } else {
      await tx.inventoryItem.update({
        where: { id: item.id },
        data: { barcode: nextBarcode },
      });
    }

    await appendAuditLogTx(tx, {
      userId: params.actor.userId,
      userDisplay: params.actor.userDisplay,
      userRole: params.actor.userRole,
      actionType: oldBarcode ? "BARCODE_RECODED" : "BARCODE_ISSUED",
      entityReference: `InventoryItem:${item.id}`,
      details: `${oldBarcode ? "إعادة ترميز" : "إصدار"} باركود ${nextBarcode}${oldBarcode ? ` (بدلاً من ${oldBarcode})` : ""} — ${params.reason || "ملصق قطفة زراعية"}`,
    });

    return { itemId: item.id, conversionId: conversion?.id ?? null, oldBarcode, barcode: nextBarcode, symbology: sym };
  });
}

export async function bulkIssueMissingBarcodes(params: {
  tenantSlug: string;
  symbology?: BarcodeSymbology;
  actor: BarcodeActor;
}) {
  const sym = params.symbology === "CODE128" ? "CODE128" : "EAN13";
  const missing = await prisma.inventoryItem.findMany({
    where: { isActive: true, archivedAt: null, OR: [{ barcode: null }, { barcode: "" }] },
    select: { id: true, sku: true },
  });
  let issuedCount = 0;
  await prisma.$transaction(async (tx) => {
    for (let i = 0; i < missing.length; i++) {
      const code = generateBarcodeValue({
        symbology: sym,
        tenantSlug: params.tenantSlug,
        sku: missing[i].sku,
        seed: `${params.tenantSlug}|${missing[i].sku}|${Date.now()}|${i}`,
      });
      await tx.inventoryItem.update({ where: { id: missing[i].id }, data: { barcode: code } });
      issuedCount++;
    }
    if (issuedCount > 0) {
      await appendAuditLogTx(tx, {
        userId: params.actor.userId,
        userDisplay: params.actor.userDisplay,
        userRole: params.actor.userRole,
        actionType: "BARCODE_BULK_ISSUED",
        entityReference: `Tenant:${params.tenantSlug}`,
        details: `إصدار جماعي لعدد ${issuedCount} باركود للأصناف الزراعية (${sym})`,
      });
    }
  });
  return { issuedCount, symbology: sym };
}

export async function manageBarcodeAlias(params: {
  tenantSlug: string;
  action: "ADD" | "DEACTIVATE";
  itemId?: string;
  conversionId?: string | null;
  aliasId?: string;
  barcode?: string;
  aliasType?: string;
  note?: string | null;
  actor: BarcodeActor;
}) {
  const slug = params.tenantSlug.trim().toLowerCase() || "default";
  return prisma.$transaction(async (tx) => {
    if (params.action === "DEACTIVATE") {
      if (!params.aliasId) throw new Error("معرف الباركود البديل مطلوب");
      const updated = await tx.barcodeAlias.update({
        where: { id: params.aliasId },
        data: { isActive: false },
      });
      await appendAuditLogTx(tx, {
        userId: params.actor.userId,
        userDisplay: params.actor.userDisplay,
        userRole: params.actor.userRole,
        actionType: "BARCODE_ALIAS_DEACTIVATED",
        entityReference: `BarcodeAlias:${updated.id}`,
        details: `تعطيل الباركود البديل ${updated.barcode}`,
      });
      return updated;
    }

    if (!params.itemId || !params.barcode) throw new Error("الصنف والباركود البديل مطلوبان");
    const norm = normalizeBarcodeInput(params.barcode);
    const created = await tx.barcodeAlias.create({
      data: {
        tenantSlug: slug,
        itemId: params.itemId,
        conversionId: params.conversionId ?? null,
        barcode: norm,
        symbology: detectBarcodeSymbology(norm),
        aliasType: params.aliasType || "HARVEST_LOT",
        note: params.note || null,
        createdById: params.actor.userId,
        createdByName: params.actor.userDisplay,
      },
    });
    await appendAuditLogTx(tx, {
      userId: params.actor.userId,
      userDisplay: params.actor.userDisplay,
      userRole: params.actor.userRole,
      actionType: "BARCODE_ALIAS_ADDED",
      entityReference: `BarcodeAlias:${created.id}`,
      details: `إضافة باركود بديل ${norm} (${created.aliasType}) للصنف ${params.itemId}`,
    });
    return created;
  });
}
