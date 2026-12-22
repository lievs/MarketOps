"""Read-only Wildberries catalog, operations, and settlement feeds."""

import asyncio
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal
from itertools import batched

from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from .db import Record, timestamp
from .ingest import audit
from .providers import ProviderError
from .store import get, put, records

STATISTICS = "https://statistics-api.wildberries.ru"
ANALYTICS = "https://seller-analytics-api.wildberries.ru"
FINANCE = "https://finance-api.wildberries.ru"
CONTENT = "https://content-api.wildberries.ru"
PRICES = "https://discounts-prices-api.wildberries.ru"
STOCKS = "https://marketplace-api.wildberries.ru"
STREAMS = ("orders", "sales", "finance", "balance", "catalog", "prices", "stocks", "funnel", "buyout")


def money(value):
    return Decimal(str(value)) if value not in (None, "") else Decimal(0)


def sku_id(value):
    return str(int(value))


def amount(row, field):
    return abs(money(row[field]))


async def fetch_events(client, stream, start):
    date_from = str(start)
    events = {}
    for _ in range(20):
        data = await client.request("GET", f"{STATISTICS}/api/v1/supplier/{stream}", headers=client.headers,
                                    params={"dateFrom": date_from, "flag": 0})
        for row in data:
            key = row["saleID"] if stream == "sales" else row["srid"]
            if not key or not row["nmId"]:
                continue
            state = ("return" if str(key).startswith("R") else "sale") if stream == "sales" else (
                "cancelled" if row["isCancel"] else "order")
            events[key] = {
                "sku": sku_id(row["nmId"]), "date": row["date"][:10], "type": state,
                "amount": str(amount(row, "priceWithDisc")),
                "category": row.get("subject") or row.get("category") or "Без категории",
                "name": row.get("supplierArticle") or str(row["nmId"]),
            }
        if len(data) < 80_000:
            return events
        cursor = data[-1]["lastChangeDate"]
        if cursor == date_from:
            raise ProviderError("provider_pagination_stalled")
        date_from = cursor
        await asyncio.sleep(61)
    raise ProviderError("provider_pagination_limit")


async def pages(client, method, url, kwargs, unwrap, limit=1000):
    items = []
    for page in range(100):
        response = await client.request(method, url, headers=client.headers, **kwargs(page * limit, limit))
        batch = unwrap(response)
        if not isinstance(batch, list):
            raise ProviderError("provider_invalid_response")
        items.extend(batch)
        if len(batch) < limit:
            return items
    raise ProviderError("provider_pagination_limit")


async def fetch_cards(client):
    result = {}
    cursor = {"limit": 100}
    for _ in range(1000):
        response = await client.request("POST", CONTENT + "/content/v2/get/cards/list", headers=client.headers,
                                        json={"settings": {"cursor": cursor, "filter": {"withPhoto": -1}}})
        for row in response["cards"]:
            picture = (row.get("photos") or [{}])[0]
            sku = sku_id(row["nmID"])
            result[sku] = {
                "name": row.get("title") or row.get("vendorCode") or sku,
                "category": row.get("subjectName") or "Без категории",
                "main_image_url": picture.get("big"),
                "seller_sku": row.get("vendorCode"),
                "chrt_ids": [size["chrtID"] for size in row.get("sizes", []) if size.get("chrtID")],
            }
        remote = response["cursor"]
        if remote["total"] < cursor["limit"]:
            return result
        next_cursor = {"limit": 100, "updatedAt": remote["updatedAt"], "nmID": remote["nmID"]}
        if next_cursor == cursor:
            raise ProviderError("provider_pagination_stalled")
        cursor = next_cursor
    raise ProviderError("provider_pagination_limit")


async def fetch_prices(client):
    goods = await pages(client, "GET", PRICES + "/api/v2/list/goods/filter",
                       lambda offset, limit: {"params": {"limit": limit, "offset": offset}},
                       lambda data: data["data"]["listGoods"])
    result = {}
    for row in goods:
        prices = [money(size["discountedPrice"]) for size in row.get("sizes", []) if size.get("discountedPrice") is not None]
        if prices and row.get("currencyIsoCode4217") == "RUB":
            result[sku_id(row["nmID"])] = {"price": str(min(prices))}
    return result


async def fetch_stocks(client):
    entries = await pages(client, "POST", ANALYTICS + "/api/analytics/v1/stocks-report/wb-warehouses",
                          lambda offset, limit: {"json": {"limit": limit, "offset": offset}},
                          lambda data: data["data"]["items"])
    stock = defaultdict(lambda: {"stock_wb": 0, "in_way_to_client": 0, "in_way_from_client": 0})
    for row in entries:
        item = stock[sku_id(row["nmId"])]
        for target, source in (("stock_wb", "quantity"), ("in_way_to_client", "inWayToClient"), ("in_way_from_client", "inWayFromClient")):
            item[target] += max(int(row[source]), 0)
    return dict(stock)


async def fetch_seller_stocks(client, charts):
    warehouses = await client.request("GET", STOCKS + "/api/v3/warehouses", headers=client.headers)
    counts = defaultdict(int)
    chart_ids = list(charts)
    for warehouse in warehouses:
        if warehouse.get("isDeleted", False):
            continue
        for offset in range(0, len(chart_ids), 1000):
            data = await client.request("POST", f"{STOCKS}/api/v3/stocks/{int(warehouse['id'])}",
                                        headers=client.headers, json={"chrtIds": chart_ids[offset:offset + 1000]})
            for item in data["stocks"]:
                sku = charts.get(item.get("chrtId"))
                if sku is not None:
                    counts[sku] += max(0, int(item["amount"]))
    return dict(counts)


async def funnel_rows(client, start, end):
    return await pages(client, "POST", ANALYTICS + "/api/analytics/v3/sales-funnel/products",
                       lambda offset, limit: {"json": {"selectedPeriod": {"start": str(start), "end": str(end)},
                                                       "skipDeletedNm": False, "limit": limit, "offset": offset}},
                       lambda data: data["data"]["products"])


async def fetch_funnel(client, day):
    result = {}
    for row in await funnel_rows(client, day, day):
        product = row["product"]
        selected = row["statistic"]["selected"]
        result[sku_id(product["nmId"])] = {
            "carts": selected["cartCount"], "orders_units": selected["orderCount"],
            "orders_revenue": str(Decimal(str(selected["orderSum"]))),
            "name": product.get("title"), "category": product.get("subjectName"),
        }
    return result


async def fetch_buyout(client, day):
    data = await funnel_rows(client, day - timedelta(days=13), day)
    rates = {}
    for row in data:
        selected = row["statistic"]["selected"]
        available = selected["buyoutCount"] or selected["cancelCount"]
        rates[sku_id(row["product"]["nmId"])] = selected["conversions"]["buyoutPercent"] if available else None
    return rates


def finance_event(row):
    # Quantity and amount on return lines are reported as magnitudes.
    operation = row.get("sellerOperName")
    is_sale = operation == "Продажа"
    is_return = operation == "Возврат"
    payout = money(row.get("forPay"))
    if is_return:
        payout = -abs(payout)
    delivery = money(row.get("deliveryService")) + money(row.get("rebillLogisticCost"))
    return {
        "sku": sku_id(row["nmId"]) if row.get("nmId") else None,
        "date": row["rrDate"][:10],
        "operation": operation or None,
        "document_type": row.get("docTypeName") or None,
        "report_id": str(row["reportId"]) if row.get("reportId") is not None else None,
        "product_name": row.get("title") or None,
        "seller_sku": row.get("vendorCode") or None,
        "currency": row.get("currency") or "RUB",
        "payment_processing": row.get("paymentProcessing") or None,
        "details": {key: str(money(row[key])) for key in
                    ("ppvzSalesCommission", "ppvzReward", "cashbackAmount", "cashbackDiscount",
                     "cashbackCommissionChange", "rebillLogisticCost", "installmentCofinancingAmount")
                    if row.get(key) not in (None, "") and money(row[key])},
        "category": row.get("subjectName") or "Без категории",
        "gross_revenue": str(abs(money(row.get("retailAmount"))) if is_sale else Decimal(0)),
        "returns": str(abs(money(row.get("retailAmount"))) if is_return else Decimal(0)),
        "units_net": abs(int(row.get("quantity") or 0)) * (-1 if is_return else 1) if is_sale or is_return else 0,
        "payout": str(payout),
        "acquiring": str(-abs(money(row.get("acquiringFee"))) if is_return else money(row.get("acquiringFee"))),
        "logistics": str(delivery), "storage": str(money(row.get("paidStorage"))),
        "acceptance": str(money(row.get("paidAcceptance"))), "penalties": str(money(row.get("penalty"))),
        "deductions": str(money(row.get("deduction"))), "adjustments": str(money(row.get("additionalPayment"))),
    }


async def fetch_finance(client, start, end):
    cursor = 0
    result = {}
    for _ in range(20):
        rows = await client.request("POST", FINANCE + "/api/finance/v1/sales-reports/detailed", headers=client.headers,
                                    allow_empty=True, json={"dateFrom": str(start), "dateTo": str(end),
                                                            "limit": 100_000, "rrdId": cursor, "period": "daily"})
        for row in rows:
            result[str(row["rrdId"])] = finance_event(row)
        if len(rows) < 100_000:
            return result
        next_cursor = rows[-1]["rrdId"]
        if next_cursor == cursor:
            raise ProviderError("provider_pagination_stalled")
        cursor = next_cursor
        await asyncio.sleep(61)
    raise ProviderError("provider_pagination_limit")


async def fetch_balance(client):
    payload = await client.request("GET", FINANCE + "/api/v1/account/balance", headers=client.headers)
    return {"currency": payload["currency"], "current": str(money(payload["current"])),
            "for_withdraw": str(money(payload["for_withdraw"])), "observed_at": timestamp()}


async def product_patch(db, cabinet, sku, values):
    entry = await get(db, cabinet, "product", sku)
    previous = entry.payload if entry else {"sku": sku, "name": sku, "category": "Без категории",
                                            "stock": None, "price": None, "unit_cost": None}
    current = previous | values
    for field in ("price", "stock", "main_image_url"):
        if previous.get(field) is not None and current[field] != previous[field]:
            await audit(db, cabinet, f"{field}_changed", "product", sku, {field: previous[field]},
                        {field: current[field]}, source="marketplace_sync", outcome="observed", sku=sku)
    await put(db, cabinet, "product", sku, current, subject=sku, category=current["category"])


async def import_stream(db, cabinet, stream, data, today):
    if stream == "finance":
        insert = sqlite_insert if db.bind.dialect.name == "sqlite" else pg_insert
        stmt = insert(Record.__table__)
        stmt = stmt.on_conflict_do_update(
            index_elements=["cabinet_id", "kind", "key"],
            set_={field: stmt.excluded[field] for field in ("day", "subject", "category", "payload")},
        )
        rows = (
            {"cabinet_id": cabinet.id, "kind": "wb_finance", "key": str(key), "day": payload["date"],
             "subject": payload["sku"] or "", "category": payload["category"], "payload": payload}
            for key, payload in data.items()
        )
        for batch in batched(rows, 500):
            await db.execute(stmt, list(batch))
    elif stream in {"orders", "sales"}:
        for key, payload in data.items():
            await put(db, cabinet, f"wb_{stream}", str(key), payload, day=payload["date"],
                      subject=payload["sku"] or "", category=payload["category"])
    elif stream == "balance":
        await put(db, cabinet, "settings", "wb_current_balance", data)
    elif stream in {"catalog", "prices"}:
        for sku, values in data.items():
            await product_patch(db, cabinet, sku, values)
    elif stream == "stocks":
        existing = {row.key: row.payload for row in await records(db, cabinet, "product")}
        for sku in existing.keys() | data.keys():
            product = existing.get(sku, {})
            warehouse = data.get(sku, {"stock_wb": 0, "in_way_to_client": 0, "in_way_from_client": 0})
            await product_patch(db, cabinet, sku, warehouse | {"stock": warehouse["stock_wb"] + (product.get("stock_seller") or 0)})
    elif stream == "seller_stocks":
        for row in await records(db, cabinet, "product"):
            sku = row.key
            quantity = data.get(sku, 0)
            await product_patch(db, cabinet, sku, {"stock_seller": quantity, "stock": quantity + (row.payload.get("stock_wb") or 0)})
    elif stream in {"funnel", "funnel_previous"}:
        day = str(today - timedelta(days=1 if stream == "funnel" else 2))
        for row in await records(db, cabinet, "wb_funnel", since=day, until=day):
            if row.subject not in data:
                await db.delete(row)
        for sku, metrics in data.items():
            await put(db, cabinet, "wb_funnel", f"{day}:{sku}", metrics, day=day, subject=sku)
        await put(db, cabinet, "wb_funnel_day", day, {"count": len(data), "orders_loaded": True}, day=day)
    elif stream == "buyout":
        for row in await records(db, cabinet, "product"):
            await product_patch(db, cabinet, row.key, {"buyout_pct_14": data.get(row.key)})


async def stream_statuses(db, cabinet):
    return {row.key: row.payload for row in await records(db, cabinet, "wb_sync")}


def incremental_start(status, today, overlap):
    initial = today - timedelta(days=30)
    if status.get("synced_at"):
        return max(initial, datetime.fromisoformat(status["synced_at"]).date() - timedelta(days=overlap))
    return initial


async def sync_wb_data(db, cabinet, client, now, *, include_finance=True):
    statuses = await stream_statuses(db, cabinet)
    today = now.date()
    windows = {name: incremental_start(statuses.get(name, {}), today, overlap)
               for name, overlap in (("orders", 2), ("sales", 2), ("finance", 14))}
    chart_to_sku = {int(chart): row.key for row in await records(db, cabinet, "product")
                    for chart in row.payload.get("chrt_ids", [])}
    streams = [
        ("orders", cabinet.interval, lambda: fetch_events(client, "orders", windows["orders"])),
        ("sales", cabinet.interval, lambda: fetch_events(client, "sales", windows["sales"])),
        ("balance", 60, lambda: fetch_balance(client)),
        ("catalog", 120, lambda: fetch_cards(client)),
        ("prices", 60, lambda: fetch_prices(client)),
        ("stocks", 60, lambda: fetch_stocks(client)),
        ("funnel", 90, lambda: fetch_funnel(client, today - timedelta(days=1))),
        ("funnel_previous", 240, lambda: fetch_funnel(client, today - timedelta(days=2))),
        ("buyout", 240, lambda: fetch_buyout(client, today - timedelta(days=1))),
    ]
    if include_finance:
        streams.append(("finance", 120, lambda: fetch_finance(client, windows["finance"], today - timedelta(days=1))))
    if chart_to_sku:
        streams.append(("seller_stocks", 60, lambda: fetch_seller_stocks(client, chart_to_sku)))

    async def fetch_one(name, interval, run):
        previous = statuses.get(name, {})
        needs_order_fields = name in {"funnel", "funnel_previous"} and not previous.get("order_fields_attempted")
        if previous.get("attempt_at") and not needs_order_fields:
            last_attempt = datetime.fromisoformat(previous["attempt_at"]).astimezone(now.tzinfo)
            new_day = name in {"funnel", "funnel_previous", "finance"} and last_attempt.date() < today
            if not new_day and now - last_attempt < timedelta(minutes=interval):
                return name, None, None
        try:
            return name, await run(), None
        except ProviderError as error:
            return name, None, error.code
        except (KeyError, TypeError, ValueError, ArithmeticError, AttributeError):
            return name, None, "provider_invalid_response"

    results = await asyncio.gather(*(fetch_one(*stream) for stream in streams))
    for name, data, error in results:
        if data is None and error is None:
            continue
        status = statuses.get(name, {}) | {"attempt_at": timestamp(), "error": error}
        if name in {"funnel", "funnel_previous"}:
            status["order_fields_attempted"] = True
        if error is None:
            async with db.begin_nested():
                await import_stream(db, cabinet, name, data, today)
            status |= {"synced_at": timestamp(), "count": len(data)}
            if name in windows:
                start = windows[name]
                previous_end = status.get("coverage_to")
                if previous_end and start <= date.fromisoformat(previous_end) + timedelta(days=1):
                    start = min(start, date.fromisoformat(status["coverage_from"]))
                status |= {"coverage_from": str(start), "coverage_to": str(today if name != "finance" else today - timedelta(days=1))}
        await put(db, cabinet, "wb_sync", name, status)
