from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from .marketplace_sector_access import SectorIsolationError
from .sector_isolation_engine import AgricultureSectorCode, assert_same_sector_isolation
from .yemeni_agri_engine import (
    YEMENI_AGRI_UNITS,
    YemeniCropCategory,
    calculate_partial_or_bulk_price,
    convert_between_agri_units,
    select_fefo_lots,
)


def _resolve_lot_sector_code(lot: Any) -> AgricultureSectorCode:
    explicit = getattr(lot, "sector_code", None)
    if explicit is not None:
        return AgricultureSectorCode(explicit.value if hasattr(explicit, "value") else explicit)
    cat = getattr(lot, "category", None)
    cat_val = cat.value if isinstance(cat, YemeniCropCategory) or hasattr(cat, "value") else str(cat or "")
    mapping = {
        "QAT_AND_CASH_CROPS": AgricultureSectorCode.QAT,
        "VEGETABLES": AgricultureSectorCode.VEGETABLES,
        "FRUITS": AgricultureSectorCode.FRUITS,
        "GRAINS_LEGUMES_PULSES": AgricultureSectorCode.CROPS_GRAINS,
        "LIVESTOCK": AgricultureSectorCode.LIVESTOCK,
        "DAIRY": AgricultureSectorCode.DAIRY,
        "HERBS_AND_SPICES": AgricultureSectorCode.HERBS_SPICES_INPUTS,
        "AGRI_INPUTS": AgricultureSectorCode.HERBS_SPICES_INPUTS,
    }
    if cat_val in mapping:
        return mapping[cat_val]
    raise SectorIsolationError(f"Cannot resolve sector_code for lot {getattr(lot, 'lot_id', '')}")


class HarvestCycleLockedError(Exception):
    status = 423
    code = "HARVEST_LOCKED"

    def __init__(self, message: str = "Harvest cycle is locked (423 HARVEST_LOCKED)") -> None:
        super().__init__(message)
        self.message = message


def _r2(val: Decimal) -> Decimal:
    return val.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def assert_harvest_cycle_unlocked(is_locked: bool, cycle_name: str = "", context: str = "cycle") -> None:
    if is_locked:
        raise HarvestCycleLockedError(
            f"HARVEST_LOCKED ({context}): الدورة '{cycle_name}' مقفلة محاسبياً"
        )


def calculate_producer_settlement(
    *,
    sector_code: AgricultureSectorCode,
    gross_supply_amount: Decimal | None = None,
    delivered_qty: Decimal = Decimal("0"),
    unit_price: Decimal = Decimal("0"),
    commission_pct: Decimal = Decimal("0"),
    transport_cost: Decimal = Decimal("0"),
    sorting_handling_cost: Decimal = Decimal("0"),
    loss_deduction: Decimal = Decimal("0"),
    open_advances: list[dict[str, Any]] | None = None,
    max_advance_deduction: Decimal | None = None,
) -> dict[str, Any]:
    gross = (
        max(Decimal("0"), Decimal(gross_supply_amount))
        if gross_supply_amount is not None and Decimal(gross_supply_amount) > 0
        else max(Decimal("0"), Decimal(delivered_qty)) * max(Decimal("0"), Decimal(unit_price))
    )
    gross = _r2(gross)
    comm_pct = max(Decimal("0"), min(Decimal("100"), Decimal(commission_pct)))
    comm_amt = _r2((gross * comm_pct) / Decimal("100"))
    transport_handling = _r2(max(Decimal("0"), Decimal(transport_cost)) + max(Decimal("0"), Decimal(sorting_handling_cost)))
    loss_amt = _r2(max(Decimal("0"), Decimal(loss_deduction)))

    net_before_adv = _r2(max(Decimal("0"), gross - comm_amt - transport_handling - loss_amt))

    advances_list = open_advances or []
    total_open_adv = _r2(
        sum((max(Decimal("0"), Decimal(str(a.get("remaining_amount", 0)))) for a in advances_list), Decimal("0"))
    )
    max_allowed = (
        max(Decimal("0"), Decimal(max_advance_deduction))
        if max_advance_deduction is not None
        else net_before_adv
    )
    to_deduct = _r2(min(net_before_adv, max_allowed, total_open_adv))
    remaining_to_deduct = to_deduct
    allocations: list[dict[str, Any]] = []
    deducted_total = Decimal("0.00")

    for adv in advances_list:
        if remaining_to_deduct <= Decimal("0.009"):
            break
        rem = max(Decimal("0"), Decimal(str(adv.get("remaining_amount", 0))))
        if rem <= 0:
            continue
        take = _r2(min(rem, remaining_to_deduct))
        if take > 0:
            allocations.append({"advance_id": str(adv["id"]), "deducted_amount": take})
            deducted_total = _r2(deducted_total + take)
            remaining_to_deduct = _r2(remaining_to_deduct - take)

    return {
        "sector_code": sector_code,
        "gross_amount": gross,
        "commission_pct": comm_pct,
        "commission_amount": comm_amt,
        "transport_handling_deduction": transport_handling,
        "loss_deduction": loss_amt,
        "net_payable_before_advances": net_before_adv,
        "advances_deducted": deducted_total,
        "advance_allocations": allocations,
        "remaining_open_advances": _r2(max(Decimal("0"), total_open_adv - deducted_total)),
        "final_net_payout": _r2(max(Decimal("0"), net_before_adv - deducted_total)),
    }


def plan_bulk_or_partial_buyer_trade(
    *,
    sector_code: AgricultureSectorCode,
    sale_mode: str,
    requested_qty: Decimal,
    unit_code: str,
    lots: list[Any],
    custom_unit_price: Decimal | None = None,
    bulk_threshold_kg: Decimal = Decimal("100"),
) -> dict[str, Any]:
    req_qty = Decimal(requested_qty)
    if req_qty <= 0:
        raise ValueError("requested_qty must be positive")
    u_code = unit_code.strip().upper()
    if u_code not in YEMENI_AGRI_UNITS:
        raise ValueError(f"Unsupported unit: {unit_code}")
    unit_spec = YEMENI_AGRI_UNITS[u_code]
    if req_qty != req_qty.to_integral_value() and not unit_spec.allows_partial_split:
        raise ValueError(f"Unit {u_code} does not allow fractional quantities")

    lot_base_unit = "LITER" if sector_code == AgricultureSectorCode.DAIRY else "KG"
    requested_base_qty = (
        req_qty
        if u_code == lot_base_unit
        else convert_between_agri_units(req_qty, u_code, lot_base_unit)
    )

    for lot in lots:
        assert_same_sector_isolation(
            _resolve_lot_sector_code(lot),
            sector_code,
            f"buyer_trade:{lot.lot_id}",
        )
        if getattr(lot, "harvest_cycle_locked", False):
            assert_harvest_cycle_unlocked(True, getattr(lot, "harvest_cycle_label", ""), "buyer_trade")

    allocs = select_fefo_lots(lots, requested_base_qty)
    mode_upper = sale_mode.strip().upper()
    total_allocated = sum((Decimal(str(a["allocated_kg"])) for a in allocs), Decimal("0"))
    total_amount = Decimal("0.00")
    lines: list[dict[str, Any]] = []

    custom_base_price: Decimal | None = None
    if custom_unit_price is not None and Decimal(custom_unit_price) > 0:
        per_unit_base = requested_base_qty / req_qty
        custom_base_price = Decimal(custom_unit_price) / per_unit_base

    for a in allocs:
        lot = a["lot"]
        alloc_qty = Decimal(str(a["allocated_kg"]))
        if custom_base_price is not None:
            eff_price = _r2(custom_base_price)
            line_total = _r2(alloc_qty * eff_price)
            is_partial = mode_upper == "PARTIAL"
        else:
            pricing = calculate_partial_or_bulk_price(
                lot,
                alloc_qty,
                bulk_threshold_kg=alloc_qty if mode_upper == "BULK" else bulk_threshold_kg,
            )
            if mode_upper == "PARTIAL":
                markup = Decimal(str(getattr(lot, "partial_markup_pct", 0)))
                eff_price = _r2(Decimal(str(lot.unit_price_per_kg)) * (Decimal("1") + markup / Decimal("100")))
                line_total = _r2(alloc_qty * eff_price)
                is_partial = True
            else:
                eff_price = Decimal(str(pricing["effective_price_per_kg"]))
                line_total = Decimal(str(pricing["line_total"]))
                is_partial = bool(pricing["is_partial_sale"])
        total_amount = _r2(total_amount + line_total)
        lines.append({
            "lot_id": lot.lot_id,
            "allocated_base_qty": alloc_qty,
            "effective_unit_price_base": eff_price,
            "line_total": line_total,
            "is_partial_sale": is_partial,
        })

    return {
        "sector_code": sector_code,
        "sale_mode": mode_upper,
        "lot_base_unit": lot_base_unit,
        "requested_base_qty": requested_base_qty,
        "total_allocated_base_qty": total_allocated,
        "shortfall_base_qty": max(Decimal("0"), requested_base_qty - total_allocated),
        "total_amount": total_amount,
        "allocations": lines,
    }


def build_dispatch_manifest_summary(
    *,
    sector_code: AgricultureSectorCode,
    origin_kind: str,
    destination_market_ar: str,
    driver_name: str,
    lines: list[dict[str, Any]],
    cycle_is_locked: bool = False,
) -> dict[str, Any]:
    assert_harvest_cycle_unlocked(cycle_is_locked, context=f"dispatch:{sector_code.value}")
    if not destination_market_ar.strip() or not driver_name.strip():
        raise ValueError("destination_market_ar and driver_name are required")
    if not lines:
        raise ValueError("Dispatch manifest must include at least one line")
    return {
        "sector_code": sector_code.value,
        "origin_kind": origin_kind,
        "destination_market_ar": destination_market_ar.strip(),
        "driver_name": driver_name.strip(),
        "line_count": len(lines),
        "status": "PENDING_PICK",
    }
