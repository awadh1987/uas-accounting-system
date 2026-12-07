from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from enum import Enum
from typing import TypeVar

try:
    from .sector_isolation_engine import (
        AgricultureSectorCode,
        SectorIsolationError,
        TenantBusinessType,
    )
except ImportError:
    from sector_isolation_engine import (
        AgricultureSectorCode,
        SectorIsolationError,
        TenantBusinessType,
    )


class MarketplaceParticipantRole(str, Enum):
    TENANT = "TENANT"
    TRADER = "TRADER"
    BROKER = "BROKER"
    PRODUCER = "PRODUCER"


@dataclass(frozen=True)
class InternalWorkspaceScope:
    tenant_id: str
    participant_role: MarketplaceParticipantRole
    business_type: TenantBusinessType
    is_specialized_single_sector: bool
    allowed_sectors: list[AgricultureSectorCode]


@dataclass
class ClientPortalOfferItem:
    offer_id: str
    seller_tenant_id: str
    seller_display_name: str
    seller_role: MarketplaceParticipantRole
    sector_code: AgricultureSectorCode
    item_name_ar: str
    allows_partial: bool
    unit_code: str
    unit_price: Decimal
    published_to_portal: bool
    available_bulk_qty: Decimal | None = None


T = TypeVar("T")


def create_internal_workspace_scope(
    *,
    tenant_id: str,
    participant_role: MarketplaceParticipantRole,
    business_type: TenantBusinessType,
    selected_sectors: list[AgricultureSectorCode],
) -> InternalWorkspaceScope:
    unique_sectors = list(dict.fromkeys(selected_sectors))
    allowed_sectors = unique_sectors if unique_sectors else [AgricultureSectorCode.QAT]

    return InternalWorkspaceScope(
        tenant_id=tenant_id,
        participant_role=participant_role,
        business_type=business_type,
        is_specialized_single_sector=len(allowed_sectors) == 1,
        allowed_sectors=allowed_sectors,
    )


def can_access_internal_sector(
    scope: InternalWorkspaceScope,
    target_sector: AgricultureSectorCode,
) -> bool:
    return target_sector in scope.allowed_sectors


def assert_internal_sector_access(
    scope: InternalWorkspaceScope,
    target_sector: AgricultureSectorCode,
    context_label: str = "internal_workspace",
) -> None:
    if not can_access_internal_sector(scope, target_sector):
        raise SectorIsolationError(
            f"SECTOR_ISOLATION_VIOLATION ({context_label}): "
            f"tenant '{scope.tenant_id}' ({scope.participant_role.value}) is not enabled for sector {target_sector.value}"
        )


def filter_internal_sector_items(
    scope: InternalWorkspaceScope,
    items: list[T],
) -> list[T]:
    allowed_set = set(scope.allowed_sectors)
    return [item for item in items if getattr(item, "sector_code") in allowed_set]


def list_client_portal_catalog(
    all_offers: list[ClientPortalOfferItem],
    *,
    sector_code: AgricultureSectorCode | None = None,
    seller_role: MarketplaceParticipantRole | None = None,
    only_partial_supported: bool = False,
) -> list[ClientPortalOfferItem]:
    results: list[ClientPortalOfferItem] = []
    for offer in all_offers:
        if not offer.published_to_portal:
            continue
        if sector_code is not None and offer.sector_code != sector_code:
            continue
        if seller_role is not None and offer.seller_role != seller_role:
            continue
        if only_partial_supported and not offer.allows_partial:
            continue
        results.append(offer)
    return results
