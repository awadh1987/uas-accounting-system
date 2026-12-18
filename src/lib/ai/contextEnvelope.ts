/**
 * UAS Agri (qat.world) — Server-Side Identity, Workspace & Context Envelope
 */
import type { NextRequest } from "next/server";
import { extractSessionTokenFromRequest } from "@/lib/authSession";
import { resolveAuthenticatedClient } from "@/lib/clientPortal/clientAuth";
import { getActiveTenantId, getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";
import { normalizeRole } from "@/lib/permissions";
import type { UserRole } from "@/types/uas";
import {
  normalizeAccentId,
  SCREEN_LABEL_MAP,
  type ArabicAccentId,
  type QatSubagentId,
  type UnifiedActionChip,
  type UnifiedActorType,
  type UnifiedContextEnvelope,
  type UnifiedExecutionTrace,
  type UnifiedFollowUpChip,
} from "./unifiedTypes";

export {
  normalizeAccentId,
  type ArabicAccentId,
  type QatSubagentId,
  type UnifiedActionChip,
  type UnifiedActorType,
  type UnifiedContextEnvelope,
  type UnifiedExecutionTrace,
  type UnifiedFollowUpChip,
};

export const SECTOR_LABEL_MAP: Record<string, { ar: string; en: string }> = {
  multi_sector: {
    ar: "القطاعات الزراعية المتعددة (بن، عسل، فواكه، خضروات، حبوب، مستلزمات)",
    en: "Multi-Sector Agriculture (Coffee, Honey, Fruits, Vegetables, Grains, Supplies)",
  },
  coffee: { ar: "قطاع البن اليمني", en: "Yemeni Coffee Sector" },
  honey: { ar: "قطاع العسل والمنتجات الطبيعية", en: "Honey & Natural Products Sector" },
  fruits: { ar: "قطاع الفواكه الموسمية", en: "Seasonal Fruits Sector" },
  vegetables: { ar: "قطاع الخضروات الطازجة", en: "Fresh Vegetables Sector" },
  grains: { ar: "قطاع الحبوب والبقوليات", en: "Grains & Legumes Sector" },
  supplies: { ar: "قطاع المستلزمات الزراعية", en: "Agricultural Supplies Sector" },
  livestock: { ar: "قطاع الثروة الحيوانية والأعلاف", en: "Livestock & Feed Sector" },
  qat: { ar: "القطاع التراثي للقات (عند التفعيل)", en: "Legacy Qat Sector (Opt-In)" },
};

export function normalizeActiveSector(raw?: string | null): { id: string; ar: string; en: string } {
  const clean = String(raw || "").trim().toLowerCase();
  if (clean && clean in SECTOR_LABEL_MAP) {
    return { id: clean, ...SECTOR_LABEL_MAP[clean] };
  }
  if (clean.includes("coffee") || clean.includes("بن")) return { id: "coffee", ...SECTOR_LABEL_MAP.coffee };
  if (clean.includes("honey") || clean.includes("عسل")) return { id: "honey", ...SECTOR_LABEL_MAP.honey };
  if (clean.includes("fruit") || clean.includes("فاكه") || clean.includes("فواكه")) return { id: "fruits", ...SECTOR_LABEL_MAP.fruits };
  if (clean.includes("veg") || clean.includes("خضار") || clean.includes("خضروات")) return { id: "vegetables", ...SECTOR_LABEL_MAP.vegetables };
  if (clean.includes("grain") || clean.includes("حبوب")) return { id: "grains", ...SECTOR_LABEL_MAP.grains };
  if (clean.includes("suppl") || clean.includes("مستلزم")) return { id: "supplies", ...SECTOR_LABEL_MAP.supplies };
  if (clean === "qat" || clean === "legacy_qat") return { id: "qat", ...SECTOR_LABEL_MAP.qat };
  return { id: "multi_sector", ...SECTOR_LABEL_MAP.multi_sector };
}

export function inferScreenFromRoute(route: string): string {
  const clean = (route || "/").trim().toLowerCase().split("?")[0].replace(/\/+$/, "") || "/";
  if (clean === "/" || clean === "/landing") return "landing";
  if (clean === "/sales/ledgers" || clean.includes("/sales/ledgers")) return "sales-ledgers";
  if (clean === "/sales/invoices" || clean.includes("/sales/invoices")) return "sales-invoices";
  if (clean === "/sales/portal" || clean.includes("/sales/portal")) return "sales-portal";
  if (clean.includes("/portal")) return "client-portal";
  if (clean.includes("/control-panel") || clean.includes("/superadmin")) return "control-panel";
  if (clean.includes("/register") || clean.includes("/onboard")) return "register";
  if (clean.includes("/pricing")) return "pricing";
  if (clean.includes("/catalog")) return "catalog";
  if (clean.includes("/shipment") || clean.includes("/dispatch")) return "shipments";
  if (clean.includes("/invoice")) return "invoices";
  if (clean.includes("/inventory")) return "inventory";
  if (clean.includes("/report")) return "reports";
  if (clean.includes("/sales")) return "sales";
  if (clean.includes("/project")) return "projects";
  return clean.replace(/^\/+/, "").split("/")[0] || "landing";
}

export function getScreenLabel(screen: string): { ar: string; en: string } {
  const clean = (screen || "landing").toLowerCase().replace(/^\/+|\/+$/g, "");
  if (SCREEN_LABEL_MAP[clean]) return SCREEN_LABEL_MAP[clean];
  if (clean.includes("sales-ledgers") || clean.includes("ledgers")) return SCREEN_LABEL_MAP["sales-ledgers"];
  if (clean.includes("sales-invoices") || clean.includes("invoice")) return SCREEN_LABEL_MAP.invoices;
  if (clean.includes("portal")) return SCREEN_LABEL_MAP["client-portal"];
  if (clean.includes("control-panel") || clean.includes("superadmin")) return SCREEN_LABEL_MAP["control-panel"];
  if (clean.includes("register") || clean.includes("pricing")) return SCREEN_LABEL_MAP.register;
  if (clean.includes("catalog")) return SCREEN_LABEL_MAP.catalog;
  if (clean.includes("shipment") || clean.includes("dispatch")) return SCREEN_LABEL_MAP.shipments;
  if (clean.includes("inventory")) return SCREEN_LABEL_MAP.inventory;
  if (clean.includes("report")) return SCREEN_LABEL_MAP.reports;
  if (clean.includes("sales")) return SCREEN_LABEL_MAP.sales;
  if (clean.includes("project") || clean.includes("harvest")) return SCREEN_LABEL_MAP.projects;
  return { ar: clean || "الرئيسية", en: clean || "Home" };
}

export function mapErpRoleToActorType(role: UserRole): {
  actorType: UnifiedActorType;
  displayRoleAr: string;
  displayRoleEn: string;
  allowedSubagents: QatSubagentId[];
  canDraftFinancials: boolean;
  privacyScope: UnifiedContextEnvelope["privacyScope"];
} {
  switch (role) {
    case "SUPER_ADMIN":
      return {
        actorType: "platform_super_admin",
        displayRoleAr: "مشرف عام",
        displayRoleEn: "Super Admin",
        allowedSubagents: [
          "teacher_ai",
          "agricultural_batches",
          "claims_returns",
          "ledger_treasury",
          "reports",
        ],
        canDraftFinancials: true,
        privacyScope: "platform_admin",
      };
    case "PROJECT_MANAGER":
    case "CHIEF_ACCOUNTANT":
      return {
        actorType: "workspace_admin",
        displayRoleAr: role === "CHIEF_ACCOUNTANT" ? "رئيس الحسابات" : "مدير مساحة العمل",
        displayRoleEn: role === "CHIEF_ACCOUNTANT" ? "Chief Accountant" : "Workspace Admin",
        allowedSubagents: [
          "teacher_ai",
          "agricultural_batches",
          "claims_returns",
          "ledger_treasury",
          "reports",
        ],
        canDraftFinancials: true,
        privacyScope: "workspace_scoped",
      };
    case "SALES_COLLECTOR":
      return {
        actorType: "workspace_member",
        displayRoleAr: "مبيعات وتحصيل",
        displayRoleEn: "Sales & Claims",
        allowedSubagents: ["teacher_ai", "agricultural_batches", "claims_returns", "reports"],
        canDraftFinancials: true,
        privacyScope: "workspace_scoped",
      };
    case "PROCUREMENT_OFFICER":
      return {
        actorType: "workspace_member",
        displayRoleAr: "توريد وحصاد",
        displayRoleEn: "Harvest & Procurement",
        allowedSubagents: ["teacher_ai", "agricultural_batches", "claims_returns"],
        canDraftFinancials: true,
        privacyScope: "workspace_scoped",
      };
    case "FIELD_ACCOUNTANT":
      return {
        actorType: "workspace_member",
        displayRoleAr: "محاسب ميداني",
        displayRoleEn: "Field Accountant",
        allowedSubagents: [
          "teacher_ai",
          "agricultural_batches",
          "claims_returns",
          "ledger_treasury",
          "reports",
        ],
        canDraftFinancials: true,
        privacyScope: "workspace_scoped",
      };
    case "EXTERNAL_AUDITOR":
    default:
      return {
        actorType: "workspace_member",
        displayRoleAr: "مراجع قراءة فقط",
        displayRoleEn: "Read-Only Auditor",
        allowedSubagents: ["teacher_ai", "reports"],
        canDraftFinancials: false,
        privacyScope: "workspace_scoped",
      };
  }
}

export async function resolveServerContextEnvelope(
  req: NextRequest,
  hints?: {
    route?: string;
    screen?: string;
    sector?: string;
    workspaceSlug?: string;
    locale?: string;
    dialect?: string;
    currency?: string;
    selectedEntityIds?: Record<string, string>;
  }
): Promise<UnifiedContextEnvelope> {
  const locale: "ar" | "en" = hints?.locale === "en" ? "en" : "ar";
  const dialect = normalizeAccentId(hints?.dialect);
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
  const hostSlug = extractSubdomainSlugFromHost(host);
  const workspaceSlug = (
    hints?.workspaceSlug ||
    hostSlug ||
    getActiveTenantSlug() ||
    getActiveTenantId() ||
    "default"
  )
    .trim()
    .toLowerCase();
  const workspaceLabel = workspaceSlug === "default" ? "UAS Agri Marketing" : workspaceSlug;

  const activeRoute = String(hints?.route || "/").trim().slice(0, 120) || "/";
  const inferredScreen =
    (hints?.screen?.trim() && hints.screen.trim().toLowerCase() !== "dashboard")
      ? hints.screen.trim().toLowerCase()
      : activeRoute !== "/" && (!hints?.screen || hints.screen.trim().toLowerCase() === "dashboard")
        ? inferScreenFromRoute(activeRoute)
        : hints?.screen?.trim().toLowerCase() || inferScreenFromRoute(activeRoute);
  const screenMeta = getScreenLabel(inferredScreen);
  const sectorMeta = normalizeActiveSector(hints?.sector);

  const selectedEntityIds: Record<string, string> = {};
  if (hints?.selectedEntityIds && typeof hints.selectedEntityIds === "object") {
    for (const [k, v] of Object.entries(hints.selectedEntityIds).slice(0, 6)) {
      if (typeof v === "string" && v.trim()) {
        selectedEntityIds[k.slice(0, 32)] = v.trim().slice(0, 64);
      }
    }
  }

  const currency = String(hints?.currency || "YER").trim().toUpperCase().slice(0, 8) || "YER";
  const units =
    sectorMeta.id === "qat"
      ? ["كيلو", "صندوق", "ربطة", "علاقي"]
      : ["كيلو", "صندوق", "كرتون", "طرد", "شوال", "طن"];

  // 1. Verified ERP Session (never trust client-spoofed role)
  const erpSession = extractSessionTokenFromRequest(req);
  if (erpSession.payload) {
    const normalizedRole = normalizeRole(erpSession.payload.role);
    const mapped = mapErpRoleToActorType(normalizedRole);
    return {
      platformId: "uas-qat",
      actorType: mapped.actorType,
      userId: erpSession.payload.uid,
      displayName: erpSession.payload.disp || mapped.displayRoleAr,
      displayRoleAr: mapped.displayRoleAr,
      displayRoleEn: mapped.displayRoleEn,
      rawRole: normalizedRole,
      locale,
      dialect,
      workspaceSlug,
      workspaceLabel,
      activeRoute,
      activeScreen: inferredScreen,
      activeScreenLabelAr: screenMeta.ar,
      activeScreenLabelEn: screenMeta.en,
      activeSector: sectorMeta.id,
      activeSectorLabelAr: sectorMeta.ar,
      activeSectorLabelEn: sectorMeta.en,
      isAuthenticated: true,
      selectedEntityIds,
      currency,
      units,
      allowedSubagents: mapped.allowedSubagents,
      canDraftFinancials: mapped.canDraftFinancials,
      canNavigateErp: true,
      privacyScope: mapped.privacyScope,
      badgeAr: `${mapped.displayRoleAr} · ${workspaceLabel} · ${screenMeta.ar}`,
      badgeEn: `${mapped.displayRoleEn} · ${workspaceLabel} · ${screenMeta.en}`,
      serverVerified: true,
    };
  }

  // 2. Verified Client Portal Session
  try {
    const clientAuth = await resolveAuthenticatedClient(req);
    if (clientAuth.ok && clientAuth.account) {
      const clientWs = clientAuth.scope?.tenantSlug || workspaceLabel;
      const wsDisplay = clientWs === "default" ? "UAS Agri Marketing" : clientWs;
      return {
        platformId: "uas-qat",
        actorType: "client",
        userId: clientAuth.account.id,
        displayName: clientAuth.account.tradeName || clientAuth.account.fullName || "عميل البوابة",
        displayRoleAr: "عميل بوابة",
        displayRoleEn: "Client",
        rawRole: "CLIENT_PORTAL",
        locale,
        dialect,
        workspaceSlug: clientWs,
        workspaceLabel: wsDisplay,
        activeRoute,
        activeScreen: inferredScreen === "landing" ? "client-portal" : inferredScreen,
        activeScreenLabelAr: inferredScreen === "landing" ? "بوابة العملاء" : screenMeta.ar,
        activeScreenLabelEn: inferredScreen === "landing" ? "Client Portal" : screenMeta.en,
        activeSector: sectorMeta.id,
        activeSectorLabelAr: sectorMeta.ar,
        activeSectorLabelEn: sectorMeta.en,
        isAuthenticated: true,
        selectedEntityIds,
        currency,
        units,
        allowedSubagents: ["teacher_ai", "claims_returns"],
        canDraftFinancials: false,
        canNavigateErp: false,
        privacyScope: "client_self_only",
        badgeAr: `عميل بوابة · ${wsDisplay} · ${inferredScreen === "landing" ? "بوابة العملاء" : screenMeta.ar}`,
        badgeEn: `Client · ${wsDisplay} · ${inferredScreen === "landing" ? "Client Portal" : screenMeta.en}`,
        serverVerified: true,
      };
    }
  } catch {
    // ignore
  }

  // 3. Default unauthenticated Visitor (never show internal dashboard context)
  const visitorScreen = inferredScreen === "dashboard" ? "landing" : inferredScreen;
  const visitorScreenMeta = getScreenLabel(visitorScreen);
  return {
    platformId: "uas-qat",
    actorType: "visitor",
    userId: null,
    displayName: locale === "ar" ? "زائر" : "Visitor",
    displayRoleAr: "زائر",
    displayRoleEn: "Visitor",
    rawRole: "VISITOR",
    locale,
    dialect,
    workspaceSlug,
    workspaceLabel,
    activeRoute,
    activeScreen: visitorScreen,
    activeScreenLabelAr: visitorScreenMeta.ar,
    activeScreenLabelEn: visitorScreenMeta.en,
    activeSector: sectorMeta.id,
    activeSectorLabelAr: sectorMeta.ar,
    activeSectorLabelEn: sectorMeta.en,
    isAuthenticated: false,
    selectedEntityIds,
    currency,
    units,
    allowedSubagents: ["teacher_ai"],
    canDraftFinancials: false,
    canNavigateErp: false,
    privacyScope: "public_only",
    badgeAr: `زائر · ${workspaceLabel} · ${visitorScreenMeta.ar}`,
    badgeEn: `Visitor · ${workspaceLabel} · ${visitorScreenMeta.en}`,
    serverVerified: true,
  };
}
