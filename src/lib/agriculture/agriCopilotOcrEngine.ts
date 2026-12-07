/**
 * Phase 3 — Sector-Aware Bilingual (AR/EN) Copilot & OCR Weigh-Ticket / Receipt Workflow
 *
 * Strictly enforces internal sector isolation (`InternalWorkspaceScope`) across all queries
 * and OCR weigh-ticket / receipt extractions.
 */

import {
  AGRICULTURE_SECTOR_PROFILES,
  assertInternalSectorAccess,
  SectorIsolationError,
  YEMENI_AGRI_UNITS,
  type AgricultureSectorCode,
  type InternalWorkspaceScope,
} from "./agriSectorEngine";
import type { PricingTierRule, SectorOperationalAlert } from "./agriPhase3Engine";

export type AgriOcrDocumentKind =
  | "WEIGHBRIDGE_TICKET"
  | "PRODUCER_SUPPLY_RECEIPT"
  | "BUYER_SALE_SLIP"
  | "CLAIM_REJECTION_SLIP";

export interface AgriOcrExtractionResult {
  documentKind: AgriOcrDocumentKind;
  detectedSectorCode: AgricultureSectorCode;
  ticketOrReceiptNumber: string | null;
  vehiclePlate: string | null;
  driverName: string | null;
  partyName: string | null;
  itemNameAr: string;
  grossWeightKg: number | null;
  tareWeightKg: number | null;
  printedNetWeightKg: number | null;
  computedNetWeightKg: number | null;
  payableNetWeightKg: number | null;
  weightArithmeticMismatch: boolean;
  impurityOrShrinkageQty: number;
  unitCode: string;
  quantity: number;
  headCount: number | null;
  chillerTempC: number | null;
  unitPrice: number;
  printedTotalAmount: number;
  computedTotalAmount: number;
  amountArithmeticMismatch: boolean;
  currency: "YER" | "SAR" | "USD";
  confidence: number;
  suggestedWorkflow: "RECEIVE_SECTOR_LOT" | "EXECUTE_BUYER_TRADE" | "RECORD_CLAIM_DEDUCTION";
  summaryAr: string;
  summaryEn: string;
}

function normalizeDigits(text: string): string {
  return String(text || "")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function round2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function extractFirstNumber(text: string, regexes: RegExp[]): number | null {
  for (const re of regexes) {
    const m = text.match(re);
    if (m && m[1]) {
      const val = Number(m[1].replace(/,/g, "").trim());
      if (Number.isFinite(val)) return val;
    }
  }
  return null;
}

function extractFirstString(text: string, regexes: RegExp[]): string | null {
  for (const re of regexes) {
    const m = text.match(re);
    if (m && m[1]) {
      const clean = m[1].trim();
      if (clean) return clean;
    }
  }
  return null;
}

export function detectSectorCodeFromText(
  rawText: string,
  fallback: AgricultureSectorCode = "QAT"
): AgricultureSectorCode | null {
  const lower = rawText.toLowerCase();
  if (/(?:قات|علاقية|ربطة|صوطي|شامي|همداني|بزغة|\bqat\b|\balaqiyah\b)/i.test(lower)) return "QAT";
  if (/(?:حليب|ألبان|لبن|زبادي|مبرد|خزان تبريد|حموضة|\bdairy\b|\bmilk\b|\bliter\b|\bchiller\b)/i.test(lower)) return "DAIRY";
  if (/(?:مواشي|أغنام|اغنام|ماعز|أبقار|ابقار|خروف|قطيع|رأس|وزن حي|حظيرة|نافق|\blivestock\b|\bsheep\b|\bgoats\b|\bcattle\b|\bherd\b)/i.test(lower)) return "LIVESTOCK";
  if (/(?:خضار|خضروات|طماطم|بطاطس|بصل|خيار|كوسة|قفة|\bvegetable\b|\btomato\b|\bpotato\b|\bonion\b|\bquffah\b)/i.test(lower)) return "VEGETABLES";
  if (/(?:فواكه|فاكهة|مانجو|عنب|موز|رمان|برتقال|\bfruit\b|\bmango\b|\bgrape\b|\bbanana\b)/i.test(lower)) return "FRUITS";
  if (/(?:حبوب|قمح|ذرة|شعير|بن|عدس|فول|جوال|صومعة|\bgrain\b|\bwheat\b|\bcorn\b|\bcoffee\b|\bsack\b|\bsilo\b)/i.test(lower)) return "CROPS_GRAINS";
  if (/(?:أعشاب|توابل|بهارات|بذور|سماد|مبيد|مدخلات|\bherb\b|\bspice\b|\bseed\b|\bfertilizer\b|\binput\b)/i.test(lower)) return "HERBS_SPICES_INPUTS";
  return fallback;
}

function detectUnitFromText(text: string, sectorCode: AgricultureSectorCode): string {
  const lower = text.toLowerCase();
  if (/علاقية|alaqiyah/i.test(lower)) return "ALAQIYAH";
  if (/ربطة|rabtah/i.test(lower)) return "RABTAH";
  if (/صندوق|crate/i.test(lower)) return "CRATE";
  if (/كرتون|carton/i.test(lower)) return "CARTON";
  if (/جوال|sack/i.test(lower)) return "SACK";
  if (/قفة|quffah/i.test(lower)) return "QUFFAH";
  if (/رأس|head/i.test(lower)) return "HEAD";
  if (/قطيع|herd/i.test(lower)) return "HERD_LOT";
  if (/وزن حي|live_kg|live kg/i.test(lower)) return "LIVE_KG";
  if (/لتر|liter|\bl\b/i.test(lower)) return "LITER";
  if (/طن|\bton\b/i.test(lower)) return "TON";
  return AGRICULTURE_SECTOR_PROFILES[sectorCode].defaultUnits[0] || "KG";
}

export function parseAgriOcrDocumentText(params: {
  ocrText: string;
  explicitSectorCode?: AgricultureSectorCode | null;
  fileName?: string;
}): AgriOcrExtractionResult {
  const text = normalizeDigits(params.ocrText || "");
  const lower = `${params.fileName || ""} ${text}`.toLowerCase();

  const detectedSectorCode =
    params.explicitSectorCode ||
    detectSectorCodeFromText(text, "QAT") ||
    "QAT";

  let documentKind: AgriOcrDocumentKind = "WEIGHBRIDGE_TICKET";
  if (/(?:مرتجع|رفض|مطالبة|خصم|نافق|return|claim|reject|mortality)/i.test(lower)) {
    documentKind = "CLAIM_REJECTION_SLIP";
  } else if (/(?:بيع|فاتورة مبيع|مشتري|عميل|sale slip|buyer)/i.test(lower)) {
    documentKind = "BUYER_SALE_SLIP";
  } else if (/(?:ميزان|قائم|فارغ|صافي|weighbridge|weigh\s*ticket|gross|tare)/i.test(lower)) {
    documentKind = "WEIGHBRIDGE_TICKET";
  } else if (/(?:توريد|مزارع|مربي|سند استلام|receipt|intake)/i.test(lower)) {
    documentKind = "PRODUCER_SUPPLY_RECEIPT";
  }

  const grossWeightKg = extractFirstNumber(text, [
    /(?:الوزن\s+القائم|الوزن\s+الإجمالي|القائم|gross(?:\s+weight)?)\s*[:=\-]?\s*([\d,.]+)/i,
  ]);
  const tareWeightKg = extractFirstNumber(text, [
    /(?:الوزن\s+الفارغ|وزن\s+السيارة|الفارغ|tare(?:\s+weight)?)\s*[:=\-]?\s*([\d,.]+)/i,
  ]);
  const printedNetWeightKg = extractFirstNumber(text, [
    /(?:الوزن\s+الصافي|صافي\s+الوزن|الصافي|net(?:\s+weight)?)\s*[:=\-]?\s*([\d,.]+)/i,
  ]);
  const impurityOrShrinkageQty =
    extractFirstNumber(text, [
      /(?:شوائب|فاقد|ذبول|هدر|تالف|نافق|impurity|shrinkage|mortality)\s*[:=\-]?\s*([\d,.]+)/i,
    ]) ?? 0;

  const computedNetWeightKg =
    grossWeightKg !== null && tareWeightKg !== null
      ? round2(Math.max(0, grossWeightKg - tareWeightKg))
      : printedNetWeightKg;

  const weightArithmeticMismatch =
    grossWeightKg !== null &&
    tareWeightKg !== null &&
    printedNetWeightKg !== null &&
    Math.abs((grossWeightKg - tareWeightKg) - printedNetWeightKg) > 0.5;

  const payableNetWeightKg =
    computedNetWeightKg !== null
      ? round2(Math.max(0, computedNetWeightKg - impurityOrShrinkageQty))
      : null;

  const headCount = extractFirstNumber(text, [
    /(?:عدد\s+الرؤوس|الرؤوس|head\s*count|heads)\s*[:=\-]?\s*([\d,.]+)/i,
  ]);
  const chillerTempC = extractFirstNumber(text, [
    /(?:حرارة|درجة\s+التبريد|temp|temperature)\s*[:=\-]?\s*([\d.]+)/i,
  ]);

  const unitCode =
    documentKind === "WEIGHBRIDGE_TICKET" && payableNetWeightKg !== null && !/علاقية|جوال|صندوق|لتر/i.test(lower)
      ? detectedSectorCode === "LIVESTOCK"
        ? "LIVE_KG"
        : "KG"
      : detectUnitFromText(text, detectedSectorCode);

  const explicitQty = extractFirstNumber(text, [
    /(?:الكمية|العدد|quantity|qty|liters|لتر)\s*[:=\-]?\s*([\d,.]+)/i,
  ]);
  const quantity =
    explicitQty !== null && explicitQty > 0
      ? explicitQty
      : payableNetWeightKg !== null && payableNetWeightKg > 0
      ? payableNetWeightKg
      : headCount !== null && headCount > 0
      ? headCount
      : 1;

  const unitPrice =
    extractFirstNumber(text, [
      /(?:سعر\s+(?:الوحدة|الكيلو|اللتر|الرأس)|السعر|سعر|unit\s*price|price)\s*[:=\-]?\s*([\d,.]+)/i,
    ]) ?? 0;

  const printedTotalAmount =
    extractFirstNumber(text, [
      /(?:الإجمالي|المبلغ\s+الإجمالي|المجموع|grand\s*total|total(?:\s+amount)?)\s*[:=\-]?\s*([\d,.]+)/i,
    ]) ?? 0;

  const computedTotalAmount =
    unitPrice > 0 ? round2(quantity * unitPrice) : printedTotalAmount;
  const amountArithmeticMismatch =
    printedTotalAmount > 0 &&
    unitPrice > 0 &&
    Math.abs(computedTotalAmount - printedTotalAmount) > 1;

  const currency: "YER" | "SAR" | "USD" = /\busd\b|دولار|\$/i.test(text)
    ? "USD"
    : /\bsar\b|سعودي/i.test(text)
    ? "SAR"
    : "YER";

  const ticketOrReceiptNumber = extractFirstString(text, [
    /(?:تذكرة(?:\s+وزن)?\s+رقم|رقم\s+(?:التذكرة|الوزنة|السند|البيان|الفاتورة|الوثيقة|الوصل)|ticket\s*(?:no|#)?|receipt\s*(?:no|#)?)\s*[:=\-#]?\s*([A-Z0-9\-\/]+)/i,
  ]);
  const vehiclePlate = extractFirstString(text, [
    /(?:اللوحة|رقم\s+السيارة|plate|vehicle)\s*[:=\-]?\s*([^\n\r،,;]{2,25})/i,
  ]);
  const driverName = extractFirstString(text, [
    /(?:السائق|driver)\s*[:=\-]?\s*([^\n\r،,;]{2,40})/i,
  ]);
  const partyName = extractFirstString(text, [
    /(?:المزارع|المربي|المورد|العميل|المشتري|producer|vendor|customer|buyer)\s*[:=\-]?\s*([^\n\r،,;]{2,50})/i,
  ]);
  const itemNameAr =
    extractFirstString(text, [
      /(?:الصنف|المنتج|النوع|item)\s*[:=\-]?\s*([^\n\r،,;]{2,50})/i,
    ]) || `${AGRICULTURE_SECTOR_PROFILES[detectedSectorCode].arName} — شحنة موثقة`;

  const suggestedWorkflow: AgriOcrExtractionResult["suggestedWorkflow"] =
    documentKind === "BUYER_SALE_SLIP"
      ? "EXECUTE_BUYER_TRADE"
      : documentKind === "CLAIM_REJECTION_SLIP"
      ? "RECORD_CLAIM_DEDUCTION"
      : "RECEIVE_SECTOR_LOT";

  let confidence = 0.88;
  if (weightArithmeticMismatch || amountArithmeticMismatch) confidence = 0.68;
  if (!text.trim()) confidence = 0.2;

  const prof = AGRICULTURE_SECTOR_PROFILES[detectedSectorCode];
  const unitAr = YEMENI_AGRI_UNITS[unitCode]?.arLabel || unitCode;
  const summaryAr = `تم تحليل (${documentKind}) لقطاع ${prof.arName}: ${itemNameAr} بكمية ${quantity} ${unitAr}${
    computedNetWeightKg !== null ? ` (صافي وزن ${computedNetWeightKg} كجم)` : ""
  }${weightArithmeticMismatch ? " ⚠️ يوجد فرق في حساب الوزن الصافي!" : ""}.`;
  const summaryEn = `Parsed ${documentKind} for ${prof.enName}: ${itemNameAr}, qty ${quantity} ${unitCode}${
    computedNetWeightKg !== null ? ` (net weight ${computedNetWeightKg} kg)` : ""
  }${weightArithmeticMismatch ? " ⚠️ Weighbridge net-weight arithmetic mismatch detected!" : ""}.`;

  return {
    documentKind,
    detectedSectorCode,
    ticketOrReceiptNumber,
    vehiclePlate,
    driverName,
    partyName,
    itemNameAr,
    grossWeightKg,
    tareWeightKg,
    printedNetWeightKg,
    computedNetWeightKg,
    payableNetWeightKg,
    weightArithmeticMismatch,
    impurityOrShrinkageQty,
    unitCode,
    quantity,
    headCount: headCount !== null ? Math.round(headCount) : null,
    chillerTempC,
    unitPrice,
    printedTotalAmount,
    computedTotalAmount,
    amountArithmeticMismatch,
    currency,
    confidence,
    suggestedWorkflow,
    summaryAr,
    summaryEn,
  };
}

export function validateOcrAgainstTenantSectors(
  extraction: AgriOcrExtractionResult,
  scope: InternalWorkspaceScope,
  explicitRequestedSector?: AgricultureSectorCode | null
): void {
  const targetSector = explicitRequestedSector || extraction.detectedSectorCode;
  assertInternalSectorAccess(scope, targetSector, "agri_ocr");
  if (
    explicitRequestedSector &&
    extraction.detectedSectorCode !== explicitRequestedSector
  ) {
    throw new SectorIsolationError(
      `SECTOR_ISOLATION_VIOLATION: المستند المستخرج يتبع قطاع ${extraction.detectedSectorCode} وليس قطاع ${explicitRequestedSector}`,
      400
    );
  }
}

// ---------------------------------------------------------------------------
// Sector-Aware Bilingual (AR/EN) Copilot Responder
// ---------------------------------------------------------------------------

export interface SectorCopilotSnapshot {
  sectorCode: AgricultureSectorCode;
  openLotsCount: number;
  totalStockBaseQty: number;
  producersCount: number;
  openAdvancesTotal: number;
  alerts: SectorOperationalAlert[];
  pricingTiers: PricingTierRule[];
  activeSpecialOffersCount: number;
  claimsCount: number;
}

export function buildSectorAwareCopilotReply(params: {
  prompt: string;
  lang?: "ar" | "en";
  scope: InternalWorkspaceScope;
  sectorCode: AgricultureSectorCode;
  snapshot: SectorCopilotSnapshot;
}): {
  allowed: boolean;
  restrictedSectorCode?: AgricultureSectorCode;
  lang: "ar" | "en";
  answerAr: string;
  answerEn: string;
  answer: string;
  suggestedActions: string[];
} {
  const prompt = String(params.prompt || "").trim();
  const hasArabic = /[\u0600-\u06FF]/.test(prompt);
  const lang: "ar" | "en" = params.lang || (hasArabic ? "ar" : "en");

  // Check if user asks explicitly about a sector not enabled for this tenant
  const mentionedSector = detectSectorCodeFromText(prompt, params.sectorCode);
  if (
    mentionedSector &&
    mentionedSector !== params.sectorCode &&
    !params.scope.allowedSectors.includes(mentionedSector)
  ) {
    const allowedLabelsAr = params.scope.allowedSectors
      .map((s) => AGRICULTURE_SECTOR_PROFILES[s].arName)
      .join("، ");
    const allowedLabelsEn = params.scope.allowedSectors
      .map((s) => AGRICULTURE_SECTOR_PROFILES[s].enName)
      .join(", ");
    const answerAr = `⛔ وصول محجوب: هذا الحساب مخصص لقطاع (${allowedLabelsAr}) فقط ولا يملك صلاحية الوصول إلى بيانات قطاع ${AGRICULTURE_SECTOR_PROFILES[mentionedSector].arName}.`;
    const answerEn = `⛔ Access Denied: This workspace is isolated to [${allowedLabelsEn}] and cannot access ${AGRICULTURE_SECTOR_PROFILES[mentionedSector].enName} sector data.`;
    return {
      allowed: false,
      restrictedSectorCode: mentionedSector,
      lang,
      answerAr,
      answerEn,
      answer: lang === "en" ? answerEn : answerAr,
      suggestedActions: [],
    };
  }

  assertInternalSectorAccess(params.scope, params.sectorCode, "agri_copilot");

  const prof = AGRICULTURE_SECTOR_PROFILES[params.sectorCode];
  const snap = params.snapshot;
  const criticalAlerts = snap.alerts.filter((a) => a.severity === "CRITICAL");
  const warningAlerts = snap.alerts.filter((a) => a.severity === "WARNING");
  const bulkTier = snap.pricingTiers.find((t) => t.tierCode === "BULK_TIER_1");
  const partialTier = snap.pricingTiers.find((t) => t.tierCode === "PARTIAL_RETAIL");

  const answerAr = [
    `ملخص المساعد الذكي لقطاع (${prof.arName}):`,
    `• المخزون والدفعات: ${snap.openLotsCount} دفعة مفتوحة بإجمالي رصيد ${snap.totalStockBaseQty}.`,
    `• شرائح التسعير: الجملة (${bulkTier?.labelAr || "قياسي"}: خصم ${Math.abs(bulkTier?.adjustmentPct || 0)}%) مقابل التجزئة (+${partialTier?.adjustmentPct || 0}%). عروض التصفية النشطة: ${snap.activeSpecialOffersCount}.`,
    `• المنتجين والسلف والمطالبات: ${snap.producersCount} منتج، رصيد السلف المفتوحة ${snap.openAdvancesTotal} YER، والمطالبات/المرتجعات المسجلة ${snap.claimsCount}.`,
    `• التنبيهات القطاعية: ${criticalAlerts.length} حرج، ${warningAlerts.length} تحذير${
      snap.alerts[0] ? ` (أهمها: ${snap.alerts[0].titleAr})` : " (الوضع مستقر)"
    }.`,
  ].join("\n");

  const answerEn = [
    `Sector Copilot Summary (${prof.enName}):`,
    `• Inventory & Lots: ${snap.openLotsCount} open lots totaling ${snap.totalStockBaseQty} base units.`,
    `• Pricing Tiers: Bulk (${bulkTier?.labelEn || "Standard"}: ${bulkTier?.adjustmentPct || 0}%) vs. Partial (+${partialTier?.adjustmentPct || 0}%). Active clearance offers: ${snap.activeSpecialOffersCount}.`,
    `• Producers, Advances & Claims: ${snap.producersCount} producers, open advances ${snap.openAdvancesTotal} YER, recorded claims/returns ${snap.claimsCount}.`,
    `• Sector Alerts: ${criticalAlerts.length} critical, ${warningAlerts.length} warning${
      snap.alerts[0] ? ` (top alert: ${snap.alerts[0].titleEn})` : " (all clear)"
    }.`,
  ].join("\n");

  const suggestedActions: string[] = [];
  if (snap.alerts.some((a) => a.category === "SHELF_LIFE")) suggestedActions.push("PUBLISH_CLEARANCE_OFFER");
  if (snap.alerts.some((a) => a.category === "COLD_CHAIN")) suggestedActions.push("INSPECT_CHILLER");
  if (snap.openAdvancesTotal > 0) suggestedActions.push("SETTLE_OPEN_ADVANCES");

  return {
    allowed: true,
    lang,
    answerAr,
    answerEn,
    answer: lang === "en" ? answerEn : answerAr,
    suggestedActions,
  };
}
