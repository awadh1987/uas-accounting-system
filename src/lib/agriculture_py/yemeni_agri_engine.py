from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
from enum import Enum


class YemeniCropCategory(str, Enum):
    QAT_AND_CASH_CROPS = "QAT_AND_CASH_CROPS"
    VEGETABLES = "VEGETABLES"
    FRUITS = "FRUITS"
    GRAINS_LEGUMES_PULSES = "GRAINS_LEGUMES_PULSES"
    HERBS_AND_SPICES = "HERBS_AND_SPICES"
    AGRI_INPUTS = "AGRI_INPUTS"
    LIVESTOCK = "LIVESTOCK"
    DAIRY = "DAIRY"


class StorageClimateType(str, Enum):
    DRY = "DRY"
    SHADED_VENTILATED = "SHADED_VENTILATED"
    COLD_STORAGE = "COLD_STORAGE"
    LIVESTOCK_PEN = "LIVESTOCK_PEN"
    MILK_CHILLER = "MILK_CHILLER"


class WarehouseTier(str, Enum):
    MAIN = "MAIN"
    SUB_HUB = "SUB_HUB"
    FIELD_COLLECTION = "FIELD_COLLECTION"


class ProduceGrade(str, Enum):
    GRADE_A = "GRADE_A"
    GRADE_B = "GRADE_B"
    GRADE_C = "GRADE_C"
    PROCESSING = "PROCESSING"


class LivestockSpecies(str, Enum):
    SHEEP = "SHEEP"
    GOATS = "GOATS"
    CATTLE = "CATTLE"


class DairyOperationStage(str, Enum):
    MILK_INTAKE = "MILK_INTAKE"
    CHILLING_TANK = "CHILLING_TANK"
    PROCESSING_CONVERSION = "PROCESSING_CONVERSION"
    COLD_CHAIN_DISPATCH = "COLD_CHAIN_DISPATCH"


@dataclass(frozen=True)
class YemeniAgriUnitSpec:
    code: str
    ar_label: str
    en_label: str
    default_factor_to_kg: Decimal
    allows_partial_split: bool


YEMENI_AGRI_UNITS: dict[str, YemeniAgriUnitSpec] = {
    "KG": YemeniAgriUnitSpec("KG", "كجم", "Kilogram", Decimal("1"), True),
    "TON": YemeniAgriUnitSpec("TON", "طن", "Ton", Decimal("1000"), True),
    "ALAQIYAH": YemeniAgriUnitSpec("ALAQIYAH", "علاقية", "Alaqiyah Bundle", Decimal("4"), True),
    "RABTAH": YemeniAgriUnitSpec("RABTAH", "ربطة", "Bundle (Rabta)", Decimal("1"), False),
    "CRATE": YemeniAgriUnitSpec("CRATE", "صندوق", "Produce Crate", Decimal("12"), True),
    "CARTON": YemeniAgriUnitSpec("CARTON", "كرتون", "Carton", Decimal("10"), False),
    "SACK": YemeniAgriUnitSpec("SACK", "جوال", "Sack (Jowal)", Decimal("50"), True),
    "QUFFAH": YemeniAgriUnitSpec("QUFFAH", "قفة", "Woven Basket (Quffah)", Decimal("20"), True),
    "HEAD": YemeniAgriUnitSpec("HEAD", "رأس", "Livestock Head", Decimal("45"), False),
    "HERD_LOT": YemeniAgriUnitSpec("HERD_LOT", "قطيع", "Livestock Herd / Batch", Decimal("900"), True),
    "LIVE_KG": YemeniAgriUnitSpec("LIVE_KG", "كجم وزن حي", "Live-Weight Kilogram", Decimal("1"), True),
    "LITER": YemeniAgriUnitSpec("LITER", "لتر", "Liter (Milk / Dairy)", Decimal("1.03"), True),
}


@dataclass
class HarvestLotBatch:
    lot_id: str
    item_id: str
    category: YemeniCropCategory
    farm_name: str
    harvest_cycle_label: str
    harvested_at: datetime
    grade: ProduceGrade
    warehouse_tier: WarehouseTier
    climate_type: StorageClimateType
    available_kg: Decimal
    unit_price_per_kg: Decimal
    plot_or_well_label: str | None = None
    expires_at: datetime | None = None
    cell_or_bin_code: str | None = None
    partial_markup_pct: Decimal = Decimal("0")
    sector_code: str | None = None


@dataclass
class LivestockHerdBatch:
    batch_id: str
    item_id: str
    species: LivestockSpecies
    pen_code: str
    head_count: int
    live_weight_kg: Decimal
    unit_price_per_live_kg: Decimal
    health_status: str = "HEALTHY"
    quarantined_heads: int = 0
    mortality_heads: int = 0
    sector_code: str = "LIVESTOCK"


@dataclass
class DairyLotRecord:
    lot_id: str
    item_id: str
    stage: DairyOperationStage
    chiller_tank_code: str
    available_liters: Decimal
    chiller_temp_c: Decimal
    unit_price_per_liter: Decimal
    acidity_ph: Decimal = Decimal("6.7")
    expires_at: datetime | None = None
    sector_code: str = "DAIRY"


def _round_quant(val: Decimal, places: str) -> Decimal:
    return val.quantize(Decimal(places), rounding=ROUND_HALF_UP)


def convert_between_agri_units(
    quantity: Decimal | float | int | str,
    from_unit_code: str,
    to_unit_code: str,
    custom_factor_to_kg: dict[str, Decimal] | None = None,
) -> Decimal:
    qty = Decimal(str(quantity))
    from_code = from_unit_code.upper()
    to_code = to_unit_code.upper()

    from_spec = YEMENI_AGRI_UNITS.get(from_code)
    to_spec = YEMENI_AGRI_UNITS.get(to_code)

    from_factor = (
        custom_factor_to_kg.get(from_code)
        if custom_factor_to_kg and from_code in custom_factor_to_kg
        else from_spec.default_factor_to_kg if from_spec else None
    )
    to_factor = (
        custom_factor_to_kg.get(to_code)
        if custom_factor_to_kg and to_code in custom_factor_to_kg
        else to_spec.default_factor_to_kg if to_spec else None
    )

    if not from_factor or not to_factor or to_factor <= 0:
        raise ValueError(f"Unsupported agricultural unit conversion: {from_unit_code} -> {to_unit_code}")

    kg = qty * from_factor
    return _round_quant(kg / to_factor, "0.0001")


def calculate_partial_or_bulk_price(
    lot: HarvestLotBatch,
    requested_kg: Decimal | float | int | str,
    bulk_threshold_kg: Decimal = Decimal("100"),
) -> dict[str, Decimal | bool]:
    req_kg = Decimal(str(requested_kg))
    is_bulk_sale = req_kg >= bulk_threshold_kg
    is_partial_sale = (not is_bulk_sale) and req_kg < min(lot.available_kg, bulk_threshold_kg)

    markup_multiplier = (
        Decimal("1") + (lot.partial_markup_pct / Decimal("100"))
        if is_partial_sale
        else Decimal("1")
    )
    effective_price_per_kg = _round_quant(lot.unit_price_per_kg * markup_multiplier, "0.01")
    line_total = _round_quant(req_kg * effective_price_per_kg, "0.01")

    return {
        "line_total": line_total,
        "effective_price_per_kg": effective_price_per_kg,
        "is_partial_sale": is_partial_sale,
        "is_bulk_sale": is_bulk_sale,
    }


def select_fefo_lots(
    lots: list[HarvestLotBatch],
    needed_kg: Decimal | float | int | str,
) -> list[dict[str, HarvestLotBatch | Decimal]]:
    remaining = Decimal(str(needed_kg))
    max_dt = datetime.max

    eligible = [lot for lot in lots if lot.available_kg > 0]
    eligible.sort(
        key=lambda l: (
            l.expires_at if l.expires_at is not None else max_dt,
            l.harvested_at,
        )
    )

    allocations: list[dict[str, HarvestLotBatch | Decimal]] = []
    for lot in eligible:
        if remaining <= 0:
            break
        take_kg = min(lot.available_kg, remaining)
        allocations.append({"lot": lot, "allocated_kg": _round_quant(take_kg, "0.001")})
        remaining = _round_quant(remaining - take_kg, "0.001")

    return allocations


def record_shrinkage_and_repack(
    *,
    available_kg: Decimal | float | int | str,
    shrinkage_kg: Decimal | float | int | str,
    reason_ar: str,
    climate_type: StorageClimateType,
) -> dict[str, Decimal | bool | str]:
    avail = Decimal(str(available_kg))
    req_shrink = Decimal(str(shrinkage_kg))
    clean_shrink = max(Decimal("0"), min(avail, req_shrink))
    remaining_kg = _round_quant(avail - clean_shrink, "0.001")

    return {
        "remaining_kg": remaining_kg,
        "shrinkage_kg": clean_shrink,
        "requires_ledger_adjustment": clean_shrink > 0,
        "note": f"[{climate_type.value}] {reason_ar} ({clean_shrink} كجم)",
    }


def record_livestock_mortality_and_health(
    *,
    head_count: int,
    live_weight_kg: Decimal | float | int | str,
    mortality_heads: int = 0,
    quarantined_heads: int = 0,
    weight_shrinkage_kg: Decimal | float | int | str = Decimal("0"),
    reason_ar: str = "نافق / استبعاد صحي",
) -> dict[str, int | Decimal | bool | str]:
    avail_heads = max(0, int(head_count))
    avail_weight = max(Decimal("0"), Decimal(str(live_weight_kg)))
    dead = max(0, min(avail_heads, int(mortality_heads)))
    remaining_after_death = avail_heads - dead
    quarantined = max(0, min(remaining_after_death, int(quarantined_heads)))
    healthy_heads = remaining_after_death - quarantined

    req_weight_loss = max(Decimal("0"), Decimal(str(weight_shrinkage_kg)))
    if dead > 0 and req_weight_loss == 0 and avail_heads > 0:
        avg_weight = avail_weight / Decimal(str(avail_heads))
        req_weight_loss = avg_weight * Decimal(str(dead))
    clean_weight_loss = max(Decimal("0"), min(avail_weight, req_weight_loss))
    remaining_weight = _round_quant(avail_weight - clean_weight_loss, "0.001")

    return {
        "remaining_heads": remaining_after_death,
        "healthy_heads": healthy_heads,
        "mortality_heads": dead,
        "quarantined_heads": quarantined,
        "remaining_live_weight_kg": remaining_weight,
        "weight_loss_kg": _round_quant(clean_weight_loss, "0.001"),
        "requires_ledger_adjustment": dead > 0 or clean_weight_loss > 0,
        "note": f"[LIVESTOCK_PEN] {reason_ar}: نافق {dead} رأس، عزل صحي {quarantined} رأس، فاقد وزن {clean_weight_loss} كجم وزن حي",
    }


def process_dairy_milk_conversion(
    *,
    input_liters: Decimal | float | int | str,
    yield_ratio: Decimal | float | int | str,
    spoilage_liters: Decimal | float | int | str = Decimal("0"),
    chiller_temp_c: Decimal | float | int | str = Decimal("4.0"),
    output_unit_code: str = "KG",
) -> dict[str, Decimal | bool | str]:
    total_in = max(Decimal("0"), Decimal(str(input_liters)))
    spoil = max(Decimal("0"), min(total_in, Decimal(str(spoilage_liters))))
    net_liters = _round_quant(total_in - spoil, "0.001")
    ratio = max(Decimal("0"), Decimal(str(yield_ratio)))
    temp = Decimal(str(chiller_temp_c))
    cold_chain_compliant = temp <= Decimal("6.0")

    converted_qty = _round_quant(net_liters * ratio, "0.001")
    processing_loss_liters = _round_quant(max(Decimal("0"), net_liters - converted_qty), "0.001")

    return {
        "net_chilled_liters": net_liters,
        "spoilage_liters": _round_quant(spoil, "0.001"),
        "converted_output_qty": converted_qty,
        "output_unit_code": output_unit_code.upper(),
        "processing_loss_liters": processing_loss_liters,
        "cold_chain_compliant": cold_chain_compliant,
        "requires_ledger_adjustment": spoil > 0 or not cold_chain_compliant,
        "note": f"[MILK_CHILLER {temp}°C] صافي {net_liters} لتر -> {converted_qty} {output_unit_code.upper()} (فاقد/تلف {spoil} لتر)",
    }
