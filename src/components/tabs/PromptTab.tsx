"use client";

import { masterAgentPromptText } from "@/lib/agentPrompt";

export function PromptTab({ onToastAction }: { onToastAction: (msg: string) => void }) {
  if (process.env.NODE_ENV !== "development") {
    return (
      <section className="card-surface rounded-2xl p-6 text-center text-xs font-bold text-slate-500">
        هذه الأداة متاحة في بيئة التطوير فقط.
      </section>
    );
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(masterAgentPromptText);
      onToastAction("تم نسخ أمر وكيل البرمجة إلى الحافظة");
    } catch {
      onToastAction("يرجى النسخ يدوياً");
    }
  }

  return (
    <section className="space-y-4">
      <div className="card-surface rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-extrabold">
              أمر وكيل البرمجة (وضع التطوير فقط)
            </h3>
            <p className="text-xs text-slate-500">
              متاح محلياً في بيئة التطوير فقط (NODE_ENV=development).
            </p>
          </div>
          <button onClick={copyPrompt} className="px-4 py-2 rounded-xl accent-bg text-xs font-bold shadow">
            نسخ الأمر
          </button>
        </div>
        <textarea
          readOnly
          rows={20}
          dir="ltr"
          value={masterAgentPromptText}
          className="w-full rounded-xl border border-slate-300 bg-slate-950 text-emerald-400 font-mono text-xs p-4 leading-relaxed"
        />
      </div>
    </section>
  );
}
