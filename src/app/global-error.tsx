"use client";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="ar" dir="rtl">
      <body className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-100 p-6 font-sans">
        <div className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center shadow-2xl space-y-4">
          <h1 className="text-xl font-bold">تعذر تحميل التطبيق / Application Error</h1>
          <p className="text-sm text-slate-300">
            يرجى إعادة المحاولة. إذا استمر الخطأ، تواصل مع دعم النظام وأرفق رقم المرجع.
          </p>
          {error?.digest ? (
            <p className="text-xs font-mono text-slate-500" dir="ltr">
              Ref: {error.digest}
            </p>
          ) : null}
          <button
            type="button"
            onClick={() => reset()}
            className="rounded-lg bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500"
          >
            إعادة التحميل / Reload
          </button>
        </div>
      </body>
    </html>
  );
}
