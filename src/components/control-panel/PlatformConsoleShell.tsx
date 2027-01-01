"use client";

import React, { useState } from "react";
import {
  Building2,
  CreditCard,
  Globe,
  KeyRound,
  LayoutDashboard,
  ShieldCheck,
} from "lucide-react";
import { PlatformControlPanel } from "@/components/PlatformControlPanel";

export type ConsoleSection = "overview" | "tenants" | "billing" | "licenses";

interface PlatformConsoleShellProps {
  lang: "ar" | "en";
  onToast: (msg: string) => void;
}

const SECTIONS: Array<{
  id: ConsoleSection;
  labelAr: string;
  labelEn: string;
  descAr: string;
  descEn: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: "overview",
    labelAr: "نظرة عامة والحوكمة",
    labelEn: "Overview & Governance",
    descAr: "مؤشرات المنصة والفوترة والحوكمة",
    descEn: "Platform KPIs, billing snapshot & governance",
    icon: LayoutDashboard,
  },
  {
    id: "tenants",
    labelAr: "المزارع والوكالات",
    labelEn: "Farms & Agencies",
    descAr: "إدارة الوكالات المعتمدة والنطاقات",
    descEn: "Manage approved agencies & workspaces",
    icon: Building2,
  },
  {
    id: "billing",
    labelAr: "الاشتراكات والفوترة",
    labelEn: "Billing & Subscriptions",
    descAr: "طلبات الاشتراك والإيصالات والتجارب",
    descEn: "Subscription orders, proofs & trials",
    icon: CreditCard,
  },
  {
    id: "licenses",
    labelAr: "التراخيص والأمان",
    labelEn: "Licenses & Security",
    descAr: "مفاتيح التراخيص والمقاعد والأجهزة",
    descEn: "License keys, seats & device approvals",
    icon: KeyRound,
  },
];

function normalizeSection(raw: string | null): ConsoleSection {
  if (raw === "tenants" || raw === "billing" || raw === "licenses") return raw;
  return "overview";
}

export function PlatformConsoleShell({ lang, onToast }: PlatformConsoleShellProps) {
  const isAr = lang === "ar";
  const [section, setSection] = useState<ConsoleSection>(() => {
    if (typeof window === "undefined") return "overview";
    const sp = new URLSearchParams(window.location.search);
    return normalizeSection(sp.get("section"));
  });

  const selectSection = (next: ConsoleSection) => {
    setSection(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("section", next);
      window.history.replaceState(null, "", url.pathname + url.search);
    }
  };

  return (
    <div className="space-y-6" dir={isAr ? "rtl" : "ltr"} data-testid="platform-console-shell">
      {/* 4-Section Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 shadow-sm">
        <nav className="flex flex-wrap items-center gap-2" aria-label={isAr ? "أقسام لوحة المنصة" : "Platform Console Sections"}>
          {SECTIONS.map((s) => {
            const Icon = s.icon;
            const active = section === s.id;
            return (
              <button
                key={s.id}
                type="button"
                data-testid={`console-section-${s.id}`}
                onClick={() => selectSection(s.id)}
                className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-extrabold transition ${
                  active
                    ? "bg-emerald-600 text-white shadow-sm"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{isAr ? s.labelAr : s.labelEn}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 text-xs">
          <a
            href="https://qat.world"
            data-testid="console-back-home-link"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 px-3 py-2 font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
          >
            <Globe className="w-3.5 h-3.5 text-emerald-600" />
            <span>{isAr ? "العودة للرئيسية" : "Back to Home"}</span>
          </a>
          <span className="hidden sm:inline-flex items-center gap-1 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1.5 text-[10px] font-black text-emerald-700 dark:text-emerald-300">
            <ShieldCheck className="w-3 h-3" />
            <span>adminportal.qat.world</span>
          </span>
        </div>
      </div>

      {/* Section Content */}
      {section === "overview" && (
        <div className="space-y-6">
          <PlatformControlPanel lang={lang} onToast={onToast} showStandaloneLinks={false} />
        </div>
      )}

      {section === "billing" && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 text-xs font-bold text-slate-600 dark:text-slate-300 space-y-4">
          <p>
            {isAr
              ? "إدارة طلبات الاشتراك، التجارب المجانية (30 يوماً)، وإيصالات التفعيل عبر لوحة التحكم المركزية:"
              : "Manage subscription orders, 30-day trials, and payment proofs below:"}
          </p>
          <PlatformControlPanel lang={lang} onToast={onToast} showStandaloneLinks={false} />
        </div>
      )}

      {(section === "tenants" || section === "licenses") && (
        <PlatformControlPanel lang={lang} onToast={onToast} showStandaloneLinks={false} />
      )}
    </div>
  );
}
