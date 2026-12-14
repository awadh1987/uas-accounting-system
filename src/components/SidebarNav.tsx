"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  BarChart3,
  Boxes,
  Briefcase,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Landmark,
  LayoutDashboard,
  Leaf,
  LogOut,
  MessageSquare,
  Pin,
  PinOff,
  Receipt,
  Settings2,
  ShieldCheck,
  ShoppingBag,
  Sprout,
  Users,
  X,
} from "lucide-react";
import { SvgAvatar } from "@/components/SvgAvatar";
import { DualLogoBadge } from "@/components/DualLogoBadge";
import { safeFetchJson } from "@/lib/apiClient";
import { resolveEffectiveTagline } from "@/lib/branding";
import { ERP_GROUPS, resolveGroupForTab } from "@/lib/erpNavigation";
import { canAccessModule, getRoleMeta, isReadOnly } from "@/lib/permissions";
import {
  AGRICULTURE_SECTOR_CODES,
  AGRICULTURE_SECTOR_PROFILES,
  type AgricultureSectorCode,
} from "@/lib/agriculture/agriSectorEngine";
import type { ErpGroupId, LanguageCode, TabId, UasEnterpriseProfile, UasUser } from "@/types/uas";

interface SidebarNavProps {
  orgName: string;
  logoText: string;
  enterpriseProfile?: UasEnterpriseProfile | null;
  lang: LanguageCode;
  activeTab: TabId;
  activeAgriSector?: AgricultureSectorCode;
  customersSection?: string;
  salesViewMode?: "sales" | "customers";
  pinned?: boolean;
  collapsed?: boolean;
  mobileOpen: boolean;
  mobileSimulatorActive: boolean;
  currentUser: UasUser;
  onTogglePin?: () => void;
  onToggleCollapse?: () => void;
  onCloseMobile: () => void;
  onSelectGroup: (groupId: ErpGroupId, defaultTab: TabId) => void;
  onSelectSubTab: (tab: TabId) => void;
  onSelectClientPortal: () => void;
  onSelectClientLedgers: () => void;
  onSelectSalesInvoices: () => void;
  onSelectAgriSector?: (sector: AgricultureSectorCode) => void;
  onSelectSector?: (sector: "HARVEST") => void;
  onOpenLogin: () => void;
  onLogout?: () => void;
  onOpenTeamChat?: () => void;
  onOpenManageSectors?: () => void;
  unreadChatCount?: number;
  teamChatOpen?: boolean;
}

const GROUP_ICONS: Record<ErpGroupId, React.ComponentType<{ className?: string }>> = {
  public: LayoutDashboard,
  projects: Sprout,
  commercial: ShoppingBag,
  inventory: Boxes,
  operations: Briefcase,
  finance: Landmark,
  intelligence: BarChart3,
  admin: Settings2,
};

export function SidebarNav({
  logoText,
  enterpriseProfile,
  lang,
  activeTab,
  activeAgriSector = "QAT",
  customersSection,
  salesViewMode,
  pinned: pinnedProp,
  collapsed,
  mobileOpen,
  mobileSimulatorActive,
  currentUser,
  onTogglePin,
  onToggleCollapse,
  onCloseMobile,
  onSelectGroup,
  onSelectSubTab,
  onSelectClientPortal,
  onSelectClientLedgers,
  onSelectSalesInvoices,
  onSelectAgriSector,
  onSelectSector,
  onOpenLogin,
  onLogout,
  onOpenTeamChat,
  onOpenManageSectors,
  unreadChatCount = 0,
  teamChatOpen = false,
}: SidebarNavProps) {
  const isAr = lang === "ar";
  const activeGroup = resolveGroupForTab(activeTab);
  const roleMeta = getRoleMeta(currentUser);
  const readOnly = isReadOnly(currentUser);

  const pinned = pinnedProp !== undefined ? pinnedProp : collapsed === false;
  const handleTogglePin = onTogglePin || onToggleCollapse || (() => undefined);

  const [hoverExpanded, setHoverExpanded] = useState(false);
  const [focusExpanded, setFocusExpanded] = useState(false);
  const [manualExpanded, setManualExpanded] = useState(false);
  const [enabledAgriSectors, setEnabledAgriSectors] = useState<AgricultureSectorCode[]>([
    ...AGRICULTURE_SECTOR_CODES,
  ]);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => ({
    agri: true,
    sales: true,
    [activeGroup.id]: true,
  }));

  const asideRef = useRef<HTMLElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const blurTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    const loadSectors = () => {
      safeFetchJson<{
        success?: boolean;
        enabledSectors?: AgricultureSectorCode[];
        scope?: { allowedSectors?: AgricultureSectorCode[] };
      }>("/api/tenant/sectors", { cache: "no-store" })
        .then((res) => {
          if (!active) return;
          const allowed = res.ok
            ? res.data?.enabledSectors || res.data?.scope?.allowedSectors
            : null;
          if (Array.isArray(allowed) && allowed.length > 0) {
            setEnabledAgriSectors(allowed);
          }
        })
        .catch(() => undefined);
    };
    loadSectors();
    const onUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ enabledSectors?: AgricultureSectorCode[] }>).detail;
      if (detail?.enabledSectors && detail.enabledSectors.length > 0) {
        setEnabledAgriSectors(detail.enabledSectors);
      } else {
        loadSectors();
      }
    };
    window.addEventListener("uas:sectors-updated", onUpdated);
    return () => {
      active = false;
      window.removeEventListener("uas:sectors-updated", onUpdated);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current);
      }
    };
  }, []);

  const clearCloseTimers = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
  };

  const handlePointerEnter = () => {
    clearCloseTimers();
    setHoverExpanded(true);
  };

  const handlePointerLeave = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      setHoverExpanded(false);
      setManualExpanded(false);
      closeTimerRef.current = null;
    }, 260);
  };

  const handleFocusCapture = () => {
    clearCloseTimers();
    setFocusExpanded(true);
  };

  const handleBlurCapture = () => {
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current);
    }
    blurTimerRef.current = window.setTimeout(() => {
      if (asideRef.current && !asideRef.current.contains(document.activeElement)) {
        setFocusExpanded(false);
      }
      blurTimerRef.current = null;
    }, 150);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape" && !pinned) {
      clearCloseTimers();
      setHoverExpanded(false);
      setFocusExpanded(false);
      setManualExpanded(false);
    }
  };

  const toggleGroupOpen = (key: string) => {
    setOpenGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const visibleGroups = ERP_GROUPS.filter(
    (g) => g.id !== "commercial" && canAccessModule(currentUser, g.id)
  );
  const visibleAgriSectors =
    enabledAgriSectors.length > 0 ? enabledAgriSectors : [...AGRICULTURE_SECTOR_CODES];

  const isDesktopExpanded = pinned || hoverExpanded || focusExpanded || manualExpanded;
  const sidePositionClass = isAr ? "right-0 border-l" : "left-0 border-r";
  const SubChevron = isAr ? ChevronLeft : ChevronRight;

  const sidebarContent = (isMobileDrawer: boolean) => {
    const isExpanded = isMobileDrawer || isDesktopExpanded;
    const isIconRail = !isMobileDrawer && !isExpanded;
    const isSalesOpen = Boolean(openGroups.sales);
    const isAgriOpen = Boolean(openGroups.agri);

    return (
      <div className="flex flex-col h-full select-none">
        {/* Brand Header + Pin Toggle */}
        <div
          className={`h-[60px] px-3 border-b border-slate-200 dark:border-slate-700/80 flex items-center ${
            isIconRail ? "justify-center" : "justify-between"
          } gap-2 shrink-0`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <DualLogoBadge
              profile={enterpriseProfile}
              logoText={logoText}
              size="md"
              iconOnly={isIconRail}
            />
            {!isIconRail && (
              <div className="min-w-0">
                <div className="text-xs font-black truncate leading-tight text-slate-900 dark:text-slate-100">
                  {lang === "ar"
                    ? enterpriseProfile?.legalNameAr?.trim() || "منصة تسويق منتجات القطاعات الزراعية الموحدة (UAS)"
                    : enterpriseProfile?.legalNameEn?.trim() || "UAS Agri Marketing"}
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 font-semibold flex items-center gap-1 mt-0.5">
                  <ShieldCheck className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="truncate">
                    {resolveEffectiveTagline(enterpriseProfile, lang)}
                  </span>
                  {enterpriseProfile?.tenantSlug && enterpriseProfile.tenantSlug !== "default" && (
                    <span className="px-1.5 py-0.2 rounded gold-badge font-mono text-[9px] shrink-0">
                      <bdi dir="ltr">{enterpriseProfile.tenantSlug}</bdi>
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {isMobileDrawer ? (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation"
              className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            !isIconRail && (
              <button
                type="button"
                data-testid="sidebar-pin-toggle"
                aria-pressed={pinned}
                aria-label={
                  isAr
                    ? pinned
                      ? "إلغاء تثبيت القائمة الجانبية"
                      : "تثبيت القائمة الجانبية"
                    : pinned
                      ? "Unpin sidebar"
                      : "Pin sidebar"
                }
                title={
                  isAr
                    ? pinned
                      ? "إلغاء تثبيت القائمة"
                      : "تثبيت القائمة"
                    : pinned
                      ? "Unpin sidebar"
                      : "Pin sidebar"
                }
                onClick={handleTogglePin}
                className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[10px] font-extrabold transition shrink-0 ${
                  pinned
                    ? "gold-badge shadow-xs"
                    : "border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {pinned ? (
                  <PinOff className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Pin className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{isAr ? "تثبيت" : "Pin"}</span>
              </button>
            )
          )}
        </div>

        {/* Hierarchical Navigation Tree */}
        <nav className="flex-1 overflow-y-auto px-2.5 py-3 space-y-2">
          {onOpenTeamChat &&
            (isIconRail ? (
              <button
                type="button"
                data-testid="sidebar-team-chat-rail-btn"
                onClick={onOpenTeamChat}
                title={isAr ? "محادثات الفريق والمرفقات" : "Team Chat & Attachments"}
                aria-label={isAr ? "محادثات الفريق والمرفقات" : "Team Chat & Attachments"}
                className={`mb-2 mx-auto w-11 h-11 relative rounded-xl flex items-center justify-center border transition ${
                  teamChatOpen
                    ? "border-indigo-500 bg-indigo-600 text-white shadow-sm"
                    : "border-indigo-400/50 bg-indigo-50/75 dark:bg-indigo-950/35 hover:bg-indigo-100/80 text-indigo-700 dark:text-indigo-200"
                }`}
              >
                <MessageSquare className="w-4 h-4" />
                {unreadChatCount > 0 ? (
                  <span className="absolute -top-1 -end-1 px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[9px] font-black tabular-nums leading-none">
                    {unreadChatCount}
                  </span>
                ) : (
                  <span className="absolute top-1.5 end-1.5 w-2 h-2 rounded-full bg-emerald-500" />
                )}
              </button>
            ) : (
              <button
                type="button"
                data-testid="sidebar-team-chat-btn"
                onClick={() => {
                  if (isMobileDrawer) onCloseMobile();
                  onOpenTeamChat();
                }}
                className={`mb-2 w-full px-3 py-2.5 rounded-2xl border flex items-center justify-between gap-2 text-start transition ${
                  teamChatOpen
                    ? "border-indigo-500 bg-indigo-600 text-white shadow-sm"
                    : "border-indigo-400/50 bg-indigo-50/75 dark:bg-indigo-950/35 hover:bg-indigo-100/80 text-indigo-900 dark:text-indigo-100"
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                      teamChatOpen
                        ? "bg-white/20 text-white"
                        : "bg-indigo-600 text-white dark:bg-indigo-500"
                    }`}
                  >
                    <MessageSquare className="w-4 h-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-extrabold truncate">
                      {isAr ? "محادثات الفريق والمرفقات" : "Team Chat & Files"}
                    </span>
                    <span
                      className={`block text-[10px] truncate ${
                        teamChatOpen ? "text-indigo-100" : "text-indigo-700/80 dark:text-indigo-300/80"
                      }`}
                    >
                      {isAr ? "قنوات الأقسام، الطلبات والرسائل" : "Channels, orders & direct chat"}
                    </span>
                  </span>
                </span>
                {unreadChatCount > 0 ? (
                  <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-black tabular-nums leading-none shrink-0">
                    {unreadChatCount}
                  </span>
                ) : (
                  <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                )}
              </button>
            ))}
          <div data-testid="workspace-4part-nav" className="space-y-1.5">
            {/* 1. Agricultural Sectors Tree (Node A) */}
            <div
              data-testid="workspace-agri-sectors-group"
              className={`rounded-xl border transition ${
                activeTab === "inventory"
                  ? "border-slate-300 dark:border-slate-600 bg-slate-100/70 dark:bg-slate-800/50"
                  : "border-slate-200 dark:border-slate-700/70 bg-slate-50/60 dark:bg-slate-800/30"
              }`}
            >
              {!isIconRail ? (
                <div className="p-1.5 space-y-1">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="workspace-sector-tab-harvest"
                      onClick={() => {
                        if (onSelectAgriSector) {
                          onSelectAgriSector(activeAgriSector || visibleAgriSectors[0] || "QAT");
                        } else if (onSelectSector) {
                          onSelectSector("HARVEST");
                        }
                        if (isMobileDrawer) onCloseMobile();
                      }}
                      className={`flex-1 flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs font-black text-start transition ${
                        activeTab === "inventory"
                          ? "accent-bg shadow-xs"
                          : "text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                      }`}
                    >
                      <Sprout className="w-4 h-4 shrink-0" />
                      <span className="truncate">
                        {isAr ? "القطاعات الزراعية" : "Agricultural Sectors"}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid="sidebar-toggle-agri"
                      aria-expanded={isAgriOpen}
                      aria-label={isAr ? "توسيع أو طي القطاعات الزراعية" : "Toggle agricultural sectors"}
                      onClick={() => toggleGroupOpen("agri")}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-700/60 transition"
                    >
                      {isAgriOpen ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <SubChevron className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>

                  {isAgriOpen && (
                    <div className="ms-2.5 ps-2.5 border-s-2 border-slate-200 dark:border-slate-700 space-y-0.5 py-0.5">
                      {visibleAgriSectors.map((sec) => {
                        const prof = AGRICULTURE_SECTOR_PROFILES[sec];
                        const isSecActive = activeTab === "inventory" && activeAgriSector === sec;
                        return (
                          <button
                            key={sec}
                            type="button"
                            data-testid={`sidebar-agri-sector-${sec.toLowerCase()}`}
                            onClick={() => {
                              if (onSelectAgriSector) {
                                onSelectAgriSector(sec);
                              } else {
                                onSelectSubTab("inventory");
                              }
                              if (isMobileDrawer) onCloseMobile();
                            }}
                            className={`w-full text-start px-2.5 py-1.5 rounded-lg text-[11px] font-bold flex items-center gap-1.5 transition ${
                              isSecActive
                                ? "gold-badge font-extrabold"
                                : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                            }`}
                          >
                            <Leaf className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            <span className="truncate">{isAr ? prof.arName : prof.enName}</span>
                          </button>
                        );
                      })}
                      {onOpenManageSectors && !readOnly && (
                        <button
                          type="button"
                          data-testid="sidebar-manage-sectors-btn"
                          onClick={() => {
                            onOpenManageSectors();
                            if (isMobileDrawer) onCloseMobile();
                          }}
                          className="w-full text-start px-2.5 py-1.5 mt-1 rounded-lg text-[10px] font-bold flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition border border-dashed border-emerald-500/40"
                        >
                          <Settings2 className="w-3 h-3 shrink-0" />
                          <span className="truncate">
                            {isAr ? "إدارة القطاعات النشطة" : "Manage Active Sectors"}
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="workspace-sector-tab-harvest"
                  title={isAr ? "القطاعات الزراعية" : "Agricultural Sectors"}
                  onClick={() => {
                    setManualExpanded(true);
                    if (onSelectAgriSector) {
                      onSelectAgriSector(activeAgriSector || visibleAgriSectors[0] || "QAT");
                    } else if (onSelectSector) {
                      onSelectSector("HARVEST");
                    }
                  }}
                  className={`group relative w-full flex justify-center py-2.5 rounded-xl transition ${
                    activeTab === "inventory"
                      ? "accent-bg shadow-xs"
                      : "text-emerald-600 dark:text-emerald-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
                >
                  <Sprout className="w-4 h-4 shrink-0" />
                </button>
              )}
            </div>

            {/* 2. Sales & Client Portal (Node B) */}
            {(canAccessModule(currentUser, "sales") || canAccessModule(currentUser, "customers")) && (
              <div
                data-testid="workspace-part-sales-portal"
                className={`rounded-xl border transition ${
                  activeTab === "sales" || activeTab === "customers"
                    ? "border-slate-300 dark:border-slate-600 bg-slate-100/70 dark:bg-slate-800/50"
                    : "border-slate-200 dark:border-slate-700/70 bg-slate-50/60 dark:bg-slate-800/30"
                }`}
              >
                {!isIconRail ? (
                  <div className="p-1.5 space-y-1">
                    <button
                      type="button"
                      aria-expanded={isSalesOpen}
                      onClick={() => toggleGroupOpen("sales")}
                      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs font-black text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition leading-snug"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Users className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <span className="truncate">
                          {isAr ? "المبيعات وبوابة العملاء" : "Sales & Client Portal"}
                        </span>
                      </span>
                      {isSalesOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      ) : (
                        <SubChevron className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      )}
                    </button>

                    {isSalesOpen && (
                      <div className="ms-2.5 ps-2.5 border-s-2 border-slate-200 dark:border-slate-700 space-y-1 py-0.5">
                        {canAccessModule(currentUser, "customers") && (
                          <button
                            type="button"
                            data-testid="workspace-nav-client-portal"
                            onClick={() => {
                              onSelectClientPortal();
                              if (isMobileDrawer) onCloseMobile();
                            }}
                            className={`w-full text-start px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold leading-snug transition ${
                              activeTab === "customers" && customersSection === "portal"
                                ? "accent-bg shadow-xs"
                                : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                            }`}
                          >
                            {isAr ? "بوابة العملاء" : "Client Portal"}
                          </button>
                        )}
                        {canAccessModule(currentUser, "customers") && (
                          <button
                            type="button"
                            data-testid="workspace-nav-client-ledgers"
                            onClick={() => {
                              onSelectClientLedgers();
                              if (isMobileDrawer) onCloseMobile();
                            }}
                            className={`w-full text-start px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold leading-snug transition ${
                              activeTab === "customers" && customersSection !== "portal"
                                ? "accent-bg shadow-xs"
                                : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                            }`}
                          >
                            {isAr ? "حسابات العملاء" : "Client Ledgers"}
                          </button>
                        )}
                        {canAccessModule(currentUser, "sales") && (
                          <button
                            type="button"
                            data-testid="workspace-nav-sales-invoices"
                            onClick={() => {
                              onSelectSalesInvoices();
                              if (isMobileDrawer) onCloseMobile();
                            }}
                            className={`w-full text-start px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold leading-snug transition ${
                              activeTab === "sales" && salesViewMode !== "customers"
                                ? "accent-bg shadow-xs"
                                : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                            }`}
                          >
                            {isAr ? "فواتير المبيعات" : "Sales Invoices"}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    title={isAr ? "المبيعات وبوابة العملاء" : "Sales & Client Portal"}
                    onClick={() => {
                      setManualExpanded(true);
                      onSelectSalesInvoices();
                    }}
                    className={`group relative w-full flex justify-center py-2.5 rounded-xl transition ${
                      activeTab === "sales" || activeTab === "customers"
                        ? "accent-bg shadow-xs"
                        : "text-emerald-600 dark:text-emerald-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                    }`}
                  >
                    <Users className="w-4 h-4 shrink-0" />
                  </button>
                )}
              </div>
            )}

            {/* 3. Procurement & Vendors (Node C) */}
            {canAccessModule(currentUser, "procurement") && (
              <button
                type="button"
                data-testid="workspace-part-procurement"
                title={isIconRail ? (isAr ? "المشتريات والموردون" : "Procurement & Vendors") : undefined}
                onClick={() => {
                  if (isIconRail) setManualExpanded(true);
                  onSelectSubTab("procurement");
                  if (isMobileDrawer) onCloseMobile();
                }}
                className={`group relative w-full flex items-center ${
                  isIconRail ? "justify-center px-2" : "justify-start px-3"
                } py-2.5 rounded-xl text-xs font-extrabold transition leading-snug ${
                  activeTab === "procurement"
                    ? "accent-bg shadow-sm"
                    : "text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700/70 hover:bg-slate-100 dark:hover:bg-slate-800/80"
                }`}
              >
                <Receipt className="w-4 h-4 shrink-0" />
                {!isIconRail && (
                  <span className="ms-2.5 truncate">
                    {isAr ? "المشتريات والموردون" : "Procurement & Vendors"}
                  </span>
                )}
              </button>
            )}
          </div>

          <div className="my-2 border-t border-slate-200 dark:border-slate-700/80" />

          {/* 4. Hierarchical ERP Domain Groups */}
          {visibleGroups.map((group) => {
            const Icon = GROUP_ICONS[group.id];
            const isActiveGroup = activeGroup.id === group.id;
            const accessibleSubs = group.subTabs.filter((s) =>
              canAccessModule(currentUser, s.id)
            );
            const hasChildren = accessibleSubs.length > 0;
            const isGroupExpanded = isActiveGroup || Boolean(openGroups[group.id]);
            const targetDefaultTab = accessibleSubs[0]?.id || group.defaultTab;
            const label = isAr ? group.labelAr : group.labelEn;

            return (
              <div key={group.id} className="space-y-1">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title={isIconRail ? label : undefined}
                    aria-expanded={hasChildren && !isIconRail ? isGroupExpanded : undefined}
                    onClick={() => {
                      if (isIconRail) {
                        setManualExpanded(true);
                      }
                      if (hasChildren && !isIconRail) {
                        toggleGroupOpen(group.id);
                      } else {
                        onSelectGroup(group.id, targetDefaultTab);
                        if (isMobileDrawer) onCloseMobile();
                      }
                    }}
                    className={`group relative flex-1 flex items-center ${
                      isIconRail ? "justify-center px-2" : "justify-between px-3"
                    } py-2.5 rounded-xl text-xs font-extrabold transition ${
                      isActiveGroup
                        ? "accent-bg shadow-sm"
                        : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80"
                    }`}
                  >
                    <span className="flex items-center min-w-0">
                      <Icon className="w-4 h-4 shrink-0" />
                      {!isIconRail && <span className="ms-2.5 truncate">{label}</span>}
                    </span>
                    {!isIconRail && hasChildren && (
                      isGroupExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-75" />
                      ) : (
                        <SubChevron className="w-3.5 h-3.5 shrink-0 opacity-75" />
                      )
                    )}
                  </button>
                </div>

                {/* Expanded Hierarchical Child Sub-Items */}
                {!isIconRail && hasChildren && isGroupExpanded && (
                  <div className="ms-3 ps-2.5 border-s-2 border-slate-200 dark:border-slate-700 space-y-1 py-0.5">
                    {accessibleSubs.map((sub) => {
                      const isSubActive =
                        activeTab === sub.id ||
                        (sub.id === "sales" && activeTab === "customers");
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => {
                            onSelectSubTab(sub.id);
                            if (isMobileDrawer) onCloseMobile();
                          }}
                          className={`w-full text-start px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition ${
                            isSubActive
                              ? "gold-badge font-extrabold"
                              : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100/70 dark:hover:bg-slate-800/50"
                          }`}
                        >
                          {isAr ? sub.labelAr : sub.labelEn}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {/* Sidebar Footer: Active User & Role Card */}
        <div className="p-2.5 border-t border-slate-200 dark:border-slate-700/80 shrink-0 space-y-2">
          {isIconRail ? (
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={onOpenLogin}
                title={`${currentUser.name} — ${isAr ? roleMeta.labelAr : roleMeta.shortEn}`}
                className="w-full flex justify-center py-1"
              >
                <SvgAvatar
                  char={currentUser.avatarChar}
                  avatarUrl={currentUser.avatarUrl}
                  color={currentUser.avatarColor}
                  size={36}
                  alt={currentUser.displayName || currentUser.name}
                />
              </button>
              {onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  title={isAr ? "تسجيل الخروج" : "Logout"}
                  aria-label={isAr ? "تسجيل الخروج" : "Logout"}
                  className="p-2 rounded-xl text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 border border-transparent hover:border-rose-200 dark:hover:border-rose-800/60 transition"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              )}
            </div>
          ) : (
            <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 space-y-2">
              <div className="flex items-center gap-2.5">
                <SvgAvatar
                  char={currentUser.avatarChar}
                  avatarUrl={currentUser.avatarUrl}
                  color={currentUser.avatarColor}
                  size={36}
                  alt={currentUser.displayName || currentUser.name}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-extrabold truncate">{currentUser.name}</div>
                  <div className="text-[10px] text-slate-500 truncate">
                    {currentUser.department || roleMeta.departmentAr}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between gap-1.5">
                <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold truncate ${roleMeta.badgeClass}`}>
                  {isAr ? roleMeta.labelAr : roleMeta.shortEn}
                </span>
                {readOnly && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] font-extrabold shrink-0">
                    {isAr ? "قراءة فقط" : "Read-Only"}
                  </span>
                )}
              </div>
              {onLogout && (
                <button
                  type="button"
                  onClick={() => {
                    if (isMobileDrawer) onCloseMobile();
                    onLogout();
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold flex items-center justify-center gap-1.5 text-rose-600 dark:text-rose-400 bg-rose-50/70 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-950/50 border border-rose-200/70 dark:border-rose-800/50 transition"
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  <span>{isAr ? "تسجيل الخروج" : "Logout"}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Desktop Fixed Auto-Reveal / Pin Collapsible Sidebar (hidden in mobile simulator or < md) */}
      {!mobileSimulatorActive && (
        <aside
          ref={asideRef}
          data-testid="desktop-sidebar-nav"
          data-pinned={pinned ? "1" : "0"}
          data-expanded={isDesktopExpanded ? "1" : "0"}
          onMouseEnter={handlePointerEnter}
          onMouseLeave={handlePointerLeave}
          onFocusCapture={handleFocusCapture}
          onBlurCapture={handleBlurCapture}
          onKeyDown={handleKeyDown}
          className={`hidden md:flex flex-col fixed top-0 bottom-0 ${sidePositionClass} border-slate-200 dark:border-slate-700/80 card-surface transition-[width,box-shadow] duration-200 ease-out no-print ${
            isDesktopExpanded ? "w-[272px]" : "w-[72px]"
          } ${!pinned && isDesktopExpanded ? "z-40 shadow-2xl" : "z-30"}`}
        >
          {sidebarContent(false)}
        </aside>
      )}

      {/* Mobile / Simulator Slide-Over Sidebar Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex no-print"
          onClick={onCloseMobile}
        >
          <aside
            className={`fixed top-0 bottom-0 ${sidePositionClass} w-[280px] max-w-[85vw] card-surface border-slate-200 dark:border-slate-700 shadow-2xl z-50`}
            onClick={(e) => e.stopPropagation()}
          >
            {sidebarContent(true)}
          </aside>
        </div>
      )}
    </>
  );
}
