from __future__ import annotations

import re
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from .marketplace_sector_access import InternalWorkspaceScope, assert_internal_sector_access
from .sector_isolation_engine import AGRICULTURE_SECTOR_PROFILES, AgricultureSectorCode, assert_same_sector_isolation
from .yemeni_agri_engine import YEMENI_AGRI_UNITS, convert_between_agri_units


def _r2(v: Decimal) -> Decimal:
    return v.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def evaluate_tiered_lot_price(
    *,
    sector_code: AgricultureSectorCode,
    sale_mode: str,
    requested_qty: Decimal,
    unit_code: str,
    base_unit_price_per_base: Decimal,
    clearance_discount_pct: Decimal = Decimal("0"),
    min_floor_price_per_base: Decimal = Decimal("0"),
) -> dict[str, Any]:
    qty = Decimal(requested_qty)
    if qty <= 0:
        raise ValueError("requested_qty must be positive")
    u_code = unit_code.strip().upper()
    if u_code not in YEMENI_AGRI_UNITS:
        raise ValueError(f"Unsupported unit: {u_code}")
    spec = YEMENI_AGRI_UNITS[u_code]
    if qty != qty.to_integral_value() and not spec.allows_partial_split:
        raise ValueError(f"Unit {u_code} does not support fractional split")

    lot_base_unit = "LITER" if sector_code == AgricultureSectorCode.DAIRY else "KG"
    requested_base = qty if u_code == lot_base_unit else convert_between_agri_units(qty, u_code, lot_base_unit)

    mode = sale_mode.strip().upper()
    adj_pct = Decimal("0")
    tier_code = "STANDARD_WHOLESALE"
    if mode == "PARTIAL":
        adj_pct = Decimal("10")
        tier_code = "PARTIAL_RETAIL"
    elif requested_base >= Decimal("500"):
        adj_pct = Decimal("-10")
        tier_code = "BULK_TIER_2"
    elif requested_base >= Decimal("100"):
        adj_pct = Decimal("-5")
        tier_code = "BULK_TIER_1"

    base_p = max(Decimal("0"), Decimal(base_unit_price_per_base))
    tier_p = _r2(base_p * (Decimal("1") + adj_pct / Decimal("100")))
    disc = max(Decimal("0"), min(Decimal("90"), Decimal(clearance_discount_pct)))
    final_p = _r2(tier_p * (Decimal("1") - disc / Decimal("100")))
    floor = max(Decimal("0"), Decimal(min_floor_price_per_base))
    if floor > 0 and final_p < floor:
        final_p = _r2(floor)

    line_total = _r2(requested_base * final_p)
    return {
        "sector_code": sector_code.value,
        "sale_mode": mode,
        "lot_base_unit": lot_base_unit,
        "requested_base_qty": requested_base,
        "applied_tier_code": tier_code,
        "tier_price_per_base": tier_p,
        "final_price_per_base": final_p,
        "line_total": line_total,
    }


def evaluate_lot_freshness_and_clearance(
    *,
    sector_code: AgricultureSectorCode,
    received_at: datetime,
    expires_at: datetime | None = None,
    now: datetime | None = None,
    manual_discount_pct: Decimal | None = None,
) -> dict[str, Any]:
    ref_now = now or datetime.now(timezone.utc)
    if received_at.tzinfo is None and ref_now.tzinfo is not None:
        received_at = received_at.replace(tzinfo=ref_now.tzinfo)
    age_hours = max(0.0, (ref_now - received_at).total_seconds() / 3600.0)
    hours_until_expiry: float | None = None
    if expires_at is not None:
        if expires_at.tzinfo is None and ref_now.tzinfo is not None:
            expires_at = expires_at.replace(tzinfo=ref_now.tzinfo)
        hours_until_expiry = (expires_at - ref_now).total_seconds() / 3600.0

    if hours_until_expiry is not None and hours_until_expiry <= 0:
        return {"freshness_state": "EXPIRED", "recommended_discount_pct": Decimal("0"), "is_salable": False}
    if sector_code == AgricultureSectorCode.QAT and age_hours >= 10:
        disc = manual_discount_pct if manual_discount_pct is not None else Decimal("20")
        return {"freshness_state": "SAME_DAY_CLEARANCE", "recommended_discount_pct": disc, "is_salable": True}
    if hours_until_expiry is not None and hours_until_expiry <= 24:
        disc = manual_discount_pct if manual_discount_pct is not None else Decimal("25")
        return {"freshness_state": "NEAR_EXPIRY_CLEARANCE", "recommended_discount_pct": disc, "is_salable": True}
    return {
        "freshness_state": "PEAK_FRESH",
        "recommended_discount_pct": manual_discount_pct or Decimal("0"),
        "is_salable": True,
    }


def calculate_claim_financial_impact(
    *,
    sector_code: AgricultureSectorCode,
    claim_type: str,
    counterparty_kind: str,
    claimed_qty: Decimal,
    unit_code: str,
    unit_price: Decimal,
    max_document_amount: Decimal | None = None,
    disposition: str | None = None,
) -> dict[str, Any]:
    qty = max(Decimal("0"), Decimal(claimed_qty))
    if qty <= 0:
        raise ValueError("claimed_qty must be positive")
    lot_base = "LITER" if sector_code == AgricultureSectorCode.DAIRY else "KG"
    u_code = unit_code.strip().upper()
    base_qty = qty if u_code == lot_base else convert_between_agri_units(qty, u_code, lot_base)
    gross = _r2(qty * max(Decimal("0"), Decimal(unit_price)))
    approved = _r2(min(gross, Decimal(max_document_amount))) if max_document_amount and max_document_amount > 0 else gross
    disp = disposition or ("RESTOCK_SALABLE" if claim_type == "BUYER_SALES_RETURN" else "WRITE_OFF_LOSS")
    if claim_type in ("LIVESTOCK_MORTALITY_CLAIM", "QUALITY_SPOILAGE_CLAIM") and disp == "RESTOCK_SALABLE":
        disp = "WRITE_OFF_LOSS"
    return {
        "claimed_base_qty": base_qty,
        "approved_amount": approved,
        "disposition": disp,
        "restock_base_qty": base_qty if disp == "RESTOCK_SALABLE" else Decimal("0"),
        "write_off_base_qty": base_qty if disp == "WRITE_OFF_LOSS" else Decimal("0"),
        "accounting_action": "ISSUE_SALES_CREDIT_NOTE" if counterparty_kind == "BUYER" else "ISSUE_VENDOR_DEBIT_NOTE",
    }


def evaluate_sector_operational_alerts(
    *,
    sector_code: AgricultureSectorCode,
    lots: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    alerts: list[dict[str, Any]] = []
    for lot in lots:
        lot_sec = AgricultureSectorCode(lot["sector_code"])
        assert_same_sector_isolation(lot_sec, sector_code, f"alert:{lot.get('lot_number', '')}")
        temp = lot.get("chiller_temp_c")
        if temp is not None and Decimal(str(temp)) > Decimal("6.0"):
            alerts.append({"category": "COLD_CHAIN", "severity": "CRITICAL" if Decimal(str(temp)) > Decimal("8.0") else "WARNING", "lot_id": lot["id"]})
        if lot_sec == AgricultureSectorCode.LIVESTOCK and int(lot.get("quarantined_heads") or 0) > 0:
            alerts.append({"category": "PEN_HEALTH", "severity": "WARNING", "lot_id": lot["id"]})
    return alerts


def parse_agri_ocr_document_text(ocr_text: str) -> dict[str, Any]:
    norm = ocr_text.translate(str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789"))
    lower = norm.lower()
    sec = AgricultureSectorCode.QAT
    if "حليب" in lower or "dairy" in lower or "لتر" in lower:
        sec = AgricultureSectorCode.DAIRY
    elif "مواشي" in lower or "أغنام" in lower or "livestock" in lower:
        sec = AgricultureSectorCode.LIVESTOCK
    elif "طماطم" in lower or "خضار" in lower or "vegetable" in lower:
        sec = AgricultureSectorCode.VEGETABLES

    gross_m = re.search(r"(?:القائم|gross)\s*[:=\-]?\s*([\d,.]+)", norm, re.IGNORECASE)
    tare_m = re.search(r"(?:الفارغ|tare)\s*[:=\-]?\s*([\d,.]+)", norm, re.IGNORECASE)
    net_m = re.search(r"(?:الصافي|net)\s*[:=\-]?\s*([\d,.]+)", norm, re.IGNORECASE)
    gross = Decimal(gross_m.group(1).replace(",", "")) if gross_m else None
    tare = Decimal(tare_m.group(1).replace(",", "")) if tare_m else None
    printed_net = Decimal(net_m.group(1).replace(",", "")) if net_m else None
    computed_net = max(Decimal("0"), gross - tare) if (gross is not None and tare is not None) else printed_net
    mismatch = bool(gross is not None and tare is not None and printed_net is not None and abs((gross - tare) - printed_net) > Decimal("0.5"))
    return {
        "detected_sector_code": sec.value,
        "gross_weight_kg": gross,
        "tare_weight_kg": tare,
        "computed_net_weight_kg": computed_net,
        "weight_arithmetic_mismatch": mismatch,
    }


def build_sector_copilot_answer(
    *,
    prompt: str,
    scope: InternalWorkspaceScope,
    sector_code: AgricultureSectorCode,
    lang: str = "ar",
) -> dict[str, Any]:
    assert_internal_sector_access(scope, sector_code, "agri_copilot")
    prof = AGRICULTURE_SECTOR_PROFILES[sector_code]
    return {
        "allowed": True,
        "lang": lang,
        "sector_code": sector_code.value,
        "summary": prof.en_name if lang == "en" else prof.ar_name,
    }
