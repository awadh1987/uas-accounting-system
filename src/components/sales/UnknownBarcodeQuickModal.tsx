"use client";

import { useState } from "react";
import { Barcode, PackagePlus, X } from "lucide-react";

export interface UnknownBarcodeQuickModalProps {
  open: boolean;
  barcode: string;
  onClose: () => void;
  onCreated?: (item: {
    id: string;
    nameAr: string;
    sku: string;
    barcode?: string | null;
    unitLabel: string;
    salePrice: number;
  }) => void;
  onToast?: (msg: string) => void;
}

const AGRI_QUICK_UNITS = ["علاقية", "ربطة", "كرتون", "كجم"];

export function UnknownBarcodeQuickModal({
  open,
  barcode,
  onClose,
  onCreated,
  onToast,
}: UnknownBarcodeQuickModalProps) {
  const [nameAr, setNameAr] = useState("");
  const [unitLabel, setUnitLabel] = useState(AGRI_QUICK_UNITS[0]);
  const [salePrice, setSalePrice] = useState("");
  const [grade, setGrade] = useState("رقم 1");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = nameAr.trim();
    const priceNum = Math.max(0, Number(salePrice) || 0);
    if (!cleanName) {
      setError("يرجى إدخال اسم الصنف الزراعي");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/inventory/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nameAr: cleanName,
          sku: `QAT-${barcode.replace(/[^A-Za-z0-9]/g, "").slice(-8) || Date.now().toString(36).toUpperCase()}`,
          barcode: barcode.trim() || undefined,
          sectorType: "HARVEST",
          itemKind: "QAT_BUNCH",
          defaultSalePrice: priceNum,
          unitLabel,
          notes: `درجة: ${grade}`,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        item?: { id: string; nameAr: string; sku: string; barcode?: string | null };
        error?: string;
      };
      if (!res.ok || !data.item) {
        setError(data.error || "تعذر حفظ الصنف الجديد");
        return;
      }
      onToast?.(`تم إضافة الصنف «${data.item.nameAr}» (${unitLabel}) بنجاح`);
      onCreated?.({
        id: data.item.id,
        nameAr: data.item.nameAr,
        sku: data.item.sku,
        barcode: data.item.barcode ?? barcode,
        unitLabel,
        salePrice: priceNum,
      });
      setNameAr("");
      setSalePrice("");
      onClose();
    } catch {
      setError("حدث خطأ أثناء الاتصال بالخادم");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="إضافة سريعة لباركود غير مسجل"
    >
      <div className="w-full max-w-md rounded-2xl bg-[var(--bg-card)] border border-[var(--border-color)] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-5 py-3.5 border-b border-[var(--border-color)] bg-amber-50/70 dark:bg-amber-950/30">
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200 font-black text-sm">
            <Barcode className="w-4 h-4" />
            <span>باركود غير مسجل — تعريف سريع</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="p-1 rounded-lg hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-3.5 text-xs">
          <div className="rounded-xl border border-dashed border-amber-400/70 bg-amber-50/40 dark:bg-amber-950/20 px-3 py-2 flex items-center justify-between">
            <span className="font-bold text-[var(--text-secondary)]">الباركود المقروء:</span>
            <span className="font-mono font-black text-amber-700 dark:text-amber-300" dir="ltr">
              {barcode || "—"}
            </span>
          </div>

          <div className="space-y-1">
            <label className="font-extrabold text-[var(--text-primary)]">اسم الصنف الزراعي *</label>
            <input
              type="text"
              value={nameAr}
              onChange={(e) => setNameAr(e.target.value)}
              placeholder="مثال: قات أرحبي — علاقية درجة أولى"
              className="w-full px-3 py-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] font-bold focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
              autoFocus
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="font-extrabold text-[var(--text-primary)]">الوحدة الافتراضية</label>
              <select
                value={unitLabel}
                onChange={(e) => setUnitLabel(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] font-bold"
              >
                {AGRI_QUICK_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="font-extrabold text-[var(--text-primary)]">الدرجة / الجودة</label>
              <select
                value={grade}
                onChange={(e) => setGrade(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] font-bold"
              >
                <option value="رقم 1">رقم 1</option>
                <option value="رقم 2">رقم 2</option>
                <option value="رقم 3">رقم 3</option>
                <option value="روس">روس</option>
                <option value="بزغة">بزغة</option>
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className="font-extrabold text-[var(--text-primary)]">سعر البيع الافتراضي (YER)</label>
            <input
              type="number"
              min="0"
              step="any"
              value={salePrice}
              onChange={(e) => setSalePrice(e.target.value)}
              placeholder="مثال: 5000"
              className="w-full px-3 py-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] font-bold font-mono"
            />
          </div>

          {error && (
            <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 px-3 py-2 text-rose-700 dark:text-rose-200 font-bold">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-[var(--border-color)] font-bold hover:bg-[var(--bg-elevated)]"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl accent-bg font-black inline-flex items-center gap-1.5 shadow-sm disabled:opacity-50"
            >
              <PackagePlus className="w-4 h-4" />
              <span>{saving ? "جارٍ الحفظ..." : "إضافة وإدراج في الفاتورة"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
