"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  MessageCircle,
  Plus,
  Printer,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { fmtNum } from "@/lib/formulas";
import { evaluateSaleAgainstHarvestStock } from "@/lib/harvestReconciliation";
import { makeClientIdempotencyKey } from "@/lib/idempotencyKey";
import {
  printUasDocument,
  resolveLetterheadFromProfile,
} from "@/lib/print/uasDocumentPrinter";
import type {
  UasEnterpriseProfile,
  UasInventoryBatch,
  UasProject,
  UasSaleTransaction,
  UasTreasuryAccount,
  UasUser,
} from "@/types/uas";
import {
  AGRI_DEFAULT_UOMS,
  AGRI_GRADE_PRESETS,
  type DirectSaleLine,
  type DirectSaleTicket,
  type PostedSaleReceiptSnapshot,
  type ServerParkedAgriDraft,
} from "./directSalesTypes";

const TICKETS_STORAGE_KEY = "uas_qat_direct_sales_tickets_v1";

interface CustomerOption {
  id: string;
  code: string;
  nameAr: string;
  phone: string;
}

interface TypeaheadResultItem {
  id: string;
  sku: string;
  nameAr: string;
  nameEn?: string | null;
  baseUnitLabelAr?: string;
  sellingPrice?: number;
  defaultUnitPrice?: number;
  wholesalePrice?: number;
  totalOnHandBase?: number;
}

function makeTicketId(): string {
  return `tkt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function makeLineId(): string {
  return `ln_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function createEmptyTicket(
  index: number,
  defaults: {
    projectId: string;
    harvest: string;
    treasuryAccountId: string;
    officerTitle: string;
  }
): DirectSaleTicket {
  return {
    id: makeTicketId(),
    label: `تذكرة #${index}`,
    serverDraftId: null,
    draftNumber: null,
    buyerMode: "WALKIN_CASH",
    customerId: null,
    walkInBuyerName: "",
    walkInBuyerPhone: "",
    projectId: defaults.projectId,
    subProjectId: "",
    harvest: defaults.harvest,
    grade: AGRI_GRADE_PRESETS[0],
    settlementMode: "CASH",
    splitPaidInput: "",
    tenderedCash: "",
    treasuryAccountId: defaults.treasuryAccountId,
    salesOfficerTitle: defaults.officerTitle,
    dailyBatchLabel: "",
    saleDate: new Date().toISOString().slice(0, 10),
    notes: "",
    lines: [
      {
        id: makeLineId(),
        itemId: null,
        sku: "QAT-LOT",
        description: `${AGRI_GRADE_PRESETS[0]} - علاقية`,
        unitCode: "QAT_BUNCH",
        unitLabel: "علاقية",
        factorToBase: 1,
        quantity: 1,
        unitPrice: 0,
      },
    ],
  };
}

export interface DirectSalesInvoiceComposerProps {
  projects: UasProject[];
  sales?: UasSaleTransaction[];
  inventoryBatches?: UasInventoryBatch[];
  treasuryAccounts?: UasTreasuryAccount[];
  currentUser?: UasUser;
  enterpriseProfile?: UasEnterpriseProfile | null;
  readOnly?: boolean;
  canEditDate?: boolean;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function DirectSalesInvoiceComposer({
  projects,
  sales = [],
  inventoryBatches = [],
  treasuryAccounts = [],
  currentUser,
  enterpriseProfile,
  readOnly = false,
  canEditDate = true,
  onRefreshState,
  onToast,
}: DirectSalesInvoiceComposerProps) {
  const formUid = useId();
  const defaultProject = projects[0];
  const defaultHarvest = defaultProject?.harvests[0] || "القطفة الأولى";
  const defaultTreasuryId = treasuryAccounts[0]?.id || "t1";
  const defaultOfficerTitle = currentUser?.name
    ? `${currentUser.name} (${currentUser.role || "مسؤول مبيعات"})`
    : "مسؤول المبيعات";

  const [tickets, setTickets] = useState<DirectSaleTicket[]>(() => {
    if (typeof window !== "undefined") {
      try {
        const raw = window.localStorage.getItem(TICKETS_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as DirectSaleTicket[];
          if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        }
      } catch {
        // ignore corrupted storage
      }
    }
    return [
      createEmptyTicket(1, {
        projectId: defaultProject?.id || "",
        harvest: defaultHarvest,
        treasuryAccountId: defaultTreasuryId,
        officerTitle: defaultOfficerTitle,
      }),
    ];
  });
  const [activeIdx, setActiveIdx] = useState(0);

  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [parkedDrafts, setParkedDrafts] = useState<ServerParkedAgriDraft[]>([]);
  const [showDraftsDrawer, setShowDraftsDrawer] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<TypeaheadResultItem[]>([]);
  const [searching, setSearching] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<PostedSaleReceiptSnapshot | null>(null);
  const pendingKeyRef = useRef<{ ticketId: string; key: string } | null>(null);

  const activeTicket = tickets[activeIdx] ?? tickets[0];
  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeTicket.projectId) || projects[0],
    [projects, activeTicket.projectId]
  );

  // Persist multi-ticket state to localStorage
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(TICKETS_STORAGE_KEY, JSON.stringify(tickets));
    } catch {
      // ignore quota errors
    }
  }, [tickets]);

  // Load customers & parked drafts
  const loadDrafts = useCallback(async () => {
    try {
      const res = await fetch("/api/sales/invoices?status=DRAFT", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { drafts?: ServerParkedAgriDraft[] };
      if (Array.isArray(data.drafts)) setParkedDrafts(data.drafts);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [custRes, draftRes] = await Promise.all([
          fetch("/api/sales/customers", { cache: "no-store" }).catch(() => null),
          fetch("/api/sales/invoices?status=DRAFT", { cache: "no-store" }).catch(() => null),
        ]);
        if (cancelled) return;
        if (custRes?.ok) {
          const d = (await custRes.json()) as { customers?: CustomerOption[] };
          if (Array.isArray(d.customers)) setCustomers(d.customers);
        }
        if (draftRes?.ok) {
          const d = (await draftRes.json()) as { drafts?: ServerParkedAgriDraft[] };
          if (Array.isArray(d.drafts)) setParkedDrafts(d.drafts);
        }
      } catch {
        // non-fatal
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 1-character catalog type-ahead search
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearching(true);
      fetch(`/api/inventory/items?mode=typeahead&q=${encodeURIComponent(q)}&sectorType=HARVEST&limit=12`, {
        cache: "no-store",
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { items?: TypeaheadResultItem[] } | null) => {
          if (!cancelled && d && Array.isArray(d.items)) {
            setSearchResults(d.items);
          }
        })
        .catch(() => null)
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

  const patchActiveTicket = useCallback(
    (patch: Partial<DirectSaleTicket>) => {
      setTickets((prev) =>
        prev.map((t, i) => (i === activeIdx ? { ...t, ...patch } : t))
      );
    },
    [activeIdx]
  );

  const patchLine = (lineId: string, patch: Partial<DirectSaleLine>) => {
    setTickets((prev) =>
      prev.map((t, i) =>
        i === activeIdx
          ? {
              ...t,
              lines: t.lines.map((l) => (l.id === lineId ? { ...l, ...patch } : l)),
            }
          : t
      )
    );
  };

  const addLineFromCatalog = (item: TypeaheadResultItem) => {
    const unitPrice =
      Number(item.sellingPrice ?? item.defaultUnitPrice ?? item.wholesalePrice ?? 0) || 0;
    const newLine: DirectSaleLine = {
      id: makeLineId(),
      itemId: item.id,
      sku: item.sku || "QAT",
      description: item.nameAr,
      unitCode: "QAT_BUNCH",
      unitLabel: item.baseUnitLabelAr || "علاقية",
      factorToBase: 1,
      quantity: 1,
      unitPrice,
    };
    patchActiveTicket({
      lines:
        activeTicket.lines.length === 1 &&
        activeTicket.lines[0].unitPrice === 0 &&
        !activeTicket.lines[0].itemId
          ? [newLine]
          : [...activeTicket.lines, newLine],
    });
    setSearchQuery("");
    setSearchResults([]);
  };

  const addBlankLine = () => {
    patchActiveTicket({
      lines: [
        ...activeTicket.lines,
        {
          id: makeLineId(),
          itemId: null,
          sku: "QAT-LOT",
          description: `${activeTicket.grade || "رقم 1"} - علاقية`,
          unitCode: "QAT_BUNCH",
          unitLabel: "علاقية",
          factorToBase: 1,
          quantity: 1,
          unitPrice: 0,
        },
      ],
    });
  };

  const removeLine = (lineId: string) => {
    if (activeTicket.lines.length <= 1) return;
    patchActiveTicket({ lines: activeTicket.lines.filter((l) => l.id !== lineId) });
  };

  const addNewTicket = () => {
    const next = createEmptyTicket(tickets.length + 1, {
      projectId: defaultProject?.id || "",
      harvest: defaultHarvest,
      treasuryAccountId: defaultTreasuryId,
      officerTitle: defaultOfficerTitle,
    });
    setTickets((prev) => [...prev, next]);
    setActiveIdx(tickets.length);
  };

  const closeTicket = (idx: number) => {
    if (tickets.length <= 1) {
      setTickets([
        createEmptyTicket(1, {
          projectId: defaultProject?.id || "",
          harvest: defaultHarvest,
          treasuryAccountId: defaultTreasuryId,
          officerTitle: defaultOfficerTitle,
        }),
      ]);
      setActiveIdx(0);
      return;
    }
    const next = tickets.filter((_, i) => i !== idx);
    setTickets(next);
    setActiveIdx(Math.max(0, Math.min(activeIdx, next.length - 1)));
  };

  const totalUnits = useMemo(
    () =>
      activeTicket.lines.reduce(
        (acc, l) => acc + Math.max(0, Number(l.quantity) || 0) * Math.max(1, Number(l.factorToBase) || 1),
        0
      ),
    [activeTicket.lines]
  );

  const totalAmount = useMemo(
    () =>
      activeTicket.lines.reduce(
        (acc, l) => acc + Math.max(0, Number(l.quantity) || 0) * Math.max(0, Number(l.unitPrice) || 0),
        0
      ),
    [activeTicket.lines]
  );

  const effectivePaidNow = useMemo(() => {
    if (activeTicket.settlementMode === "CASH") return totalAmount;
    if (activeTicket.settlementMode === "CREDIT") return 0;
    return Math.min(totalAmount, Math.max(0, Number(activeTicket.splitPaidInput) || 0));
  }, [activeTicket.settlementMode, activeTicket.splitPaidInput, totalAmount]);

  const balanceDue = Math.max(0, totalAmount - effectivePaidNow);
  const tenderedNumber =
    activeTicket.tenderedCash.trim() !== "" ? Math.max(0, Number(activeTicket.tenderedCash) || 0) : null;
  const changeDue = tenderedNumber !== null ? Math.max(0, tenderedNumber - effectivePaidNow) : 0;

  // Live Harvest Stock Validation
  const harvestStockCheck = useMemo(() => {
    if (!activeProject || !activeTicket.harvest || totalUnits <= 0) return null;
    return evaluateSaleAgainstHarvestStock({
      batches: inventoryBatches,
      sales,
      projectId: activeProject.id,
      subProjectId: activeTicket.subProjectId || undefined,
      harvest: activeTicket.harvest,
      grade: activeTicket.grade,
      requestedBundles: Math.round(totalUnits),
    });
  }, [inventoryBatches, sales, activeProject, activeTicket.subProjectId, activeTicket.harvest, activeTicket.grade, totalUnits]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === activeTicket.customerId) || null,
    [customers, activeTicket.customerId]
  );

  const handleSaveDraft = async () => {
    if (!activeProject) {
      onToast("⚠️ يرجى اختيار المشروع الزراعي أولاً");
      return;
    }
    setSavingDraft(true);
    try {
      const res = await fetch("/api/sales/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SAVE_DRAFT",
          draftId: activeTicket.serverDraftId,
          projectId: activeProject.id,
          subProjectId: activeTicket.subProjectId || null,
          customerId: activeTicket.buyerMode === "PERMANENT" ? activeTicket.customerId : null,
          customerName: activeTicket.walkInBuyerName.trim() || null,
          customerPhone: activeTicket.walkInBuyerPhone.trim() || null,
          salesOfficerTitle: activeTicket.salesOfficerTitle.trim() || defaultOfficerTitle,
          dailyBatchLabel: activeTicket.dailyBatchLabel.trim() || `${activeTicket.harvest}`,
          notes: activeTicket.notes.trim() || null,
          items: activeTicket.lines.map((l) => ({
            itemId: l.itemId,
            description: l.description,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
          })),
        }),
      });
      const data = (await res.json()) as { draft?: ServerParkedAgriDraft; error?: string };
      if (!res.ok || !data.draft) {
        onToast(data.error || "تعذر حفظ المسودة");
        return;
      }
      patchActiveTicket({
        serverDraftId: data.draft.id,
        draftNumber: data.draft.invoiceNumber,
      });
      onToast(`✅ تم تعليق المسودة (${data.draft.invoiceNumber})`);
      await loadDrafts();
    } finally {
      setSavingDraft(false);
    }
  };

  const handleResumeDraft = (draft: ServerParkedAgriDraft) => {
    const newTicket: DirectSaleTicket = {
      id: makeTicketId(),
      label: draft.invoiceNumber,
      serverDraftId: draft.id,
      draftNumber: draft.invoiceNumber,
      buyerMode: draft.customer ? "PERMANENT" : "WALKIN_CASH",
      customerId: draft.customer?.id || null,
      walkInBuyerName: draft.customer?.nameAr || "",
      walkInBuyerPhone: draft.customer?.phone || "",
      projectId: draft.projectId || defaultProject?.id || "",
      subProjectId: draft.subProjectId || "",
      harvest: draft.harvestCycle?.name || defaultHarvest,
      grade: AGRI_GRADE_PRESETS[0],
      settlementMode: "CASH",
      splitPaidInput: "",
      tenderedCash: "",
      treasuryAccountId: defaultTreasuryId,
      salesOfficerTitle: draft.salesOfficerTitle || defaultOfficerTitle,
      dailyBatchLabel: draft.dailyBatchLabel || "",
      saleDate: new Date().toISOString().slice(0, 10),
      notes: draft.notes || "",
      lines:
        draft.items.length > 0
          ? draft.items.map((it) => ({
              id: makeLineId(),
              itemId: it.itemId,
              sku: "QAT-LOT",
              description: it.description,
              unitCode: "QAT_BUNCH",
              unitLabel: "علاقية",
              factorToBase: 1,
              quantity: it.quantity,
              unitPrice: it.unitPrice,
            }))
          : createEmptyTicket(1, {
              projectId: draft.projectId,
              harvest: defaultHarvest,
              treasuryAccountId: defaultTreasuryId,
              officerTitle: defaultOfficerTitle,
            }).lines,
    };
    setTickets((prev) => [...prev, newTicket]);
    setActiveIdx(tickets.length);
    setShowDraftsDrawer(false);
    onToast(`✅ تم استئناف المسودة (${draft.invoiceNumber})`);
  };

  const handleDeleteDraft = async (draftId: string) => {
    const res = await fetch(`/api/sales/invoices?id=${encodeURIComponent(draftId)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      onToast("🗑️ تم حذف المسودة");
      await loadDrafts();
    } else {
      onToast("تعذر حذف المسودة");
    }
  };

  const handlePostSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly || submitting) return;
    if (!activeProject) {
      onToast("⚠️ يرجى اختيار المشروع الزراعي / المزرعة");
      return;
    }
    if (totalUnits <= 0 || totalAmount <= 0) {
      onToast("⚠️ يرجى إدخال كمية وسعر بيع صالحين");
      return;
    }
    if (activeTicket.buyerMode === "PERMANENT" && !selectedCustomer) {
      onToast("⚠️ يرجى اختيار العميل الدائم أو التحويل إلى بيع حضوري نقدي");
      return;
    }

    const weightedPrice = totalAmount / totalUnits;
    const summaryGrade =
      activeTicket.lines.length === 1
        ? activeTicket.grade || activeTicket.lines[0].description
        : `${activeTicket.grade} (فاتورة ${activeTicket.lines.length} أصناف)`;
    const lineSummary = activeTicket.lines
      .map((l) => `${l.description}: ${l.quantity} ${l.unitLabel} × ${fmtNum(l.unitPrice)}`)
      .join(" | ");
    const buyerName =
      activeTicket.buyerMode === "PERMANENT"
        ? selectedCustomer?.nameAr || ""
        : activeTicket.walkInBuyerName.trim() || "عميل حضوري نقدي";
    const buyerPhone =
      activeTicket.buyerMode === "PERMANENT"
        ? selectedCustomer?.phone || ""
        : activeTicket.walkInBuyerPhone.trim();

    if (!pendingKeyRef.current || pendingKeyRef.current.ticketId !== activeTicket.id) {
      pendingKeyRef.current = {
        ticketId: activeTicket.id,
        key: makeClientIdempotencyKey(`agri-sale-${activeTicket.id}`),
      };
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/sales", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": pendingKeyRef.current.key,
        },
        body: JSON.stringify({
          projectId: activeProject.id,
          subProjectId: activeTicket.subProjectId || null,
          harvest: activeTicket.harvest,
          grade: summaryGrade,
          batch: activeTicket.dailyBatchLabel.trim() || `${activeTicket.harvest}`,
          dailyBatchLabel: activeTicket.dailyBatchLabel.trim() || `${activeTicket.harvest}`,
          salesOfficerTitle: activeTicket.salesOfficerTitle.trim() || defaultOfficerTitle,
          treasuryAccountId: activeTicket.treasuryAccountId || defaultTreasuryId,
          customerId: activeTicket.buyerMode === "PERMANENT" ? selectedCustomer?.id || null : null,
          customer: buyerName,
          phone: buyerPhone,
          isWalkIn: activeTicket.buyerMode === "WALKIN_CASH",
          paymentMode: activeTicket.settlementMode,
          bundles: Math.round(totalUnits),
          price: Number(weightedPrice.toFixed(4)),
          credit: effectivePaidNow,
          date: activeTicket.saleDate,
          notes: [activeTicket.notes.trim(), lineSummary].filter(Boolean).join(" — "),
          allowNegativeStock: true,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        sale?: { sequenceNumber?: string; voucherNo?: string; receiptVoucherNo?: string };
      };
      if (!res.ok) {
        onToast(data.error || "تعذر ترحيل عملية البيع");
        return;
      }

      // Clean up linked parked draft if this ticket came from one
      if (activeTicket.serverDraftId) {
        await fetch(`/api/sales/invoices?id=${encodeURIComponent(activeTicket.serverDraftId)}`, {
          method: "DELETE",
        }).catch(() => null);
        await loadDrafts();
      }

      const snap: PostedSaleReceiptSnapshot = {
        sequenceNumber: data.sale?.sequenceNumber || "SO-POSTED",
        voucherNo: data.sale?.voucherNo || data.sale?.receiptVoucherNo || "RV-AUTO",
        buyerName,
        buyerPhone,
        projectName: activeProject.name,
        harvest: activeTicket.harvest,
        grade: summaryGrade,
        totalAmount,
        paidAmount: effectivePaidNow,
        balanceDue,
        tenderedCash: tenderedNumber,
        changeDue,
        saleDate: activeTicket.saleDate,
        lines: activeTicket.lines,
      };
      setLastReceipt(snap);
      pendingKeyRef.current = null;
      onToast(`✅ تم ترحيل فاتورة البيع بنجاح (${snap.sequenceNumber})`);
      await onRefreshState?.();
      closeTicket(activeIdx);
    } finally {
      setSubmitting(false);
    }
  };

  const printReceipt = (mode: "thermal" | "a4") => {
    if (!lastReceipt) return;
    void printUasDocument({
      format: mode === "thermal" ? "THERMAL_80MM" : "A4_PORTRAIT",
      letterhead: resolveLetterheadFromProfile(enterpriseProfile),
      titleAr: "سند وفاتورة بيع زراعية مباشرة",
      titleEn: "Agricultural Direct Sale Receipt",
      documentNumber: lastReceipt.sequenceNumber,
      issueDate: lastReceipt.saleDate,
      currency: "YER",
      status: "POSTED",
      metadata: [
        { labelAr: "العميل", value: lastReceipt.buyerName },
        { labelAr: "الجوال", value: lastReceipt.buyerPhone || "—" },
        { labelAr: "المشروع / المزرعة", value: lastReceipt.projectName },
        { labelAr: "القطفة / المرشة", value: lastReceipt.harvest },
        { labelAr: "سند القبض", value: lastReceipt.voucherNo },
      ],
      tables: [
        {
          columns: [
            { key: "desc", labelAr: "الصنف / الدرجة" },
            { key: "qty", labelAr: "الكمية", numeric: true },
            { key: "price", labelAr: "السعر", numeric: true },
            { key: "total", labelAr: "الإجمالي", numeric: true },
          ],
          rows: lastReceipt.lines.map((l) => ({
            desc: `${l.description} (${l.unitLabel})`,
            qty: String(l.quantity),
            price: fmtNum(l.unitPrice),
            total: fmtNum(l.quantity * l.unitPrice),
          })),
        },
      ],
      summaryCards: [
        { labelAr: "الإجمالي", value: `${fmtNum(lastReceipt.totalAmount)} YER`, tone: "emerald" },
        { labelAr: "المقبوض", value: `${fmtNum(lastReceipt.paidAmount)} YER` },
        { labelAr: "المتبقي آجل", value: `${fmtNum(lastReceipt.balanceDue)} YER`, tone: lastReceipt.balanceDue > 0 ? "rose" : "neutral" },
        ...(lastReceipt.tenderedCash !== null
          ? [
              { labelAr: "المبلغ المستلم", value: `${fmtNum(lastReceipt.tenderedCash)} YER` },
              { labelAr: "الباقي للعميل", value: `${fmtNum(lastReceipt.changeDue)} YER` },
            ]
          : []),
      ],
    });
  };

  const whatsappReceiptHref = useMemo(() => {
    if (!lastReceipt) return null;
    const cleanPhone = lastReceipt.buyerPhone.replace(/[^\d]/g, "");
    const lines = lastReceipt.lines
      .map((l) => `• ${l.description}: ${l.quantity} ${l.unitLabel} × ${fmtNum(l.unitPrice)}`)
      .join("\n");
    const text = `فاتورة بيع زراعية (${lastReceipt.sequenceNumber})\nالمشروع: ${lastReceipt.projectName} — ${lastReceipt.harvest}\n${lines}\nالإجمالي: ${fmtNum(lastReceipt.totalAmount)} YER\nالمدفوع: ${fmtNum(lastReceipt.paidAmount)} YER | المتبقي: ${fmtNum(lastReceipt.balanceDue)} YER\nسند القبض: ${lastReceipt.voucherNo}`;
    return `${cleanPhone ? `https://wa.me/${cleanPhone}` : "https://wa.me/"}?text=${encodeURIComponent(text)}`;
  }, [lastReceipt]);

  return (
    <div className="space-y-4 text-xs" data-testid="agri-direct-sales-composer">
      {/* Multi-Ticket Bar + Parked Drafts */}
      <div className="flex flex-wrap items-center justify-between gap-2 card-surface rounded-2xl p-3 border border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-1.5">
          {tickets.map((t, idx) => (
            <div
              key={t.id}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-extrabold cursor-pointer transition border ${
                idx === activeIdx
                  ? "accent-bg border-emerald-600 shadow-sm"
                  : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700"
              }`}
              onClick={() => setActiveIdx(idx)}
            >
              <span>{t.label}</span>
              {tickets.length > 1 && (
                <button
                  type="button"
                  aria-label="إغلاق التذكرة"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTicket(idx);
                  }}
                  className="hover:opacity-75"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            onClick={addNewTicket}
            className="px-3 py-1.5 rounded-xl border border-dashed border-emerald-500 text-emerald-700 dark:text-emerald-300 font-bold inline-flex items-center gap-1 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>تذكرة جديدة</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setShowDraftsDrawer((v) => !v)}
          className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <FolderOpen className="w-3.5 h-3.5 text-amber-600" />
          <span>المسودات المعلقة ({parkedDrafts.length})</span>
        </button>
      </div>

      {/* Parked Drafts Panel */}
      {showDraftsDrawer && (
        <div className="card-surface rounded-2xl p-3 border border-amber-300/70 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20 space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="font-black text-amber-900 dark:text-amber-200">المسودات المعلقة (بدون أثر محاسبي)</h4>
            <button type="button" onClick={() => setShowDraftsDrawer(false)} className="text-slate-500 hover:text-slate-800">
              <X className="w-4 h-4" />
            </button>
          </div>
          {parkedDrafts.length === 0 ? (
            <p className="text-slate-500">لا توجد مسودات معلقة حالياً.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {parkedDrafts.map((d) => (
                <div key={d.id} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-black truncate">{d.invoiceNumber} — {d.project?.nameAr || ""}</div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {d.harvestCycle?.name || d.dailyBatchLabel || "—"} • {fmtNum(d.totalAmount)} {d.currency}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleResumeDraft(d)}
                      className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-bold"
                    >
                      استئناف
                    </button>
                    <button
                      type="button"
                      aria-label="حذف المسودة"
                      onClick={() => void handleDeleteDraft(d.id)}
                      className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Last Posted Receipt Actions */}
      {lastReceipt && (
        <div className="rounded-2xl border border-emerald-400 bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold text-emerald-900 dark:text-emerald-200">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              تم ترحيل الفاتورة {lastReceipt.sequenceNumber} (سند {lastReceipt.voucherNo}) —{" "}
              {fmtNum(lastReceipt.totalAmount)} YER
              {lastReceipt.changeDue > 0 ? ` • الباقي للعميل: ${fmtNum(lastReceipt.changeDue)} YER` : ""}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => printReceipt("thermal")} className="px-3 py-1.5 rounded-lg bg-slate-900 text-white font-bold inline-flex items-center gap-1">
              <Printer className="w-3.5 h-3.5" />
              <span>طباعة 80mm</span>
            </button>
            <button type="button" onClick={() => printReceipt("a4")} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold inline-flex items-center gap-1">
              <Printer className="w-3.5 h-3.5" />
              <span>PDF A4</span>
            </button>
            {whatsappReceiptHref && (
              <a
                href={whatsappReceiptHref}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold inline-flex items-center gap-1"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>واتساب</span>
              </a>
            )}
          </div>
        </div>
      )}

      {/* Main Composer Form */}
      <form onSubmit={handlePostSale} className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-4">
        {/* Agricultural Context: Project / Harvest / Grade / Date */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label htmlFor={`${formUid}-proj`} className="block font-bold mb-1">المشروع الزراعي / المزرعة</label>
            <select
              id={`${formUid}-proj`}
              value={activeTicket.projectId}
              onChange={(e) => {
                const p = projects.find((x) => x.id === e.target.value);
                patchActiveTicket({
                  projectId: e.target.value,
                  subProjectId: "",
                  harvest: p?.harvests[0] || "القطفة الأولى",
                });
              }}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${formUid}-harv`} className="block font-bold mb-1">القطفة / المرشة</label>
            <select
              id={`${formUid}-harv`}
              value={activeTicket.harvest}
              onChange={(e) => patchActiveTicket({ harvest: e.target.value })}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
            >
              {(activeProject?.harvests || ["القطفة الأولى"]).map((h) => (
                <option key={h} value={h}>{h}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${formUid}-grade`} className="block font-bold mb-1">الدرجة الافتراضية</label>
            <select
              id={`${formUid}-grade`}
              value={activeTicket.grade}
              onChange={(e) => patchActiveTicket({ grade: e.target.value })}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
            >
              {AGRI_GRADE_PRESETS.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${formUid}-date`} className="block font-bold mb-1">تاريخ البيع</label>
            <input
              id={`${formUid}-date`}
              type="date"
              disabled={!canEditDate}
              value={activeTicket.saleDate}
              onChange={(e) => patchActiveTicket({ saleDate: e.target.value })}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono font-bold disabled:opacity-60"
            />
          </div>
        </div>

        {/* Harvest Stock Live Check */}
        {harvestStockCheck && (
          <div
            className={`rounded-xl border px-3 py-2 flex items-center gap-2 text-[11px] font-bold ${
              !harvestStockCheck.withinStock
                ? "border-amber-400 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200"
                : "border-emerald-300 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-200"
            }`}
          >
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              المتاح في مخزون {activeTicket.harvest} ({activeTicket.grade}):{" "}
              <strong className="font-mono">{fmtNum(harvestStockCheck.availableBundles)}</strong> علاقية
              {!harvestStockCheck.withinStock
                ? ` — تنبيه: المطلوب يتجاوز المتاح بـ ${fmtNum(harvestStockCheck.shortageBundles)} علاقية`
                : " — المخزون كافٍ للكمية المطلوبة"}
            </span>
          </div>
        )}

        {/* Buyer Mode + Customer + Optional Shift Fallback */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block font-bold mb-1">نوع العميل</label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => patchActiveTicket({ buyerMode: "WALKIN_CASH", settlementMode: "CASH" })}
                className={`py-2 rounded-xl border font-bold ${
                  activeTicket.buyerMode === "WALKIN_CASH"
                    ? "accent-bg border-emerald-600"
                    : "border-slate-300 dark:border-slate-700"
                }`}
              >
                حضوري نقدي
              </button>
              <button
                type="button"
                onClick={() => patchActiveTicket({ buyerMode: "PERMANENT" })}
                className={`py-2 rounded-xl border font-bold ${
                  activeTicket.buyerMode === "PERMANENT"
                    ? "accent-bg border-emerald-600"
                    : "border-slate-300 dark:border-slate-700"
                }`}
              >
                عميل دائم / آجل
              </button>
            </div>
          </div>

          {activeTicket.buyerMode === "PERMANENT" ? (
            <div className="md:col-span-2">
              <label htmlFor={`${formUid}-cust`} className="block font-bold mb-1">اختيار العميل الدائم</label>
              <select
                id={`${formUid}-cust`}
                value={activeTicket.customerId || ""}
                onChange={(e) => patchActiveTicket({ customerId: e.target.value || null })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
              >
                <option value="">— اختر عميلاً —</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>{c.nameAr} ({c.phone || c.code})</option>
                ))}
              </select>
            </div>
          ) : (
            <>
              <div>
                <label htmlFor={`${formUid}-wname`} className="block font-bold mb-1">اسم المشتري (اختياري)</label>
                <input
                  id={`${formUid}-wname`}
                  type="text"
                  value={activeTicket.walkInBuyerName}
                  onChange={(e) => patchActiveTicket({ walkInBuyerName: e.target.value })}
                  placeholder="عميل حضوري نقدي"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-wphone`} className="block font-bold mb-1">رقم الجوال (اختياري)</label>
                <input
                  id={`${formUid}-wphone`}
                  type="text"
                  dir="ltr"
                  value={activeTicket.walkInBuyerPhone}
                  onChange={(e) => patchActiveTicket({ walkInBuyerPhone: e.target.value })}
                  placeholder="77xxxxxxx"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
                />
              </div>
            </>
          )}
        </div>

        {/* 1-char Catalog Typeahead Search */}
        <div className="relative">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 absolute top-2.5 start-3 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchQuery(val);
                  if (!val.trim()) setSearchResults([]);
                }}
                placeholder="بحث سريع في أصناف القطفات والمخزون الزراعي (حرف واحد أو باركود)…"
                className="w-full rounded-xl border border-emerald-400/70 bg-emerald-50/20 dark:bg-emerald-950/10 ps-9 pe-3 py-2 font-semibold"
              />
            </div>
            <button
              type="button"
              onClick={addBlankLine}
              className="px-3 py-2 rounded-xl border border-emerald-500 text-emerald-700 dark:text-emerald-300 font-bold inline-flex items-center gap-1 shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>سطر بيع يدوي</span>
            </button>
          </div>
          {(searchResults.length > 0 || searching) && (
            <div className="absolute z-30 mt-1 w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {searching && <div className="p-2.5 text-slate-500">جارٍ البحث…</div>}
              {searchResults.map((it) => (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => addLineFromCatalog(it)}
                  className="w-full text-start p-2.5 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-bold">{it.nameAr}</div>
                    <div className="text-[10px] text-slate-500 font-mono">{it.sku}</div>
                  </div>
                  <div className="font-mono font-black text-emerald-700 dark:text-emerald-300">
                    {fmtNum(Number(it.sellingPrice ?? it.defaultUnitPrice ?? 0))} YER
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Multi-Line Items Table */}
        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
          <table className="w-full text-xs">
            <thead className="bg-slate-100 dark:bg-slate-800/80">
              <tr>
                <th className="p-2 text-start">الصنف / الوصف</th>
                <th className="p-2 text-start">الوحدة</th>
                <th className="p-2 text-start">الكمية</th>
                <th className="p-2 text-start">السعر</th>
                <th className="p-2 text-start">الإجمالي</th>
                <th className="p-2 w-10" />
              </tr>
            </thead>
            <tbody>
              {activeTicket.lines.map((l) => (
                <tr key={l.id} className="border-t border-slate-200 dark:border-slate-800">
                  <td className="p-2 min-w-[180px]">
                    <input
                      type="text"
                      value={l.description}
                      onChange={(e) => patchLine(l.id, { description: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-semibold"
                    />
                  </td>
                  <td className="p-2 min-w-[110px]">
                    <select
                      value={l.unitCode}
                      onChange={(e) => {
                        const u = AGRI_DEFAULT_UOMS.find((x) => x.code === e.target.value);
                        patchLine(l.id, {
                          unitCode: e.target.value,
                          unitLabel: u?.labelAr || "علاقية",
                          factorToBase: u?.factorToBase || 1,
                        });
                      }}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-bold"
                    >
                      {AGRI_DEFAULT_UOMS.map((u) => (
                        <option key={u.code} value={u.code}>{u.labelAr}</option>
                      ))}
                    </select>
                  </td>
                  <td className="p-2 w-24">
                    <input
                      type="number"
                      min={1}
                      value={l.quantity}
                      onChange={(e) => patchLine(l.id, { quantity: Number(e.target.value) || 0 })}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono font-bold tabular-nums"
                    />
                  </td>
                  <td className="p-2 w-28">
                    <input
                      type="number"
                      min={0}
                      value={l.unitPrice}
                      onChange={(e) => patchLine(l.id, { unitPrice: Number(e.target.value) || 0 })}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono font-bold tabular-nums"
                    />
                  </td>
                  <td className="p-2 font-mono font-black tabular-nums whitespace-nowrap">
                    {fmtNum(Math.max(0, l.quantity) * Math.max(0, l.unitPrice))}
                  </td>
                  <td className="p-2 text-center">
                    <button
                      type="button"
                      disabled={activeTicket.lines.length <= 1}
                      aria-label="حذف السطر"
                      onClick={() => removeLine(l.id)}
                      className="p-1 text-rose-600 disabled:opacity-30"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Settlement, Treasury & Optional Shift Fallback */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
          <div>
            <label className="block font-bold mb-1">طريقة التسوية</label>
            <select
              value={activeTicket.settlementMode}
              onChange={(e) =>
                patchActiveTicket({
                  settlementMode: e.target.value as DirectSaleTicket["settlementMode"],
                })
              }
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
            >
              <option value="CASH">نقدي بالكامل</option>
              <option value="SPLIT">دفع جزئي + آجل</option>
              <option value="CREDIT">آجل بالكامل</option>
            </select>
          </div>
          {activeTicket.settlementMode === "SPLIT" && (
            <div>
              <label className="block font-bold mb-1">المبلغ المقبوض الآن</label>
              <input
                type="number"
                min={0}
                value={activeTicket.splitPaidInput}
                onChange={(e) => patchActiveTicket({ splitPaidInput: e.target.value })}
                className="w-full rounded-xl border border-emerald-400 bg-transparent px-2.5 py-2 font-mono font-bold"
              />
            </div>
          )}
          <div>
            <label className="block font-bold mb-1">المبلغ المستلم (لحساب الباقي)</label>
            <input
              type="number"
              min={0}
              value={activeTicket.tenderedCash}
              onChange={(e) => patchActiveTicket({ tenderedCash: e.target.value })}
              placeholder={fmtNum(effectivePaidNow)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-2 font-mono font-bold"
            />
          </div>
          <div>
            <label className="block font-bold mb-1">الخزينة / الحساب</label>
            <select
              value={activeTicket.treasuryAccountId}
              onChange={(e) => patchActiveTicket({ treasuryAccountId: e.target.value })}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
            >
              {treasuryAccounts.map((t) => (
                <option key={t.id} value={t.id}>{t.name} ({fmtNum(t.balance)})</option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px]">
          <input
            type="text"
            value={activeTicket.salesOfficerTitle}
            onChange={(e) => patchActiveTicket({ salesOfficerTitle: e.target.value })}
            placeholder="اسم/صفة مسؤول البيع (اختياري)"
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 font-semibold"
          />
          <input
            type="text"
            value={activeTicket.dailyBatchLabel}
            onChange={(e) => patchActiveTicket({ dailyBatchLabel: e.target.value })}
            placeholder="مسمى الوردية / الحوش (مثال: وردية الصباح - حوش 1)"
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
          />
        </div>

        {/* Totals & Submit Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <span>الوحدات: <strong className="font-mono">{fmtNum(totalUnits)}</strong></span>
            <span>الإجمالي: <strong className="font-mono text-sm text-emerald-700 dark:text-emerald-300">{fmtNum(totalAmount)} YER</strong></span>
            <span>المقبوض: <strong className="font-mono">{fmtNum(effectivePaidNow)}</strong></span>
            <span>المتبقي آجل: <strong className="font-mono text-rose-600">{fmtNum(balanceDue)}</strong></span>
            {tenderedNumber !== null && changeDue > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-200 font-black">
                الباقي للعميل: {fmtNum(changeDue)} YER
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={readOnly || savingDraft}
              onClick={() => void handleSaveDraft()}
              className="px-4 py-2.5 rounded-xl border border-amber-400 text-amber-800 dark:text-amber-300 font-extrabold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              <span>{savingDraft ? "جارٍ الحفظ…" : "تعليق كمسودة"}</span>
            </button>
            <button
              type="submit"
              disabled={readOnly || submitting}
              className="px-5 py-2.5 rounded-xl accent-bg font-black inline-flex items-center gap-1.5 shadow-sm disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{submitting ? "جارٍ الترحيل…" : "اعتماد وترحيل فاتورة البيع"}</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
