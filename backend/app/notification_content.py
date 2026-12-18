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


def alerts_text(name, day, alerts):
    title = f"{name} · Алерты · {day:%d.%m.%Y}"
    if not alerts:
        return title + "\nАктивных алертов и новых событий нет."
    lines = [title]
    length = len(title.encode("utf-16-le")) // 2
    for index, alert in enumerate(alerts):
        line = "• " + " ".join(alert.splitlines())
        length += len(line.encode("utf-16-le")) // 2 + 1
        if length > 4000:
            lines.append(f"Ещё {len(alerts) - index} · в MarketOps")
            break
        lines.append(line)
    return "\n".join(lines)
