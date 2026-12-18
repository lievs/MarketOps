from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from .analytics import rounded
from .store import get, records
from .wb_reports import FINANCE_COSTS

ZERO = Decimal(0)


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


async def balance_statement(db, cabinet, start, end):
    closing_day = end + timedelta(days=1)
    anchors = {date.fromisoformat(row.day): Decimal(row.payload["amount"])
               for row in await records(db, cabinet, "finance_opening", until=str(closing_day))}
    anchor_days = sorted(anchors)
    windows = await finance_windows(db, cabinet)
    relevant = [day for day in anchor_days if day <= start]
    first = relevant[-1] if relevant else start
    ledger = await records(db, cabinet, "wb_finance", since=str(first), until=str(end))
    payouts = await records(db, cabinet, "finance_payout", since=str(first), until=str(end))
    daily = defaultdict(lambda: ZERO)
    totals = {"accruals": ZERO, "reversals": ZERO, "withholdings": ZERO, "adjustments": ZERO}
    for row in ledger:
        item = row.payload
        payout = Decimal(item["payout"])
        withholding = sum((Decimal(item[key]) for key in FINANCE_COSTS), ZERO)
        adjustment = Decimal(item["adjustments"])
        day = date.fromisoformat(row.day)
        daily[day] += payout - withholding + adjustment
        if day >= start:
            totals["accruals"] += max(ZERO, payout)
            totals["reversals"] += min(ZERO, payout)
            totals["withholdings"] -= withholding
            totals["adjustments"] += adjustment

    payout_total = ZERO
    payout_items = []
    for row in payouts:
        day = date.fromisoformat(row.day)
        amount = Decimal(row.payload["amount"])
        daily[day] -= amount
        if day >= start:
            payout_total += amount
            payout_items.append(row.payload | {"date": row.day})

    def boundary(day):
        eligible = [anchor for anchor in anchor_days if anchor <= day]
        if not eligible:
            if not anchor_days:
                return {"value": None, "source": "missing_opening", "anchor_date": None}
            anchor = anchor_days[0]
            if not is_covered(windows, day, anchor - timedelta(days=1)):
                return {"value": None, "source": "missing_history", "anchor_date": str(anchor)}
            movement = sum((amount for day_key, amount in daily.items() if day <= day_key < anchor), ZERO)
            return {"value": rounded(anchors[anchor] - movement), "source": "calculated", "anchor_date": str(anchor)}
        anchor = eligible[-1]
        if anchor == day:
            return {"value": rounded(anchors[anchor]), "source": "confirmed", "anchor_date": str(anchor)}
        if not is_covered(windows, anchor, day - timedelta(days=1)):
            return {"value": None, "source": "missing_history", "anchor_date": str(anchor)}
        movement = sum((amount for day_key, amount in daily.items() if anchor <= day_key < day), ZERO)
        return {"value": rounded(anchors[anchor] + movement), "source": "calculated", "anchor_date": str(anchor)}

    opening, closing = boundary(start), boundary(closing_day)
    movement = sum((value for day, value in daily.items() if start <= day <= end), ZERO)
    complete = is_covered(windows, start, end)
    difference = None
    if complete and opening["source"] == closing["source"] == "confirmed":
        difference = Decimal(closing["value"]) - Decimal(opening["value"]) - movement
    live = await get(db, cabinet, "settings", "wb_current_balance")
    return {
        "date_from": str(start), "date_to": str(end), "opening": opening, "closing": closing,
        "movements": {key: rounded(value) for key, value in totals.items()} | {
            "payouts": rounded(-payout_total) if payout_items else None, "change": rounded(movement),
        },
        "reconciliation_difference": rounded(difference), "finance_complete": complete,
        "has_movements": bool(payout_items) or any(row.day >= str(start) for row in ledger),
        "payouts": payout_items, "current_wb": live.payload if live else None,
    }
