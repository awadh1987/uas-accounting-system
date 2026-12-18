/**
 * UAS Agri (qat.world) — Teacher AI (المعلم الذكي) & Domain-Aligned Subagents
 *
 * Subagents:
 *  1. teacher_ai           — Guided Co-Pilot (workspace setup, batches, media 5MB/15s, claims & orders)
 *  2. agricultural_batches — Harvest/batch freshness & expiry grounding, grading, shrinkage tracking
 *  3. claims_returns       — Quality-claim evidence checklists, returns & variance documentation
 *  4. ledger_treasury      — Double-entry ledger, treasury cashboxes & confirmation-gated postings
 *  5. reports              — Seasonal/regional reporting shortcuts & branch harvest P&L
 */
import type { TabId } from "@/types/uas";
import type {
  ArabicAccentId,
  QatSubagentId,
  UnifiedActionChip,
  UnifiedContextEnvelope,
  UnifiedExecutionTrace,
  UnifiedFollowUpChip,
} from "./unifiedTypes";

export interface SubagentMeta {
  id: QatSubagentId;
  labelAr: string;
  labelEn: string;
}

export const QAT_SUBAGENTS: Record<QatSubagentId, SubagentMeta> = {
  teacher_ai: { id: "teacher_ai", labelAr: "المعلم الذكي", labelEn: "Teacher AI" },
  agricultural_batches: { id: "agricultural_batches", labelAr: "الدفعات والمحاصيل", labelEn: "Agricultural Batches" },
  claims_returns: { id: "claims_returns", labelAr: "المطالبات والمرتجعات", labelEn: "Claims & Returns" },
  ledger_treasury: { id: "ledger_treasury", labelAr: "المحاسبة والخزينة", labelEn: "Ledger & Treasury" },
  reports: { id: "reports", labelAr: "التقارير الموسمية", labelEn: "Seasonal Reports" },
};

export interface TeacherPlanResult {
  handled: boolean;
  subagent: QatSubagentId;
  replyAr: string;
  replyEn: string;
  followUpChips: UnifiedFollowUpChip[];
  actionChips: UnifiedActionChip[];
  executionTrace: UnifiedExecutionTrace;
}

const TEACHER_INTENT_RE =
  /(?:علمني|علّمني|شرح|اشرح|كيف\s+أ|كيف\s+ا|خطوة\s+بخطوة|خطوات|دليل|تعلّم|تعلم|معلم|المعلم|تدريب|استيراد|معرض\s+الصور|فيديو|5\s*ميجا|15\s*ثان|مساحة\s+العمل|بوابة\s+تأكيد|ويب\s*هوك|نطاق\s+مخصص|فك\s+ربط|عزل|teach|walkthrough|how\s+do\s+i|how\s+to|step[- ]?by[- ]?step|guide\s+me|tutorial|onboard|gallery|video|5\s*mb|15s|workspace|webhook|hmac|custom\s+domain|dns|isolation|unlink)/i;
const BATCH_RE =
  /(?:قطف|حصاد|دفعة|دفعات|مزرع|طازج|صلاحية|تالف|فاقد|علاقي|ربطة|فرز|harvest|batch|freshness|expiry|spoilage|shrinkage|farm|grade)/i;
const CLAIMS_RE =
  /(?:مطالب|مرتجع|شكوى|جودة|إثبات|دليل\s+الجودة|تعويض|خصم\s+جودة|claim|return|quality|evidence|dispute|refund)/i;
const LEDGER_RE =
  /(?:قيد|قيود|دفتر\s+الأستاذ|خزينة|صندوق|بنك|سند|تسوية|محاسب|ledger|journal|treasury|voucher|settlement|coa)/i;
const REPORTS_RE =
  /(?:تقرير|تقارير|موسم|موسمي|إقليم|منطقة|أرباح|ملخص|ميزان|report|seasonal|regional|profit|summary|analytics)/i;

export function classifyQatSubagent(
  message: string,
  envelope: UnifiedContextEnvelope,
  explicitSubagent?: QatSubagentId
): { subagent: QatSubagentId; deniedRequested?: QatSubagentId } {
  const allowed = new Set(envelope.allowedSubagents);
  if (explicitSubagent) {
    if (allowed.has(explicitSubagent)) return { subagent: explicitSubagent };
    return { subagent: "teacher_ai", deniedRequested: explicitSubagent };
  }
  const text = message || "";
  if (TEACHER_INTENT_RE.test(text)) return { subagent: "teacher_ai" };
  if (CLAIMS_RE.test(text)) {
    return allowed.has("claims_returns") ? { subagent: "claims_returns" } : { subagent: "teacher_ai", deniedRequested: "claims_returns" };
  }
  if (BATCH_RE.test(text)) {
    return allowed.has("agricultural_batches") ? { subagent: "agricultural_batches" } : { subagent: "teacher_ai", deniedRequested: "agricultural_batches" };
  }
  if (REPORTS_RE.test(text)) {
    return allowed.has("reports") ? { subagent: "reports" } : { subagent: "teacher_ai", deniedRequested: "reports" };
  }
  if (LEDGER_RE.test(text)) {
    return allowed.has("ledger_treasury") ? { subagent: "ledger_treasury" } : { subagent: "teacher_ai", deniedRequested: "ledger_treasury" };
  }
  return { subagent: allowed.has("teacher_ai") ? "teacher_ai" : envelope.allowedSubagents[0] || "teacher_ai" };
}

export function buildContextGroundedChips(
  envelope: UnifiedContextEnvelope,
  accent: ArabicAccentId
): { followUpChips: UnifiedFollowUpChip[]; actionChips: UnifiedActionChip[] } {
  const screen = (envelope.activeScreen || "dashboard").toLowerCase();

  if (envelope.actorType === "visitor") {
    const isOnboardingRoute =
      screen === "sales-ledgers" || screen === "register" || screen === "pricing";
    return {
      followUpChips: isOnboardingRoute
        ? [
          {
            labelAr: "خطوات التسجيل واختيار القطاعات الزراعية",
            labelEn: "Registration & agricultural sectors",
            promptAr:
              "علّمني خطوة بخطوة كيف أسجل منشأتي في منصة تسويق منتجات القطاعات الزراعية وأختار القطاعات المناسبة (بن، عسل، فواكه، خضروات، حبوب).",
            promptEn:
              "Walk me step by step through registering my workspace and selecting agricultural sectors (coffee, honey, fruits, vegetables, grains).",
            subagent: "teacher_ai",
          },
          {
            labelAr: "الباقات والأسعار وبوابة العملاء",
            labelEn: "Plans, pricing & client portal",
            promptAr: "اشرح لي الباقات المتاحة وكيف يعمل دفتر المبيعات وبوابة العملاء والشحنات.",
            promptEn: "Explain the available plans and how sales ledgers, client portal, and shipments work.",
            subagent: "teacher_ai",
          },
          {
            labelAr: "كتالوج المنتجات وفيديو 5MB/15s",
            labelEn: "Product catalog & 15s media",
            promptAr: "كيف أضيف منتجات القطاعات الزراعية (صور + فيديو 5 ميجا / 15 ثانية HD) في الكتالوج؟",
            promptEn: "How do I publish agricultural products with galleries and 5 MB / 15s HD videos?",
            subagent: "teacher_ai",
          },
        ]
        : [
          {
            labelAr: "جولة المعلم الذكي للقطاعات الزراعية",
            labelEn: "Multi-sector Teacher AI tour",
            promptAr:
              "علّمني خطوة بخطوة كيف أستخدم منصة تسويق منتجات القطاعات الزراعية الموحدة (البن، العسل، الفواكه، الخضروات، الحبوب، والمستلزمات).",
            promptEn:
              "Walk me step by step through UAS Agri Marketing across coffee, honey, fruits, vegetables, grains, and supplies.",
            subagent: "teacher_ai",
          },
          {
            labelAr: "إدارة الكتالوج والمخزون والشحنات",
            labelEn: "Catalog, inventory & shipments",
            promptAr: "كيف تدير المنصة كتالوج المنتجات الزراعية، المخزون، الطزاجة، والشحنات والفواتير؟",
            promptEn: "How does the platform manage agricultural product catalogs, inventory, freshness, shipments, and invoices?",
            subagent: "teacher_ai",
          },
          accent === "msa"
            ? {
              labelAr: "تحدث باللهجة الصنعانية",
              labelEn: "Switch to Yemeni Arabic",
              promptAr: "كلّمني باللهجة اليمنية الصنعانية واشرح لي كيف أبدأ تسويق منتجاتي الزراعية على المنصة.",
              promptEn: "Explain multi-sector agricultural marketing in Yemeni Sana'ani Arabic.",
              accentSwitch: "ye-sanaani",
              subagent: "teacher_ai",
            }
            : {
              labelAr: "التسجيل والباقات وتفعيل مساحة العمل",
              labelEn: "Registration & workspace setup",
              promptAr: "كيف أسجل مساحة عمل جديدة في المنصة وأبدأ إصدار الفواتير ودفاتر المبيعات؟",
              promptEn: "How do I register a new workspace and start issuing sales ledgers and invoices?",
              subagent: "teacher_ai",
            },
        ],
      actionChips: [
        {
          id: "qat_vis_portal",
          kind: "open_screen",
          labelAr: "فتح بوابة العملاء",
          labelEn: "Open Client Portal",
          targetRoute: "/client/portal",
        },
        {
          id: "qat_vis_next",
          kind: "next_step",
          labelAr: isOnboardingRoute ? "الخطوة التالية: تفعيل القطاعات" : "الخطوة التالية: إعداد مساحة العمل",
          labelEn: isOnboardingRoute ? "Next step: Activate sectors" : "Next step: Workspace setup",
          promptAr:
            "علّمني الخطوة التالية لتفعيل مساحة العمل واختيار القطاعات الزراعية وإضافة أول منتج في الكتالوج.",
          promptEn:
            "Teach me the next step for activating a workspace, choosing agricultural sectors, and adding our first catalog item.",
        },
      ],
    };
  }

  if (envelope.actorType === "client") {
    return {
      followUpChips: [
        {
          labelAr: "متابعة طلباتي وكشف حسابي",
          labelEn: "My orders & statement",
          promptAr: "علّمني كيف أتابع طلباتي اليومية وكشف حسابي في بوابة العملاء.",
          promptEn: "Guide me through tracking my daily orders and statement in the Client Portal.",
          subagent: "teacher_ai",
        },
        {
          labelAr: "تقديم مطالبة جودة بالأدلة",
          labelEn: "Submit quality claim",
          promptAr: "ما هي قائمة الأدلة المطلوبة (صور + فيديو 5MB/15s) لتوثيق مطالبة جودة أو مرتجع؟",
          promptEn: "What evidence checklist (photos + 5 MB / 15s video) do I need for a quality claim?",
          subagent: "claims_returns",
        },
        {
          labelAr: "رفع إثبات الدفع",
          labelEn: "Upload payment proof",
          promptAr: "كيف أرفع إثبات التحويل أو السداد لمراجعة المحاسب؟",
          promptEn: "How do I upload a payment transfer receipt for accounting verification?",
          subagent: "teacher_ai",
        },
      ],
      actionChips: [
        {
          id: "qat_cli_portal",
          kind: "open_screen",
          labelAr: "فتح بوابة العملاء",
          labelEn: "Open Client Portal",
          targetRoute: "/client/portal",
        },
        {
          id: "qat_cli_claim",
          kind: "next_step",
          labelAr: "الخطوة التالية: قائمة أدلة المطالبة",
          labelEn: "Next step: Claim evidence",
          promptAr: "أعطني قائمة فحص أدلة مطالبة الجودة خطوة بخطوة قبل الإرسال.",
          promptEn: "Give me the step-by-step quality claim evidence checklist before submitting.",
        },
      ],
    };
  }

  if (screen === "projects" || screen === "operations" || screen === "inventory") {
    return {
      followUpChips: [
        {
          labelAr: "فحص طزاجة وصلاحية الدفعات",
          labelEn: "Batch freshness & expiry",
          promptAr: "علّمني كيف أضبط تتبع طزاجة وصلاحية الدفعة والفاقد اليومي قبل التوزيع.",
          promptEn: "Teach me how to track harvest batch freshness, expiry windows, and daily shrinkage.",
          subagent: "agricultural_batches",
        },
        {
          labelAr: "صور الصنف وفيديو 5MB / 15s",
          labelEn: "Gallery & 5MB/15s video",
          promptAr: "كيف أرفع معرض صور الدفعة وفيديو 5 ميجا / 15 ثانية HD لإثبات الجودة؟",
          promptEn: "How do I upload batch photo galleries and 5 MB / 15s HD quality verification videos?",
          subagent: "teacher_ai",
        },
        {
          labelAr: "تجهيز مسودة دفعة حصاد",
          labelEn: "Prefill harvest batch",
          promptAr: "جهّز لي مسودة تسجيل دفعة حصاد جديدة للمعاينة عبر بوابة تأكيد القيود.",
          promptEn: "Prefill a new harvest batch draft for preview through the confirmation gate.",
          subagent: "agricultural_batches",
        },
      ],
      actionChips: [
        {
          id: "qat_open_reports",
          kind: "open_screen",
          labelAr: "فتح التقارير الموسمية",
          labelEn: "Open Seasonal Reports",
          targetTab: "reports",
          targetRoute: "/reports",
        },
        ...(envelope.canDraftFinancials
          ? [
            {
              id: "qat_prefill_batch",
              kind: "prefill_draft" as const,
              labelAr: "تجهيز مسودة دفعة حصاد",
              labelEn: "Prefill harvest batch",
              promptAr: "جهّز مسودة دفعة حصاد جديدة للمعاينة عبر بوابة تأكيد القيود.",
              promptEn: "Prefill a new harvest batch draft for confirmation gate preview.",
              requiresConfirmation: true,
            },
          ]
          : []),
        {
          id: "qat_next_claims",
          kind: "next_step",
          labelAr: "الخطوة التالية: مطالبات الجودة",
          labelEn: "Next step: Quality claims",
          promptAr: "علّمني خطوة بخطوة توثيق مطالبات الجودة والمرتجعات وربطها بالتسوية.",
          promptEn: "Teach me step by step how to document quality claims/returns and settle them.",
        },
      ],
    };
  }

  return {
    followUpChips: [
      {
        labelAr: "دليل المعلم الذكي خطوة بخطوة",
        labelEn: "Teacher AI guided tour",
        promptAr: "علّمني خطوة بخطوة تشغيل المنصة: الدفعات الزراعية، الوسائط 15s، المطالبات، وبوابة التأكيد.",
        promptEn: "Walk me step by step through harvest batches, 15s media, quality claims, and confirmation gates.",
        subagent: "teacher_ai",
      },
      {
        labelAr: "قائمة فحص مطالبات الجودة",
        labelEn: "Quality-claim checklist",
        promptAr: "أعرض لي قائمة فحص أدلة مطالبات الجودة والمرتجعات قبل اعتماد الخصم.",
        promptEn: "Show me the quality-claim and return evidence checklist before approving adjustments.",
        subagent: "claims_returns",
      },
      {
        labelAr: "اختصارات التقارير الموسمية والإقليمية",
        labelEn: "Seasonal & regional reports",
        promptAr: "اعطني اختصارات التقارير الموسمية والإقليمية وربحية المزارع والفروع.",
        promptEn: "Give me seasonal and regional reporting shortcuts plus farm/branch profitability.",
        subagent: "reports",
      },
    ],
    actionChips: [
      {
        id: "qat_open_projects",
        kind: "open_screen",
        labelAr: "فتح المزارع والدفعات",
        labelEn: "Open Harvest Batches",
        targetTab: "projects",
        targetRoute: "/projects",
      },
      {
        id: "qat_open_reports_def",
        kind: "open_screen",
        labelAr: "فتح التقارير الموسمية",
        labelEn: "Open Reports",
        targetTab: "reports",
        targetRoute: "/reports",
      },
      {
        id: "qat_next_teacher",
        kind: "next_step",
        labelAr: "الخطوة التالية: المعلم الذكي",
        labelEn: "Next step: Teacher AI",
        promptAr: "علّمني خطوة بخطوة ضبط طزاجة الدفعة والوسائط (5MB/15s) والمطالبات.",
        promptEn: "Teach me step by step how to track batch freshness, 5MB/15s media, and quality claims.",
      },
    ],
  };
}

export function buildTeacherWalkthrough(
  message: string,
  envelope: UnifiedContextEnvelope
): TeacherPlanResult {
  const lower = (message || "").toLowerCase();
  const isClaims = /مطالب|مرتجع|جودة|أدلة|تالف|claim|return|quality|evidence/.test(lower);
  const isMedia = /صور|معرض|فيديو|5\s*ميجا|15\s*ثان|gallery|video|media|5\s*mb|15s/.test(lower);
  const isReports = /تقرير|موسم|إقليم|منطقة|ربح|report|seasonal|regional/.test(lower);
  const isBatch = /دفعة|قطف|حصاد|طازج|صلاحية|مزرع|batch|harvest|freshness|expiry/.test(lower);

  const openerByDialect: Record<ArabicAccentId, string> = {
    msa: "أهلاً وسهلاً بك، لنمشِ معاً خطوة بخطوة:",
    "ye-sanaani": "حياك الله يا غالي، أبشر — خلّينا نمشي فيها خطوة بخطوة:",
    "ye-adeni": "أهلاً بك يا طيب ولا يهمك — نرتبها لك عال العال:",
    "ye-hadhrami": "حياك الله وعلى راسي، أبشر بالخير — هذا التفصيل الواضح:",
    "ye-taizzi": "أهلاً وسهلاً ومن عيوني — نمشي معك فيها خطوة بخطوة:",
  };
  const openerAr = openerByDialect[envelope.dialect] || openerByDialect["ye-sanaani"];
  const isGreeting =
    /^\s*(?:السلام\s+عليكم(?:\s+ورحمة\s+الله(?:\s+وبركاته)?)?|مرحبا|مرحباً|أهلا|أهلاً|اهلا|هلا|حياك|صباح\s+الخير|مساء\s+الخير|hi|hello|hey|salaam|salam|good\s+(?:morning|afternoon|evening))[!؟?.\s]*$/i.test(
      (message || "").trim()
    );

  if (isGreeting) {
    const screenLabelAr = envelope.activeScreenLabelAr || "الصفحة الرئيسية";
    const screenLabelEn = envelope.activeScreenLabelEn || "Home";
    const replyAr = `${openerAr}\n\nأنت الآن في **منصة تسويق منتجات القطاعات الزراعية الموحدة (UAS Agri Marketing)** — شاشة **${screenLabelAr}**.\n\nأقدر أساعدك مباشرة في كافة القطاعات الزراعية (**البن، العسل، الفواكه، الخضروات، الحبوب، والمستلزمات الزراعية**):\n1. **التسجيل وإعداد مساحة العمل:** تفعيل قطاعاتك الزراعية والباقة المناسبة وإدارة الفروع.\n2. **الكتالوج والمخزون والشحنات:** عرض المنتجات بصور وفيديو **5 MB / 15s HD**، تتبع الطزاجة والتوزيع.\n3. **الفواتير والمحاسبة وبوابة التأكيد:** إصدار فواتير المبيعات والسندات ومراقبة التقارير الموسمية بأمان.\n\nأخبرني: **ما القطاع الزراعي أو الخطوة التي تود أن نبدأ بها الآن؟**`;
    const replyEn = `Welcome to **UAS Agri Marketing** — Unified Agricultural Sectors Platform (**${screenLabelEn}**).\n\nI can help you across all agricultural sectors (**coffee, honey, fruits, vegetables, grains, and agricultural supplies**):\n1. **Onboarding & Workspace Setup:** Choose your agricultural sectors, plan, and branches.\n2. **Catalog, Inventory & Shipments:** Publish products with **5 MB / 15s HD** media, freshness tracking, and dispatch.\n3. **Invoices, Accounting & Confirmation Gate:** Issue sales ledgers, vouchers, and seasonal reports safely.\n\nWhich **agricultural sector or workflow** would you like to start with?`;
    const chips = buildContextGroundedChips(envelope, envelope.dialect);
    return {
      handled: true,
      subagent: "teacher_ai",
      replyAr,
      replyEn,
      followUpChips: chips.followUpChips,
      actionChips: chips.actionChips,
      executionTrace: {
        intent: "multi_sector_greeting_intake",
        subagent: "teacher_ai",
        subagentLabelAr: QAT_SUBAGENTS.teacher_ai.labelAr,
        subagentLabelEn: QAT_SUBAGENTS.teacher_ai.labelEn,
        targetRouteOrModal: envelope.activeRoute,
        parameters: {
          role: envelope.actorType,
          screen: envelope.activeScreen,
          sector: envelope.activeSector || "multi_sector",
          isAuthenticated: Boolean(envelope.isAuthenticated),
        },
        safetyTier: "guided_walkthrough",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
      },
    };
  }

  if (isClaims) {
    const replyAr = `${openerAr}\n\n**قائمة فحص مطالبات الجودة والمرتجعات (UAS Agri — ${envelope.workspaceLabel}):**\n1. **تحديد الدفعة والوقت:** اربط المطالبة برقم الدفعة الزراعية وتوقيت الاستلام للتحقق من نافذة الطزاجة والصلاحية.\n2. **أدلة الجودة المرئية:** أرفق صوراً واضحة للفرز/التلف ومقطع فيديو **HD-first (حتى 5 ميجابايت / 15 ثانية)** يوضح حالة العبوة والوزن.\n3. **تحديد السبب والأثر المالي:** اختر سبب المطالبة (تلف نقل، نقص وزن، تفاوت درجة) ليُحسب صافي التسوية للمزارع أو العميل.\n4. **بوابة تأكيد القيود:** لا يُرحّل أي خصم أو قيد مرتجع إلا بعد مراجعته واعتماده صراحةً في **بوابة تأكيد القيود**.\n\nتحب نفتح شاشة **التسويق والمبيعات** أم نراجع **التقارير الموسمية**؟`;
    const replyEn = `Here is your step-by-step **Quality-Claim & Returns Evidence Checklist** for **${envelope.workspaceLabel}**:\n\n1. **Anchor Batch & Timestamp:** Link the claim to the harvest batch ID and delivery time to validate freshness & expiry windows.\n2. **Visual Proof Pack:** Attach multi-angle photos plus a compressed **5 MB / 15s HD-first** video showing grade/weight condition.\n3. **Quantify Variance:** Specify reason code (transit spoilage, weight variance, grade mismatch) to compute grower/buyer settlement impact.\n4. **Posting Confirmation Gate:** No financial adjustment ever auto-commits — review and confirm explicitly in the **Posting Confirmation Gate**.\n\nShall we open **Sales & Claims** or review **Seasonal Reports** next?`;
    return {
      handled: true,
      subagent: "claims_returns",
      replyAr,
      replyEn,
      followUpChips: buildContextGroundedChips(envelope, envelope.dialect).followUpChips,
      actionChips: [
        ...(envelope.canNavigateErp
          ? [
            {
              id: "qat_cl_sales",
              kind: "open_screen" as const,
              labelAr: "فتح المبيعات والمطالبات",
              labelEn: "Open Sales & Claims",
              targetTab: "sales" as TabId,
              targetRoute: "/sales",
            },
          ]
          : [
            {
              id: "qat_cl_portal",
              kind: "open_screen" as const,
              labelAr: "فتح بوابة العملاء",
              labelEn: "Open Client Portal",
              targetRoute: "/client/portal",
            },
          ]),
        {
          id: "qat_cl_next",
          kind: "next_step",
          labelAr: "الخطوة التالية: تقارير الموسم",
          labelEn: "Next step: Seasonal reports",
          promptAr: "أعطني اختصارات التقارير الموسمية والإقليمية بعد تسوية المطالبات.",
          promptEn: "Give me seasonal and regional reporting shortcuts after settling claims.",
        },
      ],
      executionTrace: {
        intent: "teacher_quality_claim_checklist",
        subagent: "claims_returns",
        subagentLabelAr: QAT_SUBAGENTS.claims_returns.labelAr,
        subagentLabelEn: QAT_SUBAGENTS.claims_returns.labelEn,
        targetRouteOrModal: envelope.canNavigateErp ? "tab:sales" : "/client/portal",
        parameters: { checklist: "quality_claim_evidence", maxVideoMb: 5, maxVideoSec: 15 },
        safetyTier: "guided_walkthrough",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
      },
    };
  }

  if (isReports) {
    const replyAr = `${openerAr}\n\n**اختصارات التقارير الموسمية والإقليمية (${envelope.workspaceLabel}):**\n1. **ملخص الموسم والمناطق:** قارن كميات القطف، متوسط الأسعار، ونسبة الفاقد لكل منطقة ومزرعة.\n2. **ربحية الدفعات والفروع:** راقب هامش الربح الصافي بعد مصروفات النقل والعمالة والمطالبات.\n3. **كشف الخزينة والميزان:** افتح **التقارير المالية** لتصدير كشوف المزارعين والعملاء وميزان المراجعة بعملة \`${envelope.currency}\`.\n\nأفتح لك شاشة **التقارير الموسمية** الآن؟`;
    const replyEn = `Here are your **Seasonal & Regional Reporting Shortcuts** for **${envelope.workspaceLabel}**:\n\n1. **Seasonal & Regional Yield:** Compare harvest volumes, average realizations, and shrinkage rates across regions and farms.\n2. **Batch & Branch P&L:** Track net margin after freight, field wages, and quality claims.\n3. **Treasury & Statements:** Open **Reports** to export grower/customer statements and trial balance in \`${envelope.currency}\`.\n\nShall I open **Reports** for you now?`;
    return {
      handled: true,
      subagent: "reports",
      replyAr,
      replyEn,
      followUpChips: buildContextGroundedChips(envelope, envelope.dialect).followUpChips,
      actionChips: [
        ...(envelope.canNavigateErp
          ? [
            {
              id: "qat_rep_open",
              kind: "open_screen" as const,
              labelAr: "فتح شاشة التقارير",
              labelEn: "Open Reports",
              targetTab: "reports" as TabId,
              targetRoute: "/reports",
            },
          ]
          : []),
        {
          id: "qat_rep_next",
          kind: "next_step",
          labelAr: "الخطوة التالية: طزاجة الدفعات",
          labelEn: "Next step: Batch freshness",
          promptAr: "علّمني خطوة بخطوة مراقبة طزاجة وصلاحية الدفعات الزراعية.",
          promptEn: "Teach me step by step how to monitor harvest batch freshness and expiry.",
        },
      ],
      executionTrace: {
        intent: "teacher_seasonal_regional_reports",
        subagent: "reports",
        subagentLabelAr: QAT_SUBAGENTS.reports.labelAr,
        subagentLabelEn: QAT_SUBAGENTS.reports.labelEn,
        targetRouteOrModal: "tab:reports",
        parameters: { scope: "seasonal_regional", currency: envelope.currency },
        safetyTier: "guided_walkthrough",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
      },
    };
  }

  if (isMedia || isBatch) {
    const replyAr = `${openerAr}\n\n**دليل المعلم الذكي — الدفعات الزراعية والطزاجة والوسائط (5 MB / 15s):**\n1. **تسجيل الدفعة والطزاجة:** من شاشة **المزارع والدفعات** أدخل المزرعة، المنطقة، درجة الفرز، وقت القطف، ونافذة الصلاحية/الطزاجة.\n2. **معرض الصور وفيديو 15 ثانية HD:** أرفق صور الدفعة ومقطع فيديو مضغوط (**حد 5 ميجابايت / 15 ثانية HD-first**) لتوثيق الجودة قبل التوزيع.\n3. **حساب الفاقد والتوزيع:** راقب الكمية السليمة مقابل التالف/الفاقد ووزّعها على نقاط البيع والفروع.\n4. **بوابة تأكيد القيود:** كل تسجيل مالي أو قيد تسوية يمر ببطاقة معاينة وتأكيد قبل الترحيل.\n\nنفتح شاشة **المزارع والدفعات** أم نراجع **قائمة مطالبات الجودة**؟`;
    const replyEn = `Let's walk through **Harvest Batches, Freshness & 5 MB / 15s Media** together:\n\n1. **Log Batch & Freshness Window:** In **Farms & Harvest Batches**, record farm, region, grade, harvest timestamp, and freshness/expiry window.\n2. **Gallery & 5 MB / 15s HD Video:** Upload multi-image photos and a compressed **5 MB / 15s HD-first** clip documenting lot quality before dispatch.\n3. **Shrinkage & Distribution:** Track sellable vs. spoilage quantities across branches.\n4. **Confirmation Gate:** Every financial posting pauses at the **Posting Confirmation Gate** for your explicit approval.\n\nReady to open **Farms & Batches** or review the **Quality-Claim Checklist**?`;
    return {
      handled: true,
      subagent: isBatch ? "agricultural_batches" : "teacher_ai",
      replyAr,
      replyEn,
      followUpChips: buildContextGroundedChips({ ...envelope, activeScreen: "projects" }, envelope.dialect).followUpChips,
      actionChips: [
        ...(envelope.canNavigateErp
          ? [
            {
              id: "qat_b_open",
              kind: "open_screen" as const,
              labelAr: "فتح المزارع والدفعات",
              labelEn: "Open Batches",
              targetTab: "projects" as TabId,
              targetRoute: "/projects",
            },
          ]
          : [
            {
              id: "qat_b_portal",
              kind: "open_screen" as const,
              labelAr: "فتح بوابة العملاء",
              labelEn: "Open Client Portal",
              targetRoute: "/client/portal",
            },
          ]),
        {
          id: "qat_b_next",
          kind: "next_step",
          labelAr: "الخطوة التالية: قائمة مطالبات الجودة",
          labelEn: "Next step: Quality claims",
          promptAr: "علّمني قائمة فحص أدلة مطالبات الجودة والمرتجعات.",
          promptEn: "Teach me the quality-claim and return evidence checklist.",
        },
      ],
      executionTrace: {
        intent: isMedia ? "teacher_batch_media_guide" : "teacher_batch_freshness_guide",
        subagent: isBatch ? "agricultural_batches" : "teacher_ai",
        subagentLabelAr: (isBatch ? QAT_SUBAGENTS.agricultural_batches : QAT_SUBAGENTS.teacher_ai).labelAr,
        subagentLabelEn: (isBatch ? QAT_SUBAGENTS.agricultural_batches : QAT_SUBAGENTS.teacher_ai).labelEn,
        targetRouteOrModal: envelope.canNavigateErp ? "tab:projects" : envelope.activeRoute,
        parameters: { freshnessCheck: true, maxVideoMb: 5, maxVideoSec: 15 },
        safetyTier: "guided_walkthrough",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
      },
    };
  }

  if (/(?:webhook|hmac|custom\s+domain|dns|unlink|isolation|ويب\s*هوك|نطاق\s+مخصص|فك\s+ربط|عزل)/i.test(message)) {
    const replyAr = `${openerAr}\n\n**دليل المعلم الذكي — الويب هوك والنطاق المخصص والعزل (${envelope.workspaceLabel}):**\n1. **الويب هوك (Webhooks):** من **إعدادات مساحة العمل ← الويب هوك** أنشئ رابط HTTPS عام (يتم حظر localhost والشبكات الخاصة لحماية SSRF)، واحفظ مفتاح التوقيع **HMAC-SHA256** (\`X-Platform-Signature\`) ثم اختبر التسليم وأعد المحاولة عند الحاجة.\n2. **ربط وفك ربط النطاق المخصص:** اربط نطاقك وأضف سجلات \`CNAME\` / \`A\` و \`TXT\` (\`_uas-verify\`) ثم اضغط **فحص DNS**، ويمكنك فك الربط بأمان مع حماية نطاقات المنصة الأساسية (\`qat.world\`).\n3. **العزل الصارم:** جميع مفاتيح الويب هوك والنطاقات معزولة لمساحة عملك فقط (محجوبة بـ \`403 Forbidden\` عن المدير العام للمنصة) وتُوثّق في سجل التدقيق.\n\n*ملاحظة: لا يتم تعديل أي إعدادات تلقائياً من المحادثة.*`;
    const replyEn = `Here is your **Teacher AI** walkthrough for **Webhooks, Custom Domains & Isolation** (${envelope.workspaceLabel}):\n\n1. **Workspace Webhooks:** In **Workspace Settings → Webhooks**, register a public HTTPS endpoint (SSRF protection blocks localhost & private IPs), copy the one-time **HMAC-SHA256** signing secret (\`X-Platform-Signature\`), and use **Test** / **Retry** with delivery logs.\n2. **Custom Domain Link / Unlink:** Link your hostname, add the \`CNAME\` / \`A\` and \`_uas-verify\` \`TXT\` records, click **Verify DNS**, and track \`PENDING_DNS\` → \`VERIFIED\` / \`SSL_PENDING\`. Unlink anytime with confirmation (primary \`qat.world\` domains are protected).\n3. **Strict Isolation:** Webhooks and domain controls return \`403 Forbidden\` on default/Super Admin scope and log every action to the audit trail.\n\n*Note: Guidance is read-only and never auto-commits mutations.*`;
    const chips = buildContextGroundedChips(envelope, envelope.dialect);
    return {
      handled: true,
      subagent: "teacher_ai",
      replyAr,
      replyEn,
      followUpChips: chips.followUpChips,
      actionChips: chips.actionChips,
      executionTrace: {
        intent: "teacher_webhooks_domains_isolation",
        subagent: "teacher_ai",
        subagentLabelAr: QAT_SUBAGENTS.teacher_ai.labelAr,
        subagentLabelEn: QAT_SUBAGENTS.teacher_ai.labelEn,
        targetRouteOrModal: envelope.canNavigateErp ? "tab:system" : envelope.activeRoute,
        parameters: { webhooks: true, customDomains: true, isolation: true },
        safetyTier: "guided_walkthrough",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
      },
    };
  }

  // General Teacher AI Roadmap for Multi-Sector UAS Agri Marketing
  const replyAr = `${openerAr}\n\n**خارطة المعلم الذكي في منصة تسويق منتجات القطاعات الزراعية الموحدة — UAS Agri Marketing (${envelope.displayRoleAr} · ${envelope.activeScreenLabelAr}):**\n1. **القطاعات الزراعية المتعددة:** إدارة وتسويق **البن، العسل، الفواكه، الخضروات، الحبوب، والمستلزمات الزراعية** ضمن مساحة عمل واحدة (\`${envelope.workspaceLabel}\`) بعملة \`${envelope.currency}\`.\n2. **الكتالوج والمخزون والطزاجة:** نشر المنتجات بمعرض صور وفيديو **5 ميجا / 15 ثانية HD** مع تتبع الدفعات والفرز والفاقد.\n3. **الشحنات والمبيعات والمطالبات:** إدارة دفاتر المبيعات والتوزيع وقائمة أدلة مطالبات الجودة والمرتجعات.\n4. **الفواتير وبوابة تأكيد القيود:** كل فاتورة أو سند أو قيد محمي بـ **بوابة تأكيد القيود** مع تقارير موسمية وإقليمية فورية.\n\nأي قطاع زراعي أو خطوة تحب نبدأ فيها الآن؟`;
  const replyEn = `Welcome! Here is your role-tailored **Teacher AI** roadmap for **UAS Agri Marketing** (${envelope.displayRoleEn} · ${envelope.activeScreenLabelEn}):\n\n1. **Multi-Sector Agricultural Coverage:** Market and manage **coffee, honey, fruits, vegetables, grains, and agricultural supplies** inside \`${envelope.workspaceLabel}\` in \`${envelope.currency}\`.\n2. **Catalog, Inventory & Freshness:** Publish products with **5 MB / 15s HD-first** galleries/videos, grading, and expiry/shrinkage tracking.\n3. **Shipments, Sales & Quality Claims:** Coordinate dispatch, sales ledgers, and evidence-backed claims/returns.\n4. **Invoices, Confirmation Gate & Reports:** Every financial posting pauses at the **Posting Confirmation Gate**, backed by seasonal/regional reports.\n\nWhich agricultural sector or step shall we walk through first?`;
  const chips = buildContextGroundedChips(envelope, envelope.dialect);
  return {
    handled: true,
    subagent: "teacher_ai",
    replyAr,
    replyEn,
    followUpChips: chips.followUpChips,
    actionChips: chips.actionChips,
    executionTrace: {
      intent: "teacher_multi_sector_overview",
      subagent: "teacher_ai",
      subagentLabelAr: QAT_SUBAGENTS.teacher_ai.labelAr,
      subagentLabelEn: QAT_SUBAGENTS.teacher_ai.labelEn,
      targetRouteOrModal: envelope.canNavigateErp ? `tab:${envelope.activeScreen}` : envelope.activeRoute,
      parameters: {
        role: envelope.actorType,
        screen: envelope.activeScreen,
        sector: envelope.activeSector || "multi_sector",
        isAuthenticated: Boolean(envelope.isAuthenticated),
      },
      safetyTier: "guided_walkthrough",
      identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
      workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
    },
  };
}

export function isTeacherWalkthroughPrompt(message: string): boolean {
  return TEACHER_INTENT_RE.test(message || "");
}
