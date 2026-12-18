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

export function getScreenLabel(screen: string): { ar: string; en: string } {
  const clean = (screen || "landing").toLowerCase().replace(/^\/+|\/+$/g, "");
  if (SCREEN_LABEL_MAP[clean]) return SCREEN_LABEL_MAP[clean];
  if (clean.includes("portal")) return SCREEN_LABEL_MAP["client-portal"];
  if (clean.includes("control-panel") || clean.includes("superadmin")) return SCREEN_LABEL_MAP["control-panel"];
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
  const workspaceSlug = (hostSlug || getActiveTenantSlug() || getActiveTenantId() || "default")
    .trim()
    .toLowerCase();
  const workspaceLabel = workspaceSlug === "default" ? "UAS Agri" : workspaceSlug;

  const activeRoute = String(hints?.route || "/").trim().slice(0, 120) || "/";
  const inferredScreen =
    hints?.screen?.trim() ||
    (activeRoute.includes("/portal")
      ? "client-portal"
      : activeRoute.includes("/control-panel") || activeRoute.includes("/superadmin")
      ? "control-panel"
      : activeRoute === "/"
      ? "landing"
      : activeRoute.replace(/^\/+/, "").split("/")[0] || "dashboard");
  const screenMeta = getScreenLabel(inferredScreen);

  const selectedEntityIds: Record<string, string> = {};
  if (hints?.selectedEntityIds && typeof hints.selectedEntityIds === "object") {
    for (const [k, v] of Object.entries(hints.selectedEntityIds).slice(0, 6)) {
      if (typeof v === "string" && v.trim()) {
        selectedEntityIds[k.slice(0, 32)] = v.trim().slice(0, 64);
      }
    }
  }

  const currency = String(hints?.currency || "YER").trim().toUpperCase().slice(0, 8) || "YER";
  const units = ["علاقي", "ربطة", "قطفة", "كيلو"];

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
      const wsDisplay = clientWs === "default" ? "UAS Agri" : clientWs;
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

  // 3. Default unauthenticated Visitor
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
    activeScreen: inferredScreen,
    activeScreenLabelAr: screenMeta.ar,
    activeScreenLabelEn: screenMeta.en,
    selectedEntityIds,
    currency,
    units,
    allowedSubagents: ["teacher_ai"],
    canDraftFinancials: false,
    canNavigateErp: false,
    privacyScope: "public_only",
    badgeAr: `زائر · ${workspaceLabel} · ${screenMeta.ar}`,
    badgeEn: `Visitor · ${workspaceLabel} · ${screenMeta.en}`,
    serverVerified: true,
  };
}
