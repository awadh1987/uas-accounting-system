import crypto from "node:crypto";
import { prisma, runWithTenant } from "@/lib/prisma";
import {
  createVendorWithAccountTx,
  ensureCustomerWithAccountTx,
} from "@/lib/accounting/ledgerService";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { hashPassword } from "@/lib/passwordHash";
import {
  buildTenantWorkspaceUrl,
  findTenantBySlug,
  resolveTenantBySlugAsync,
} from "@/lib/tenant";

export interface B2bOrderLineInput {
  itemId: string;
  boardItemId?: string | null;
  unitCode?: string | null;
  quantity: number;
  notes?: string | null;
}

export interface B2bOrderActor {
  userId: string;
  userName: string;
  userRole: string;
}

export interface B2bCreatedOrderReceipt {
  buyerTenantSlug: string;
  sellerTenantSlug: string;
  sellerNameAr: string;
  sellerNameEn: string;
  vendorId: string;
  purchaseOrderId: string;
  poNumber: string;
  linkedClientRequestId: string;
  sellerRequestNumber: string;
  b2bStatus: string;
  grandTotal: number;
  currency: string;
  lineCount: number;
}

export interface B2bOutgoingOrderSummary {
  purchaseOrderId: string;
  poNumber: string;
  date: string;
  status: string;
  b2bStatus: string;
  sourceTenantSlug: string;
  sellerNameAr: string;
  sellerUrl: string;
  linkedClientRequestId: string | null;
  sellerRequestNumber: string | null;
  sellerOrderStatus: string | null;
  grandTotal: number;
  currency: string;
  itemCount: number;
}

function deterministicB2bPhone(buyerSlug: string): string {
  const hash = crypto.createHash("sha256").update(`QAT_B2B_PHONE|${buyerSlug}`).digest("hex");
  const digits = BigInt(`0x${hash.slice(0, 12)}`).toString().slice(0, 7).padStart(7, "0");
  return `77${digits}`;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export async function createB2bMarketplaceOrder(params: {
  buyerTenantSlug: string;
  sellerTenantSlug: string;
  actor: B2bOrderActor;
  lines: B2bOrderLineInput[];
  fulfillmentPreference?: "delivery" | "branch_pickup";
  deliveryAddress?: string | null;
  notes?: string | null;
}): Promise<B2bCreatedOrderReceipt> {
  const buyerSlug = String(params.buyerTenantSlug || "").trim().toLowerCase();
  const sellerSlug = String(params.sellerTenantSlug || "").trim().toLowerCase();

  if (!buyerSlug || !sellerSlug) {
    throw new Error("معرف المزرعة المشترية والوكالة البائعة مطلوبان");
  }
  if (buyerSlug === sellerSlug) {
    throw new Error("لا يمكن إنشاء أمر شراء B2B من نفس الوكالة");
  }
  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    throw new Error("يرجى إضافة صنف واحد على الأقل لأمر الشراء");
  }
  if (params.lines.length > 100) {
    throw new Error("الحد الأقصى 100 سطر في أمر الشراء الواحد");
  }

  const [buyerMeta, sellerMeta] = await Promise.all([
    Promise.resolve(findTenantBySlug(buyerSlug)).then(
      (m) => m || resolveTenantBySlugAsync(buyerSlug).catch(() => null)
    ),
    Promise.resolve(findTenantBySlug(sellerSlug)).then(
      (m) => m || resolveTenantBySlugAsync(sellerSlug).catch(() => null)
    ),
  ]);

  if (!sellerMeta && sellerSlug !== "default") {
    throw new Error(`الوكالة البائعة "${sellerSlug}" غير مسجلة`);
  }
  if (sellerMeta && sellerMeta.status !== "ACTIVE") {
    throw new Error(`الوكالة البائعة "${sellerSlug}" غير نشطة حالياً`);
  }

  const canonicalBuyer = (buyerMeta?.slug || buyerSlug).trim().toLowerCase();
  const canonicalSeller = (sellerMeta?.slug || sellerSlug).trim().toLowerCase();

  const buyerProfile = await runWithTenant(canonicalBuyer, async () =>
    prisma.enterpriseProfile
      .findUnique({
        where: { id: "default" },
        select: { legalNameAr: true, legalNameEn: true, contactPhone: true, contactAddress: true },
      })
      .catch(() => null)
  );
  const buyerNameAr = buyerProfile?.legalNameAr || buyerMeta?.nameAr || buyerMeta?.companyName || canonicalBuyer;
  const buyerNameEn = buyerProfile?.legalNameEn || buyerMeta?.nameEn || buyerMeta?.companyName || canonicalBuyer;

  // 1. Resolve canonical pricing from Seller DB
  const sellerPreview = await runWithTenant(canonicalSeller, async () => {
    await ensurePortalSchemaReady(canonicalSeller);
    const prof = await prisma.enterpriseProfile
      .findUnique({
        where: { id: "default" },
        select: { legalNameAr: true, legalNameEn: true, contactPhone: true, supportEmail: true },
      })
      .catch(() => null);

    const sellerNameAr = prof?.legalNameAr || sellerMeta?.nameAr || sellerMeta?.companyName || canonicalSeller;
    const sellerNameEn = prof?.legalNameEn || sellerMeta?.nameEn || sellerMeta?.companyName || canonicalSeller;
    const sellerPhone = prof?.contactPhone?.trim() || deterministicB2bPhone(canonicalSeller);
    const sellerEmail = prof?.supportEmail?.trim() || `b2b@${canonicalSeller}.qat.world`;

    const resolvedLines: Array<{
      itemId: string | null;
      boardItemId: string | null;
      description: string;
      unit: string;
      unitCode: string;
      quantity: number;
      unitPrice: number;
      totalPrice: number;
      notes: string | null;
    }> = [];

    for (const raw of params.lines) {
      const qty = Number(raw.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error("الكمية يجب أن تكون أكبر من صفر");
      }
      const board = raw.boardItemId
        ? await prisma.portalCatalogBoardItem.findFirst({
            where: { id: raw.boardItemId, isPublished: true },
          })
        : null;
      const inv = raw.itemId
        ? await prisma.inventoryItem.findFirst({
            where: { id: raw.itemId, isActive: true, archivedAt: null },
            include: {
              baseUnit: true,
              conversions: { include: { unit: true } },
            },
          })
        : null;

      if (!board && !inv) {
        throw new Error(`الصنف غير متاح لدى "${sellerNameAr}"`);
      }

      const matchedConv =
        inv && raw.unitCode
          ? inv.conversions.find(
              (c) => (c.unit?.code || "").toUpperCase() === raw.unitCode!.trim().toUpperCase()
            )
          : inv?.conversions[0] || null;

      const unitCode =
        raw.unitCode?.trim().toUpperCase() ||
        matchedConv?.unit?.code ||
        board?.unitCode ||
        inv?.baseUnit?.code ||
        "QAT_BUNCH";
      const unitLabel =
        matchedConv?.customUnitLabel ||
        matchedConv?.unit?.nameAr ||
        board?.bulkUnitLabel ||
        board?.unitLabel ||
        inv?.baseUnit?.nameAr ||
        "علاقية قات";
      const factor = Math.max(0.0001, Number(matchedConv?.factorToBase || board?.multiplierToBase || 1));
      const unitPrice = round2(
        Number(matchedConv?.sellPrice || 0) ||
          Number(board?.unitPrice || 0) ||
          Number(inv?.wholesalePrice || inv?.retailPrice || 0) * factor
      );

      resolvedLines.push({
        itemId: inv?.id || board?.inventoryItemId || null,
        boardItemId: board?.id || null,
        description: board?.titleAr || inv?.nameAr || "صنف زراعي B2B",
        unit: unitLabel,
        unitCode,
        quantity: qty,
        unitPrice,
        totalPrice: round2(qty * unitPrice),
        notes: raw.notes?.trim() || null,
      });
    }

    return { sellerNameAr, sellerNameEn, sellerPhone, sellerEmail, resolvedLines };
  });

  // 2. Buyer DB: ensure Vendor (linkedTenantSlug = seller) + create PurchaseOrder
  const buyerResult = await runWithTenant(canonicalBuyer, async () => {
    return prisma.$transaction(async (tx) => {
      let vendor = await tx.vendor.findFirst({
        where: { linkedTenantSlug: canonicalSeller, archivedAt: null },
      });
      if (!vendor) {
        const createdVendor = await createVendorWithAccountTx(tx, {
          nameAr: sellerPreview.sellerNameAr,
          nameEn: sellerPreview.sellerNameEn,
          phone: sellerPreview.sellerPhone,
          email: sellerPreview.sellerEmail,
        });
        vendor = await tx.vendor.update({
          where: { id: createdVendor.id },
          data: { linkedTenantSlug: canonicalSeller },
        });
      }

      let defaultProject = await tx.project.findFirst({
        orderBy: { createdAt: "asc" },
      });
      if (!defaultProject) {
        defaultProject = await tx.project.create({
          data: {
            code: `PRJ-B2B-${Date.now().toString().slice(-4)}`,
            name: "مشتريات السوق الزراعي B2B",
            nameAr: "مشتريات السوق الزراعي B2B",
            nameEn: "B2B Agricultural Marketplace Purchases",
            vendorId: vendor.id,
            status: "ACTIVE",
          },
        });
      }

      const subTotal = round2(sellerPreview.resolvedLines.reduce((s, l) => s + l.totalPrice, 0));
      const count = await tx.purchaseOrder.count();
      const poNumber = `PO-B2B-${new Date().getFullYear()}-${String(count + 1).padStart(4, "0")}-${Date.now().toString().slice(-3)}`;

      const po = await tx.purchaseOrder.create({
        data: {
          poNumber,
          vendorId: vendor.id,
          projectId: defaultProject.id,
          status: "APPROVED",
          subTotal,
          taxTotal: 0,
          grandTotal: subTotal,
          currency: "YER",
          notes:
            params.notes?.trim() ||
            `أمر شراء B2B عبر سوق قات وورلد من ${sellerPreview.sellerNameAr} (${canonicalSeller})`,
          sourceTenantSlug: canonicalSeller,
          b2bStatus: "SENT_TO_SELLER",
          items: {
            create: sellerPreview.resolvedLines.map((l) => ({
              description: l.description,
              unit: l.unit,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              totalPrice: l.totalPrice,
            })),
          },
        },
        include: { items: true },
      });

      return { vendorId: vendor.id, po };
    });
  });

  // 3. Seller DB: ensure Customer + ClientPortalAccount (HARVEST/INHERIT) + ClientGoodsRequest + Audit
  const sellerOrder = await runWithTenant(canonicalSeller, async () => {
    await ensurePortalSchemaReady(canonicalSeller);
    const b2bEmail = `b2b.${canonicalBuyer}@qat.world`;
    const b2bPhone = deterministicB2bPhone(canonicalBuyer);

    const customer = await prisma.$transaction(async (tx) =>
      ensureCustomerWithAccountTx(tx, {
        name: buyerNameAr,
        nameEn: buyerNameEn,
        phone: b2bPhone,
        address: buyerProfile?.contactAddress || undefined,
      })
    );

    let portalAcc = await prisma.clientPortalAccount.findFirst({
      where: {
        tenantSlug: canonicalSeller,
        OR: [{ normalizedEmail: b2bEmail }, { normalizedPhone: b2bPhone }],
      },
    });
    if (!portalAcc) {
      portalAcc = await prisma.clientPortalAccount.create({
        data: {
          tenantSlug: canonicalSeller,
          customerId: customer.id,
          fullName: buyerNameAr,
          tradeName: buyerNameAr,
          phone: b2bPhone,
          normalizedPhone: b2bPhone,
          email: b2bEmail,
          normalizedEmail: b2bEmail,
          passwordHash: hashPassword(crypto.randomBytes(24).toString("hex")),
          clientType: "B2B_TENANT",
          sectorMode: "INHERIT",
          status: "ACTIVE",
          approvedAt: new Date(),
          approvedByName: "B2B Qat World Auto-Provision",
          notes: `B2B Tenant Account: ${canonicalBuyer}`,
        },
      });
    } else if (portalAcc.customerId !== customer.id || portalAcc.status !== "ACTIVE") {
      portalAcc = await prisma.clientPortalAccount.update({
        where: { id: portalAcc.id },
        data: {
          customerId: customer.id,
          clientType: "B2B_TENANT",
          status: "ACTIVE",
        },
      });
    }

    const count = await prisma.clientGoodsRequest.count();
    const requestNumber = `B2B-${new Date().getFullYear()}-${String(count + 1).padStart(4, "0")}-${Date.now().toString().slice(-3)}`;
    const totalEstimated = round2(sellerPreview.resolvedLines.reduce((s, l) => s + l.totalPrice, 0));

    return prisma.$transaction(async (tx) => {
      const reqRow = await tx.clientGoodsRequest.create({
        data: {
          tenantSlug: canonicalSeller,
          requestNumber,
          clientAccountId: portalAcc.id,
          customerId: customer.id,
          status: "PENDING_REVIEW",
          pickupType: params.fulfillmentPreference === "branch_pickup" ? "MARKET" : "OTHER",
          pickupLocation:
            params.fulfillmentPreference === "branch_pickup"
              ? "السوق"
              : params.deliveryAddress?.trim() || buyerProfile?.contactAddress || buyerNameAr,
          pickupNotes:
            params.notes?.trim() ||
            `طلب شراء B2B مرتبط بأمر الشراء ${buyerResult.po.poNumber} من ${buyerNameAr} (${canonicalBuyer})`,
          totalEstimated,
          totalConfirmed: 0,
          currency: "YER",
          sectorType: "HARVEST",
          submissionType: "catalog_order",
          buyerTenantSlug: canonicalBuyer,
          buyerPurchaseOrderId: buyerResult.po.id,
          lines: {
            create: sellerPreview.resolvedLines.map((l, idx) => ({
              lineOrder: idx + 1,
              itemId: l.itemId,
              catalogBoardItemId: l.boardItemId,
              itemTitle: l.description,
              requestedQty: l.quantity,
              unitCode: l.unitCode,
              unitLabel: l.unit,
              unitPrice: l.unitPrice,
              lineTotal: l.totalPrice,
              saleMode: "BULK",
              notes: l.notes,
            })),
          },
        },
      });

      await appendAuditLogTx(tx, {
        userId: `b2b:${canonicalBuyer}`,
        userDisplay: `${buyerNameAr} (B2B)`,
        userRole: "B2B_TENANT",
        actionType: "B2B_INCOMING_ORDER_CREATED",
        entityReference: `ClientGoodsRequest:${reqRow.id}`,
        details: `استلام طلب B2B رقم ${reqRow.requestNumber} من ${canonicalBuyer} (PO: ${buyerResult.po.poNumber})`,
      });

      return reqRow;
    });
  });

  // 4. Back-link buyer PO + immutable audit log
  await runWithTenant(canonicalBuyer, async () => {
    await prisma.$transaction(async (tx) => {
      await tx.purchaseOrder.update({
        where: { id: buyerResult.po.id },
        data: {
          linkedClientRequestId: sellerOrder.id,
          b2bStatus: "RECEIVED_BY_SELLER",
        },
      });
      await appendAuditLogTx(tx, {
        userId: params.actor.userId,
        userDisplay: params.actor.userName,
        userRole: params.actor.userRole,
        actionType: "B2B_PURCHASE_ORDER_DISPATCHED",
        entityReference: `PurchaseOrder:${buyerResult.po.id}`,
        details: `إرسال أمر شراء B2B رقم ${buyerResult.po.poNumber} إلى ${canonicalSeller} (الطلب المرتبط: ${sellerOrder.requestNumber})`,
      });
    });
  });

  return {
    buyerTenantSlug: canonicalBuyer,
    sellerTenantSlug: canonicalSeller,
    sellerNameAr: sellerPreview.sellerNameAr,
    sellerNameEn: sellerPreview.sellerNameEn,
    vendorId: buyerResult.vendorId,
    purchaseOrderId: buyerResult.po.id,
    poNumber: buyerResult.po.poNumber,
    linkedClientRequestId: sellerOrder.id,
    sellerRequestNumber: sellerOrder.requestNumber,
    b2bStatus: "RECEIVED_BY_SELLER",
    grandTotal: Number(buyerResult.po.grandTotal || 0),
    currency: buyerResult.po.currency || "YER",
    lineCount: buyerResult.po.items.length,
  };
}

export async function listB2bOutgoingOrders(
  rawBuyerTenantSlug: string
): Promise<B2bOutgoingOrderSummary[]> {
  const buyerSlug = String(rawBuyerTenantSlug || "").trim().toLowerCase();
  if (!buyerSlug) return [];

  const pos = await runWithTenant(buyerSlug, async () =>
    prisma.purchaseOrder.findMany({
      where: { sourceTenantSlug: { not: null } },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: {
        vendor: { select: { nameAr: true } },
        _count: { select: { items: true } },
      },
    })
  );

  const results: B2bOutgoingOrderSummary[] = [];
  for (const po of pos) {
    const sellerSlug = (po.sourceTenantSlug || "").trim().toLowerCase();
    const meta = findTenantBySlug(sellerSlug);
    let sellerRequestNumber: string | null = null;
    let sellerOrderStatus: string | null = null;

    if (sellerSlug && po.linkedClientRequestId) {
      try {
        const sr = await runWithTenant(sellerSlug, async () =>
          prisma.clientGoodsRequest.findUnique({
            where: { id: po.linkedClientRequestId! },
            select: { requestNumber: true, status: true },
          })
        );
        if (sr) {
          sellerRequestNumber = sr.requestNumber;
          sellerOrderStatus = sr.status;
        }
      } catch {
        // Seller DB unreachable; keep PO summary
      }
    }

    results.push({
      purchaseOrderId: po.id,
      poNumber: po.poNumber,
      date: po.date.toISOString(),
      status: po.status,
      b2bStatus: po.b2bStatus || "SENT_TO_SELLER",
      sourceTenantSlug: sellerSlug,
      sellerNameAr: po.vendor?.nameAr || meta?.nameAr || sellerSlug,
      sellerUrl:
        sellerSlug === "default"
          ? "https://qat.world"
          : meta?.tenantUrl || buildTenantWorkspaceUrl(sellerSlug, "qat.world"),
      linkedClientRequestId: po.linkedClientRequestId ?? null,
      sellerRequestNumber,
      sellerOrderStatus,
      grandTotal: Number(po.grandTotal || 0),
      currency: po.currency || "YER",
      itemCount: po._count.items,
    });
  }

  return results;
}
