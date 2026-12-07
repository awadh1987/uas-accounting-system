from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from enum import Enum


class AgricultureSectorCode(str, Enum):
    QAT = "QAT"
    VEGETABLES = "VEGETABLES"
    FRUITS = "FRUITS"
    CROPS_GRAINS = "CROPS_GRAINS"
    LIVESTOCK = "LIVESTOCK"
    DAIRY = "DAIRY"
    HERBS_SPICES_INPUTS = "HERBS_SPICES_INPUTS"


class TenantBusinessType(str, Enum):
    FARMER_PRODUCER = "FARMER_PRODUCER"
    HERDER_LIVESTOCK_RANCH = "HERDER_LIVESTOCK_RANCH"
    WHOLESALE_TRADER = "WHOLESALE_TRADER"
    MARKET_COMMISSION_AGENT = "MARKET_COMMISSION_AGENT"
    COLD_DRY_WAREHOUSE_OPERATOR = "COLD_DRY_WAREHOUSE_OPERATOR"
    DAIRY_PROCESSOR = "DAIRY_PROCESSOR"
    INTEGRATED_AGRI_ENTERPRISE = "INTEGRATED_AGRI_ENTERPRISE"


@dataclass(frozen=True)
class SectorProfileDefinition:
    code: AgricultureSectorCode
    ar_name: str
    en_name: str
    priority_rank: int
    default_units: list[str]
    allowed_storage_climates: list[str]
    loss_terminology_ar: list[str]
    recommended_tenant_types: list[TenantBusinessType]


AGRICULTURE_SECTOR_PROFILES: dict[AgricultureSectorCode, SectorProfileDefinition] = {
    AgricultureSectorCode.QAT: SectorProfileDefinition(
        code=AgricultureSectorCode.QAT,
        ar_name="القات وتجارة القات",
        en_name="Qat Trading & Fresh Leaf",
        priority_rank=1,
        default_units=["ALAQIYAH", "RABTAH", "KG"],
        allowed_storage_climates=["SHADED_VENTILATED", "COLD_STORAGE"],
        loss_terminology_ar=["ذبول / جفاف", "هدر", "تالف"],
        recommended_tenant_types=[
            TenantBusinessType.FARMER_PRODUCER,
            TenantBusinessType.WHOLESALE_TRADER,
            TenantBusinessType.MARKET_COMMISSION_AGENT,
            TenantBusinessType.INTEGRATED_AGRI_ENTERPRISE,
        ],
    ),
    AgricultureSectorCode.VEGETABLES: SectorProfileDefinition(
        code=AgricultureSectorCode.VEGETABLES,
        ar_name="الخضروات",
        en_name="Fresh Vegetables",
        priority_rank=2,
        default_units=["CRATE", "CARTON", "QUFFAH", "KG"],
        allowed_storage_climates=["COLD_STORAGE", "SHADED_VENTILATED", "DRY"],
        loss_terminology_ar=["تالف", "انكماش وزني", "هدر فرز"],
        recommended_tenant_types=[
            TenantBusinessType.FARMER_PRODUCER,
            TenantBusinessType.WHOLESALE_TRADER,
            TenantBusinessType.COLD_DRY_WAREHOUSE_OPERATOR,
            TenantBusinessType.INTEGRATED_AGRI_ENTERPRISE,
        ],
    ),
    AgricultureSectorCode.FRUITS: SectorProfileDefinition(
        code=AgricultureSectorCode.FRUITS,
        ar_name="الفواكه",
        en_name="Fresh Fruits",
        priority_rank=3,
        default_units=["CARTON", "CRATE", "KG"],
        allowed_storage_climates=["COLD_STORAGE", "SHADED_VENTILATED"],
        loss_terminology_ar=["تلف نضج", "كدمات", "هدر تبريد"],
        recommended_tenant_types=[
            TenantBusinessType.FARMER_PRODUCER,
            TenantBusinessType.WHOLESALE_TRADER,
            TenantBusinessType.COLD_DRY_WAREHOUSE_OPERATOR,
            TenantBusinessType.INTEGRATED_AGRI_ENTERPRISE,
        ],
    ),
    AgricultureSectorCode.CROPS_GRAINS: SectorProfileDefinition(
        code=AgricultureSectorCode.CROPS_GRAINS,
        ar_name="المحاصيل والحبوب والبقوليات",
        en_name="Crops, Grains & Legumes",
        priority_rank=4,
        default_units=["SACK", "TON", "KG"],
        allowed_storage_climates=["DRY"],
        loss_terminology_ar=["رطوبة / تسوس", "فرق وزن جوال", "هدر تخزين"],
        recommended_tenant_types=[
            TenantBusinessType.FARMER_PRODUCER,
            TenantBusinessType.WHOLESALE_TRADER,
            TenantBusinessType.COLD_DRY_WAREHOUSE_OPERATOR,
            TenantBusinessType.INTEGRATED_AGRI_ENTERPRISE,
        ],
    ),
    AgricultureSectorCode.LIVESTOCK: SectorProfileDefinition(
        code=AgricultureSectorCode.LIVESTOCK,
        ar_name="المواشي والأغنام والابقار",
        en_name="Livestock (Sheep, Goats, Cattle)",
        priority_rank=5,
        default_units=["HEAD", "HERD_LOT", "LIVE_KG"],
        allowed_storage_climates=["LIVESTOCK_PEN", "SHADED_VENTILATED"],
        loss_terminology_ar=["نافق", "نقص وزن", "استبعاد صحي"],
        recommended_tenant_types=[
            TenantBusinessType.HERDER_LIVESTOCK_RANCH,
            TenantBusinessType.WHOLESALE_TRADER,
            TenantBusinessType.INTEGRATED_AGRI_ENTERPRISE,
        ],
    ),
    AgricultureSectorCode.DAIRY: SectorProfileDefinition(
        code=AgricultureSectorCode.DAIRY,
        ar_name="الألبان ومنتجاتها",
        en_name="Dairy & Milk Operations",
        priority_rank=6,
        default_units=["LITER", "KG", "CARTON"],
        allowed_storage_climates=["MILK_CHILLER", "COLD_STORAGE"],
        loss_terminology_ar=["فساد / حموضة", "فاقد تبريد", "فاقد تصنيع"],
        recommended_tenant_types=[
            TenantBusinessType.DAIRY_PROCESSOR,
            TenantBusinessType.HERDER_LIVESTOCK_RANCH,
            TenantBusinessType.INTEGRATED_AGRI_ENTERPRISE,
        ],
    ),
    AgricultureSectorCode.HERBS_SPICES_INPUTS: SectorProfileDefinition(
        code=AgricultureSectorCode.HERBS_SPICES_INPUTS,
        ar_name="الأعشاب والتوابل والمدخلات الزراعية",
        en_name="Herbs, Spices & Agricultural Inputs",
        priority_rank=7,
        default_units=["KG", "SACK", "CARTON"],
        allowed_storage_climates=["DRY", "SHADED_VENTILATED"],
        loss_terminology_ar=["هدر عبوات", "تلف صلاحية", "فرق جرد"],
        recommended_tenant_types=[
            TenantBusinessType.FARMER_PRODUCER,
            TenantBusinessType.WHOLESALE_TRADER,
            TenantBusinessType.COLD_DRY_WAREHOUSE_OPERATOR,
            TenantBusinessType.INTEGRATED_AGRI_ENTERPRISE,
        ],
    ),
}


@dataclass
class SectorIsolatedInventoryRecord:
    tenant_id: str
    sector_code: AgricultureSectorCode
    warehouse_id: str
    item_id: str
    lot_id: str
    quantity: Decimal
    unit_code: str


@dataclass(frozen=True)
class SectorWarehouseRecord:
    warehouse_id: str
    warehouse_code: str
    sector_code: AgricultureSectorCode
    climate_type: str
    tier: str = "MAIN"


@dataclass(frozen=True)
class SectorLedgerPostingScope:
    cost_center_code: str
    sector_code: AgricultureSectorCode
    gl_scope: str


class SectorIsolationError(Exception):
    """Raised when an operation attempts to cross sector boundaries."""


def resolve_sector_warehouse_code(
    sector_code: AgricultureSectorCode,
    tier: str = "MAIN",
) -> str:
    clean_tier = tier.strip().upper()
    if clean_tier == "MAIN":
        return f"WH-SEC-{sector_code.value}"
    return f"WH-SEC-{sector_code.value}-{clean_tier}"


def resolve_sector_ledger_code(sector_code: AgricultureSectorCode) -> str:
    return f"CC-SEC-{sector_code.value}"


def assert_same_sector_isolation(
    source_sector: AgricultureSectorCode,
    target_sector: AgricultureSectorCode,
    context_label: str,
) -> None:
    if source_sector != target_sector:
        raise SectorIsolationError(
            f"SECTOR_ISOLATION_VIOLATION ({context_label}): "
            f"cannot mix or transfer across sectors {source_sector.value} -> {target_sector.value}"
        )


def assert_warehouse_sector_match(
    warehouse_sector: AgricultureSectorCode,
    item_sector: AgricultureSectorCode,
    warehouse_id: str,
) -> None:
    assert_same_sector_isolation(
        warehouse_sector,
        item_sector,
        f"warehouse:{warehouse_id}",
    )


def assert_ledger_sector_match(
    ledger_sector: AgricultureSectorCode,
    operation_sector: AgricultureSectorCode,
    reference: str,
) -> None:
    assert_same_sector_isolation(
        ledger_sector,
        operation_sector,
        f"ledger:{reference}",
    )


def filter_inventory_by_sector(
    records: list[SectorIsolatedInventoryRecord],
    tenant_id: str,
    sector_code: AgricultureSectorCode,
) -> list[SectorIsolatedInventoryRecord]:
    return [
        r for r in records
        if r.tenant_id == tenant_id and r.sector_code == sector_code
    ]


def build_onboarding_sector_selection(
    tenant_type: TenantBusinessType,
    selected_sectors: list[AgricultureSectorCode],
) -> dict[str, object]:
    unique_sectors = list(dict.fromkeys(selected_sectors))
    ordered = (
        sorted(unique_sectors, key=lambda s: AGRICULTURE_SECTOR_PROFILES[s].priority_rank)
        if unique_sectors
        else [AgricultureSectorCode.QAT]
    )

    return {
        "tenant_type": tenant_type,
        "enabled_sectors": ordered,
        "primary_sector": ordered[0],
        "isolated_warehouse_scopes": [f"wh:{s.value.lower()}" for s in ordered],
        "isolated_inventory_scopes": [f"inv:{s.value.lower()}" for s in ordered],
        "isolated_lot_scopes": [f"lot:{s.value.lower()}" for s in ordered],
        "isolated_ledger_scopes": [f"gl:{s.value.lower()}" for s in ordered],
    }
