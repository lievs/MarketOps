import operator
import os
from datetime import datetime, timedelta
from decimal import Decimal
from uuid import uuid4

from .analytics import CENT, HUNDRED, clock, divide, inventory, pulse, total
from .db import timestamp
from .ingest import audit
from .notification_content import (alerts_text, bounded_text, digest_text, display_amount,
                                   enabled, event_for_key, excess_lines, preferences, telegram_recipients)
from .store import get, put, records

OPERATORS = {"gt": operator.gt, "gte": operator.ge, "lt": operator.lt,
             "lte": operator.le, "eq": operator.eq}


def metrics(rows):
    impressions, clicks, carts, spend, orders, sales = (
        total(rows, field) for field in ("impressions", "clicks", "carts", "spend", "orders_revenue", "sales_revenue")
    )
    return {"impressions": impressions, "clicks": clicks, "spend": spend, "ctr_pct": divide(clicks, impressions, HUNDRED),
            "cpc": divide(spend, clicks), "cpm": divide(spend, impressions, 1000), "drr_orders_pct": divide(spend, orders, HUNDRED),
            "drr_sales_pct": divide(spend, sales, HUNDRED), "cart_conversion_pct": divide(carts, clicks, HUNDRED)}


def window_metrics(facts, window, end, shift=0):
    if window == "local_day":
        day = str(end.date() - timedelta(days=shift + 1))
        daily = facts.get((day, None))
        hourly = [facts.get((day, hour)) for hour in range(24)]
        rows = [daily] if daily is not None else hourly if all(hourly) else []
    else:
        count = 1 if window == "1h" else 24
        times = [end - timedelta(hours=offset + shift * count) for offset in range(1, count + 1)]
        candidates = [facts.get((str(item.date()), item.hour)) for item in times]
        rows = candidates if all(candidates) else []
    return metrics(rows)


def evaluate_conditions(conditions, facts, end):
    checked = {}
    for condition in conditions:
        window, name = condition["window"], condition["metric"]
        now = window_metrics(facts, window, end)
        value = now.get(name)
        if name == "cart_conversion_delta_pp":
            previous = window_metrics(facts, window, end, 1)["cart_conversion_pct"]
            latest = now["cart_conversion_pct"]
            value = latest - previous if latest is not None and previous is not None else None
        if value is None or not OPERATORS[condition["op"]](value, Decimal(condition["value"])):
            return None
        checked[name] = str(value)
    return checked


async def notification_chats(db, cabinet):
    destination = await get(db, cabinet, "settings", "telegram")
    if destination and (destination.payload.get("encrypted_token") or os.getenv("MARKETOPS_TELEGRAM_TOKEN")):
        return telegram_recipients(destination)
    return []


async def enqueue(db, cabinet, key, message, *, settings=None):
    event = event_for_key(key)
    if settings is None:
        settings = await preferences(db, cabinet)
    if not enabled(settings, event):
        return
    existing = await get(db, cabinet, "notification", key)
    if existing and (event not in {"digest", "digest_alerts"} or existing.payload["status"] != "unconfigured"):
        return
    chat_ids = await notification_chats(db, cabinet)
    if existing and not chat_ids:
        return
    previous = existing.payload if existing else {}
    await put(db, cabinet, "notification", key, {
        "text": message, "status": "queued" if chat_ids else "unconfigured",
        "chat_id": chat_ids[0] if chat_ids else None,
        "deliveries": dict.fromkeys(chat_ids, "queued"),
        "created_at": previous.get("created_at", timestamp()), "updated_at": timestamp(), "attempts": 0, "event": event,
    })


async def episode(db, cabinet, key, state, label, *, settings, batch=None, notify=True):
    row = await get(db, cabinet, "episode", key)
    previous = row.payload if row else {"active": False, "sequence": 0}
    active = state is not None
    sequence = previous["sequence"] + int(active and not previous["active"])
    state_changed = previous["state"] != state if "state" in previous else previous["active"] != active
    change = previous.get("change", previous["sequence"]) + int(state_changed)
    if state_changed and notify:
        if batch is not None:
            batch[active].append(label)
        else:
            title = state if active else f"Алерт закрыт · {previous.get('state') or 'Условие больше не выполняется'}"
            await enqueue(db, cabinet, f"{key}:change:{change}", f"{cabinet.name} · {title}\n{label}", settings=settings)
    if row or active:
        values = {"active": active, "sequence": sequence, "state": state, "change": change, "label": label}
        if values != previous:
            await put(db, cabinet, "episode", key, values)
    return sequence


def stock_alert(item, label):
    state = {"low": "Низкий остаток", "critical": "Критический остаток"}.get(item["status"])
    return state, f"{label} · {item['stock']} шт." if item["stock"] is not None else label


def excess_alert(item, label):
    coverage = item["coverage_days"]
    if item["is_excess"] and coverage is not None:
        return f"{label} — {display_amount(coverage)} дн."
    return None


async def daily_alert_message(db, cabinet, now, settings, items=None):
    active = []
    excess = []
    if enabled(settings, "ad_alert"):
        for row in await records(db, cabinet, "episode"):
            item = row.payload
            if row.key.startswith("ad:") and item["active"] and item.get("label"):
                active.append(f"{item.get('state') or 'Сработало правило рекламы'} · {item['label']}")
    low_stock = enabled(settings, "low_stock")
    overstock = enabled(settings, "overstock")
    if low_stock or overstock:
        if items is None:
            items = await inventory(db, cabinet)
        for item in items:
            label = f"{item['name']} ({item['sku']})"
            if low_stock:
                state, message = stock_alert(item, label)
                if state:
                    active.append(f"{state} · {message}")
            if overstock:
                message = excess_alert(item, label)
                if message:
                    excess.append(message)
    if {"competitor_price", "price_protection"}.intersection(settings.events):
        since = now - timedelta(days=1)
        for row in await records(db, cabinet, "notification"):
            event = event_for_key(row.key)
            if event in {"competitor_price", "price_protection"} and enabled(settings, event):
                if datetime.fromisoformat(row.payload["created_at"]) >= since:
                    active.append(row.payload["text"].removeprefix(f"{cabinet.name} · "))
    return alerts_text(cabinet.name, now.date(), active, excess)


async def automation(db, cabinet):
    now = clock(cabinet)
    settings = await preferences(db, cabinet)
    end = now.replace(minute=0, second=0, microsecond=0)
    latest_day = end.date() - timedelta(days=1)
    facts = {}
    for row in await records(db, cabinet, "ad_fact", since=str(end.date() - timedelta(days=4))):
        facts.setdefault(row.subject, {})[(row.day, row.payload["hour"])] = row.payload
    rules = sorted(
        (row.payload for row in await records(db, cabinet, "rule") if row.payload["enabled"] and not row.payload.get("archived")),
        key=lambda rule: (rule["priority"], rule["id"]),
    )
    checked_ads = set()
    bid_actions = 0
    for row in await records(db, cabinet, "campaign"):
        campaign = row.payload
        if campaign["status"] != "active":
            continue
        match = None
        for rule in rules:
            if rule["campaign_id"] not in (None, campaign["id"]) or rule["category_id"] not in (None, campaign["category"]):
                continue
            conditions = rule["conditions"]
            observed = evaluate_conditions(conditions, facts.get(row.key, {}), end)
            if rule["kind"] == "alert":
                label = f"{campaign['name']} ({campaign.get('sku') or 'без артикула'}) · РК {row.key}"
                if observed:
                    label += " · " + ", ".join(f"{name}: {value}" for name, value in observed.items())
                key = f"ad:{rule['id']}:{row.key}"
                checked_ads.add(key)
                state = "Сработало правило рекламы" if observed else None
                await episode(db, cabinet, key, state, label, settings=settings)
            elif observed and match is None:
                match = rule, observed
        if match is None or campaign["mode"] != "auto" or campaign["bid"] is None:
            continue
        rule, observed = match
        action = rule["action"]
        window_key = str(latest_day) if all(cond["window"] == "local_day" for cond in rule["conditions"]) else end.isoformat()
        key = f"bid:{row.key}:{rule['id']}:{rule['version']}:{campaign['version']}:{window_key}"
        if await get(db, cabinet, "audit", key):
            continue
        bid = Decimal(campaign["bid"])
        proposed = max(Decimal(action["min_bid"]), min(Decimal(action["max_bid"]),
                       (bid * (1 + Decimal(action["value"]) / HUNDRED)).quantize(CENT)))
        if bid == proposed:
            continue
        history = [item.payload for item in await records(db, cabinet, "audit",
                   since=str(now.date() - timedelta(days=8)), subject=row.key)
                   if item.payload["action"] == "bid_changed" and item.payload["source"] == "automation"
                   and item.payload["outcome"] == "applied"]
        times = [datetime.fromisoformat(item["occurred_at"]).astimezone(now.tzinfo) for item in history]
        if not campaign["dry_run"] and (
            sum(time.date() == now.date() for time in times) >= action["max_changes_per_day"]
            or (times and now - max(times) < timedelta(minutes=action["cooldown_minutes"]))
        ):
            continue
        outcome = "simulated" if campaign["dry_run"] or not cabinet.demo else "applied"
        if outcome == "applied":
            await put(db, cabinet, "campaign", row.key, campaign | {"bid": str(proposed)},
                      subject=row.subject, category=row.category)
        await audit(db, cabinet, "bid_changed", "campaign", row.key, {"bid": str(bid)},
                    {"bid": str(proposed), "rule_id": rule["id"], "metrics": observed},
                    sku=campaign["sku"], key=key, source="automation", outcome=outcome)
        bid_actions += 1
    for row in await records(db, cabinet, "episode"):
        if row.key.startswith("ad:") and row.payload["active"] and row.key not in checked_ads:
            await episode(db, cabinet, row.key, None, row.payload.get("label") or f"РК {row.key.rsplit(':', 1)[1]}",
                          settings=settings)
    excess_initialized = await get(db, cabinet, "settings", "excess_alerts_initialized")
    checked_excess = False
    excess_changes = {True: [], False: []}
    items = await inventory(db, cabinet)
    for item in items:
        sku = item["sku"]
        label = f"{item['name']} ({sku})"
        stock_state, stock_label = stock_alert(item, label)
        sequence = await episode(db, cabinet, f"stock:{sku}", stock_state, stock_label, settings=settings)
        if enabled(settings, "overstock") and item["sales_per_day"] is not None and item["effective_stock"] is not None:
            checked_excess = True
            excess_label = excess_alert(item, label)
            await episode(db, cabinet, f"excess:{sku}", "Избыток остатков" if excess_label else None,
                          excess_label or label, settings=settings, batch=excess_changes,
                          notify=item["coverage_days"] is not None)
        policy = item["policy"]
        if item["status"] != "critical" or policy.get("price_raise_pct") is None or item["price"] is None:
            continue
        key = f"price:{sku}:{sequence}"
        if await get(db, cabinet, "audit", key):
            continue
        price = Decimal(item["price"])
        proposed = min(Decimal(policy["max_price"]), (price * (1 + Decimal(policy["price_raise_pct"]) / HUNDRED)).quantize(CENT))
        if proposed <= price:
            continue
        if cabinet.demo:
            product = await get(db, cabinet, "product", sku)
            await put(db, cabinet, "product", sku, product.payload | {"price": str(proposed)},
                      subject=sku, category=product.category)
        await audit(db, cabinet, "price_changed", "product", sku, {"price": str(price)}, {"price": str(proposed)},
                    key=key, sku=sku, source="automation", outcome="applied" if cabinet.demo else "simulated")
        await enqueue(db, cabinet, key, f"{cabinet.name} · {item['name']} ({sku})\nЦена: {price} → {proposed} ₽"
                                        + ("" if cabinet.demo else " · Dry Run"), settings=settings)
    if excess_initialized is None and checked_excess:
        await put(db, cabinet, "settings", "excess_alerts_initialized", {"at": timestamp()})
    if excess_initialized and any(excess_changes.values()):
        lines = excess_lines(excess_changes[True], excess_changes[False])
        await enqueue(db, cabinet, f"excess:batch:{uuid4()}", bounded_text(cabinet.name, lines), settings=settings)
    if settings.digest_enabled and now.strftime("%H:%M") >= cabinet.digest_time:
        key = f"digest:{latest_day}"
        queued = await get(db, cabinet, "notification", key)
        if queued is None or (queued.payload["status"] == "unconfigured" and await notification_chats(db, cabinet)):
            report = await pulse(db, cabinet, latest_day)
            if report["status"] != "pending":
                await enqueue(db, cabinet, key, digest_text(cabinet.name, report, settings), settings=settings)
        await db.flush()
        queued = await get(db, cabinet, "notification", key)
        followup = f"digest-alerts:{latest_day}"
        if queued and queued.payload["status"] == "queued" and settings.events and not await get(db, cabinet, "notification", followup):
            message = await daily_alert_message(db, cabinet, now, settings, items)
            await enqueue(db, cabinet, followup, message, settings=settings)
    return {"bid_actions": bid_actions}
