export type DirectSaleBuyerMode = "WALKIN_CASH" | "PERMANENT";

export type DirectSaleSettlementMode = "CASH" | "SPLIT" | "CREDIT";

export interface DirectSaleUomOption {
  code: string;
  labelAr: string;
  labelEn: string;
  factorToBase: number;
}

export const AGRI_DEFAULT_UOMS: DirectSaleUomOption[] = [
  { code: "QAT_BUNCH", labelAr: "علاقية", labelEn: "Bunch", factorToBase: 1 },
  { code: "BUNDLE", labelAr: "ربطة", labelEn: "Bundle", factorToBase: 1 },
  { code: "CARTON", labelAr: "كرتون", labelEn: "Carton", factorToBase: 10 },
  { code: "KG", labelAr: "كجم", labelEn: "Kg", factorToBase: 1 },
];

export const AGRI_GRADE_PRESETS: string[] = [
  "رقم 1",
  "رقم 2",
  "رقم 3",
  "روس",
  "بزغة",
  "ميكس (رقم 1/2/3)",
];

export interface DirectSaleLine {
  id: string;
  itemId: string | null;
  sku: string;
  description: string;
  unitCode: string;
  unitLabel: string;
  factorToBase: number;
  quantity: number;
  unitPrice: number;
}

export interface DirectSaleTicket {
  id: string;
  label: string;
  serverDraftId: string | null;
  draftNumber: string | null;
  buyerMode: DirectSaleBuyerMode;
  customerId: string | null;
  walkInBuyerName: string;
  walkInBuyerPhone: string;
  projectId: string;
  subProjectId: string;
  harvest: string;
  grade: string;
  settlementMode: DirectSaleSettlementMode;
  splitPaidInput: string;
  tenderedCash: string;
  treasuryAccountId: string;
  salesOfficerTitle: string;
  dailyBatchLabel: string;
  saleDate: string;
  notes: string;
  lines: DirectSaleLine[];
}

export interface ServerParkedAgriDraft {
  id: string;
  invoiceNumber: string;
  projectId: string;
  subProjectId: string | null;
  harvestCycleId: string | null;
  dailyBatchLabel: string | null;
  salesOfficerTitle: string | null;
  totalAmount: number;
  currency: string;
  notes: string | null;
  updatedAt: string;
  customer?: { id: string; nameAr: string; phone: string } | null;
  project?: { id: string; nameAr: string } | null;
  harvestCycle?: { id: string; name: string } | null;
  items: Array<{
    id: string;
    itemId: string | null;
    description: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
}

export interface PostedSaleReceiptSnapshot {
  sequenceNumber: string;
  voucherNo: string;
  buyerName: string;
  buyerPhone: string;
  projectName: string;
  harvest: string;
  grade: string;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
  tenderedCash: number | null;
  changeDue: number;
  saleDate: string;
  lines: DirectSaleLine[];
}
