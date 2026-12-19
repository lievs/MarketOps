from decimal import Decimal

from .models import NotificationPreferences
from .store import get

METRICS = {
    "orders_units": ("Заказы, шт.", ""),
    "orders_revenue": ("Заказы, ₽", " ₽"),
    "sales_units": ("Продажи, шт.", ""),
    "sales_revenue": ("Продажи, ₽", " ₽"),
    "ad_spend": ("Расход на рекламу", " ₽"),
    "drr_orders_pct": ("ДРР в заказы", "%"),
    "drr_sales_pct": ("ДРР в продажи", "%"),
    "margin_rub": ("Маржа, ₽", " ₽"),
    "margin_pct": ("Маржа, %", "%"),
    "carts": ("Корзины", ""),
}
EVENTS = {
    "ad_alert": "Срабатывание правил рекламы",
    "low_stock": "Низкий или критический остаток",
    "overstock": "Избыток остатков",
    "price_protection": "Расчёт повышения цены при дефиците",
    "competitor_price": "Изменение цены конкурента",
}
PREFIX_EVENTS = {"ad": "ad_alert", "stock": "low_stock", "price": "price_protection",
                 "excess": "overstock", "competitor": "competitor_price",
                 "digest": "digest", "digest-alerts": "digest_alerts"}


async def preferences(db, cabinet):
    row = await get(db, cabinet, "settings", "notification_preferences")
    return NotificationPreferences.model_validate(row.payload) if row else NotificationPreferences()


def telegram_recipients(destination):
    if destination is None:
        return []
    chat_id = destination.payload.get("chat_id")
    return destination.payload.get("chat_ids") or ([chat_id] if chat_id else [])


def notification_deliveries(payload):
    if "deliveries" in payload:
        return dict(payload["deliveries"])
    chat_id = payload.get("chat_id")
    return {chat_id: payload["status"]} if chat_id else {}


def delivery_status(deliveries):
    states = set(deliveries.values())
    if "queued" in states:
        return "queued"
    if len(states) == 1:
        return states.pop()
    return "partial" if "sent" in states else "unknown" if "unknown" in states else "failed"


def event_for_key(key):
    return PREFIX_EVENTS.get(key.split(":", 1)[0])


def enabled(settings, event):
    if event == "digest":
        return settings.digest_enabled
    if event == "digest_alerts":
        return settings.digest_enabled and bool(settings.events)
    return event is None or event in settings.events


def display_amount(value):
    return format(Decimal(value), ",.2f").rstrip("0").rstrip(".").replace(",", "\u00a0").replace(".", ",")


def digest_text(name, report, settings):
    lines = [f"{name} · Рука на пульсе · {report['date']}"]
    for key in settings.metrics:
        label, unit = METRICS[key]
        metric = report["totals"][key]
        value = metric["value"]
        line = f"{label}: " + (display_amount(value) + unit if value is not None else "—")
        if settings.include_delta:
            delta = metric["change_pp"] if metric["change_pp"] is not None else metric["change_pct"]
            if delta is not None:
                suffix = " п.п." if metric["change_pp"] is not None else "%"
                sign = "+" if Decimal(delta) > 0 else ""
                line += f" ({sign}{display_amount(delta)}{suffix})"
        lines.append(line)
    return "\n".join(lines)


def bounded_text(title, lines):
    result = [title]
    length = len(title.encode("utf-16-le")) // 2
    for index, line in enumerate(lines):
        length += len(line.encode("utf-16-le")) // 2 + 1
        if length > 4000:
            result.append(f"Ещё {len(lines) - index} строк · в MarketOps")
            break
        result.append(line)
    return "\n".join(result)


def excess_lines(active, resolved=()):
    lines = []
    if active:
        lines.extend(["Избыток товара:", *active])
    if resolved:
        lines.extend(["Избыток устранён:", *resolved])
    return lines


def alerts_text(name, day, alerts, excess=()):
    title = f"{name} · Алерты · {day:%d.%m.%Y}"
    if not alerts and not excess:
        return title + "\nАктивных алертов и новых событий нет."
    lines = ["• " + " ".join(alert.splitlines()) for alert in alerts]
    return bounded_text(title, [*excess_lines(excess), *lines])
