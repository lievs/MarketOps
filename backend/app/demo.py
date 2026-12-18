from datetime import timedelta
from decimal import Decimal

from .analytics import clock
from .ingest import audit, ingest
from .models import AdFact, Campaign, Daily, ImportBatch, Product, StockPolicy
from .store import put

CATALOG = (
    ("A101", "Льняная рубашка", "Одежда", 2690, 810, 6, 23),
    ("A102", "Базовая футболка", "Одежда", 1390, 420, 9, 350),
    ("A103", "Хлопковый свитшот", "Одежда", 3290, 1010, 4, 180),
    ("A104", "Шоппер Classic", "Аксессуары", 1190, 310, 5, 17),
    ("A105", "Кепка Weekend", "Аксессуары", 1490, 390, 3, 242),
    ("A106", "Термокружка 350 мл", "Дом", 1890, 560, 5, 82),
)


async def seed(db, cabinet):
    today = clock(cabinet).date()
    multiplier = 1 if cabinet.marketplace == "wildberries" else 2
    batch = ImportBatch()
    for pos, (sku, name, category, price, cost, pace, quantity) in enumerate(CATALOG):
        batch.products.append(Product(sku=sku, name=name, category=category, stock=quantity * multiplier,
                                      price=price, unit_cost=cost))
        campaign_id = f"RK-{2401 + pos}"
        bid = 166 + 13 * pos
        batch.campaigns.append(Campaign(id=campaign_id, name=f"{name} • поиск", sku=sku,
                                        category=category, status="active" if pos != 4 else "paused", bid=bid))
        for offset in range(49, 0, -1):
            day = today - timedelta(days=offset)
            sales = max(1, pace + ((day.toordinal() * (pos + 2)) % 7) - 3) * multiplier
            orders = sales + (day.day + pos) % 4
            carts = orders * 3 + pos
            impressions = 320 * orders + 80 * pos
            clicks = orders * 11 + carts
            spend = 100 * orders + 90 * ((day.day + pos) % 5)
            batch.daily.append(Daily(date=day, sku=sku, name=name, category=category, orders_units=orders,
                                     orders_revenue=orders * price, sales_units=sales, sales_revenue=sales * price,
                                     returns_units=int((offset + pos) % 9 == 0),
                                     returns=price if (offset + pos) % 9 == 0 else 0, cogs=sales * cost,
                                     commissions=Decimal(sales * price) * Decimal(".16"), logistics=sales * 118,
                                     storage=quantity * 2, acceptance=sales * 11, penalties=0, ad_spend=spend,
                                     carts=carts, impressions=impressions, clicks=clicks))
            batch.ad_facts.append(AdFact(campaign_id=campaign_id, date=day, impressions=impressions, clicks=clicks,
                                         carts=carts, orders_revenue=orders * price, sales_revenue=sales * price,
                                         spend=spend))
        await put(db, cabinet, "stock_policy", sku, StockPolicy(low_units=25, low_days=3, critical_units=5).model_dump(mode="json"))
    await ingest(db, cabinet, batch)
    await audit(db, cabinet, "bid_changed", "campaign", "RK-2401", {"bid": "180.00"}, {"bid": "166.00"},
                sku="A101", source="automation", occurred_at=f"{today - timedelta(days=9)}T08:45:00+00:00")
    await audit(db, cabinet, "price_changed", "product", "A104", {"price": "1090.00"}, {"price": "1190.00"},
                sku="A104", occurred_at=f"{today - timedelta(days=5)}T10:12:00+00:00")
    await put(db, cabinet, "rule", "demo-rule", {
        "id": "demo-rule", "name": "ДРР выше 7%", "kind": "bid", "scope": "cabinet", "enabled": True,
        "priority": 100, "version": 1, "category_id": None, "campaign_id": None,
        "conditions": [{"metric": "drr_orders_pct", "window": "local_day", "op": "gt", "value": "7"}],
        "action": {"type": "change_bid_pct", "value": "-10", "min_bid": "100", "max_bid": "450",
                   "cooldown_minutes": 120, "max_changes_per_day": 3},
    })
