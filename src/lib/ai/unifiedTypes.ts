/**
 * UAS Agri (qat.world) — Client-Safe Unified AI Types & Accent Profiles
 */
import type { TabId } from "@/types/uas";

export type UnifiedActorType =
  | "visitor"
  | "client"
  | "workspace_member"
  | "workspace_admin"
  | "agency_owner"
  | "platform_super_admin";

export type ArabicAccentId =
  | "msa"
  | "ye-sanaani"
  | "ye-adeni"
  | "ye-hadhrami"
  | "ye-taizzi";

export type QatSubagentId =
  | "teacher_ai"
  | "agricultural_batches"
  | "claims_returns"
  | "ledger_treasury"
  | "reports";

export interface UnifiedActionChip {
  id: string;
  kind: "open_screen" | "prefill_draft" | "next_step";
  labelAr: string;
  labelEn: string;
  targetTab?: TabId;
  targetRoute?: string;
  promptAr?: string;
  promptEn?: string;
  requiresConfirmation?: boolean;
}

export interface UnifiedFollowUpChip {
  labelAr: string;
  labelEn: string;
  promptAr: string;
  promptEn: string;
  accentSwitch?: ArabicAccentId;
  subagent?: QatSubagentId;
}

export interface UnifiedExecutionTrace {
  intent: string;
  subagent: QatSubagentId;
  subagentLabelAr: string;
  subagentLabelEn: string;
  targetRouteOrModal: string;
  parameters: Record<string, string | number | boolean | null>;
  safetyTier: "read_only" | "guided_walkthrough" | "draft_with_confirmation_gate" | "restricted_denied";
  identityScope: string;
  workspaceScope: string;
}

export interface UnifiedContextEnvelope {
  platformId: "uas-qat";
  actorType: UnifiedActorType;
  userId: string | null;
  displayName: string;
  displayRoleAr: string;
  displayRoleEn: string;
  rawRole: string;
  locale: "ar" | "en";
  dialect: ArabicAccentId;
  workspaceSlug: string;
  workspaceLabel: string;
  activeRoute: string;
  activeScreen: string;
  activeScreenLabelAr: string;
  activeScreenLabelEn: string;
  activeSector?: string;
  activeSectorLabelAr?: string;
  activeSectorLabelEn?: string;
  isAuthenticated?: boolean;
  selectedEntityIds: Record<string, string>;
  currency: string;
  units: string[];
  allowedSubagents: QatSubagentId[];
  canDraftFinancials: boolean;
  canNavigateErp: boolean;
  privacyScope: "public_only" | "client_self_only" | "workspace_scoped" | "platform_admin";
  badgeAr: string;
  badgeEn: string;
  serverVerified: true;
}

export interface AccentUiProfile {
  id: ArabicAccentId;
  shortAr: string;
  shortEn: string;
  isYemeni: boolean;
  locale: string;
  rate: number;
  pitch: number;
}

export const ACCENT_STORAGE_KEY = "uas_qat_ai_concierge_accent";

export const ACCENT_ORDER: ArabicAccentId[] = [
  "msa",
  "ye-sanaani",
  "ye-adeni",
  "ye-hadhrami",
  "ye-taizzi",
];

export const ACCENT_UI_PROFILES: Record<ArabicAccentId, AccentUiProfile> = {
  msa: {
    id: "msa",
    shortAr: "فصحى (معتدل)",
    shortEn: "MSA",
    isYemeni: false,
    locale: "ar-SA",
    rate: 1.0,
    pitch: 1.0,
  },
  "ye-sanaani": {
    id: "ye-sanaani",
    shortAr: "يمني · صنعاني",
    shortEn: "Yemeni · Sana'ani",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.95,
    pitch: 0.97,
  },
  "ye-adeni": {
    id: "ye-adeni",
    shortAr: "يمني · عدني",
    shortEn: "Yemeni · Adeni",
    isYemeni: true,
    locale: "ar-YE",
    rate: 1.02,
    pitch: 1.04,
  },
  "ye-hadhrami": {
    id: "ye-hadhrami",
    shortAr: "يمني · حضرمي",
    shortEn: "Yemeni · Hadhrami",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.96,
    pitch: 0.98,
  },
  "ye-taizzi": {
    id: "ye-taizzi",
    shortAr: "يمني · تعزي",
    shortEn: "Yemeni · Ta'izzi",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.99,
    pitch: 1.02,
  },
};

export const SCREEN_LABEL_MAP: Record<string, { ar: string; en: string }> = {
  dashboard: { ar: "لوحة التحكم", en: "Dashboard" },
  projects: { ar: "المزارع والمحاصيل", en: "Farms & Produce Batches" },
  operations: { ar: "العمليات والقطاعات الزراعية", en: "Agricultural Operations" },
  commercial: { ar: "التسويق والمطالبات", en: "Marketing & Claims" },
  sales: { ar: "المبيعات والتوزيع", en: "Sales & Distribution" },
  "sales-ledgers": { ar: "دفاتر المبيعات والتسجيل", en: "Sales Ledgers & Onboarding" },
  "sales-invoices": { ar: "فواتير المبيعات", en: "Sales Invoices" },
  "sales-portal": { ar: "بوابة المبيعات والعملاء", en: "Sales & Client Portal" },
  register: { ar: "التسجيل والباقات", en: "Registration & Pricing" },
  pricing: { ar: "الباقات والأسعار", en: "Plans & Pricing" },
  catalog: { ar: "كتالوج المنتجات الزراعية", en: "Agricultural Product Catalog" },
  shipments: { ar: "الشحنات والتوزيع", en: "Shipments & Dispatch" },
  invoices: { ar: "الفواتير والتحصيل", en: "Invoices & Collections" },
  inventory: { ar: "المخزون والدفعات", en: "Inventory & Batches" },
  procurement: { ar: "التوريد والمنتجون", en: "Procurement & Growers" },
  customers: { ar: "العملاء والذمم", en: "Customers & AR" },
  accounting: { ar: "المحاسبة", en: "Accounting" },
  ledger: { ar: "دفتر الأستاذ", en: "General Ledger" },
  coa: { ar: "دليل الحسابات", en: "Chart of Accounts" },
  treasury: { ar: "الخزينة والبنوك", en: "Treasury & Banks" },
  finance: { ar: "المالية والتسويات", en: "Finance & Settlements" },
  reports: { ar: "التقارير الموسمية", en: "Seasonal Reports" },
  expenses: { ar: "المصروفات", en: "Expenses" },
  workers: { ar: "الموظفين والعمال", en: "Staff & Field Workers" },
  audit: { ar: "التدقيق وإقفال الفترات", en: "Audit & Period Lock" },
  system: { ar: "إعدادات مساحة العمل", en: "Workspace Settings" },
  "client-portal": { ar: "بوابة العملاء", en: "Client Portal" },
  "control-panel": { ar: "وحدة التحكم العليا", en: "Platform Console" },
  landing: { ar: "الصفحة الرئيسية", en: "Home" },
};

export function normalizeAccentId(raw: unknown): ArabicAccentId {
  const v = String(raw || "").trim();
  if (
    v === "msa" ||
    v === "ye-sanaani" ||
    v === "ye-adeni" ||
    v === "ye-hadhrami" ||
    v === "ye-taizzi"
  ) {
    return v;
  }
  if (v === "yemeni") return "ye-sanaani";
  return "ye-sanaani";
}
