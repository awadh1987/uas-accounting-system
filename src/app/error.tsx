"use client";

import Link from "next/link";
import { useEffect } from "react";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("UAS App Error Boundary:", error?.digest || "unknown");
  }, [error]);

  return (
    <div
      dir="rtl"
      className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-100 p-6"
    >
      <div className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center shadow-2xl space-y-4">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-500/15 text-rose-400 text-xl font-bold">
          !
        </div>
        <h1 className="text-xl font-bold">حدث خطأ غير متوقع / Unexpected Error</h1>
        <p className="text-sm text-slate-300 leading-relaxed">
          تم إيقاف عرض هذه الصفحة مؤقتاً لحماية بياناتك. يمكنك إعادة المحاولة أو العودة للرئيسية.
        </p>
        {error?.digest ? (
          <p className="text-xs font-mono text-slate-500" dir="ltr">
            Ref: {error.digest}
          </p>
        ) : null}
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 transition-colors"
          >
            إعادة المحاولة / Retry
          </button>
          <Link
            href="/"
            className="rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 transition-colors"
          >
            الرئيسية / Home
          </Link>
        </div>
      </div>
    </div>
  );
}
