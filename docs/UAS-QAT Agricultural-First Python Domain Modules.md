# **UAS-QAT Agricultural-First Python Domain Modules**

This document provides the three Python domain modules for the uas-qat agricultural and livestock platform (yemeni\_agri\_engine.py, sector\_isolation\_engine.py, and marketplace\_sector\_access.py) along with VPS operational rules for /var/www/uas-qat.

## **1\. Yemeni Agricultural Units, Lots, FEFO & Shrinkage (yemeni\_agri\_engine.py)**

Handles Yemeni produce categories, storage climates, warehouse tiers, quality grades, bundle-to-kilogram conversions, bulk versus partial pricing, FEFO lot allocation, and shrinkage/repacking tracking.

| Unit Code | Arabic Label | English Label | Default Factor to KG | Partial Split Allowed |
| :---- | :---- | :---- | :---- | :---- |
| KG | كجم | Kilogram | 1 | Yes |
| TON | طن | Ton | 1000 | Yes |
| ALAQIYAH | علاقية | Alaqiyah Bundle | 4 | Yes |
| RABTAH | ربطة | Bundle (Rabta) | 1 | No |
| CRATE | صندوق | Produce Crate | 12 | Yes |
| CARTON | كرتون | Carton | 10 | No |
| SACK | جوال | Sack (Jowal) | 50 | Yes |
| QUFFAH | قفة | Woven Basket (Quffah) | 20 | Yes |

from \_\_future\_\_ import annotations

from dataclasses import dataclass  
from datetime import datetime  
from decimal import Decimal, ROUND\_HALF\_UP  
from enum import Enum

class YemeniCropCategory(str, Enum):  
    QAT\_AND\_CASH\_CROPS \= "QAT\_AND\_CASH\_CROPS"  
    VEGETABLES \= "VEGETABLES"  
    FRUITS \= "FRUITS"  
    GRAINS\_LEGUMES\_PULSES \= "GRAINS\_LEGUMES\_PULSES"  
    HERBS\_AND\_SPICES \= "HERBS\_AND\_SPICES"  
    AGRI\_INPUTS \= "AGRI\_INPUTS"

class StorageClimateType(str, Enum):  
    DRY \= "DRY"  
    SHADED\_VENTILATED \= "SHADED\_VENTILATED"  
    COLD\_STORAGE \= "COLD\_STORAGE"

class WarehouseTier(str, Enum):  
    MAIN \= "MAIN"  
    SUB\_HUB \= "SUB\_HUB"  
    FIELD\_COLLECTION \= "FIELD\_COLLECTION"

class ProduceGrade(str, Enum):  
    GRADE\_A \= "GRADE\_A"  
    GRADE\_B \= "GRADE\_B"  
    GRADE\_C \= "GRADE\_C"  
    PROCESSING \= "PROCESSING"

@dataclass(frozen=True)  
class YemeniAgriUnitSpec:  
    code: str  
    ar\_label: str  
    en\_label: str  
    default\_factor\_to\_kg: Decimal  
    allows\_partial\_split: bool

YEMENI\_AGRI\_UNITS: dict\[str, YemeniAgriUnitSpec\] \= {  
    "KG": YemeniAgriUnitSpec("KG", "كجم", "Kilogram", Decimal("1"), True),  
    "TON": YemeniAgriUnitSpec("TON", "طن", "Ton", Decimal("1000"), True),  
    "ALAQIYAH": YemeniAgriUnitSpec("ALAQIYAH", "علاقية", "Alaqiyah Bundle", Decimal("4"), True),  
    "RABTAH": YemeniAgriUnitSpec("RABTAH", "ربطة", "Bundle (Rabta)", Decimal("1"), False),  
    "CRATE": YemeniAgriUnitSpec("CRATE", "صندوق", "Produce Crate", Decimal("12"), True),  
    "CARTON": YemeniAgriUnitSpec("CARTON", "كرتون", "Carton", Decimal("10"), False),  
    "SACK": YemeniAgriUnitSpec("SACK", "جوال", "Sack (Jowal)", Decimal("50"), True),  
    "QUFFAH": YemeniAgriUnitSpec("QUFFAH", "قفة", "Woven Basket (Quffah)", Decimal("20"), True),  
}

@dataclass  
class HarvestLotBatch:  
    lot\_id: str  
    item\_id: str  
    category: YemeniCropCategory  
    farm\_name: str  
    harvest\_cycle\_label: str  
    harvested\_at: datetime  
    grade: ProduceGrade  
    warehouse\_tier: WarehouseTier  
    climate\_type: StorageClimateType  
    available\_kg: Decimal  
    unit\_price\_per\_kg: Decimal  
    plot\_or\_well\_label: str \| None \= None  
    expires\_at: datetime \| None \= None  
    cell\_or\_bin\_code: str \| None \= None  
    partial\_markup\_pct: Decimal \= Decimal("0")

def \_round\_quant(val: Decimal, places: str) \-\> Decimal:  
    return val.quantize(Decimal(places), rounding=ROUND\_HALF\_UP)

def convert\_between\_agri\_units(  
    quantity: Decimal \| float \| int \| str,  
    from\_unit\_code: str,  
    to\_unit\_code: str,  
    custom\_factor\_to\_kg: dict\[str, Decimal\] \| None \= None,  
) \-\> Decimal:  
    qty \= Decimal(str(quantity))  
    from\_code \= from\_unit\_code.upper()  
    to\_code \= to\_unit\_code.upper()

    from\_spec \= YEMENI\_AGRI\_UNITS.get(from\_code)  
    to\_spec \= YEMENI\_AGRI\_UNITS.get(to\_code)

    from\_factor \= (  
        custom\_factor\_to\_kg.get(from\_code)  
        if custom\_factor\_to\_kg and from\_code in custom\_factor\_to\_kg  
        else from\_spec.default\_factor\_to\_kg if from\_spec else None  
    )  
    to\_factor \= (  
        custom\_factor\_to\_kg.get(to\_code)  
        if custom\_factor\_to\_kg and to\_code in custom\_factor\_to\_kg  
        else to\_spec.default\_factor\_to\_kg if to\_spec else None  
    )

    if not from\_factor or not to\_factor or to\_factor \<= 0:  
        raise ValueError(f"Unsupported agricultural unit conversion: {from\_unit\_code} \-\> {to\_unit\_code}")

    kg \= qty \* from\_factor  
    return \_round\_quant(kg / to\_factor, "0.0001")

def calculate\_partial\_or\_bulk\_price(  
    lot: HarvestLotBatch,  
    requested\_kg: Decimal \| float \| int \| str,  
    bulk\_threshold\_kg: Decimal \= Decimal("100"),  
) \-\> dict\[str, Decimal \| bool\]:  
    req\_kg \= Decimal(str(requested\_kg))  
    is\_bulk\_sale \= req\_kg \>= bulk\_threshold\_kg  
    is\_partial\_sale \= (not is\_bulk\_sale) and req\_kg \< min(lot.available\_kg, bulk\_threshold\_kg)

    markup\_multiplier \= (  
        Decimal("1") \+ (lot.partial\_markup\_pct / Decimal("100"))  
        if is\_partial\_sale  
        else Decimal("1")  
    )  
    effective\_price\_per\_kg \= \_round\_quant(lot.unit\_price\_per\_kg \* markup\_multiplier, "0.01")  
    line\_total \= \_round\_quant(req\_kg \* effective\_price\_per\_kg, "0.01")

    return {  
        "line\_total": line\_total,  
        "effective\_price\_per\_kg": effective\_price\_per\_kg,  
        "is\_partial\_sale": is\_partial\_sale,  
        "is\_bulk\_sale": is\_bulk\_sale,  
    }

def select\_fefo\_lots(  
    lots: list\[HarvestLotBatch\],  
    needed\_kg: Decimal \| float \| int \| str,  
) \-\> list\[dict\[str, HarvestLotBatch \| Decimal\]\]:  
    remaining \= Decimal(str(needed\_kg))  
    max\_dt \= datetime.max

    eligible \= \[lot for lot in lots if lot.available\_kg \> 0\]  
    eligible.sort(  
        key=lambda l: (  
            l.expires\_at if l.expires\_at is not None else max\_dt,  
            l.harvested\_at,  
        )  
    )

    allocations: list\[dict\[str, HarvestLotBatch \| Decimal\]\] \= \[\]  
    for lot in eligible:  
        if remaining \<= 0:  
            break  
        take\_kg \= min(lot.available\_kg, remaining)  
        allocations.append({"lot": lot, "allocated\_kg": \_round\_quant(take\_kg, "0.001")})  
        remaining \= \_round\_quant(remaining \- take\_kg, "0.001")

    return allocations

def record\_shrinkage\_and\_repack(  
    \*,  
    available\_kg: Decimal \| float \| int \| str,  
    shrinkage\_kg: Decimal \| float \| int \| str,  
    reason\_ar: str,  
    climate\_type: StorageClimateType,  
) \-\> dict\[str, Decimal \| bool \| str\]:  
    avail \= Decimal(str(available\_kg))  
    req\_shrink \= Decimal(str(shrinkage\_kg))  
    clean\_shrink \= max(Decimal("0"), min(avail, req\_shrink))  
    remaining\_kg \= \_round\_quant(avail \- clean\_shrink, "0.001")

    return {  
        "remaining\_kg": remaining\_kg,  
        "shrinkage\_kg": clean\_shrink,  
        "requires\_ledger\_adjustment": clean\_shrink \> 0,  
        "note": f"\[{climate\_type.value}\] {reason\_ar} ({clean\_shrink} كجم)",  
    }

## **2\. Sector Isolation & Onboarding Selection (sector\_isolation\_engine.py)**

Enforces sector boundaries across Qat, Vegetables, Fruits, Crops/Grains, Livestock (Sheep, Goats, Cattle), Dairy, and Herbs/Spices/Agricultural Inputs, and builds isolated warehouse/inventory scopes at onboarding.

from \_\_future\_\_ import annotations

from dataclasses import dataclass  
from decimal import Decimal  
from enum import Enum

class AgricultureSectorCode(str, Enum):  
    QAT \= "QAT"  
    VEGETABLES \= "VEGETABLES"  
    FRUITS \= "FRUITS"  
    CROPS\_GRAINS \= "CROPS\_GRAINS"  
    LIVESTOCK \= "LIVESTOCK"  
    DAIRY \= "DAIRY"  
    HERBS\_SPICES\_INPUTS \= "HERBS\_SPICES\_INPUTS"

class TenantBusinessType(str, Enum):  
    FARMER\_PRODUCER \= "FARMER\_PRODUCER"  
    HERDER\_LIVESTOCK\_RANCH \= "HERDER\_LIVESTOCK\_RANCH"  
    WHOLESALE\_TRADER \= "WHOLESALE\_TRADER"  
    MARKET\_COMMISSION\_AGENT \= "MARKET\_COMMISSION\_AGENT"  
    COLD\_DRY\_WAREHOUSE\_OPERATOR \= "COLD\_DRY\_WAREHOUSE\_OPERATOR"  
    DAIRY\_PROCESSOR \= "DAIRY\_PROCESSOR"  
    INTEGRATED\_AGRI\_ENTERPRISE \= "INTEGRATED\_AGRI\_ENTERPRISE"

@dataclass(frozen=True)  
class SectorProfileDefinition:  
    code: AgricultureSectorCode  
    ar\_name: str  
    en\_name: str  
    priority\_rank: int  
    default\_units: list\[str\]  
    allowed\_storage\_climates: list\[str\]  
    loss\_terminology\_ar: list\[str\]  
    recommended\_tenant\_types: list\[TenantBusinessType\]

AGRICULTURE\_SECTOR\_PROFILES: dict\[AgricultureSectorCode, SectorProfileDefinition\] \= {  
    AgricultureSectorCode.QAT: SectorProfileDefinition(  
        code=AgricultureSectorCode.QAT,  
        ar\_name="القات وتجارة القات",  
        en\_name="Qat Trading & Fresh Leaf",  
        priority\_rank=1,  
        default\_units=\["ALAQIYAH", "RABTAH", "KG"\],  
        allowed\_storage\_climates=\["SHADED\_VENTILATED", "COLD\_STORAGE"\],  
        loss\_terminology\_ar=\["ذبول / جفاف", "هدر", "تالف"\],  
        recommended\_tenant\_types=\[  
            TenantBusinessType.FARMER\_PRODUCER,  
            TenantBusinessType.WHOLESALE\_TRADER,  
            TenantBusinessType.MARKET\_COMMISSION\_AGENT,  
            TenantBusinessType.INTEGRATED\_AGRI\_ENTERPRISE,  
        \],  
    ),  
    AgricultureSectorCode.VEGETABLES: SectorProfileDefinition(  
        code=AgricultureSectorCode.VEGETABLES,  
        ar\_name="الخضروات",  
        en\_name="Fresh Vegetables",  
        priority\_rank=2,  
        default\_units=\["CRATE", "CARTON", "QUFFAH", "KG"\],  
        allowed\_storage\_climates=\["COLD\_STORAGE", "SHADED\_VENTILATED", "DRY"\],  
        loss\_terminology\_ar=\["تالف", "انكماش وزني", "هدر فرز"\],  
        recommended\_tenant\_types=\[  
            TenantBusinessType.FARMER\_PRODUCER,  
            TenantBusinessType.WHOLESALE\_TRADER,  
            TenantBusinessType.COLD\_DRY\_WAREHOUSE\_OPERATOR,  
            TenantBusinessType.INTEGRATED\_AGRI\_ENTERPRISE,  
        \],  
    ),  
    AgricultureSectorCode.FRUITS: SectorProfileDefinition(  
        code=AgricultureSectorCode.FRUITS,  
        ar\_name="الفواكه",  
        en\_name="Fresh Fruits",  
        priority\_rank=3,  
        default\_units=\["CARTON", "CRATE", "KG"\],  
        allowed\_storage\_climates=\["COLD\_STORAGE", "SHADED\_VENTILATED"\],  
        loss\_terminology\_ar=\["تلف نضج", "كدمات", "هدر تبريد"\],  
        recommended\_tenant\_types=\[  
            TenantBusinessType.FARMER\_PRODUCER,  
            TenantBusinessType.WHOLESALE\_TRADER,  
            TenantBusinessType.COLD\_DRY\_WAREHOUSE\_OPERATOR,  
            TenantBusinessType.INTEGRATED\_AGRI\_ENTERPRISE,  
        \],  
    ),  
    AgricultureSectorCode.CROPS\_GRAINS: SectorProfileDefinition(  
        code=AgricultureSectorCode.CROPS\_GRAINS,  
        ar\_name="المحاصيل والحبوب والبقوليات",  
        en\_name="Crops, Grains & Legumes",  
        priority\_rank=4,  
        default\_units=\["SACK", "TON", "KG"\],  
        allowed\_storage\_climates=\["DRY"\],  
        loss\_terminology\_ar=\["رطوبة / تسوس", "فرق وزن جوال", "هدر تخزين"\],  
        recommended\_tenant\_types=\[  
            TenantBusinessType.FARMER\_PRODUCER,  
            TenantBusinessType.WHOLESALE\_TRADER,  
            TenantBusinessType.COLD\_DRY\_WAREHOUSE\_OPERATOR,  
            TenantBusinessType.INTEGRATED\_AGRI\_ENTERPRISE,  
        \],  
    ),  
    AgricultureSectorCode.LIVESTOCK: SectorProfileDefinition(  
        code=AgricultureSectorCode.LIVESTOCK,  
        ar\_name="المواشي والأغنام والابقار",  
        en\_name="Livestock (Sheep, Goats, Cattle)",  
        priority\_rank=5,  
        default\_units=\["HEAD", "HERD\_LOT", "LIVE\_KG"\],  
        allowed\_storage\_climates=\["LIVESTOCK\_PEN", "SHADED\_VENTILATED"\],  
        loss\_terminology\_ar=\["نافق", "نقص وزن", "استبعاد صحي"\],  
        recommended\_tenant\_types=\[  
            TenantBusinessType.HERDER\_LIVESTOCK\_RANCH,  
            TenantBusinessType.WHOLESALE\_TRADER,  
            TenantBusinessType.INTEGRATED\_AGRI\_ENTERPRISE,  
        \],  
    ),  
    AgricultureSectorCode.DAIRY: SectorProfileDefinition(  
        code=AgricultureSectorCode.DAIRY,  
        ar\_name="الألبان ومنتجاتها",  
        en\_name="Dairy & Milk Operations",  
        priority\_rank=6,  
        default\_units=\["LITER", "KG", "CARTON"\],  
        allowed\_storage\_climates=\["MILK\_CHILLER", "COLD\_STORAGE"\],  
        loss\_terminology\_ar=\["فساد / حموضة", "فاقد تبريد", "فاقد تصنيع"\],  
        recommended\_tenant\_types=\[  
            TenantBusinessType.DAIRY\_PROCESSOR,  
            TenantBusinessType.HERDER\_LIVESTOCK\_RANCH,  
            TenantBusinessType.INTEGRATED\_AGRI\_ENTERPRISE,  
        \],  
    ),  
    AgricultureSectorCode.HERBS\_SPICES\_INPUTS: SectorProfileDefinition(  
        code=AgricultureSectorCode.HERBS\_SPICES\_INPUTS,  
        ar\_name="الأعشاب والتوابل والمدخلات الزراعية",  
        en\_name="Herbs, Spices & Agricultural Inputs",  
        priority\_rank=7,  
        default\_units=\["KG", "SACK", "CARTON"\],  
        allowed\_storage\_climates=\["DRY", "SHADED\_VENTILATED"\],  
        loss\_terminology\_ar=\["هدر عبوات", "تلف صلاحية", "فرق جرد"\],  
        recommended\_tenant\_types=\[  
            TenantBusinessType.FARMER\_PRODUCER,  
            TenantBusinessType.WHOLESALE\_TRADER,  
            TenantBusinessType.COLD\_DRY\_WAREHOUSE\_OPERATOR,  
            TenantBusinessType.INTEGRATED\_AGRI\_ENTERPRISE,  
        \],  
    ),  
}

@dataclass  
class SectorIsolatedInventoryRecord:  
    tenant\_id: str  
    sector\_code: AgricultureSectorCode  
    warehouse\_id: str  
    item\_id: str  
    lot\_id: str  
    quantity: Decimal  
    unit\_code: str

class SectorIsolationError(Exception):  
    """Raised when an operation attempts to cross sector boundaries."""

def assert\_same\_sector\_isolation(  
    source\_sector: AgricultureSectorCode,  
    target\_sector: AgricultureSectorCode,  
    context\_label: str,  
) \-\> None:  
    if source\_sector \!= target\_sector:  
        raise SectorIsolationError(  
            f"SECTOR\_ISOLATION\_VIOLATION ({context\_label}): "  
            f"cannot mix or transfer across sectors {source\_sector.value} \-\> {target\_sector.value}"  
        )

def filter\_inventory\_by\_sector(  
    records: list\[SectorIsolatedInventoryRecord\],  
    tenant\_id: str,  
    sector\_code: AgricultureSectorCode,  
) \-\> list\[SectorIsolatedInventoryRecord\]:  
    return \[  
        r for r in records  
        if r.tenant\_id \== tenant\_id and r.sector\_code \== sector\_code  
    \]

def build\_onboarding\_sector\_selection(  
    tenant\_type: TenantBusinessType,  
    selected\_sectors: list\[AgricultureSectorCode\],  
) \-\> dict\[str, object\]:  
    unique\_sectors \= list(dict.fromkeys(selected\_sectors))  
    ordered \= (  
        sorted(unique\_sectors, key=lambda s: AGRICULTURE\_SECTOR\_PROFILES\[s\].priority\_rank)  
        if unique\_sectors  
        else \[AgricultureSectorCode.QAT\]  
    )

    return {  
        "tenant\_type": tenant\_type,  
        "enabled\_sectors": ordered,  
        "primary\_sector": ordered\[0\],  
        "isolated\_warehouse\_scopes": \[f"wh:{s.value.lower()}" for s in ordered\],  
        "isolated\_inventory\_scopes": \[f"inv:{s.value.lower()}" for s in ordered\],  
    }

## **3\. Specialized Internal Scope vs. Cross-Sector Client Portal (marketplace\_sector\_access.py)**

Keeps specialized internal workspaces strictly scoped to enabled sectors while allowing buyers on the client portal to filter and purchase across all sectors, tenants, traders, and brokers.

from \_\_future\_\_ import annotations

from dataclasses import dataclass  
from decimal import Decimal  
from enum import Enum  
from typing import TypeVar

from sector\_isolation\_engine import AgricultureSectorCode, TenantBusinessType

class MarketplaceParticipantRole(str, Enum):  
    TENANT \= "TENANT"  
    TRADER \= "TRADER"  
    BROKER \= "BROKER"  
    PRODUCER \= "PRODUCER"

@dataclass(frozen=True)  
class InternalWorkspaceScope:  
    tenant\_id: str  
    participant\_role: MarketplaceParticipantRole  
    business\_type: TenantBusinessType  
    is\_specialized\_single\_sector: bool  
    allowed\_sectors: list\[AgricultureSectorCode\]

@dataclass  
class ClientPortalOfferItem:  
    offer\_id: str  
    seller\_tenant\_id: str  
    seller\_display\_name: str  
    seller\_role: MarketplaceParticipantRole  
    sector\_code: AgricultureSectorCode  
    item\_name\_ar: str  
    allows\_partial: bool  
    unit\_code: str  
    unit\_price: Decimal  
    published\_to\_portal: bool  
    available\_bulk\_qty: Decimal \| None \= None

T \= TypeVar("T")

def create\_internal\_workspace\_scope(  
    \*,  
    tenant\_id: str,  
    participant\_role: MarketplaceParticipantRole,  
    business\_type: TenantBusinessType,  
    selected\_sectors: list\[AgricultureSectorCode\],  
) \-\> InternalWorkspaceScope:  
    unique\_sectors \= list(dict.fromkeys(selected\_sectors))  
    allowed\_sectors \= unique\_sectors if unique\_sectors else \[AgricultureSectorCode.QAT\]

    return InternalWorkspaceScope(  
        tenant\_id=tenant\_id,  
        participant\_role=participant\_role,  
        business\_type=business\_type,  
        is\_specialized\_single\_sector=len(allowed\_sectors) \== 1,  
        allowed\_sectors=allowed\_sectors,  
    )

def can\_access\_internal\_sector(  
    scope: InternalWorkspaceScope,  
    target\_sector: AgricultureSectorCode,  
) \-\> bool:  
    return target\_sector in scope.allowed\_sectors

def filter\_internal\_sector\_items(  
    scope: InternalWorkspaceScope,  
    items: list\[T\],  
) \-\> list\[T\]:  
    allowed\_set \= set(scope.allowed\_sectors)  
    return \[item for item in items if getattr(item, "sector\_code") in allowed\_set\]

def list\_client\_portal\_catalog(  
    all\_offers: list\[ClientPortalOfferItem\],  
    \*,  
    sector\_code: AgricultureSectorCode \| None \= None,  
    seller\_role: MarketplaceParticipantRole \| None \= None,  
    only\_partial\_supported: bool \= False,  
) \-\> list\[ClientPortalOfferItem\]:  
    results: list\[ClientPortalOfferItem\] \= \[\]  
    for offer in all\_offers:  
        if not offer.published\_to\_portal:  
            continue  
        if sector\_code is not None and offer.sector\_code \!= sector\_code:  
            continue  
        if seller\_role is not None and offer.seller\_role \!= seller\_role:  
            continue  
        if only\_partial\_supported and not offer.allows\_partial:  
            continue  
        results.append(offer)  
    return results

## **4\. VPS Operational & File Creation Instructions (/var/www/uas-qat)**

1. Work exclusively inside /var/www/uas-qat (uas-qat.service) on root@199.247.0.53, keeping /var/www/trading-ye and /opt/eventledger untouched.  
2. Create the target directory and save the Python modules cleanly:  
   mkdir \-p /var/www/uas-qat/src/lib/agriculture\_py  
3. Purge any temporary test tenants, test registry entries, or ephemeral test databases created during testing in the same run.  
4. Restore service ownership for /var/www/uas-qat and enforce 0600 permissions on .env\* and backups/\* after running commands as root.
