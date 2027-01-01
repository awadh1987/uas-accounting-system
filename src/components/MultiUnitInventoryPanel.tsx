"use client";

import { useConfirmAction } from "@/components/ui/useConfirmAction";

import { CostCenterSelector } from "@/components/CostCenterSelector";
import { SaveDraftButton } from "@/components/SaveDraftButton";

import React, { useCallback, useEffect, useState } from "react";
import { Archive, ArrowDownUp, Boxes, Layers, Pencil, Plus, RefreshCw, RotateCcw, Trash2, Warehouse } from "lucide-react";
import ItemMediaControl from "@/components/ItemMediaControl";
import { ItemMediaManager, SkuMediaBatchMatcher } from "@/components/ItemMediaManager";
import type { ItemMediaEntry } from "@/lib/itemMediaTypes";
import { safeFetchJson } from "@/lib/apiClient";
import { fmtNum } from "@/lib/formulas";
import {
  AGRICULTURE_SECTOR_CODES,
  AGRICULTURE_SECTOR_PROFILES,
  type AgricultureSectorCode,
} from "@/lib/agriculture/agriSectorEngine";
import { ActionOverflowMenu } from "@/components/ActionOverflowMenu";
import { formatIsoToDmyTime, formatRefreshTimestamp } from "@/lib/uiFormatters";
import { filterOutSyntheticTestRecords, isSyntheticTestRecord } from "@/lib/testRecordHygiene";


interface SectorRichCatalogPreset {
  sku: string;
  nameAr: string;
  nameEn: string;
  grade: string;
  origin: string;
  unitCodeHint: string;
  conversionLabelAr?: string;
  conversionFactor?: number;
}

const RICH_SECTOR_CATALOG: Record<string, SectorRichCatalogPreset[]> = {
  QAT: [
    { sku: "QAT-HMD-01", nameAr: "قات همداني فاخر", nameEn: "Hamadani Premium Qat", grade: "درجة أولى", origin: "همدان - صنعاء", unitCodeHint: "ALAQIYAH", conversionLabelAr: "ربطة", conversionFactor: 0.25 },
    { sku: "QAT-KWL-02", nameAr: "قات خولاني مختار", nameEn: "Khawlani Select Qat", grade: "درجة أولى", origin: "خولان الطيال", unitCodeHint: "ALAQIYAH", conversionLabelAr: "كجم", conversionFactor: 4 },
    { sku: "QAT-SNH-03", nameAr: "قات سنحان / جحاف", nameEn: "Sanhan / Jahaf Qat", grade: "درجة ثانية", origin: "سنحان / الضالع", unitCodeHint: "ALAQIYAH", conversionLabelAr: "ربطة", conversionFactor: 0.25 },
    { sku: "QAT-BRH-04", nameAr: "قات برع / حراز", nameEn: "Bura / Haraz Qat", grade: "درجة أولى", origin: "برع / حراز", unitCodeHint: "ALAQIYAH", conversionLabelAr: "كجم", conversionFactor: 4 },
  ],
  VEGETABLES: [
    { sku: "VEG-TOM-01", nameAr: "طماطم محلية طازجة", nameEn: "Fresh Local Tomatoes", grade: "درجة أولى", origin: "تهامة / المرتفعات", unitCodeHint: "CRATE", conversionLabelAr: "كجم", conversionFactor: 12 },
    { sku: "VEG-POT-02", nameAr: "بطاطس بلدي", nameEn: "Local Potatoes", grade: "درجة أولى", origin: "صنعاء / ذمار", unitCodeHint: "SACK", conversionLabelAr: "كجم", conversionFactor: 50 },
    { sku: "VEG-ONI-03", nameAr: "بصل أحمر / أبيض", nameEn: "Red & White Onions", grade: "درجة أولى", origin: "مأرب / الجوف", unitCodeHint: "SACK", conversionLabelAr: "قفة", conversionFactor: 20 },
    { sku: "VEG-PEP-04", nameAr: "فلفل أخضر / حار", nameEn: "Green & Chili Peppers", grade: "درجة أولى", origin: "تهامة / إب", unitCodeHint: "CRATE", conversionLabelAr: "كجم", conversionFactor: 10 },
    { sku: "VEG-ZUC-05", nameAr: "كوسة وخيار طازج", nameEn: "Fresh Zucchini & Cucumber", grade: "درجة أولى", origin: "صنعاء / إب", unitCodeHint: "CRATE", conversionLabelAr: "كجم", conversionFactor: 10 },
  ],
  FRUITS: [
    { sku: "FRT-GRP-01", nameAr: "عنب رازقي / عاصمي", nameEn: "Raziqi / Asimi Grapes", grade: "درجة أولى", origin: "بني حشيش / خولان", unitCodeHint: "CARTON", conversionLabelAr: "كجم", conversionFactor: 8 },
    { sku: "FRT-MNG-02", nameAr: "مانجو تهامي فاخر", nameEn: "Tihama Premium Mango", grade: "درجة أولى", origin: "الحديدة / تهامة", unitCodeHint: "CARTON", conversionLabelAr: "صندوق", conversionFactor: 10 },
    { sku: "FRT-POM-03", nameAr: "رمان صعدة / محلي", nameEn: "Saadah / Local Pomegranate", grade: "درجة أولى", origin: "صعدة / ذمار", unitCodeHint: "CRATE", conversionLabelAr: "كجم", conversionFactor: 12 },
    { sku: "FRT-BAN-04", nameAr: "موز وبابايا محلي", nameEn: "Local Banana & Papaya", grade: "درجة أولى", origin: "تهامة / تعز", unitCodeHint: "CRATE", conversionLabelAr: "كجم", conversionFactor: 15 },
  ],
  CROPS_GRAINS: [
    { sku: "GRN-WHT-01", nameAr: "قمح بلدي يمني", nameEn: "Yemeni Local Wheat", grade: "درجة أولى", origin: "المرتفعات اليمنية", unitCodeHint: "SACK", conversionLabelAr: "طن", conversionFactor: 20 },
    { sku: "GRN-SGH-02", nameAr: "ذرة رفيعة / بيضاء وحمراء", nameEn: "Sorghum (White & Red)", grade: "درجة أولى", origin: "تهامة / المرتفعات", unitCodeHint: "SACK", conversionLabelAr: "كجم", conversionFactor: 50 },
    { sku: "GRN-LNT-03", nameAr: "عدس بلدي محلي", nameEn: "Local Lentils", grade: "درجة أولى", origin: "البيضاء / ذمار", unitCodeHint: "SACK", conversionLabelAr: "كجم", conversionFactor: 50 },
    { sku: "GRN-BNS-04", nameAr: "فاصوليا وبقوليات جافة", nameEn: "Dry Beans & Legumes", grade: "درجة أولى", origin: "إب / ذمار", unitCodeHint: "SACK", conversionLabelAr: "كجم", conversionFactor: 50 },
  ],
  LIVESTOCK: [
    { sku: "LVS-SHP-01", nameAr: "أغنام بلدي (ذماري / حرازي)", nameEn: "Local Sheep (Dhamari / Harazi)", grade: "درجة أولى", origin: "ذمار / المرتفعات", unitCodeHint: "HEAD", conversionLabelAr: "كجم وزن حي", conversionFactor: 45 },
    { sku: "LVS-GTS-02", nameAr: "ماعز بلدي", nameEn: "Local Goats", grade: "درجة أولى", origin: "تهامة / المرتفعات", unitCodeHint: "HEAD", conversionLabelAr: "كجم وزن حي", conversionFactor: 32 },
    { sku: "LVS-CTL-03", nameAr: "عجول وأبقار تسمين", nameEn: "Fattening Calves & Cattle", grade: "درجة أولى", origin: "تهامة / صنعاء", unitCodeHint: "HEAD", conversionLabelAr: "كجم وزن حي", conversionFactor: 180 },
  ],
  DAIRY: [
    { sku: "DRY-MLK-01", nameAr: "حليب خام مبرد", nameEn: "Chilled Raw Milk", grade: "درجة أولى", origin: "المزارع والمراكز", unitCodeHint: "LITER", conversionLabelAr: "كجم", conversionFactor: 1.03 },
    { sku: "DRY-YGT-02", nameAr: "زبادي ولبن رايب طازج", nameEn: "Fresh Yogurt & Laban Rayeb", grade: "درجة أولى", origin: "معمل الألبان", unitCodeHint: "CARTON", conversionLabelAr: "لتر", conversionFactor: 10 },
    { sku: "DRY-CHS-03", nameAr: "جبن وسمن بلدي", nameEn: "Local Cheese & Ghee", grade: "درجة أولى", origin: "المرتفعات / المعمل", unitCodeHint: "KG", conversionLabelAr: "كرتون", conversionFactor: 10 },
  ],
  HERBS_SPICES_INPUTS: [
    { sku: "HSI-COF-01", nameAr: "بن يمني فاخر (إسماعيلي / مطري)", nameEn: "Yemeni Specialty Coffee", grade: "درجة أولى", origin: "حراز / بني مطر", unitCodeHint: "KG", conversionLabelAr: "جوال", conversionFactor: 50 },
    { sku: "HSI-SPC-02", nameAr: "توابل وأعشاب طبيعية (زنجبيل / كركم)", nameEn: "Natural Spices & Herbs", grade: "درجة أولى", origin: "محلي / مستورد", unitCodeHint: "KG", conversionLabelAr: "كيس", conversionFactor: 25 },
    { sku: "HSI-INP-03", nameAr: "مدخلات زراعية (بذور وأسمدة عضوية)", nameEn: "Agri Inputs (Seeds & Organic Fertilizer)", grade: "درجة أولى", origin: "معتمد", unitCodeHint: "SACK", conversionLabelAr: "كجم", conversionFactor: 50 },
  ],
};

interface UomRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isBaseDefault: boolean;
  isCustom: boolean;
}

interface CategoryRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isCustom: boolean;
}

interface WarehouseRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isDefault: boolean;
  isCustom: boolean;
  isActive?: boolean;
  archivedAt?: string | null;
}

interface ConversionRowDraft {
  unitId: string;
  customUnitLabel: string;
  factorToBase: string;
  barcode: string;
  sellPrice: string;
  isDefaultSalesUnit: boolean;
  isDefaultPurchaseUnit: boolean;
}

interface InventoryItemRecord {
  id: string;
  sku: string;
  barcode?: string | null;
  imageUrl?: string | null;
  mediaGallery?: ItemMediaEntry[];
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
  nameAr: string;
  nameEn: string;
  itemType: string;
  sectorType?: string;
  grade?: string | null;
  origin?: string | null;
  producerCompany?: string | null;
  countryOfOrigin?: string | null;
  productionDate?: string | null;
  expiryDate?: string | null;
  purchasePrice: number;
  dispatchCost?: number;
  taxRate?: number;
  wholesalePrice: number;
  retailPrice: number;
  minSellPrice: number;
  baseUnitId: string;
  baseUnit?: UomRecord;
  category?: CategoryRecord | null;
  defaultWarehouse?: WarehouseRecord | null;
  conversions?: Array<{
    id: string;
    unitId: string;
    customUnitLabel?: string | null;
    factorToBase: number;
    sellPrice?: number | null;
    unit?: UomRecord;
  }>;
  balances?: Array<{
    id: string;
    warehouseId: string;
    qtyOnHandBase: number;
    avgUnitCostBase?: number;
    warehouse?: WarehouseRecord;
  }>;
  totalBaseQty?: number;
  compoundBreakdown?: string;
  isActive?: boolean;
  archivedAt?: string | null;
}

interface StockMovementRecord {
  id: string;
  movementType: string;
  direction?: "INBOUND" | "OUTBOUND";
  directionLabelAr?: string;
  enteredQty: number;
  factorToBase: number;
  baseQtyDelta: number;
  unitCostBase: number;
  referenceId?: string | null;
  notes?: string | null;
  createdAt: string;
  createdAtDisplay?: string;
  item?: { id: string; sku: string; imageUrl?: string | null; nameAr: string; sectorType?: string; baseUnit?: { nameAr: string } };
  warehouse?: { id: string; nameAr: string };
  enteredUnit?: { id: string; nameAr: string };
}

interface MultiUnitInventoryPanelProps {
  lang?: "ar" | "en";
  sectorFilter?: AgricultureSectorCode | "HARVEST" | "COMMERCIAL" | string;
  readOnly?: boolean;
  onRefreshState?: () => Promise<void>;
  onToast?: (msg: string) => void;
}

export function MultiUnitInventoryPanel({
  lang = "ar",
  sectorFilter,
  readOnly = false,
  onRefreshState,
  onToast,
}: MultiUnitInventoryPanelProps) {
  const isAr = lang === "ar";
  const { confirmAction, confirmDialog } = useConfirmAction(isAr ? "rtl" : "ltr");
  const notify = useCallback((msg: string) => onToast?.(msg), [onToast]);

  const [units, setUnits] = useState<UomRecord[]>([]);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseRecord[]>([]);
  const [items, setItems] = useState<InventoryItemRecord[]>([]);
  const [movements, setMovements] = useState<StockMovementRecord[]>([]);
  const [loading, setLoading] = useState(false);

  // Item Master Form State (every selector has "OTHER" custom inline option)
  const [showItemForm, setShowItemForm] = useState(false);
  const [showBulkImport, setShowBulkImport] = useState(false);
  const [showSectorCatalog, setShowSectorCatalog] = useState(false);
  const [addingCatalogSku, setAddingCatalogSku] = useState<string | null>(null);
  const [importingSectorCatalog, setImportingSectorCatalog] = useState(false);
  const [bulkImportText, setBulkImportText] = useState("");
  const [importingBulk, setImportingBulk] = useState(false);
  const [itemSectorType, setItemSectorType] = useState<string>(
    sectorFilter || "HARVEST"
  );
  const [sku, setSku] = useState("");
  const [barcode, setBarcode] = useState("");
  const [itemImageUrl, setItemImageUrl] = useState<string | null>(null);
  const [itemMediaGallery, setItemMediaGallery] = useState<ItemMediaEntry[]>([]);
  const [itemShortVideoUrl, setItemShortVideoUrl] = useState<string | null>(null);
  const [itemVideoPosterUrl, setItemVideoPosterUrl] = useState<string | null>(null);
  const [itemVideoDurationSec, setItemVideoDurationSec] = useState<number | null>(null);
  const [selectedWarehouseViewId, setSelectedWarehouseViewId] = useState<string>("ALL");
  const [nameAr, setNameAr] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [customCategoryName, setCustomCategoryName] = useState("");
  const [itemType, setItemType] = useState("STOCKABLE");
  const [customItemType, setCustomItemType] = useState("");
  const [grade, setGrade] = useState("درجة أولى");
  const [customGrade, setCustomGrade] = useState("");
  const [origin, setOrigin] = useState("محلي");
  const [customOrigin, setCustomOrigin] = useState("");
  const [producerCompany, setProducerCompany] = useState("");
  const [countryOfOrigin, setCountryOfOrigin] = useState("");
  const [productionDate, setProductionDate] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [baseUnitId, setBaseUnitId] = useState("");
  const [customBaseUnitName, setCustomBaseUnitName] = useState("");
  const [defaultWarehouseId, setDefaultWarehouseId] = useState("");
  const [customWarehouseName, setCustomWarehouseName] = useState("");
  const [openingQty, setOpeningQty] = useState("");
  const [purchasePrice, setPurchasePrice] = useState("");
  const [dispatchCost, setDispatchCost] = useState("");
  const [taxRate, setTaxRate] = useState("");
  const [wholesalePrice, setWholesalePrice] = useState("");
  const [retailPrice, setRetailPrice] = useState("");
  const [conversions, setConversions] = useState<ConversionRowDraft[]>([]);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [savingItem, setSavingItem] = useState(false);

  // Quick Multi-Unit Stock Movement State
  const [movItemId, setMovItemId] = useState("");
  const [movWarehouseId, setMovWarehouseId] = useState("");
  const [movCustomWarehouse, setMovCustomWarehouse] = useState("");
  const [movType, setMovType] = useState("PURCHASE_IN");
  const [movUnitId, setMovUnitId] = useState("");
  const [movCustomUnitLabel, setMovCustomUnitLabel] = useState("");
  const [movCustomFactor, setMovCustomFactor] = useState("1");
  const [movQty, setMovQty] = useState("");
  const [movUnitCost, setMovUnitCost] = useState("");
  const [movReference, setMovReference] = useState("");
  const [movNotes, setMovNotes] = useState("");
  const [movCostCenterId, setMovCostCenterId] = useState("");
  const [savingMov, setSavingMov] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const sectorQuery = sectorFilter ? `?sectorType=${sectorFilter}` : "";
      const movQuery = sectorFilter
        ? `/api/inventory/movements?limit=50&sectorType=${sectorFilter}`
        : "/api/inventory/movements?limit=50";
      const [uRes, cRes, wRes, iRes, mRes] = await Promise.all([
        safeFetchJson<{ units?: UomRecord[] }>("/api/inventory/uom"),
        safeFetchJson<{ categories?: CategoryRecord[] }>("/api/inventory/categories"),
        safeFetchJson<{ warehouses?: WarehouseRecord[] }>("/api/inventory/warehouses"),
        safeFetchJson<{ items?: InventoryItemRecord[] }>(`/api/inventory/items${sectorQuery}`),
        safeFetchJson<{ movements?: StockMovementRecord[] }>(movQuery),
      ]);
      if (uRes.ok && uRes.data?.units) {
        setUnits(uRes.data.units);
        if (!baseUnitId && uRes.data.units.length > 0) {
          setBaseUnitId(uRes.data.units[0].id);
        }
      }
      if (cRes.ok && cRes.data?.categories) {
        setCategories(cRes.data.categories);
        if (!categoryId && cRes.data.categories.length > 0) {
          setCategoryId(cRes.data.categories[0].id);
        }
      }
      if (wRes.ok && wRes.data?.warehouses) {
        setWarehouses(wRes.data.warehouses);
        if (!defaultWarehouseId && wRes.data.warehouses.length > 0) {
          setDefaultWarehouseId(wRes.data.warehouses[0].id);
          setMovWarehouseId(wRes.data.warehouses[0].id);
        }
      }
      if (iRes.ok && iRes.data?.items) {
        setItems(iRes.data.items);
        if (!movItemId && iRes.data.items.length > 0) {
          setMovItemId(iRes.data.items[0].id);
          setMovUnitId(iRes.data.items[0].baseUnitId);
        }
      }
      if (mRes.ok && mRes.data?.movements) {
        setMovements(mRes.data.movements);
      }
    } finally {
      setLoading(false);
    }
  }, [sectorFilter, baseUnitId, categoryId, defaultWarehouseId, movItemId]);

  const [showArchivedItems, setShowArchivedItems] = useState(false);
  const [hideTestRecords, setHideTestRecords] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");

  const handleRefresh = useCallback(async () => {
    try {
      await Promise.all([loadAll(), onRefreshState?.()]);
      setLastRefreshedAt(new Date().toISOString());
      onToast?.(isAr ? "✅ تم تحديث أصناف المخزون والأرصدة بنجاح" : "✅ Inventory items & stock refreshed");
    } catch {
      onToast?.(isAr ? "تعذر تحديث بيانات المخزون" : "Failed to refresh inventory");
    }
  }, [isAr, loadAll, onRefreshState, onToast]);

  const handleArchiveItem = useCallback(
    async (item: InventoryItemRecord) => {
      try {
        const res = await safeFetchJson<{ message?: string; error?: string }>("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityType: "InventoryItem", id: item.id, action: "ARCHIVE" }),
        });
        if (!res.ok) throw new Error(res.data?.message || res.data?.error || res.error);
        notify(res.data?.message || "تمت أرشفة الصنف بنجاح");
        await loadAll();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "تعذر أرشفة الصنف";
        notify(msg);
      }
    },
    [loadAll, notify]
  );

  const handleRestoreItem = useCallback(
    async (item: InventoryItemRecord) => {
      try {
        const res = await safeFetchJson<{ message?: string; error?: string }>("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityType: "InventoryItem", id: item.id, action: "RESTORE" }),
        });
        if (!res.ok) throw new Error(res.data?.message || res.data?.error || res.error);
        notify(res.data?.message || "تمت استعادة الصنف بنجاح");
        await loadAll();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "تعذر استعادة الصنف";
        notify(msg);
      }
    },
    [loadAll, notify]
  );

  const handleDeleteItem = useCallback(
    async (item: InventoryItemRecord, skipConfirm = false) => {
      if (!skipConfirm) {
        const ok = await confirmAction({
          title: isAr ? "تأكيد حذف / أرشفة الصنف" : "Delete / Archive Item",
          description: `هل أنت متأكد من حذف الصنف (${item.nameAr})؟ في حال وجود حركات مخزنية أو فواتير مرتبطة سيتم أرشفته آلياً حفاظاً على التاريخ المالي.`,
          confirmLabel: isAr ? "حذف / أرشفة" : "Delete / Archive",
          tone: "danger",
        });
        if (!ok) return;
      }
      try {
        const res = await safeFetchJson<{ message?: string; error?: string }>("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityType: "InventoryItem", id: item.id, action: "SAFE_DELETE" }),
        });
        if (!res.ok) throw new Error(res.data?.message || res.data?.error || res.error);
        notify(res.data?.message || "تمت العملية بنجاح");
        await loadAll();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "تعذر حذف الصنف";
        notify(msg);
      }
    },
    [confirmAction, isAr, loadAll, notify]
  );

  const [prevSectorFilter, setPrevSectorFilter] = useState(sectorFilter);
  if (prevSectorFilter !== sectorFilter) {
    setPrevSectorFilter(sectorFilter);
    if (sectorFilter) {
      setItemSectorType(sectorFilter);
    }
  }

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadAll();
    });
    return () => {
      active = false;
    };
  }, [loadAll]);

  function addConversionRow() {
    setConversions((prev) => [
      ...prev,
      {
        unitId: units[1]?.id || "OTHER",
        customUnitLabel: "",
        factorToBase: "10",
        barcode: "",
        sellPrice: "",
        isDefaultSalesUnit: false,
        isDefaultPurchaseUnit: false,
      },
    ]);
  }

  const updateLocalItemImage = useCallback((targetItemId: string, nextUrl: string | null) => {
    setItems((prev) =>
      prev.map((it) => (it.id === targetItemId ? { ...it, imageUrl: nextUrl } : it))
    );
    setMovements((prev) =>
      prev.map((m) =>
        m.item?.id === targetItemId
          ? { ...m, item: { ...m.item, imageUrl: nextUrl } }
          : m
      )
    );
  }, []);

  function openEditItemForm(item: InventoryItemRecord) {
    setEditingItemId(item.id);
    setSku(item.sku || "");
    setBarcode(item.barcode || "");
    setItemImageUrl(item.imageUrl || null);
    setItemMediaGallery(item.mediaGallery || []);
    setItemShortVideoUrl(item.shortVideoUrl || null);
    setItemVideoPosterUrl(item.videoPosterUrl || null);
    setItemVideoDurationSec(item.videoDurationSec ?? null);
    setNameAr(item.nameAr || "");
    setNameEn(item.nameEn || "");
    setItemSectorType(item.sectorType || sectorFilter || "HARVEST");
    setCategoryId(item.category?.id || categories[0]?.id || "");
    setItemType(item.itemType || "STOCKABLE");
    setGrade(item.grade || "درجة أولى");
    setOrigin(item.origin || "محلي");
    setProducerCompany(item.producerCompany || "");
    setCountryOfOrigin(item.countryOfOrigin || "");
    setProductionDate(item.productionDate || "");
    setExpiryDate(item.expiryDate || "");
    setBaseUnitId(item.baseUnitId || units[0]?.id || "");
    setDefaultWarehouseId(item.defaultWarehouse?.id || warehouses[0]?.id || "");
    setOpeningQty("");
    setPurchasePrice(item.purchasePrice ? String(item.purchasePrice) : "");
    setDispatchCost(item.dispatchCost ? String(item.dispatchCost) : "");
    setTaxRate(item.taxRate ? String(item.taxRate) : "");
    setWholesalePrice(item.wholesalePrice ? String(item.wholesalePrice) : "");
    setRetailPrice(item.retailPrice ? String(item.retailPrice) : "");
    setConversions(
      (item.conversions || []).map((c) => ({
        unitId: c.unitId,
        customUnitLabel: c.customUnitLabel || "",
        factorToBase: String(c.factorToBase || 1),
        barcode: "",
        sellPrice: c.sellPrice ? String(c.sellPrice) : "",
        isDefaultSalesUnit: false,
        isDefaultPurchaseUnit: false,
      }))
    );
    setShowItemForm(true);
  }


  const activeAgriSectorCode =
    sectorFilter && sectorFilter in RICH_SECTOR_CATALOG ? sectorFilter : "QAT";
  const activeSectorCatalogPresets =
    RICH_SECTOR_CATALOG[activeAgriSectorCode] || RICH_SECTOR_CATALOG.QAT;
  const activeSectorProfile =
    AGRICULTURE_SECTOR_PROFILES[activeAgriSectorCode as keyof typeof AGRICULTURE_SECTOR_PROFILES];

  async function createItemFromSectorPreset(preset: SectorRichCatalogPreset) {
    const matchedCat =
      categories.find((c) => c.code === `SEC_${activeAgriSectorCode}`) ||
      categories.find((c) => c.code === "AGRICULTURAL") ||
      categories[0];
    const matchedWh =
      warehouses.find((w) => w.code === `WH-SEC-${activeAgriSectorCode}`) ||
      warehouses.find((w) => w.code === "WH-MAIN" || w.code === "MAIN" || w.isDefault) ||
      warehouses[0];
    const matchedUnit =
      units.find((u) => u.code?.toUpperCase() === preset.unitCodeHint.toUpperCase()) ||
      units[0];
    if (!matchedUnit || !matchedWh) {
      notify("تعذر تحديد وحدة القياس أو المستودع الافتراضي");
      return false;
    }

    const res = await safeFetchJson<{ success?: boolean; error?: string }>("/api/inventory/items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sku: preset.sku,
        nameAr: preset.nameAr,
        nameEn: preset.nameEn,
        sectorType: activeAgriSectorCode,
        categoryId: matchedCat?.id || "OTHER",
        customCategoryName: matchedCat ? undefined : activeSectorProfile?.arName || "منتجات زراعية",
        itemType: "STOCKABLE",
        grade: preset.grade,
        origin: preset.origin,
        baseUnitId: matchedUnit.id,
        defaultWarehouseId: matchedWh.id,
        openingQty: 0,
        purchasePrice: 0,
        wholesalePrice: 0,
        retailPrice: 0,
        conversions: [],
      }),
    });
    if (!res.ok) {
      notify(res.data?.error || `تعذر إضافة الصنف: ${preset.nameAr}`);
      return false;
    }
    return true;
  }

  async function handleQuickAddCatalogItem(preset: SectorRichCatalogPreset) {
    setAddingCatalogSku(preset.sku);
    try {
      const ok = await createItemFromSectorPreset(preset);
      if (ok) {
        notify(`تمت إضافة "${preset.nameAr}" إلى قطاع ${activeSectorProfile?.arName || activeAgriSectorCode}`);
        await loadAll();
        await onRefreshState?.();
      }
    } finally {
      setAddingCatalogSku(null);
    }
  }

  async function handleImportFullSectorCatalog() {
    setImportingSectorCatalog(true);
    try {
      let addedCount = 0;
      for (const preset of activeSectorCatalogPresets) {
        const ok = await createItemFromSectorPreset(preset);
        if (ok) addedCount += 1;
      }
      notify(`تمت إضافة ${addedCount} أصناف من كتالوج ${activeSectorProfile?.arName || activeAgriSectorCode}`);
      await loadAll();
      await onRefreshState?.();
    } finally {
      setImportingSectorCatalog(false);
    }
  }

  async function handleSaveItem(e: React.FormEvent) {
    e.preventDefault();
    if (!nameAr.trim()) return;
    setSavingItem(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; error?: string }>("/api/inventory/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(editingItemId ? { id: editingItemId } : {}),
          sku: sku.trim() || undefined,
          barcode: barcode.trim() || undefined,
          imageUrl: itemImageUrl,
          mediaGallery: itemMediaGallery,
          shortVideoUrl: itemShortVideoUrl,
          videoPosterUrl: itemVideoPosterUrl,
          videoDurationSec: itemVideoDurationSec,
          nameAr: nameAr.trim(),
          nameEn: nameEn.trim() || nameAr.trim(),
          sectorType: sectorFilter || itemSectorType,
          categoryId,
          customCategoryName: categoryId === "OTHER" ? customCategoryName.trim() : undefined,
          itemType,
          customItemType: itemType === "OTHER" ? customItemType.trim() : undefined,
          grade,
          customGrade: grade === "OTHER" ? customGrade.trim() : undefined,
          origin,
          customOrigin: origin === "OTHER" ? customOrigin.trim() : undefined,
          producerCompany: producerCompany.trim() || undefined,
          countryOfOrigin: countryOfOrigin.trim() || undefined,
          productionDate: productionDate.trim() || undefined,
          expiryDate: expiryDate.trim() || undefined,
          baseUnitId,
          customBaseUnitName: baseUnitId === "OTHER" ? customBaseUnitName.trim() : undefined,
          defaultWarehouseId,
          customWarehouseName: defaultWarehouseId === "OTHER" ? customWarehouseName.trim() : undefined,
          openingQty: Number(openingQty) || 0,
          purchasePrice: Number(purchasePrice) || 0,
          dispatchCost: Number(dispatchCost) || 0,
          taxRate: Number(taxRate) || 0,
          wholesalePrice: Number(wholesalePrice) || 0,
          retailPrice: Number(retailPrice) || 0,
          conversions: conversions.map((c) => ({
            unitId: c.unitId,
            customUnitLabel: c.unitId === "OTHER" ? c.customUnitLabel.trim() : undefined,
            factorToBase: Number(c.factorToBase) || 1,
            barcode: c.barcode.trim() || undefined,
            sellPrice: c.sellPrice ? Number(c.sellPrice) : undefined,
            isDefaultSalesUnit: c.isDefaultSalesUnit,
            isDefaultPurchaseUnit: c.isDefaultPurchaseUnit,
          })),
        }),
      });
      if (!res.ok || !res.data?.success) {
        notify(res.data?.error || (isAr ? "تعذر حفظ بطاقة الصنف" : "Failed to save item"));
        return;
      }
      notify(isAr ? "تم حفظ بطاقة الصنف والوحدات المتعددة بنجاح" : "Item & multi-unit conversions saved");
      setSku("");
      setBarcode("");
      setItemImageUrl(null);
      setItemMediaGallery([]);
      setItemShortVideoUrl(null);
      setItemVideoPosterUrl(null);
      setItemVideoDurationSec(null);
      setNameAr("");
      setNameEn("");
      setCustomCategoryName("");
      setCustomBaseUnitName("");
      setCustomWarehouseName("");
      setCustomItemType("");
      setCustomGrade("");
      setCustomOrigin("");
      setProducerCompany("");
      setCountryOfOrigin("");
      setProductionDate("");
      setExpiryDate("");
      setOpeningQty("");
      setPurchasePrice("");
      setDispatchCost("");
      setTaxRate("");
      setWholesalePrice("");
      setRetailPrice("");
      setConversions([]);
      setEditingItemId(null);
      setShowItemForm(false);
      await loadAll();
    } finally {
      setSavingItem(false);
    }
  }

  async function handleBulkImportSubmit(e: React.FormEvent) {
    e.preventDefault();
    const rawLines = bulkImportText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (rawLines.length === 0) return;

    const rows = rawLines
      .map((line) => {
        const parts = line.split(/[,;\t|]+/).map((p) => p.trim());
        const name = parts[0] || "";
        if (!name || name === "الاسم" || name.toLowerCase() === "name") return null;
        return {
          nameAr: name,
          sku: parts[1] || undefined,
          producerCompany: parts[2] || undefined,
          countryOfOrigin: parts[3] || undefined,
          productionDate: parts[4] || undefined,
          expiryDate: parts[5] || undefined,
          unitLabel: parts[6] || "علاقية",
          categoryLabel: parts[7] || undefined,
          openingQty: Number(parts[8] || 0),
          purchasePrice: Number(parts[9] || 0),
          dispatchCost: Number(parts[10] || 0),
          taxRate: Number(parts[11] || 0),
          wholesalePrice: Number(parts[12] || 0),
          retailPrice: Number(parts[13] || parts[12] || 0),
          gallery_urls: parts[14] || undefined,
          short_video_url: parts[15] || undefined,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    if (rows.length === 0) {
      notify(isAr ? "لم يتم العثور على صفوف صالحة للاستيراد" : "No valid rows found");
      return;
    }

    setImportingBulk(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; importedCount?: number; message?: string; error?: string }>(
        "/api/inventory/items",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "BULK_IMPORT_ITEMS",
            sectorType: sectorFilter || itemSectorType,
            rows,
          }),
        }
      );
      if (!res.ok || !res.data?.success) {
        notify(res.data?.error || (isAr ? "تعذر الاستيراد الجماعي" : "Bulk import failed"));
        return;
      }
      notify(res.data.message || `✅ تم استيراد ${res.data.importedCount ?? rows.length} صنفاً`);
      setBulkImportText("");
      setShowBulkImport(false);
      await loadAll();
    } finally {
      setImportingBulk(false);
    }
  }

  const activeMovItem = items.find((i) => i.id === movItemId);
  const resolvedFactor = (() => {
    if (!activeMovItem) return 1;
    if (movUnitId === "OTHER") return Math.max(0.0001, Number(movCustomFactor) || 1);
    if (!movUnitId || movUnitId === activeMovItem.baseUnitId) return 1;
    const conv = activeMovItem.conversions?.find((c) => c.unitId === movUnitId);
    return conv?.factorToBase || 1;
  })();
  const previewBaseQty = Math.round(((Number(movQty) || 0) * resolvedFactor + Number.EPSILON) * 10000) / 10000;

  async function handleRecordMovement(e: React.FormEvent) {
    e.preventDefault();
    if (!movItemId) return;
    setSavingMov(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        compoundBreakdown?: string;
        warning?: string;
        error?: string;
      }>("/api/inventory/movements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemId: movItemId,
          warehouseId: movWarehouseId,
          customWarehouseName: movWarehouseId === "OTHER" ? movCustomWarehouse.trim() : undefined,
          movementType: movType,
          enteredUnitId: movUnitId || activeMovItem?.baseUnitId,
          customUnitLabel: movUnitId === "OTHER" ? movCustomUnitLabel.trim() : undefined,
          factorToBase: resolvedFactor,
          enteredQty: Number(movQty) || 0,
          unitCost: Number(movUnitCost) || 0,
          referenceType: "MANUAL",
          referenceId: movReference.trim() || undefined,
          notes: movNotes.trim() || undefined,
          costCenterId: movCostCenterId || undefined,
        }),
      });
      if (!res.ok || !res.data?.success) {
        notify(res.data?.error || (isAr ? "تعذر تسجيل الحركة المخزنية" : "Failed to record movement"));
        return;
      }
      notify(
        res.data.warning ||
        (isAr
          ? `تم تسجيل الحركة المخزنية • الرصيد المركب: ${res.data.compoundBreakdown || ""}`
          : `Movement recorded • Stock: ${res.data.compoundBreakdown || ""}`)
      );
      setMovQty("1");
      setMovReference("");
      setMovNotes("");
      await loadAll();
    } finally {
      setSavingMov(false);
    }
  }

  return (
    <div className="space-y-4 text-xs">
      {/* Header */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <Boxes className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-black">
                {isAr ? "بطاقات الأصناف والمخزون متعدد الوحدات" : "Item Master Data & Multi-Unit Inventory"}
              </h3>
              <p className="text-[11px] text-slate-500">
                {isAr
                  ? "إدارة الأصناف ومعاملات التحويل (كرتون / ربطة / حبة / أخرى مخصصة) مع الرصيد المركب"
                  : "Manage items, multi-unit conversion factors (with universal Other/Custom option), & compound stock"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {lastRefreshedAt && (
              <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">
                {formatRefreshTimestamp(lastRefreshedAt, isAr ? "ar" : "en")}
              </span>
            )}
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={loading}
              className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>{isAr ? "تحديث" : "Refresh"}</span>
            </button>
            {!readOnly && (
              <button
                type="button"
                onClick={() => {
                  setEditingItemId(null);
                  setItemImageUrl(null);
      setItemMediaGallery([]);
      setItemShortVideoUrl(null);
      setItemVideoPosterUrl(null);
      setItemVideoDurationSec(null);
                  setShowItemForm((v) => !v);
                }}
                className="px-3.5 py-1.5 rounded-xl accent-bg font-black inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isAr ? "+ إضافة بطاقة صنف" : "+ Add Item Master"}</span>
              </button>
            )}
            <ActionOverflowMenu
              testId="inventory-items-overflow"
              label={isAr ? "خيارات الأصناف" : "Inventory Options"}
              size="sm"
              items={[
                {
                  id: "toggle-archived",
                  label: showArchivedItems
                    ? isAr
                      ? "إخفاء الأصناف المؤرشفة"
                      : "Hide Archived Items"
                    : isAr
                      ? "إظهار الأصناف المؤرشفة"
                      : "Show Archived Items",
                  icon: <Archive className="w-3.5 h-3.5" />,
                  onClick: () => setShowArchivedItems((p) => !p),
                },
                {
                  id: "toggle-test",
                  label: hideTestRecords
                    ? isAr
                      ? "إظهار الأصناف التجريبية"
                      : "Show Test Items"
                    : isAr
                      ? "إخفاء الأصناف التجريبية"
                      : "Hide Test Items",
                  onClick: () => setHideTestRecords((p) => !p),
                },
                {
                  id: "refresh",
                  label: isAr ? "إعادة تحميل المخزون" : "Reload Stock",
                  icon: <RefreshCw className="w-3.5 h-3.5" />,
                  onClick: () => void handleRefresh(),
                },
              ]}
            />
            {!readOnly && (
              <>
                <button
                  type="button"
                  data-testid="inventory-sector-catalog-toggle"
                  onClick={() => setShowSectorCatalog((p) => !p)}
                  className="px-2.5 py-1.5 rounded-lg border border-emerald-500 text-emerald-700 dark:text-emerald-300 font-bold text-xs inline-flex items-center gap-1"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>{isAr ? "كتالوج القطاع الجاهز" : "Sector Rich Catalog"}</span>
                </button>
                <button
                  type="button"
                  data-testid="inventory-bulk-import-toggle"
                  onClick={() => setShowBulkImport((p) => !p)}
                  className="px-2.5 py-1.5 rounded-lg border border-indigo-400 text-indigo-700 dark:text-indigo-300 font-bold text-xs inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{isAr ? "استيراد جماعي للأصناف" : "Bulk Import Items"}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Rich Per-Sector Starter Catalog */}
        {showSectorCatalog && !readOnly && (
          <div className="p-4 rounded-xl bg-emerald-50/40 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-extrabold text-emerald-900 dark:text-emerald-100">
                  {isAr
                    ? `كتالوج الأصناف الجاهز — ${activeSectorProfile?.arName || activeAgriSectorCode}`
                    : `Rich Catalog — ${activeSectorProfile?.enName || activeAgriSectorCode}`}
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-300">
                  {isAr
                    ? `إضافة سريعة لأصناف القطاع إلى المستودع WH-SEC-${activeAgriSectorCode} ومركز التكلفة CC-SEC-${activeAgriSectorCode} إلى جانب بطاقة الصنف المخصصة`
                    : `Quick-add curated items into WH-SEC-${activeAgriSectorCode} alongside custom item cards`}
                </div>
              </div>
              <button
                type="button"
                disabled={importingSectorCatalog}
                onClick={() => void handleImportFullSectorCatalog()}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold disabled:opacity-50"
              >
                {importingSectorCatalog
                  ? isAr ? "جاري الاستيراد..." : "Importing..."
                  : isAr ? "استيراد كامل كتالوج القطاع" : "Import Sector Catalog"}
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {activeSectorCatalogPresets.map((preset) => {
                const alreadyExists = items.some(
                  (it) => it.sku?.toUpperCase() === preset.sku.toUpperCase() || it.nameAr === preset.nameAr
                );
                return (
                  <div
                    key={preset.sku}
                    className="rounded-xl border border-emerald-200/90 dark:border-emerald-800/70 bg-white/80 dark:bg-slate-900/60 p-3 flex flex-col justify-between gap-2"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-extrabold text-xs text-slate-900 dark:text-slate-100">
                          {isAr ? preset.nameAr : preset.nameEn}
                        </span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                          {preset.sku}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 flex flex-wrap gap-2">
                        <span>{preset.grade}</span>
                        <span>•</span>
                        <span>{preset.origin}</span>
                        <span>•</span>
                        <span>{preset.unitCodeHint}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={addingCatalogSku === preset.sku || alreadyExists}
                      onClick={() => void handleQuickAddCatalogItem(preset)}
                      className="w-full py-1.5 px-2.5 rounded-lg text-xs font-bold border border-emerald-500 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 disabled:opacity-50"
                    >
                      {alreadyExists
                        ? isAr ? "مضاف في القطاع" : "Added in Sector"
                        : addingCatalogSku === preset.sku
                        ? isAr ? "جاري الإضافة..." : "Adding..."
                        : isAr ? "+ إضافة للقطاع" : "+ Add to Sector"}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Bulk Items Import Drawer (CSV / Tab / Pipe Paste) */}
        {showBulkImport && !readOnly && (
          <form
            onSubmit={handleBulkImportSubmit}
            className="p-4 rounded-xl bg-indigo-50/40 dark:bg-indigo-950/20 border border-indigo-200 dark:border-indigo-800 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-extrabold text-indigo-800 dark:text-indigo-200">
                {isAr
                  ? "استيراد جماعي للأصناف والكميات والأسعار (سطر لكل صنف)"
                  : "Bulk Item Import (One row per line)"}
              </div>
              <span className="text-[11px] text-slate-500">
                {isAr
                  ? "الصيغة: الاسم، SKU، الشركة المنتجة، بلد المنشأ، تاريخ الإنتاج، تاريخ الانتهاء، الوحدة، التصنيف، الكمية، سعر الشراء، تكلفة التوصيل، الضريبة %، سعر الجملة، سعر التجزئة • اختياري: gallery_urls، short_video_url"
                  : "Format: Name, SKU, Producer, Country, ProdDate, ExpDate, Unit, Category, Qty, PurchasePrice, DispatchCost, Tax%, Wholesale, Retail • Optional: gallery_urls, short_video_url"}
              </span>
            </div>
            <textarea
              rows={4}
              value={bulkImportText}
              onChange={(e) => setBulkImportText(e.target.value)}
              placeholder={
                isAr
                  ? "أرز بسمتي 10 كجم, RICE-10, شركة الأرز, الهند, 2026-01-10, 2027-01-10, كيس 10 كجم, مواد غذائية, 50, 7500, 300, 5, 8800, 9200"
                  : "Basmati Rice 10kg, RICE-10, Rice Co, India, 2026-01-10, 2027-01-10, Bag 10kg, Food, 50, 7500, 300, 5, 8800, 9200"
              }
              className="w-full rounded-xl border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 p-2.5 font-mono text-[11px]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBulkImport(false)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold"
              >
                {isAr ? "إلغاء" : "Cancel"}
              </button>
              <button
                type="submit"
                disabled={importingBulk}
                data-testid="inventory-bulk-import-submit"
                className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-black disabled:opacity-50"
              >
                {importingBulk
                  ? isAr
                    ? "جاري الاستيراد..."
                    : "Importing..."
                  : isAr
                    ? "اعتماد الاستيراد الجماعي"
                    : "Run Bulk Import"}
              </button>
            </div>
            <SkuMediaBatchMatcher
              items={items.map((it) => ({ id: it.id, sku: it.sku, nameAr: it.nameAr }))}
              lang={lang}
              onUploaded={() => void loadAll()}
            />
          </form>
        )}

        {/* Item Master Creation Form */}
        {showItemForm && !readOnly && (
          <form
            onSubmit={handleSaveItem}
            className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3"
          >
            <div className="font-extrabold text-slate-700 dark:text-slate-200">
              {editingItemId
                ? isAr
                  ? "تعديل بطاقة الصنف والبيانات التجارية"
                  : "Edit Item Master Card"
                : isAr
                  ? "بطاقة صنف جديدة (تدعم خيار أخرى / مخصص في كل الحقول)"
                  : "New Item Master (Universal Other / Custom Support)"}
            </div>

            <div className="flex flex-wrap items-center gap-3 p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
              <ItemMediaControl
                size="lg"
                isAr={isAr}
                canUpload={!readOnly}
                inventoryItemId={editingItemId}
                imageUrl={itemImageUrl}
                sku={sku || undefined}
                itemName={nameAr || nameEn || (isAr ? "صنف جديد" : "New Item")}
                gradeLabel={grade === "OTHER" ? customGrade : grade}
                originLabel={countryOfOrigin || (origin === "OTHER" ? customOrigin : origin)}
                onImageChange={(nextUrl) => {
                  setItemImageUrl(nextUrl);
                  if (editingItemId) updateLocalItemImage(editingItemId, nextUrl);
                }}
                onToast={onToast}
              />
              <div className="space-y-1 min-w-0 flex-1">
                <div className="font-extrabold text-slate-800 dark:text-slate-100">
                  {isAr ? "صورة الصنف الرسمية (عرض، تكبير، تنزيل، وتحديث)" : "Item Product Image (View, Zoom, Download & Upload)"}
                </div>
                <p className="text-[11px] text-slate-500">
                  {isAr
                    ? "انقر على المربع أو اسحب وأفلت صورة (PNG / JPG / WEBP حتى 5MB). تُحفظ الصورة تلقائياً وتظهر في المستودعات والمخزون وبوابة العملاء."
                    : "Click or drag & drop a PNG/JPG/WEBP photo (up to 5MB). Synced across Warehouses, Inventory, and Client Portal."}
                </p>
              </div>
              <div className="w-full">
                <ItemMediaManager
                  itemId={editingItemId}
                  scopeKey={sku || "item"}
                  imageUrl={itemImageUrl}
                  mediaGallery={itemMediaGallery}
                  shortVideoUrl={itemShortVideoUrl}
                  videoPosterUrl={itemVideoPosterUrl}
                  videoDurationSec={itemVideoDurationSec}
                  lang={lang}
                  onChange={(next) => {
                    setItemImageUrl(next.imageUrl);
                    setItemMediaGallery(next.mediaGallery);
                    setItemShortVideoUrl(next.shortVideoUrl);
                    setItemVideoPosterUrl(next.videoPosterUrl);
                    setItemVideoDurationSec(next.videoDurationSec);
                    if (editingItemId) {
                      setItems((prev) =>
                        prev.map((x) =>
                          x.id === editingItemId
                            ? {
                                ...x,
                                imageUrl: next.imageUrl,
                                mediaGallery: next.mediaGallery,
                                shortVideoUrl: next.shortVideoUrl,
                                videoPosterUrl: next.videoPosterUrl,
                                videoDurationSec: next.videoDurationSec,
                              }
                            : x
                        )
                      );
                    }
                  }}
                  onToast={onToast}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                type="text"
                required
                value={nameAr}
                onChange={(e) => setNameAr(e.target.value)}
                placeholder={isAr ? "اسم الصنف بالعربية *" : "Item Name (AR) *"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
              />
              <input
                type="text"
                value={nameEn}
                onChange={(e) => setNameEn(e.target.value)}
                placeholder={isAr ? "الاسم بالإنجليزية" : "Item Name (EN)"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2"
              />
              <input
                type="text"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                placeholder={isAr ? "رمز الصنف SKU (تلقائي إذا فارغ)" : "SKU (Auto if empty)"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
              />
              <input
                type="text"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder={isAr ? "الباركود" : "Barcode"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
              />
            </div>

            {/* Commercial & Expiry Metadata + Cost/Tax/Opening Inputs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {!sectorFilter && (
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-0.5">
                    {isAr ? "القطاع" : "Sector"}
                  </label>
                  <select
                    value={itemSectorType}
                    onChange={(e) => setItemSectorType(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                  >
                    <option value="HARVEST">{isAr ? "القطاع الزراعي العام" : "General Agricultural"}</option>
                    {AGRICULTURE_SECTOR_CODES.map((sec) => (
                      <option key={sec} value={sec}>
                        {isAr ? AGRICULTURE_SECTOR_PROFILES[sec].arName : AGRICULTURE_SECTOR_PROFILES[sec].enName}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "الشركة المنتجة" : "Producer Company"}
                </label>
                <input
                  type="text"
                  value={producerCompany}
                  onChange={(e) => setProducerCompany(e.target.value)}
                  placeholder={isAr ? "اسم الشركة المصنعة / المنتجة" : "Producer / Brand"}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "بلد المنشأ" : "Country of Origin"}
                </label>
                <input
                  type="text"
                  value={countryOfOrigin}
                  onChange={(e) => setCountryOfOrigin(e.target.value)}
                  placeholder={isAr ? "اليمن / السعودية / الهند..." : "Country"}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "تاريخ الإنتاج" : "Production Date"}
                </label>
                <input
                  type="date"
                  value={productionDate}
                  onChange={(e) => setProductionDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "تاريخ الانتهاء" : "Expiry Date"}
                </label>
                <input
                  type="date"
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "الكمية الافتتاحية" : "Opening Qty"}
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={openingQty}
                  onChange={(e) => setOpeningQty(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "تكلفة الشحن / الترحيل" : "Dispatch Cost"}
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={dispatchCost}
                  onChange={(e) => setDispatchCost(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "نسبة الضريبة %" : "Tax Rate %"}
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  max="100"
                  value={taxRate}
                  onChange={(e) => setTaxRate(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
                />
              </div>
            </div>

            {/* Universal "Other / Custom" Lookup Selectors */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {/* Category */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500">{isAr ? "التصنيف (Category)" : "Category"}</label>
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.nameAr}</option>
                  ))}
                  <option value="OTHER">{isAr ? "➕ أخرى / مخصص (Other)" : "➕ Other / Custom"}</option>
                </select>
                {categoryId === "OTHER" && (
                  <input
                    type="text"
                    required
                    value={customCategoryName}
                    onChange={(e) => setCustomCategoryName(e.target.value)}
                    placeholder={isAr ? "اكتب اسم التصنيف المخصص..." : "Custom category name..."}
                    className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                )}
              </div>

              {/* Item Type */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500">{isAr ? "نوع الصنف (Item Type)" : "Item Type"}</label>
                <select
                  value={itemType}
                  onChange={(e) => setItemType(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  <option value="STOCKABLE">{isAr ? "مخزني (Stockable)" : "Stockable"}</option>
                  <option value="CONSUMABLE">{isAr ? "استهلاكي (Consumable)" : "Consumable"}</option>
                  <option value="SERVICE">{isAr ? "خدمي (Service)" : "Service"}</option>
                  <option value="OTHER">{isAr ? "➕ أخرى / مخصص (Other)" : "➕ Other / Custom"}</option>
                </select>
                {itemType === "OTHER" && (
                  <input
                    type="text"
                    required
                    value={customItemType}
                    onChange={(e) => setCustomItemType(e.target.value)}
                    placeholder={isAr ? "اكتب نوع الصنف المخصص..." : "Custom item type..."}
                    className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                )}
              </div>

              {/* Base Unit */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500">{isAr ? "الوحدة الأساسية (Base UOM)" : "Base Unit"}</label>
                <select
                  value={baseUnitId}
                  onChange={(e) => setBaseUnitId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>{u.nameAr} ({u.code})</option>
                  ))}
                  <option value="OTHER">{isAr ? "➕ وحدة أخرى مخصصة (Other)" : "➕ Other / Custom Unit"}</option>
                </select>
                {baseUnitId === "OTHER" && (
                  <input
                    type="text"
                    required
                    value={customBaseUnitName}
                    onChange={(e) => setCustomBaseUnitName(e.target.value)}
                    placeholder={isAr ? "اكتب اسم الوحدة الأساسية (مثلاً: قدح، جالون)..." : "Custom base unit..."}
                    className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                )}
              </div>

              {/* Grade */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500">{isAr ? "الدرجة / الجودة (Grade)" : "Grade"}</label>
                <select
                  value={grade}
                  onChange={(e) => setGrade(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  <option value="درجة أولى">درجة أولى (Grade 1)</option>
                  <option value="درجة ثانية">درجة ثانية (Grade 2)</option>
                  <option value="روس">روس (Premium)</option>
                  <option value="OTHER">{isAr ? "➕ أخرى / مخصص (Other)" : "➕ Other / Custom"}</option>
                </select>
                {grade === "OTHER" && (
                  <input
                    type="text"
                    required
                    value={customGrade}
                    onChange={(e) => setCustomGrade(e.target.value)}
                    placeholder={isAr ? "اكتب الدرجة المخصصة..." : "Custom grade..."}
                    className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                )}
              </div>

              {/* Origin */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500">{isAr ? "المصدر / المنشأ (Origin)" : "Origin"}</label>
                <select
                  value={origin}
                  onChange={(e) => setOrigin(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  <option value="محلي">محلي (Local)</option>
                  <option value="مستورد">مستورد (Imported)</option>
                  <option value="OTHER">{isAr ? "➕ أخرى / مخصص (Other)" : "➕ Other / Custom"}</option>
                </select>
                {origin === "OTHER" && (
                  <input
                    type="text"
                    required
                    value={customOrigin}
                    onChange={(e) => setCustomOrigin(e.target.value)}
                    placeholder={isAr ? "اكتب المصدر المخصص..." : "Custom origin..."}
                    className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                )}
              </div>

              {/* Default Warehouse */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500">{isAr ? "المستودع الافتراضي" : "Default Warehouse"}</label>
                <select
                  value={defaultWarehouseId}
                  onChange={(e) => setDefaultWarehouseId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>{w.nameAr}</option>
                  ))}
                  <option value="OTHER">{isAr ? "➕ مستودع آخر مخصص (Other)" : "➕ Other / Custom Warehouse"}</option>
                </select>
                {defaultWarehouseId === "OTHER" && (
                  <input
                    type="text"
                    required
                    value={customWarehouseName}
                    onChange={(e) => setCustomWarehouseName(e.target.value)}
                    placeholder={isAr ? "اكتب اسم المستودع الجديد..." : "New warehouse name..."}
                    className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                )}
              </div>
            </div>

            {/* Pricing Tiers */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-500">{isAr ? "سعر الشراء (للوحدة الأساسية)" : "Purchase Price"}</span>
                <input
                  type="number"
                  step="any"
                  value={purchasePrice}
                  onChange={(e) => setPurchasePrice(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-500">{isAr ? "سعر الجملة" : "Wholesale Price"}</span>
                <input
                  type="number"
                  step="any"
                  value={wholesalePrice}
                  onChange={(e) => setWholesalePrice(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-500">{isAr ? "سعر التجزئة" : "Retail Price"}</span>
                <input
                  type="number"
                  step="any"
                  value={retailPrice}
                  onChange={(e) => setRetailPrice(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono"
                />
              </label>
            </div>

            {/* Interactive Multi-Unit Conversion Table */}
            <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-extrabold inline-flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-emerald-600" />
                  <span>{isAr ? "الوحدات المتعددة ومعاملات التحويل (مثال: 1 كرتون = 240 حبة)" : "Multi-Unit Conversions (e.g. 1 Carton = 240 Pieces)"}</span>
                </span>
                <button
                  type="button"
                  onClick={addConversionRow}
                  className="px-2.5 py-1 rounded-lg border border-emerald-400 text-emerald-700 dark:text-emerald-300 font-bold inline-flex items-center gap-1"
                >
                  <Plus className="w-3 h-3" />
                  <span>{isAr ? "إضافة وحدة تحويل" : "Add Unit Tier"}</span>
                </button>
              </div>

              {conversions.map((row, idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 items-center pt-1">
                  <select
                    value={row.unitId}
                    onChange={(e) => {
                      const next = [...conversions];
                      next[idx].unitId = e.target.value;
                      setConversions(next);
                    }}
                    className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                  >
                    {units.map((u) => (
                      <option key={u.id} value={u.id}>{u.nameAr}</option>
                    ))}
                    <option value="OTHER">{isAr ? "➕ وحدة أخرى مخصصة" : "➕ Other / Custom Unit"}</option>
                  </select>

                  {row.unitId === "OTHER" ? (
                    <input
                      type="text"
                      required
                      value={row.customUnitLabel}
                      onChange={(e) => {
                        const next = [...conversions];
                        next[idx].customUnitLabel = e.target.value;
                        setConversions(next);
                      }}
                      placeholder={isAr ? "اسم الوحدة المخصصة..." : "Custom unit label..."}
                      className="rounded-lg border border-indigo-400 bg-transparent px-2 py-1.5"
                    />
                  ) : (
                    <input
                      type="text"
                      value={row.barcode}
                      onChange={(e) => {
                        const next = [...conversions];
                        next[idx].barcode = e.target.value;
                        setConversions(next);
                      }}
                      placeholder={isAr ? "باركود الوحدة" : "Unit Barcode"}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
                    />
                  )}

                  <input
                    type="number"
                    step="any"
                    min="0.0001"
                    required
                    value={row.factorToBase}
                    onChange={(e) => {
                      const next = [...conversions];
                      next[idx].factorToBase = e.target.value;
                      setConversions(next);
                    }}
                    placeholder={isAr ? "المعامل للوحدة الأساسية *" : "Factor to Base *"}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono font-bold"
                  />

                  <input
                    type="number"
                    step="any"
                    value={row.sellPrice}
                    onChange={(e) => {
                      const next = [...conversions];
                      next[idx].sellPrice = e.target.value;
                      setConversions(next);
                    }}
                    placeholder={isAr ? "سعر بيع الوحدة" : "Unit Sell Price"}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
                  />

                  <button
                    type="button"
                    onClick={() => setConversions((prev) => prev.filter((_, i) => i !== idx))}
                    className="px-2 py-1.5 rounded-lg border border-rose-300 text-rose-600 font-bold inline-flex items-center justify-center gap-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{isAr ? "حذف" : "Remove"}</span>
                  </button>
                </div>
              ))}
            </div>

            {/* Live Landed Cost & Totals Summary (P × Q) */}
            {(Number(purchasePrice) > 0 || Number(dispatchCost) > 0 || Number(taxRate) > 0) && (() => {
              const p = Number(purchasePrice) || 0;
              const d = Number(dispatchCost) || 0;
              const t = Number(taxRate) || 0;
              const landedUnit = Math.round((p + d + (p * t) / 100) * 100) / 100;
              const qty = Number(openingQty) || 0;
              const lineTotal = Math.round(landedUnit * qty * 100) / 100;
              return (
                <div className="p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold">
                  <span>
                    {isAr ? "التكلفة الإجمالية للوحدة (شراء + شحن + ضريبة):" : "Landed Unit Cost:"}{" "}
                    <strong className="font-mono text-emerald-700 dark:text-emerald-300">{fmtNum(landedUnit)}</strong>
                  </span>
                  {qty > 0 && (
                    <span>
                      {isAr ? "إجمالي قيمة الكمية (P × Q):" : "Total Value (P × Q):"}{" "}
                      <strong className="font-mono text-emerald-700 dark:text-emerald-300">{fmtNum(lineTotal)}</strong>
                    </span>
                  )}
                </div>
              );
            })()}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditingItemId(null);
                  setShowItemForm(false);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold"
              >
                {isAr ? "إلغاء" : "Cancel"}
              </button>
              <button
                type="submit"
                disabled={savingItem}
                className="px-4 py-1.5 rounded-lg accent-bg font-black disabled:opacity-50"
              >
                {savingItem ? (isAr ? "جاري الحفظ..." : "Saving...") : isAr ? "حفظ بطاقة الصنف" : "Save Item"}
              </button>
            </div>
          </form>
        )}

        {/* Inbound & Outbound Stock Movements Ledger (الوارد والصادر) */}
        <div
          data-testid="inventory-movements-ledger"
          className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-extrabold inline-flex items-center gap-1.5 text-slate-800 dark:text-slate-100">
              <ArrowDownUp className="w-4 h-4 text-emerald-600" />
              <span>{isAr ? `سجل حركات الوارد والصادر (${movements.length})` : `Inbound & Outbound Movements (${movements.length})`}</span>
            </span>
            <span className="text-[11px] text-slate-500">
              {isAr ? "التاريخ والوقت بنمط يوم / شهر / سنة — س:د" : "Timestamps in dd / mm / yyyy — HH:mm"}
            </span>
          </div>
          {movements.length === 0 ? (
            <div className="text-center py-4 text-slate-500 text-[11px]">
              {isAr ? "لا توجد حركات وارد أو صادر مسجلة في هذا القطاع بعد." : "No inbound/outbound movements yet."}
            </div>
          ) : (
            <div className="overflow-x-auto max-h-64">
              <table className="w-full text-[11px] border-collapse">
                <thead>
                  <tr className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    <th className="p-2 text-right font-bold">{isAr ? "التاريخ والوقت" : "Date & Time"}</th>
                    <th className="p-2 text-right font-bold">{isAr ? "الحركة" : "Type"}</th>
                    <th className="p-2 text-right font-bold">{isAr ? "الصنف" : "Item"}</th>
                    <th className="p-2 text-right font-bold">{isAr ? "المستودع" : "Warehouse"}</th>
                    <th className="p-2 text-right font-bold">{isAr ? "الكمية" : "Qty"}</th>
                    <th className="p-2 text-right font-bold">{isAr ? "ملاحظات" : "Notes"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {movements.map((m) => {
                    const isInbound = m.direction === "INBOUND" || Number(m.baseQtyDelta) >= 0;
                    const stamp = m.createdAtDisplay || formatIsoToDmyTime(m.createdAt);
                    return (
                      <tr key={m.id}>
                        <td className="p-2 font-mono whitespace-nowrap">
                          <bdi dir="ltr">{stamp}</bdi>
                        </td>
                        <td className="p-2 whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded-full font-extrabold text-[10px] ${isInbound
                              ? "bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300"
                              : "bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300"
                              }`}
                          >
                            {m.directionLabelAr || (isInbound ? "وارد (+)" : "صادر (-)")} • {m.movementType}
                          </span>
                        </td>
                        <td className="p-2 font-bold">
                          <div className="flex items-center gap-2">
                            {m.item && (
                              <ItemMediaControl
                                size="xs"
                                isAr={isAr}
                                canUpload={!readOnly}
                                inventoryItemId={m.item.id}
                                imageUrl={
                                  items.find((x) => x.id === m.item?.id)?.imageUrl ??
                                  m.item.imageUrl ??
                                  null
                                }
                                sku={m.item.sku}
                                itemName={m.item.nameAr}
                                unitLabel={m.item.baseUnit?.nameAr}
                                onImageChange={(url) => {
                                  if (m.item?.id) updateLocalItemImage(m.item.id, url);
                                }}
                                onToast={onToast}
                              />
                            )}
                            <span>{m.item?.nameAr || "—"}</span>
                          </div>
                        </td>
                        <td className="p-2 text-slate-500">
                          {m.warehouse?.nameAr || "—"}
                        </td>
                        <td className="p-2 font-mono font-bold whitespace-nowrap">
                          <bdi dir="ltr">
                            {isInbound ? "+" : "-"}
                            {fmtNum(Math.abs(Number(m.baseQtyDelta || m.enteredQty)))} {m.item?.baseUnit?.nameAr || m.enteredUnit?.nameAr || ""}
                          </bdi>
                        </td>
                        <td className="p-2 text-slate-500">
                          {m.referenceId ? (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 me-1">
                              <bdi dir="ltr">{m.referenceId}</bdi>
                            </span>
                          ) : null}
                          {m.notes || "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Quick Multi-Unit Stock Movement Bar */}
        {!readOnly && items.length > 0 && (
          <form
            onSubmit={handleRecordMovement}
            className="p-3.5 rounded-xl bg-indigo-50/40 dark:bg-indigo-950/20 border border-indigo-200 dark:border-indigo-900/50 space-y-2.5"
          >
            <div className="font-extrabold flex items-center justify-between gap-2 text-indigo-800 dark:text-indigo-200">
              <span className="inline-flex items-center gap-1.5">
                <ArrowDownUp className="w-4 h-4" />
                <span>{isAr ? "تسجيل حركة مخزنية متعددة الوحدات (توريد / صرف / تسوية)" : "Multi-Unit Stock Movement"}</span>
              </span>
              {activeMovItem && (
                <div className="inline-flex items-center gap-2">
                  <ItemMediaControl
                    size="xs"
                    isAr={isAr}
                    canUpload={!readOnly}
                    inventoryItemId={activeMovItem.id}
                    imageUrl={activeMovItem.imageUrl}
                    sku={activeMovItem.sku}
                    itemName={activeMovItem.nameAr}
                    unitLabel={activeMovItem.baseUnit?.nameAr}
                    stockLabel={activeMovItem.compoundBreakdown}
                    onImageChange={(url) => updateLocalItemImage(activeMovItem.id, url)}
                    onToast={onToast}
                  />
                  <span className="font-mono text-[11px] bg-white dark:bg-slate-900 px-2 py-0.5 rounded-lg border border-indigo-200 dark:border-indigo-800">
                    {isAr
                      ? `المعادل الأساسي: ${fmtNum(previewBaseQty)} ${activeMovItem.baseUnit?.nameAr || ""}`
                      : `Base Equivalent: ${fmtNum(previewBaseQty)} ${activeMovItem.baseUnit?.nameEn || ""}`}
                  </span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
              <div className="sm:col-span-2 lg:col-span-2 min-w-0">
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  {isAr ? "الصنف المخزني" : "Inventory Item"}
                </label>
                <select
                  dir={isAr ? "rtl" : "ltr"}
                  aria-label={isAr ? "الصنف المخزني" : "Inventory Item"}
                  title={
                    activeMovItem
                      ? `${activeMovItem.nameAr} (${activeMovItem.sku})`
                      : isAr
                        ? "اختر الصنف"
                        : "Select item"
                  }
                  value={movItemId}
                  onChange={(e) => {
                    setMovItemId(e.target.value);
                    const it = items.find((x) => x.id === e.target.value);
                    if (it) setMovUnitId(it.baseUnitId);
                  }}
                  className="w-full min-h-[40px] min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-bold text-right shadow-none focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                >
                  {items.map((it) => (
                    <option key={it.id} value={it.id} title={`${it.nameAr} (${it.sku})`}>
                      {it.nameAr} ({it.sku})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  {isAr ? "نوع الحركة" : "Movement Type"}
                </label>
                <select
                  value={movType}
                  onChange={(e) => setMovType(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  <option value="PURCHASE_IN">{isAr ? "توريد مشتريات (+)" : "Purchase In (+)"}</option>
                  <option value="SALE_OUT">{isAr ? "صرف مبيعات (-)" : "Sale Out (-)"}</option>
                  <option value="ADJUSTMENT_IN">{isAr ? "تسوية بالزيادة (+)" : "Adjustment In (+)"}</option>
                  <option value="ADJUSTMENT_OUT">{isAr ? "تسوية بالعجز (-)" : "Adjustment Out (-)"}</option>
                  <option value="OPENING">{isAr ? "رصيد افتتاحي (+)" : "Opening Stock (+)"}</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  {isAr ? "وحدة القياس" : "Unit"}
                </label>
                <select
                  value={movUnitId}
                  onChange={(e) => setMovUnitId(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  {activeMovItem?.baseUnit && (
                    <option value={activeMovItem.baseUnitId}>
                      {activeMovItem.baseUnit.nameAr} (×1)
                    </option>
                  )}
                  {activeMovItem?.conversions?.map((c) => (
                    <option key={c.id} value={c.unitId}>
                      {c.customUnitLabel || c.unit?.nameAr} (×{c.factorToBase})
                    </option>
                  ))}
                  <option value="OTHER">{isAr ? "➕ وحدة أخرى مخصصة" : "➕ Other / Custom Unit"}</option>
                </select>
              </div>

              <input
                type="number"
                step="any"
                min="0.0001"
                required
                value={movQty}
                onChange={(e) => setMovQty(e.target.value)}
                placeholder={isAr ? "الكمية" : "Qty"}
                className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono font-bold"
              />

              <input
                type="number"
                step="any"
                min="0"
                value={movUnitCost}
                onChange={(e) => setMovUnitCost(e.target.value)}
                placeholder={isAr ? "تكلفة الوحدة" : "Unit Cost"}
                className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
              />

              <input
                type="text"
                value={movReference}
                onChange={(e) => setMovReference(e.target.value)}
                placeholder={isAr ? "رقم السند / المرجع" : "Voucher / Ref #"}
                className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
              />

              <input
                type="text"
                value={movNotes}
                onChange={(e) => setMovNotes(e.target.value)}
                placeholder={isAr ? "استلام من: / الجهة / ملاحظات" : "Source / Destination / Notes"}
                className="sm:col-span-2 w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2"
              />

              <CostCenterSelector value={movCostCenterId} onChange={setMovCostCenterId} />
              <SaveDraftButton
                module="INVENTORY"
                formType="STOCK_MOVEMENT"
                getTitleAr={() => `مسودة حركة مخزنية (${movType})`}
                getPayload={() => ({ itemId: movItemId, warehouseId: movWarehouseId, movementType: movType, enteredUnitId: movUnitId, enteredQty: Number(movQty) || 0, unitCost: Number(movUnitCost) || 0, costCenterId: movCostCenterId || null })}
                getTotalAmount={() => (Number(movQty) || 0) * (Number(movUnitCost) || 0)}
                onToast={onToast}
              />

              <button
                type="submit"
                disabled={savingMov}
                className="rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-black py-1.5 px-3 disabled:opacity-50"
              >
                {savingMov ? "..." : isAr ? "ترحيل الحركة" : "Post Move"}
              </button>
            </div>

            {movUnitId === "OTHER" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  value={movCustomUnitLabel}
                  onChange={(e) => setMovCustomUnitLabel(e.target.value)}
                  placeholder={isAr ? "اسم الوحدة المخصصة..." : "Custom unit name..."}
                  className="rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                />
                <input
                  type="number"
                  step="any"
                  min="0.0001"
                  required
                  value={movCustomFactor}
                  onChange={(e) => setMovCustomFactor(e.target.value)}
                  placeholder={isAr ? "معامل التحويل للوحدة الأساسية *" : "Factor to base *"}
                  className="rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono font-bold"
                />
              </div>
            )}
            {movWarehouseId === "OTHER" && (
              <input
                type="text"
                required
                value={movCustomWarehouse}
                onChange={(e) => setMovCustomWarehouse(e.target.value)}
                placeholder={isAr ? "اسم المستودع المخصص..." : "Custom warehouse name..."}
                className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
              />
            )}
          </form>
        )}

        {/* Warehouses & Stocked Items Visual Breakdown */}
        {warehouses.length > 0 && items.length > 0 && (
          <div
            data-testid="inventory-warehouses-stock-panel"
            className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/40 p-3.5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-extrabold inline-flex items-center gap-1.5 text-slate-800 dark:text-slate-100">
                <Warehouse className="w-4 h-4 text-emerald-600" />
                <span>
                  {isAr
                    ? "المستودعات وأرصدة الأصناف بالصور"
                    : "Warehouses & Stocked Items"}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedWarehouseViewId("ALL")}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition ${
                    selectedWarehouseViewId === "ALL"
                      ? "accent-bg border-transparent"
                      : "bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700"
                  }`}
                >
                  {isAr ? `كل المستودعات (${warehouses.length})` : `All (${warehouses.length})`}
                </button>
                {warehouses.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    onClick={() => setSelectedWarehouseViewId(w.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition ${
                      selectedWarehouseViewId === w.id
                        ? "accent-bg border-transparent"
                        : "bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700"
                    }`}
                  >
                    {isAr ? w.nameAr : w.nameEn || w.nameAr}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {filterOutSyntheticTestRecords(items, hideTestRecords)
                .visible.filter((it) => {
                  if (it.isActive === false && !showArchivedItems) return false;
                  if (selectedWarehouseViewId === "ALL") return true;
                  const hasBalInWh = it.balances?.some(
                    (b) => b.warehouseId === selectedWarehouseViewId
                  );
                  return hasBalInWh || it.defaultWarehouse?.id === selectedWarehouseViewId;
                })
                .slice(0, 12)
                .map((it) => {
                  const whQty =
                    selectedWarehouseViewId === "ALL"
                      ? Number(it.totalBaseQty ?? 0)
                      : Number(
                          it.balances?.find((b) => b.warehouseId === selectedWarehouseViewId)
                            ?.qtyOnHandBase ?? 0
                        );
                  const whLabel =
                    selectedWarehouseViewId === "ALL"
                      ? it.defaultWarehouse?.nameAr || warehouses[0]?.nameAr || "—"
                      : warehouses.find((w) => w.id === selectedWarehouseViewId)?.nameAr || "—";
                  return (
                    <div
                      key={`wh-card-${it.id}`}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 flex items-center gap-3"
                    >
                      <ItemMediaControl
                        size="md"
                        isAr={isAr}
                        canUpload={!readOnly}
                        inventoryItemId={it.id}
                        imageUrl={it.imageUrl}
                        mediaGallery={it.mediaGallery}
                        shortVideoUrl={it.shortVideoUrl}
                        videoPosterUrl={it.videoPosterUrl}
                        videoDurationSec={it.videoDurationSec}
                        sku={it.sku}
                        itemName={it.nameAr}
                        unitLabel={it.baseUnit?.nameAr}
                        stockLabel={`${fmtNum(whQty)} ${it.baseUnit?.nameAr || ""}`}
                        priceLabel={
                          it.wholesalePrice > 0
                            ? `${fmtNum(it.wholesalePrice)} / ${it.baseUnit?.nameAr || ""}`
                            : undefined
                        }
                        gradeLabel={it.grade}
                        originLabel={it.countryOfOrigin || it.origin}
                        onImageChange={(url) => updateLocalItemImage(it.id, url)}
                        onToast={onToast}
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="font-extrabold text-xs truncate">{it.nameAr}</div>
                        <div className="text-[10px] text-slate-500 flex flex-wrap items-center gap-1.5">
                          <span className="font-mono" dir="ltr">
                            {it.sku}
                          </span>
                          <span>•</span>
                          <span className="truncate">{whLabel}</span>
                        </div>
                        <div className="text-[11px] font-black text-emerald-700 dark:text-emerald-300 font-mono">
                          {fmtNum(whQty)} {it.baseUnit?.nameAr || ""}
                        </div>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {/* Archive / Active Filter Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-xl bg-slate-100/70 dark:bg-slate-800/50">
          <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <span className="font-bold">{isAr ? "إجمالي الأصناف:" : "Total Items:"}</span>
            <span className="font-mono font-black">{items.length}</span>
            <span className="text-[10px] text-slate-400">
              ({isAr ? "النشطة" : "Active"}: {items.filter((i) => i.isActive !== false).length} •{" "}
              {isAr ? "المؤرشفة" : "Archived"}: {items.filter((i) => i.isActive === false).length})
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowArchivedItems((p) => !p)}
            className={`px-3 py-1.5 rounded-xl border text-xs font-extrabold transition ${showArchivedItems
              ? "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700"
              : "bg-slate-200/50 dark:bg-slate-700/50 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-600"
              }`}
          >
            {showArchivedItems
              ? isAr
                ? "إخفاء الأصناف المؤرشفة"
                : "Hide Archived Items"
              : isAr
                ? "إظهار الأصناف المؤرشفة"
                : "Show Archived Items"}
          </button>
        </div>

        {/* Item Master & Compound Stock Balance Table */}
        {items.filter((i) => (showArchivedItems ? true : i.isActive !== false)).length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead>
                <tr className="bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
                  <th className="p-2">{isAr ? "الصنف / SKU" : "Item / SKU"}</th>
                  <th className="p-2">{isAr ? "التصنيف / النوع" : "Category / Type"}</th>
                  <th className="p-2">{isAr ? "الوحدة الأساسية والتحويلات" : "Base Unit & Conversions"}</th>
                  <th className="p-2">{isAr ? "الرصيد بالوحدة الأساسية" : "Total Base Qty"}</th>
                  <th className="p-2">{isAr ? "التفصيل المركب للرصيد" : "Compound Breakdown"}</th>
                  {!readOnly && <th className="p-2 no-print">{isAr ? "الإجراءات" : "Actions"}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {filterOutSyntheticTestRecords(items, hideTestRecords)
                  .visible.filter((i) => (showArchivedItems ? true : i.isActive !== false))
                  .map((item) => {
                    const isArchived = item.isActive === false;
                    const isTestItem = isSyntheticTestRecord(item);
                    return (
                      <tr
                        key={item.id}
                        className={`hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition ${isArchived
                          ? "bg-amber-50/20 dark:bg-amber-950/10 text-slate-500"
                          : ""
                          }`}
                      >
                        <td className="p-2">
                          <div className="flex items-center gap-2.5">
                            <ItemMediaControl
                              size="sm"
                              isAr={isAr}
                              canUpload={!readOnly}
                              inventoryItemId={item.id}
                              imageUrl={item.imageUrl}
                              mediaGallery={item.mediaGallery}
                              shortVideoUrl={item.shortVideoUrl}
                              videoPosterUrl={item.videoPosterUrl}
                              videoDurationSec={item.videoDurationSec}
                              sku={item.sku}
                              itemName={item.nameAr}
                              unitLabel={item.baseUnit?.nameAr}
                              stockLabel={item.compoundBreakdown || `${fmtNum(item.totalBaseQty ?? 0)} ${item.baseUnit?.nameAr || ""}`}
                              priceLabel={
                                item.wholesalePrice > 0
                                  ? `${fmtNum(item.wholesalePrice)} / ${item.baseUnit?.nameAr || ""}`
                                  : undefined
                              }
                              gradeLabel={item.grade}
                              originLabel={item.countryOfOrigin || item.origin}
                              onImageChange={(url) => updateLocalItemImage(item.id, url)}
                              onToast={onToast}
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-bold">{item.nameAr}</span>
                                {isArchived && (
                                  <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                                    مؤرشف
                                  </span>
                                )}
                                {isTestItem && (
                                  <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                                    تجريبي
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] font-mono text-slate-400">
                                {item.sku} {item.grade ? `• ${item.grade}` : ""}{" "}
                                {item.origin ? `• ${item.origin}` : ""}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="p-2">
                          <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-bold">
                            {item.category?.nameAr || "عام"}
                          </span>
                          <div className="text-[10px] text-slate-400 mt-0.5">{item.itemType}</div>
                        </td>
                        <td className="p-2">
                          <div className="font-bold text-emerald-700 dark:text-emerald-300">
                            {item.baseUnit?.nameAr || "حبة"}
                          </div>
                          {item.conversions && item.conversions.length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-1">
                              {item.conversions.map((c) => (
                                <span
                                  key={c.id}
                                  className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-[10px] font-mono font-bold"
                                >
                                  1 {c.customUnitLabel || c.unit?.nameAr} = {c.factorToBase}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="p-2 font-mono font-black">
                          {fmtNum(item.totalBaseQty ?? 0)} {item.baseUnit?.nameAr || ""}
                        </td>
                        <td className="p-2">
                          <span className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 font-extrabold">
                            {item.compoundBreakdown || `0 ${item.baseUnit?.nameAr || ""}`}
                          </span>
                        </td>
                        {!readOnly && (
                          <td className="p-2 no-print">
                            <ActionOverflowMenu
                              size="xs"
                              align="end"
                              label={isAr ? "خيارات الصنف" : "Item Options"}
                              items={[
                                {
                                  id: "edit",
                                  label: isAr ? "تعديل بطاقة الصنف" : "Edit Item Card",
                                  icon: <Pencil className="w-3.5 h-3.5" />,
                                  onClick: () => openEditItemForm(item),
                                },
                                {
                                  id: "archive",
                                  label: isArchived
                                    ? isAr
                                      ? "استعادة الصنف"
                                      : "Restore Item"
                                    : isAr
                                      ? "أرشفة الصنف"
                                      : "Archive Item",
                                  icon: isArchived ? (
                                    <RotateCcw className="w-3.5 h-3.5" />
                                  ) : (
                                    <Archive className="w-3.5 h-3.5" />
                                  ),
                                  tone: isArchived ? "default" : "warning",
                                  onClick: () =>
                                    isArchived ? handleRestoreItem(item) : handleArchiveItem(item),
                                },
                                {
                                  id: "delete",
                                  label: isArchived
                                    ? isAr
                                      ? "حذف نهائي"
                                      : "Delete Permanently"
                                    : isAr
                                      ? "حذف الصنف"
                                      : "Delete Item",
                                  icon: <Trash2 className="w-3.5 h-3.5" />,
                                  tone: "danger",
                                  dividerBefore: true,
                                  confirmTitle: `حذف الصنف (${item.nameAr})`,
                                  confirmMessage:
                                    "في حال وجود حركات مخزنية أو فواتير مرتبطة بهذا الصنف سيتم أرشفته آلياً حفاظاً على التاريخ المالي.",
                                  onClick: () => handleDeleteItem(item, true),
                                },
                              ]}
                            />
                          </td>
                        )}
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 text-center text-slate-500">
            {isAr
              ? "اضغط «+ إضافة بطاقة صنف» لإنشاء أول صنف متعدد الوحدات (كرتون / ربطة / حبة / وحدة مخصصة)."
              : "Click «+ Add Item Master» to create your first multi-unit inventory item."}
          </div>
        )}
      </div>
      {confirmDialog}
    </div>
  );
}
