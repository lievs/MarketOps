"""Build sales and settlement reports from scoped Wildberries records."""

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

from .store import get, records
from .wb_data import money, stream_statuses

ZERO = Decimal(0)
OPERATION_FIELDS = {
    "orders": {"orders_units": 0, "orders_revenue": "0"},
    "sales": {"sales_units": 0, "sales_revenue": "0", "returns_units": 0, "returns": "0"},
}
FINANCE_COSTS = ("logistics", "storage", "acceptance", "penalties", "deductions")


@dataclass
class DailyRow:
    day: str
    subject: str
    payload: dict


def covers(status, day):
    return bool(status and status.get("coverage_from", "9999") <= day <= status.get("coverage_to", ""))


def is_covered(windows, start, end):
    if start > end:
        return True
    cursor = start
    for lower, upper in windows:
        if upper < cursor:
            continue
        if lower > cursor:
            return False
        if upper >= end:
            return True
        cursor = upper + timedelta(days=1)
    return False


async def finance_windows(db, cabinet):
    finance = await get(db, cabinet, "wb_sync", "finance")
    candidates = [row.payload for row in await records(db, cabinet, "wb_finance_window")]
    if finance:
        candidates.append(finance.payload)
    return sorted((date.fromisoformat(item["coverage_from"]), date.fromisoformat(item["coverage_to"]))
                  for item in candidates if item.get("coverage_from") and item.get("coverage_to"))


async def daily_operations(db, cabinet, start, end, imported, category=None, subject=None):
    statuses = await stream_statuses(db, cabinet)
    if not any(stream in statuses for stream in ("orders", "sales", "funnel", "funnel_previous")):
        return [row for row in imported if category is None or row.category == category]
    products = {row.key: row.payload for row in await records(db, cabinet, "product")}
    daily = {(row.day, row.subject): row.payload.copy() for row in imported}
    grouped = defaultdict(list)
    funnel_days = {row.day: row.payload for row in await records(db, cabinet, "wb_funnel_day", since=str(start), until=str(end))}
    for stream in ("orders", "sales", "funnel"):
        for row in await records(db, cabinet, "wb_" + stream, since=str(start), until=str(end), subject=subject):
            grouped[(row.day, row.subject)].append((stream, row.payload))
            if stream == "funnel":
                funnel_days.setdefault(row.day, {})
    for (day, sku), events in grouped.items():
        first = events[0][1]
        product = products.get(sku, {})
        current = daily.get((day, sku), {"date": day, "sku": sku,
                                        "name": product.get("name") or first.get("name") or sku,
                                        "category": product.get("category") or first.get("category") or "Без категории"})
        metrics = {stream: fields.copy() for stream, fields in OPERATION_FIELDS.items()
                   if covers(statuses.get(stream), day) or any(kind == stream for kind, _ in events)}
        for stream, event in events:
            if stream == "funnel":
                current["carts"] = event["carts"]
                continue
            count_key, money_key = {
                "sale": ("sales_units", "sales_revenue"),
                "return": ("returns_units", "returns"),
                "order": ("orders_units", "orders_revenue"),
                "cancelled": (None, None),
            }[event["type"]]
            if count_key is not None:
                metrics[stream][count_key] += 1
                metrics[stream][money_key] = str(money(metrics[stream][money_key]) + money(event["amount"]))
        for values in metrics.values():
            current.update(values)
        if "sales" in metrics:
            sales = metrics["sales"]
            current["wb_sales_net_amount"] = str(money(sales["sales_revenue"]) - money(sales["returns"]))
        daily[day, sku] = current
    for (day, sku), fields in daily.items():
        if covers(statuses.get("sales"), day):
            fields.setdefault("wb_sales_net_amount", "0")
        if day in funnel_days:
            if fields.get("carts") is None:
                fields["carts"] = 0
            if funnel_days[day].get("orders_loaded"):
                funnel = next((item for stream, item in grouped.get((day, sku), ()) if stream == "funnel"), {})
                fields.update({key: funnel.get(key, zero) for key, zero in OPERATION_FIELDS["orders"].items()})
    return [DailyRow(day, sku, fields) for (day, sku), fields in sorted(daily.items())
            if category is None or fields.get("category") == category]


async def wb_ads_for_days(db, cabinet, start, end, *, by_category=False):
    categories = {row.key: row.payload["category"] for row in await records(db, cabinet, "product")} if by_category else {}
    by_subject_day = defaultdict(list)
    for row in await records(db, cabinet, "ad_fact", since=str(start), until=str(end)):
        by_subject_day[row.subject, row.day].append(row.payload)
    result = defaultdict(lambda: {"ad_spend": ZERO, "impressions": ZERO, "clicks": ZERO})
    for (_, day), facts in by_subject_day.items():
        daily = next((fact for fact in facts if fact["hour"] is None), None)
        for fact in [daily] if daily is not None else facts:
            if by_category:
                for sku, spend in fact.get("sku_spend", {}).items():
                    if sku in categories:
                        result[day, categories[sku]]["ad_spend"] += money(spend)
                continue
            for key, source in (("ad_spend", "spend"), ("impressions", "impressions"), ("clicks", "clicks")):
                result[day][key] += money(fact.get(source))
    return result


async def finance_report(db, cabinet, start, end, category=None, sku=None, *, daily=False, by_category=False, by_sku=False):
    products = {row.key: row.payload for row in await records(db, cabinet, "product")}
    all_rows = await records(db, cabinet, "wb_finance", since=str(start), until=str(end), subject=sku)
    groups = defaultdict(list)
    for row in all_rows:
        item = row.payload
        current_category = products.get(row.subject, {}).get("category") or item["category"]
        if category is None or current_category == category:
            period = row.day if daily else row.day[:7]
            key = (period, current_category) if by_category else row.subject if by_sku else period
            groups[key].append(item)
    ads = await wb_ads_for_days(db, cabinet, start, end) if category is None and sku is None and not (by_category or by_sku) else {}
    ads_by_period = defaultdict(lambda: ZERO)
    for day, metrics in ads.items():
        ads_by_period[day if daily else day[:7]] += metrics["ad_spend"]
    result = {}
    for period, entries in sorted(groups.items()):
        def summed(key):
            return sum((money(item[key]) for item in entries), ZERO)

        gross, returns, payout = (summed(key) for key in ("gross_revenue", "returns", "payout"))
        costs = {key: summed(key) for key in FINANCE_COSTS}
        adjustments = summed("adjustments")
        units = defaultdict(int)
        for item in entries:
            units[item["sku"]] += item["units_net"]
        cogs = ZERO
        for identifier, quantity in units.items():
            if not quantity:
                continue
            cost = products.get(identifier, {}).get("unit_cost")
            if cost is None:
                cogs = None
                break
            cogs += money(cost) * quantity
        net = gross - returns
        settlement = payout - sum(costs.values(), ZERO) + adjustments
        result[period] = costs | {
            "sales_revenue": gross, "returns": returns, "net_revenue": net, "payout": payout,
            "net_units": Decimal(sum(units.values())),
            "returns_units": Decimal(sum(-item["units_net"] for item in entries if item["units_net"] < 0)),
            "adjustments": adjustments, "cogs": cogs, "settlement": settlement,
            "acquiring": summed("acquiring"), "ad_spend": ads_by_period.get(period),
            "margin_rub": settlement,
            "margin_pct": settlement * 100 / net if net > 0 else None,
        }
    return result
