import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

type AccentId = "msa" | "ye-sanaani" | "ye-adeni" | "ye-hadhrami" | "ye-taizzi";

const ACCENT_HINTS: Record<AccentId, string> = {
  msa: "Use warm, clear, modern Arabic (فصحى معاصرة ودودة) when replying in Arabic.",
  "ye-sanaani":
    "When replying in Arabic, naturally weave in light, warm, business-appropriate Sana'ani Yemeni phrasing (e.g., حياك الله، أبشر، تمام، مافيش مشكلة) while keeping agricultural ERP and accounting details crystal clear.",
  "ye-adeni":
    "When replying in Arabic, naturally weave in light, friendly, business-appropriate Adeni Yemeni phrasing (e.g., أهلاً بك، ولا يهمك، عال العال، حاضر) while keeping ERP and operations details clear.",
  "ye-hadhrami":
    "When replying in Arabic, naturally weave in light, warm, courteous Hadhrami Yemeni phrasing (e.g., حياك الله، على راسي، أبشر بالخير، طيب) while keeping all details clear.",
  "ye-taizzi":
    "When replying in Arabic, naturally weave in light, approachable, business-appropriate Ta'izzi Yemeni phrasing (e.g., أهلاً وسهلاً، تمام، من عيوني، خطوة بخطوة) while keeping all details clear.",
};

interface FollowUpChip {
  labelEn: string;
  labelAr: string;
  promptEn: string;
  promptAr: string;
}

const stripMarkdown = (text: string): string =>
  text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 950);

const defaultFollowUps = (accent: AccentId): FollowUpChip[] => [
  {
    labelEn: "Harvests & batch tracking",
    labelAr: "تتبع المحاصيل والدفعات",
    promptEn: "How does UAS Agri (qat.world) manage harvest batches, grading, and daily settlements?",
    promptAr: "كيف يدير نظام UAS Agri (qat.world) دفعات المحاصيل والفرز والتسويات اليومية؟",
  },
  {
    labelEn: "Ledger & branch accounting",
    labelAr: "دفتر الأستاذ والفروع",
    promptEn: "Explain multi-branch general ledger accounting, treasury, and claims/returns workflows.",
    promptAr: "اشرح لي نظام دفتر الأستاذ متعدد الفروع والخزينة وإدارة المطالبات والمرتجعات.",
  },
  accent === "msa"
    ? {
        labelEn: "Ask in Yemeni Arabic",
        labelAr: "تحدث باللهجة اليمنية",
        promptEn: "كلّمني باللهجة اليمنية واشرح لي كيف يسهل نظام UAS إدارة المحاصيل والمحاسبة.",
        promptAr: "كلّمني باللهجة اليمنية واشرح لي كيف يسهل نظام UAS إدارة المحاصيل والمحاسبة.",
      }
    : {
        labelEn: "Claims & returns flow",
        labelAr: "المطالبات والمرتجعات",
        promptEn: "Walk me through recording agricultural claims, returns, and supplier settlements.",
        promptAr: "اشرح لي خطوات تسجيل المطالبات والمرتجعات وتسوية حسابات الموردين والمزارعين.",
      },
];

function buildFallbackReply(
  userText: string,
  isAr: boolean,
  accent: AccentId,
  turnCount: number
) {
  const lower = userText.toLowerCase();
  if (/harvest|batch|agri|farm|claim|return|محصول|حصاد|مزرع|دفعة|مطالب|مرتجع/.test(lower)) {
    const reply = isAr
      ? "يوفر نظام **UAS Agri (qat.world)** أدوات متخصصة لإدارة العمليات الزراعية والتسويق:\n\n- **دفعات الحصاد والاستحواذ:** تسجيل المزارع والدفعات والكميات وتوزيعها على الفروع ونقاط البيع.\n- **إدارة المطالبات والمرتجعات:** توثيق التالف أو الفروق والخصومات بشفافية مع أثر محاسبي منظم.\n- **تسوية المزارعين والموردين:** كشوف حسابات يومية واضحة بعملات متعددة.\n\nهل تحتاج مساعدة في إعداد دورة الحصاد أم تسجيل المطالبات والمرتجعات؟"
      : "**UAS Agri (qat.world)** provides dedicated tools for agricultural marketing & enterprise operations:\n\n- **Harvest & Acquisition Batches:** Track farm lots, grades, quantities, and branch distribution.\n- **Claims & Returns Management:** Log adjustments and returns transparently with structured ledger impact.\n- **Grower & Supplier Settlements:** Clear daily statements across branches and currencies.\n\nWould you like guidance on harvest batches or claims/returns workflows?";
    return {
      reply,
      speechFriendlyReply: stripMarkdown(reply),
      followUpChips: defaultFollowUps(accent),
    };
  }
  if (/ledger|account|tax|treasury|invoice|branch|محاسب|دفتر|خزين|ضريب|فاتور|فرع/.test(lower)) {
    const reply = isAr
      ? "يضم **UAS Enterprise ERP** منظومة محاسبية وخزينة متكاملة:\n\n- **دفتر الأستاذ العام وميزان المراجعة:** قيود مزدوجة تلقائية من المبيعات والمشتريات والمرتجعات.\n- **الخزينة والبنوك:** متابعة الصناديق والتحويلات وتسوية الشيكات الآجلة.\n- **تعدد الفروع والعملات:** تقارير أداء موحدة أو لكل فرع على حدة.\n\n*تنبيه: هذه معلومات إرشادية تشغيلية فقط — يُرجى مراجعة محاسب قانوني معتمد للإقرارات الضريبية أو الالتزامات القانونية.*"
      : "**UAS Enterprise ERP** includes full multi-branch accounting and treasury:\n\n- **General Ledger & Trial Balance:** Automated double-entry postings from sales, purchases, and returns.\n- **Treasury & Cash Control:** Manage cash boxes, bank reconciliations, and transfers.\n- **Multi-Branch Reporting:** Consolidated and branch-level financial views.\n\n*Note: Guidance is informational ERP support only — please verify statutory tax, accounting, and legal filings with a certified accountant.*";
    return {
      reply,
      speechFriendlyReply: stripMarkdown(reply),
      followUpChips: defaultFollowUps(accent),
    };
  }
  if (turnCount > 0) {
    const reply = isAr
      ? `فهمت استفسارك بخصوص **${userText.slice(0, 60)}**.\n\nيمكنني إرشادك داخل **UAS (qat.world)** حول **دفعات المحاصيل والفرز**، أو **المطالبات والمرتجعات**، أو **دفتر الأستاذ والخزينة متعدد الفروع**. ما الجزء الذي تود البدء به؟`
      : `Got it — regarding **${userText.slice(0, 60)}**, I can walk you through **harvest batches**, **claims & returns**, or **multi-branch ledger & treasury** in **UAS (qat.world)**. Which workflow should we focus on?`;
    return {
      reply,
      speechFriendlyReply: stripMarkdown(reply),
      followUpChips: defaultFollowUps(accent),
    };
  }
  const greetAr =
    accent !== "msa"
      ? "حياك الله يا غالي! أهلاً بك في المساعد الذكي لمنصة **UAS Agri (qat.world)**."
      : "أهلاً بك! أنا المساعد الذكي لمنصة **UAS Agri (qat.world)** للمحاسبة المؤسسية وإدارة العمليات الزراعية.";
  const reply = isAr
    ? `${greetAr}\n\nأقدر أساعدك في:\n- **دفعات المحاصيل والحصاد** وتوزيع الفروع\n- **دفتر الأستاذ العام والخزينة** والفوترة متعددة العملات\n- **المطالبات والمرتجعات** وتسويات الموردين\n\nكيف أقدر أخدمك اليوم؟`
    : "Hi there! I'm the **UAS Agri (qat.world)** AI Concierge for agricultural operations & enterprise accounting.\n\nI can help with:\n- **Harvest & Batch Operations** across branches\n- **General Ledger, Treasury & Multi-Currency Invoicing**\n- **Claims, Returns & Supplier Settlements**\n\nHow can I assist you today?";
  return {
    reply,
    speechFriendlyReply: stripMarkdown(reply),
    followUpChips: defaultFollowUps(accent),
  };
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const rawHistory = Array.isArray(body.history) ? body.history : [];
    const message = String(body.message ?? "").trim().slice(0, 2500);
    const uiLang = body.uiLang === "en" ? "en" : "ar";
    const accentRaw = String(body.voiceAccent ?? "msa") as AccentId;
    const accent: AccentId = accentRaw in ACCENT_HINTS ? accentRaw : "msa";
    const slangHint = String(body.slangHint ?? "").trim().slice(0, 400);

    const hasAr = /[\u0600-\u06FF]/.test(message);
    const hasEn = /[A-Za-z]/.test(message);
    const isAr = hasAr ? true : hasEn ? false : uiLang === "ar";

    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return NextResponse.json(
        buildFallbackReply(message || "hello", isAr, accent, rawHistory.length)
      );
    }

    const accentGuide = `${ACCENT_HINTS[accent]} ${slangHint}`.trim();
    const systemPrompt = `You are the warm, intelligent, human-like AI Concierge for **UAS Agri Marketing & Enterprise ERP (qat.world)** — a unified platform for Agricultural Products Marketing, Harvest & Batch Tracking, Claims/Returns Management, Multi-Branch General Ledger Accounting, Treasury, and Client Portals.

=== RULES ===
1. Be genuinely helpful, concise, and conversational (Gemini-style).
2. NEVER repeat a canned welcome greeting mid-conversation. Use full conversation history to answer follow-ups naturally.
3. Format replies cleanly with short paragraphs, **bold** highlights, and 2–4 concise bullets (\`- ...\`).
4. Language & Dialect: Reply in the user's language (Arabic or English). ${accentGuide}
5. Domain Safety Guardrail: Provide informational ERP & operational software guidance only. Never give certified financial, tax, statutory accounting, or legal guarantees; remind users to verify statutory tax, accounting, or legal filings with a certified accountant or advisor.
6. Return ONLY valid JSON matching:
{
  "reply": "Markdown-formatted natural response",
  "speechFriendlyReply": "Plain-text spoken version without markdown symbols",
  "followUpChips": [
    {"labelEn": "2-5 word chip", "labelAr": "نص مختصر", "promptEn": "Follow-up in English", "promptAr": "سؤال متابعة بالعربية"}
  ]
}`;

    const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> = [];
    for (const turn of rawHistory.slice(-12)) {
      if (!turn || typeof turn !== "object") continue;
      const t = turn as Record<string, unknown>;
      const txt = String(t.text ?? t.content ?? "").trim().slice(0, 1500);
      if (!txt) continue;
      const role = t.role === "assistant" || t.role === "model" ? "model" : "user";
      if (contents.length > 0 && contents[contents.length - 1].role === role) {
        contents[contents.length - 1].parts.push({ text: txt });
      } else {
        contents.push({ role, parts: [{ text: txt }] });
      }
    }
    if (contents.length > 0 && contents[0].role === "model") {
      contents.shift();
    }

    const currentParts: Array<Record<string, unknown>> = [
      {
        text:
          message ||
          (isAr
            ? "يرجى تحليل الملف أو المستند المرفق وتلخيص النقاط الأساسية."
            : "Please analyze the attached file or document and summarize key details."),
      },
    ];

    const attachments = Array.isArray(body.attachments) ? body.attachments.slice(0, 2) : [];
    for (const att of attachments) {
      if (!att || typeof att !== "object") continue;
      const dataUrl = String((att as Record<string, unknown>).dataUrl ?? "");
      const m = dataUrl.match(/^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,(.+)$/);
      if (m && m[2].length < 7_000_000) {
        currentParts.push({ inlineData: { mimeType: m[1], data: m[2] } });
      }
    }

    if (contents.length > 0 && contents[contents.length - 1].role === "user") {
      contents[contents.length - 1].parts.push(...currentParts);
    } else {
      contents.push({ role: "user", parts: currentParts });
    }

    for (const model of ["gemini-3.8-flash", "gemini-3.5-flash-lite"]) {
      try {
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents,
              generationConfig: {
                responseMimeType: "application/json",
                temperature: 0.65,
                maxOutputTokens: 850,
              },
            }),
            signal: AbortSignal.timeout(15000),
          }
        );
        if (!resp.ok) continue;
        const raw = (await resp.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        let rawText = (raw.candidates?.[0]?.content?.parts || [])
          .map((p) => p.text || "")
          .join("")
          .trim();
        if (!rawText) continue;
        if (rawText.startsWith("```")) {
          rawText = rawText.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
        }
        const parsed = JSON.parse(rawText) as {
          reply?: string;
          speechFriendlyReply?: string;
          followUpChips?: FollowUpChip[];
        };
        if (parsed.reply && parsed.reply.trim()) {
          const chips = Array.isArray(parsed.followUpChips)
            ? parsed.followUpChips.filter((c) => c && (c.labelEn || c.labelAr)).slice(0, 3)
            : [];
          return NextResponse.json({
            reply: parsed.reply.trim(),
            speechFriendlyReply:
              parsed.speechFriendlyReply?.trim() || stripMarkdown(parsed.reply),
            followUpChips: chips.length >= 2 ? chips : defaultFollowUps(accent),
          });
        }
      } catch {
        continue;
      }
    }

    return NextResponse.json(
      buildFallbackReply(message || "hello", isAr, accent, rawHistory.length)
    );
  } catch {
    return NextResponse.json(buildFallbackReply("hello", true, "msa", 0));
  }
}
