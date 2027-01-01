"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Clock,
  RefreshCw,
  ShoppingBag,
  Trash2,
  Users,
  Wallet,
} from "lucide-react";
import { fmtNum } from "@/lib/formulas";
import type { UasTreasuryAccount } from "@/types/uas";

interface GateQueueTicket {
  id: string;
  source: "DRAFT" | "PORTAL";
  ticketNo: string;
  customerName: string;
  customerPhone: string;
  projectName: string;
  harvestLabel: string;
  status: string;
  itemCount: number;
  totalAmount: number;
  currency: string;
  notes: string;
  createdAt: string;
}

interface GateQueueCounts {
  total: number;
  drafts: number;
  portalPending: number;
  ready: number;
  held: number;
}

export interface WalkInGateQueuePanelProps {
  treasuryAccounts?: UasTreasuryAccount[];
  readOnly?: boolean;
  onOpenPortalAdmin?: () => void;
  onOpenComposer?: () => void;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function WalkInGateQueuePanel({
  treasuryAccounts = [],
  readOnly = false,
  onOpenPortalAdmin,
  onOpenComposer,
  onRefreshState,
  onToast,
}: WalkInGateQueuePanelProps) {
  const [tickets, setTickets] = useState<GateQueueTicket[]>([]);
  const [counts, setCounts] = useState<GateQueueCounts>({
    total: 0,
    drafts: 0,
    portalPending: 0,
    ready: 0,
    held: 0,
  });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [treasuryId, setTreasuryId] = useState(treasuryAccounts[0]?.id || "t1");
  const [filterSource, setFilterSource] = useState<"ALL" | "DRAFT" | "PORTAL">("ALL");

  const loadQueue = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/sales/gate-queue", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        tickets?: GateQueueTicket[];
        counts?: GateQueueCounts;
      };
      if (Array.isArray(data.tickets)) setTickets(data.tickets);
      if (data.counts) setCounts(data.counts);
    } catch {
      // ignore transient network errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/sales/gate-queue", { cache: "no-store", signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { tickets?: GateQueueTicket[]; counts?: GateQueueCounts } | null) => {
        if (!data) return;
        if (Array.isArray(data.tickets)) setTickets(data.tickets);
        if (data.counts) setCounts(data.counts);
      })
      .catch(() => null)
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  async function handleConvertDraft(t: GateQueueTicket) {
    if (readOnly) return;
    setBusyId(t.id);
    try {
      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CONVERT_DRAFT",
          draftId: t.id,
          paidAmount: t.totalAmount,
          treasuryAccountId: treasuryId,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        onToast(data.error || "تعذر تحصيل وترحيل التذكرة");
        return;
      }
      onToast(`تم تحصيل وترحيل التذكرة ${t.ticketNo} بنجاح`);
      await loadQueue();
      await onRefreshState?.();
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteDraft(t: GateQueueTicket) {
    if (readOnly) return;
    setBusyId(t.id);
    try {
      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "DELETE_DRAFT", draftId: t.id }),
      });
      if (res.ok) {
        onToast(`تم حذف المسودة ${t.ticketNo}`);
        await loadQueue();
      } else {
        onToast("تعذر حذف المسودة");
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handlePortalStatus(
    t: GateQueueTicket,
    status: "CONFIRMED" | "READY_FOR_PICKUP" | "COMPLETED"
  ) {
    if (readOnly) return;
    setBusyId(t.id);
    try {
      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "UPDATE_PORTAL_STATUS", id: t.id, status }),
      });
      if (res.ok) {
        onToast(`تم تحديث حالة الطلب ${t.ticketNo}`);
        await loadQueue();
      } else {
        onToast("تعذر تحديث حالة الطلب");
      }
    } finally {
      setBusyId(null);
    }
  }

  const visibleTickets = tickets.filter((t) =>
    filterSource === "ALL" ? true : t.source === filterSource
  );

  return (
    <div data-testid="walkin-gate-queue-panel" className="space-y-4">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="card-surface rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800">
          <div className="text-[11px] font-bold text-[var(--text-secondary)]">إجمالي قائمة الانتظار</div>
          <div className="text-xl font-black text-[var(--text-primary)] mt-1">{counts.total}</div>
        </div>
        <div className="card-surface rounded-2xl p-3.5 border border-amber-200 dark:border-amber-900/50 bg-amber-50/40 dark:bg-amber-950/20">
          <div className="text-[11px] font-bold text-amber-800 dark:text-amber-300">تذاكر معلقة (مسودات)</div>
          <div className="text-xl font-black text-amber-700 dark:text-amber-300 mt-1">{counts.drafts}</div>
        </div>
        <div className="card-surface rounded-2xl p-3.5 border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20">
          <div className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300">طلبات بوابة قيد الانتظار</div>
          <div className="text-xl font-black text-emerald-700 dark:text-emerald-300 mt-1">{counts.portalPending}</div>
        </div>
        <div className="card-surface rounded-2xl p-3.5 border border-indigo-200 dark:border-indigo-900/50 bg-indigo-50/40 dark:bg-indigo-950/20">
          <div className="text-[11px] font-bold text-indigo-800 dark:text-indigo-300">جاهزة للتسليم والتحصيل</div>
          <div className="text-xl font-black text-indigo-700 dark:text-indigo-300 mt-1">{counts.ready}</div>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="card-surface rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold">
          {(["ALL", "DRAFT", "PORTAL"] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilterSource(key)}
              className={`px-3 py-1.5 rounded-xl border transition ${
                filterSource === key
                  ? "accent-bg border-transparent shadow-sm"
                  : "border-[var(--border-color)] hover:bg-[var(--bg-elevated)]"
              }`}
            >
              {key === "ALL" ? "الكل" : key === "DRAFT" ? "مسودات الكاونتر" : "طلبات البوابة"}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {!readOnly && treasuryAccounts.length > 0 && (
            <select
              value={treasuryId}
              onChange={(e) => setTreasuryId(e.target.value)}
              aria-label="الصندوق / الخزينة للتحصيل"
              className="px-3 py-1.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] font-bold"
            >
              {treasuryAccounts.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => void loadQueue()}
            className="px-3 py-1.5 rounded-xl border border-[var(--border-color)] font-bold inline-flex items-center gap-1.5 hover:bg-[var(--bg-elevated)]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>تحديث</span>
          </button>
          {onOpenComposer && !readOnly && (
            <button
              type="button"
              onClick={onOpenComposer}
              className="px-3 py-1.5 rounded-xl accent-bg font-black inline-flex items-center gap-1.5"
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              <span>فاتورة مباشر</span>
            </button>
          )}
          {onOpenPortalAdmin && (
            <button
              type="button"
              onClick={onOpenPortalAdmin}
              className="px-3 py-1.5 rounded-xl border border-[var(--border-color)] font-bold inline-flex items-center gap-1.5 hover:bg-[var(--bg-elevated)]"
            >
              <Users className="w-3.5 h-3.5" />
              <span>إدارة البوابة والأسعار</span>
            </button>
          )}
        </div>
      </div>

      {/* Tickets List */}
      <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        {loading && visibleTickets.length === 0 ? (
          <div className="p-8 text-center text-xs font-bold text-[var(--text-secondary)]">
            جارٍ تحميل قائمة انتظار بوابة العملاء...
          </div>
        ) : visibleTickets.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <Clock className="w-8 h-8 text-slate-400 mx-auto" />
            <div className="text-sm font-black text-[var(--text-primary)]">
              لا توجد تذاكر انتظار حالياً
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              يمكنك تعليق أي فاتورة من «بيع جديد / فاتورة مباشر» أو استقبال طلبات العملاء من بوابة القات والمزرعة.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {visibleTickets.map((t) => (
              <div
                key={`${t.source}-${t.id}`}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-black text-[var(--accent)]" dir="ltr">
                      {t.ticketNo}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                        t.source === "DRAFT"
                          ? "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
                          : "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
                      }`}
                    >
                      {t.source === "DRAFT" ? "مسودة كاونتر" : "طلب بوابة"}
                    </span>
                    <span className="text-xs font-black text-[var(--text-primary)] truncate">
                      {t.customerName}
                    </span>
                    {t.customerPhone && (
                      <span className="font-mono text-[11px] text-[var(--text-secondary)]" dir="ltr">
                        {t.customerPhone}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-bold text-[var(--text-secondary)] flex flex-wrap items-center gap-2">
                    <span>{t.projectName}</span>
                    <span>•</span>
                    <span>{t.harvestLabel}</span>
                    <span>•</span>
                    <span>{t.itemCount} بند (علاقية/ربطة)</span>
                    {t.notes && (
                      <>
                        <span>•</span>
                        <span className="truncate max-w-xs">{t.notes}</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <div className="text-end me-2">
                    <div className="text-sm font-black text-emerald-700 dark:text-emerald-400">
                      {fmtNum(t.totalAmount)} <span className="text-[10px]">{t.currency}</span>
                    </div>
                  </div>
                  {!readOnly && t.source === "DRAFT" && (
                    <>
                      <button
                        type="button"
                        disabled={busyId === t.id}
                        onClick={() => void handleConvertDraft(t)}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-black inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <Wallet className="w-3.5 h-3.5" />
                        <span>تحصيل وترحيل</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === t.id}
                        onClick={() => void handleDeleteDraft(t)}
                        aria-label="حذف المسودة"
                        className="p-1.5 rounded-xl border border-rose-300 dark:border-rose-800 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                  {!readOnly && t.source === "PORTAL" && (
                    <button
                      type="button"
                      disabled={busyId === t.id}
                      onClick={() =>
                        void handlePortalStatus(
                          t,
                          t.status === "PENDING_REVIEW" ? "READY_FOR_PICKUP" : "COMPLETED"
                        )
                      }
                      className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-black inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{t.status === "PENDING_REVIEW" ? "تجهيز للتسليم" : "إتمام التسليم"}</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
