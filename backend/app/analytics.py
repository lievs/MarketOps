from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from zoneinfo import ZoneInfo

from .store import get, records
from .wb_reports import covers, daily_operations, finance_report, finance_windows, is_covered, wb_ads_for_days
from .wb_data import stream_statuses

ZERO = Decimal(0)
HUNDRED = Decimal(100)
CENT = Decimal("0.01")
COSTS = ("cogs", "commissions", "logistics", "storage", "acceptance", "penalties", "ad_spend")
MARKETPLACE_COSTS = COSTS[1:]
FIELDS = ("orders_units", "orders_revenue", "sales_units", "sales_revenue", "returns",
          "returns_units", "carts", "impressions", "clicks", *COSTS)
PERCENTAGE_POINTS = {"drr_orders_pct", "drr_sales_pct", "margin_pct"}


def clock(cabinet):
    return datetime.now(ZoneInfo(cabinet.timezone))


def rounded(value):
    return str(value.quantize(CENT, rounding=ROUND_HALF_UP)) if value is not None else None


def divide(numerator, denominator, scale=1):
    if numerator is None or denominator is None or denominator == 0:
        return None
    return numerator / denominator * scale


def total(rows, key):
    if not rows or any(row.get(key) is None for row in rows):
        return None
    return sum((Decimal(row[key]) for row in rows), ZERO)


def aggregate(rows):
    values = {field: total(rows, field) for field in FIELDS}
    sales, returns, spend = (values[field] for field in ("sales_revenue", "returns", "ad_spend"))
    revenue = sales - returns if sales is not None and returns is not None else None
    profit = None
    if revenue is not None and all(values[cost] is not None for cost in MARKETPLACE_COSTS):
        profit = revenue - sum(values[cost] for cost in MARKETPLACE_COSTS)
    return values | {
        "net_revenue": revenue,
        "margin_rub": profit,
        "margin_pct": divide(profit, revenue, HUNDRED) if revenue is not None and revenue > 0 else None,
        "drr_orders_pct": divide(spend, values["orders_revenue"], HUNDRED),
        "drr_sales_pct": divide(spend, sales, HUNDRED),
        "ctr_pct": divide(values["clicks"], values["impressions"], HUNDRED),
    }


def compare(current, previous):
    result = {}
    for name, value in current.items():
        baseline = previous.get(name)
        change = value - baseline if value is not None and baseline is not None else None
        is_pp = name in PERCENTAGE_POINTS or name == "ctr_pct"
        result[name] = {
            "value": rounded(value),
            "previous_value": rounded(baseline),
            "change_pct": rounded(divide(change, abs(baseline), HUNDRED)) if baseline and not is_pp else None,
            "change_pp": rounded(change) if is_pp else None,
            "status": "complete" if value is not None else "pending",
        }
    return result


async def daily_rows(db, cabinet, start, end, category=None, subject=None):
    live_wb = cabinet.marketplace == "wildberries" and not cabinet.demo
    imported = await records(db, cabinet, "daily", since=str(start), until=str(end),
                             category=None if live_wb else category, subject=subject)
    return await daily_operations(db, cabinet, start, end, imported, category, subject) if live_wb else imported


def period_status(rows, values):
    return "pending" if not rows else ("partial" if any(value is None for value in values.values()) else "complete")


async def wb_totals(db, cabinet, start, end, category=None):
    if cabinet.marketplace != "wildberries" or cabinet.demo:
        return {}, {}, []
    if category is None:
        ads = await wb_ads_for_days(db, cabinet, start, end)
    else:
        breakdown = await wb_ads_for_days(db, cabinet, start, end, by_category=True)
        ads = {day: {"ad_spend": stats["ad_spend"]} for (day, name), stats in breakdown.items() if name == category}
    finance = await finance_report(db, cabinet, start, end, category, daily=True)
    return ads, finance, await finance_windows(db, cabinet)


def apply_wb_totals(values, ads, finance, *, covered, sales_amount):
    empty = ZERO if covered else None
    net = finance["net_revenue"] if finance else empty
    values.update(
        sales_units=finance["net_units"] if finance else empty,
        sales_revenue=sales_amount,
        returns_units=finance["returns_units"] if finance else empty,
        returns=finance["returns"] if finance else empty,
        net_revenue=net,
        margin_rub=finance["margin_rub"] if finance else empty,
        margin_pct=finance["margin_pct"] if finance else None,
    )
    if ads:
        values.update(ads)
        values["drr_orders_pct"] = divide(ads["ad_spend"], values["orders_revenue"], HUNDRED)
        if "clicks" in ads:
            values["ctr_pct"] = divide(ads["clicks"], ads["impressions"], HUNDRED)
    values["drr_sales_pct"] = divide(values["ad_spend"], sales_amount, HUNDRED) if sales_amount is not None and sales_amount > 0 else None
    return values


def wb_net_sales(rows, status, day):
    if not rows and covers(status, day):
        return ZERO
    return total(rows, "wb_sales_net_amount")


def apply_funnel_coverage(values, coverage):
    if coverage is not None:
        if values["carts"] is None:
            values["carts"] = ZERO
        if coverage.get("orders_loaded") and values["orders_units"] is None:
            values.update(orders_units=ZERO, orders_revenue=ZERO)
    return values


def pulse_period_totals(days):
    if len(days) == 1:
        return days[0]
    ratios = {
        "drr_orders_pct": ("ad_spend", "orders_revenue"),
        "drr_sales_pct": ("ad_spend", "sales_revenue"),
        "margin_pct": ("margin_rub", "net_revenue"),
        "ctr_pct": ("clicks", "impressions"),
    }
    values = {}
    for key in (name for name in days[0] if name not in ratios):
        amounts = [day[key] for day in days if day[key] is not None]
        values[key] = sum(amounts, ZERO) if amounts else None
    for key, (numerator, denominator) in ratios.items():
        paired = [day for day in days if day[numerator] is not None and day[denominator] is not None]
        base = sum((day[denominator] for day in paired), ZERO)
        values[key] = divide(sum((day[numerator] for day in paired), ZERO), base, HUNDRED) if base > 0 else None
    return values


async def pulse(db, cabinet, day, category=None, *, start=None):
    start = start or day
    length = (day - start).days + 1
    comparison_start = start - timedelta(days=length)
    comparison_end = start - timedelta(days=1)
    dates = [comparison_start + timedelta(days=offset) for offset in range(2 * length)]
    by_day, by_category = defaultdict(list), defaultdict(list)
    for row in await daily_rows(db, cabinet, comparison_start, day):
        by_day[row.day].append(row.payload)
        by_category[row.day, row.payload["category"]].append(row.payload)
    ads, finance, windows = await wb_totals(db, cabinet, comparison_start, day)
    live_wb = cabinet.marketplace == "wildberries" and not cabinet.demo
    statuses, funnel, ads_by_category, finance_by_category = {}, {}, {}, {}
    if live_wb:
        statuses = await stream_statuses(db, cabinet)
        funnel = {row.day: row.payload for row in await records(
            db, cabinet, "wb_funnel_day", since=str(comparison_start), until=str(day),
        )}
        ads_by_category = await wb_ads_for_days(db, cabinet, comparison_start, day, by_category=True)
        finance_by_category = await finance_report(db, cabinet, comparison_start, day, daily=True, by_category=True)
    covered = {report_date: is_covered(windows, report_date, report_date) for report_date in dates}

    def day_totals(report_date, name=None):
        day_key = str(report_date)
        rows = by_day[day_key] if name is None else by_category[day_key, name]
        values = aggregate(rows)
        if live_wb:
            if name is None:
                apply_funnel_coverage(values, funnel.get(day_key))
                ad_stats, finance_stats = ads.get(day_key), finance.get(day_key)
            else:
                key = (day_key, name)
                stats = ads_by_category.get(key)
                ad_stats = {"ad_spend": stats["ad_spend"]} if stats is not None else None
                finance_stats = finance_by_category.get(key)
            apply_wb_totals(values, ad_stats, finance_stats, covered=covered[report_date],
                            sales_amount=wb_net_sales(rows, statuses.get("sales"), day_key))
        return values

    days = [day_totals(report_date) for report_date in dates]
    current, previous = days[length:], days[:length]
    a, b = pulse_period_totals(current), pulse_period_totals(previous)
    names = {name for _, name in by_category} | {name for _, name in finance_by_category}
    source_issues = {}
    orders_source = None
    if live_wb:
        order_sources = {
            "funnel" if funnel.get(str(report_date), {}).get("orders_loaded") else "operational"
            for report_date, totals in zip(dates[length:], current) if totals["orders_units"] is not None
        }
        orders_source = "mixed" if len(order_sources) > 1 else next(iter(order_sources), None)
        for metric, source in (("carts", "funnel"), ("margin_rub", "finance"), ("sales_revenue", "sales")):
            if a[metric] is None:
                status = statuses.get(source, {})
                source_issues[metric] = status.get("error") or ("no_rows_for_date" if status.get("synced_at") else "pending")
            elif any(values[metric] is None for values in current):
                source_issues[metric] = "partial_period"
    categories = []
    for name in sorted(names):
        if category and name != category:
            continue
        category_days = [day_totals(report_date, name) for report_date in dates]
        metrics = compare(pulse_period_totals(category_days[length:]), pulse_period_totals(category_days[:length]))
        categories.append({"category_id": name, "metrics": metrics})
    days_with_data = sum(any(value is not None for value in values.values()) for values in current)
    return {
        "cabinet_id": cabinet.id,
        "date": str(day),
        "date_from": str(start),
        "date_to": str(day),
        "comparison_date": str(comparison_end),
        "comparison_from": str(comparison_start),
        "comparison_to": str(comparison_end),
        "days_with_data": days_with_data,
        "period_days": length,
        "timezone": cabinet.timezone,
        "currency": "RUB",
        "status": "partial" if 0 < days_with_data < length else period_status(days_with_data, a),
        "source_issues": source_issues,
        "orders_source": orders_source,
        "wb_net_sales": live_wb,
        "totals": compare(a, b),
        "categories": categories,
    }


async def series(db, cabinet, start, end, category=None):
    by_day = defaultdict(list)
    for row in await daily_rows(db, cabinet, start, end, category):
        by_day[row.day].append(row.payload)
    result = []
    ads, finance, windows = await wb_totals(db, cabinet, start, end, category)
    coverage = {}
    live_wb = cabinet.marketplace == "wildberries" and not cabinet.demo
    sales_sync = await get(db, cabinet, "wb_sync", "sales") if live_wb else None
    if category is None and live_wb:
        coverage = {row.day: row.payload for row in await records(db, cabinet, "wb_funnel_day", since=str(start), until=str(end))}
    for offset in range((end - start).days + 1):
        report_date = start + timedelta(days=offset)
        day = str(report_date)
        rows = by_day[day]
        totals = aggregate(rows)
        if live_wb:
            apply_funnel_coverage(totals, coverage.get(day))
            apply_wb_totals(totals, ads.get(day), finance.get(day), covered=is_covered(windows, report_date, report_date),
                            sales_amount=wb_net_sales(rows, sales_sync.payload if sales_sync else None, day))
        result.append({"date": day, "status": period_status(rows or any(value is not None for value in totals.values()), totals),
                       "metrics": {key: rounded(value) for key, value in totals.items()}})
    return result


def ad_totals(rows):
    impressions, clicks, spend, orders = (total(rows, key) for key in (
        "impressions", "clicks", "spend", "orders_revenue"))
    values = {
        "impressions": impressions, "clicks": clicks, "ad_spend": spend, "orders_revenue": orders,
        "drr_orders_pct": divide(spend, orders, HUNDRED), "ctr_pct": divide(clicks, impressions, HUNDRED),
        "cpc": divide(spend, clicks), "carts": total(rows, "carts"),
    }
    return {key: rounded(value) for key, value in values.items()}


async def advertising(db, cabinet, start, end):
    by_campaign_day = defaultdict(list)
    for row in await records(db, cabinet, "ad_fact", since=str(start), until=str(end)):
        by_campaign_day[row.subject, row.day].append(row.payload)
    by_day, by_campaign = defaultdict(list), defaultdict(list)
    for (subject, day), facts in by_campaign_day.items():
        daily = next((fact for fact in facts if fact["hour"] is None), None)
        selected = [daily] if daily is not None else facts
        by_day[day].extend(selected)
        by_campaign[subject].extend(selected)
    campaign_rows = await records(db, cabinet, "campaign")
    series = []
    for offset in range((end - start).days + 1):
        day = str(start + timedelta(days=offset))
        series.append({"date": day, "status": "partial" if by_day[day] else "pending",
                       "metrics": ad_totals(by_day[day])})
    return {
        "date_from": str(start), "date_to": str(end),
        "first_data_date": min((day for day, facts in by_day.items() if facts), default=None),
        "last_data_date": max((day for day, facts in by_day.items() if facts), default=None),
        "totals": ad_totals([fact for facts in by_day.values() for fact in facts]),
        "campaign_count": len(campaign_rows),
        "campaigns_with_data": len(by_campaign),
        "campaigns": {subject: ad_totals(facts) for subject, facts in by_campaign.items()},
        "items": series,
    }


async def abc(db, cabinet, start, end, metric, category=None):
    grouped = defaultdict(list)
    for row in await daily_rows(db, cabinet, start, end, category):
        grouped[row.subject].append(row.payload)
    ledger = await finance_report(db, cabinet, start, end, category, by_sku=True) if (
        metric == "margin_rub" and cabinet.marketplace == "wildberries" and not cabinet.demo) else {}
    ranked = [(sku, rows[-1]["name"], rows[-1]["category"], (
        ledger[sku][metric] if sku in ledger else aggregate(rows)[metric])) for sku, rows in grouped.items()]
    ranked.sort(key=lambda item: (item[3] is None, -(item[3] or ZERO), item[0]))
    denominator = sum((max(item[3] or ZERO, ZERO) for item in ranked), ZERO)
    cumulative = ZERO
    result = []
    for sku, name, category, value in ranked:
        group = None
        if value is not None:
            group = "C"
            if value > 0:
                group = "A" if cumulative < denominator * Decimal(".80") else (
                    "B" if cumulative < denominator * Decimal(".95") else "C")
                cumulative += value
        result.append({"sku": sku, "name": name, "category": category, "value": rounded(value), "group": group,
                       "share_pct": rounded(divide(max(value, ZERO), denominator, HUNDRED)) if value is not None else None})
    return result


async def pnl(db, cabinet, start, end, category=None, sku=None):
    if cabinet.marketplace == "wildberries" and not cabinet.demo:
        ledger = await finance_report(db, cabinet, start, end, category, sku)
        if ledger:
            return [{"month": month, "source": "wb_finance", "status": "complete",
                     "metrics": {key: rounded(value) for key, value in totals.items()}}
                    for month, totals in ledger.items()]
    grouped = defaultdict(list)
    for row in await daily_rows(db, cabinet, start, end, category, sku):
        grouped[row.day[:7]].append(row.payload)
    return [
        {"month": month, "status": period_status(rows, totals),
         "metrics": {key: rounded(totals[key]) for key in ("sales_revenue", "returns", "net_revenue",
                                                            *COSTS, "margin_rub", "margin_pct")}}
        for month, rows in sorted(grouped.items())
        for totals in [aggregate(rows)]
    ]


async def inventory(db, cabinet, view_days=None):
    today = clock(cabinet).date()
    sales = defaultdict(dict)
    for row in await daily_rows(db, cabinet, today - timedelta(days=30), today - timedelta(days=1)):
        units = row.payload.get("sales_units")
        returns = row.payload.get("returns_units")
        if units is not None and returns is not None:
            sales[row.subject][row.day] = units - returns
    sale_coverage = (await stream_statuses(db, cabinet)).get("sales") if cabinet.marketplace == "wildberries" and not cabinet.demo else None
    policies = {row.key: row.payload for row in await records(db, cabinet, "stock_policy")}
    result = []
    for row in await records(db, cabinet, "product"):
        product = row.payload
        policy = policies.get(row.key, {})
        days = view_days if view_days is not None else policy.get("lookback_days", 14)
        live_wb = cabinet.marketplace == "wildberries" and not cabinet.demo
        if live_wb:
            days = 14
        window = [sales[row.key].get(str(day), 0 if covers(sale_coverage, str(day)) else None)
                  for offset in range(1, days + 1) for day in [today - timedelta(days=offset)]]
        rate = None if any(value is None for value in window) else Decimal(max(0, sum(window))) / days
        stock = product["stock"]
        effective = Decimal(stock) if stock is not None else None
        if live_wb:
            warehouse, outbound, inbound, buyout = (
                product.get(key) for key in ("stock_wb", "in_way_to_client", "in_way_from_client", "buyout_pct_14"))
            effective = None
            if warehouse is not None and outbound is not None and inbound is not None and (buyout is not None or not outbound):
                effective = Decimal(warehouse) + Decimal(outbound) * Decimal(buyout or 0) / HUNDRED + Decimal(inbound)
        cover = divide(effective, rate) if rate is not None and effective is not None else None
        threshold = Decimal(policy.get("excess_days") or 60)
        is_excess = (cover is not None and cover > threshold) or (rate == 0 and effective is not None and effective > 0)
        low = policy.get("low_units")
        low_days = policy.get("low_days")
        critical = policy.get("critical_units")
        is_low = (low is not None and stock is not None and stock <= low) or (
            low_days is not None and cover is not None and cover <= Decimal(low_days))
        status = "critical" if critical is not None and stock is not None and stock <= critical else (
            "low" if is_low else "unknown" if rate is None or effective is None else
            "no_sales" if rate == 0 else "overstock" if is_excess else "ok")
        result.append(product | {"coverage_days": rounded(cover), "sales_per_day": rounded(rate),
                      "status": status, "lookback_days": days, "effective_stock": rounded(effective),
                      "is_excess": is_excess, "excess_days_threshold": rounded(threshold),
                      "retail_value": rounded(Decimal(product["price"]) * stock) if product["price"] is not None and stock is not None else None,
                      "capital": rounded(Decimal(product["unit_cost"]) * stock) if product["unit_cost"] is not None and stock is not None else None,
                      "policy": policy})
    return result


async def impact(db, cabinet, event, days):
    day = datetime.fromisoformat(event["occurred_at"]).astimezone(ZoneInfo(cabinet.timezone)).date()
    sku = event.get("sku")
    before = await daily_rows(db, cabinet, day - timedelta(days=days), day - timedelta(days=1), subject=sku)
    end = day + timedelta(days=days)
    after = await daily_rows(db, cabinet, day + timedelta(days=1), end, subject=sku)
    current, previous = aggregate([row.payload for row in after]), aggregate([row.payload for row in before])
    keys = ("ctr_pct", "carts", "orders_units", "drr_orders_pct", "margin_rub")
    return {
        "before": {"from": str(day - timedelta(days=days)), "to": str(day - timedelta(days=1))},
        "after": {"from": str(day + timedelta(days=1)), "to": str(end)},
        "status": "pending" if end >= clock(cabinet).date() else (
            "complete" if len({row.day for row in before}) == len({row.day for row in after}) == days
            and all(current[key] is not None and previous[key] is not None for key in keys) else "partial"),
        "metrics": compare({key: current[key] for key in keys}, previous),
    }
