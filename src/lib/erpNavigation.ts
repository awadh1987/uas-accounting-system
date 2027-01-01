import type { ErpGroupId, LanguageCode, TabId, UasUser } from "@/types/uas";
import { canAccessModule } from "@/lib/permissions";

export interface ErpSubTabDef {
  id: TabId;
  subdomain: string;
  labelAr: string;
  labelEn: string;
}

export interface ErpGroupDef {
  id: ErpGroupId;
  domainPath: string;
  defaultTab: TabId;
  labelAr: string;
  labelEn: string;
  descriptionAr: string;
  descriptionEn: string;
  subTabs: ErpSubTabDef[];
}

/**
 * Single source of truth across 7 Agricultural-First ERP Domains (`HARVEST` / `QAT_BUNCH`).
 */
export const ERP_GROUPS: ErpGroupDef[] = [
  {
    id: "public",
    domainPath: "dashboard",
    defaultTab: "dashboard",
    labelAr: "الرئيسية والمؤشرات",
    labelEn: "Dashboard & KPIs",
    descriptionAr: "مؤشرات الأداء الزراعي والمالي، توازن الأستاذ، والأرباح لكل قطفة",
    descriptionEn: "Agricultural & Financial KPIs, GL Health & Per-Harvest Profit",
    subTabs: [],
  },
  {
    id: "projects",
    domainPath: "projects",
    defaultTab: "projects",
    labelAr: "المزارع والقطفات والفرز",
    labelEn: "Farms, Harvests & Grading",
    descriptionAr: "المزارع والقطاعات الفرعية والآبار ودورات القطف والفرز والفاقد",
    descriptionEn: "Farms, Sub-Sectors/Wells, Harvest/Spray Cycles & Grading",
    subTabs: [
      { id: "projects", subdomain: "projects", labelAr: "المزارع ودورات القطفة", labelEn: "Farms & Harvest Cycles" },
      { id: "expenses", subdomain: "expenses", labelAr: "مصروفات الري والتشغيل", labelEn: "Irrigation & Field Ops" },
      { id: "workers", subdomain: "workers", labelAr: "العمال وأجور الحصاد", labelEn: "Workers & Harvest Wages" },
    ],
  },
  {
    id: "commercial",
    domainPath: "sales",
    defaultTab: "sales",
    labelAr: "المبيعات وبوابة العملاء",
    labelEn: "Sales & Client Portal",
    descriptionAr: "مبيعات السوق والمزرعة المباشرة، النقدي والآجل، كشوفات العملاء، وبوابة الطلبات",
    descriptionEn: "Direct Market/Farm Sales, Walk-In Cash/Credit, Ledgers & Portal",
    subTabs: [
      { id: "sales", subdomain: "sales/invoices", labelAr: "المبيعات والفواتير", labelEn: "Sales & Invoices" },
      { id: "customers", subdomain: "sales/ledgers", labelAr: "كشوفات العملاء والبوابة", labelEn: "Client Ledgers & Portal" },
    ],
  },
  {
    id: "inventory",
    domainPath: "inventory",
    defaultTab: "inventory",
    labelAr: "المخزون والمستودعات والتجهيز",
    labelEn: "Harvest Stock & Dispatch",
    descriptionAr: "مخزون القطفات متعدد الوحدات (علاقية / ربطة / كرتون / كجم)، التشغيلات، والباركود",
    descriptionEn: "Multi-Unit Harvest Stock, Lot/FEFO Tracking, Barcodes & Dispatch",
    subTabs: [],
  },
  {
    id: "operations",
    domainPath: "procurement",
    defaultTab: "procurement",
    labelAr: "المشتريات والموردون",
    labelEn: "Suppliers & Inputs",
    descriptionAr: "الموردون، أوامر شراء مدخلات المزرعة والأسمدة، وسندات الاستلام",
    descriptionEn: "Suppliers, Farm Input POs & Goods Receipts",
    subTabs: [],
  },
  {
    id: "finance",
    domainPath: "finance",
    defaultTab: "coa",
    labelAr: "المحاسبة والخزينة والتقارير",
    labelEn: "Accounting, Treasury & Reports",
    descriptionAr: "شجرة الحسابات، دفتر اليومية، الصناديق والبنوك والمحافظ، والتقارير المجمّعة",
    descriptionEn: "COA, General Ledger, Cashboxes/Banks/Wallets & Financial Reports",
    subTabs: [
      { id: "coa", subdomain: "accounting", labelAr: "شجرة الحسابات", labelEn: "Chart of Accounts" },
      { id: "ledger", subdomain: "ledger", labelAr: "دفتر اليومية العام", labelEn: "General Ledger" },
      { id: "treasury", subdomain: "payments", labelAr: "الخزينة والبنوك والمحافظ", labelEn: "Treasury & Wallets" },
      { id: "reports", subdomain: "reports", labelAr: "التقارير المالية المجمّعة", labelEn: "Financial Reports" },
      { id: "audit", subdomain: "audit", labelAr: "الرقابة وسجل التدقيق", labelEn: "Audit Trail" },
    ],
  },
  {
    id: "admin",
    domainPath: "system",
    defaultTab: "system",
    labelAr: "المتجر الإلكتروني والإعدادات",
    labelEn: "Storefront & Settings",
    descriptionAr: "هوية متجر الوكالة، اعتماد الأجهزة، المستخدمين والصلاحيات، والنسخ الاحتياطي",
    descriptionEn: "Agency Storefront Branding, Devices, Users/RBAC & Backups",
    subTabs: [
      { id: "system", subdomain: "system", labelAr: "المتجر والإعدادات والصلاحيات", labelEn: "Storefront & Settings" },
      { id: "mobile", subdomain: "system/mobile", labelAr: "تطبيق الجوال والمزامنة", labelEn: "Mobile App & Sync" },
      ...(process.env.NODE_ENV === "development"
        ? [{ id: "prompt" as TabId, subdomain: "admin/prompt", labelAr: "موجه التطوير", labelEn: "Dev Prompt" }]
        : []),
    ],
  },
];

export function resolveGroupForTab(tab: TabId): ErpGroupDef {
  if (tab === "commercial") {
    return ERP_GROUPS.find((g) => g.id === "inventory")!;
  }
  if (tab === "accounting") {
    return ERP_GROUPS.find((g) => g.id === "finance")!;
  }
  const direct = ERP_GROUPS.find(
    (g) => g.id === tab || g.defaultTab === tab || g.subTabs.some((s) => s.id === tab)
  );
  return direct || ERP_GROUPS[0];
}

export function resolveEffectiveTab(tab: TabId, user?: UasUser | null): TabId {
  if (tab === "commercial") {
    return "inventory";
  }
  const group = ERP_GROUPS.find((g) => g.id === tab);
  if (group && group.subTabs.length > 0) {
    const allowedSub = group.subTabs.find((s) => !user || canAccessModule(user, s.id));
    return allowedSub ? allowedSub.id : group.defaultTab;
  }
  return tab;
}

export function getBreadcrumb(tab: TabId, lang: LanguageCode): { groupLabel: string; subLabel?: string } {
  const isAr = lang === "ar";
  const group = resolveGroupForTab(tab);
  const groupLabel = isAr ? group.labelAr : group.labelEn;
  const sub = group.subTabs.find((s) => s.id === tab);
  const subLabel = sub ? (isAr ? sub.labelAr : sub.labelEn) : undefined;
  // Eliminate duplicate domain names in breadcrumb
  if (subLabel && subLabel.trim() === groupLabel.trim()) {
    return { groupLabel };
  }
  return { groupLabel, subLabel };
}
