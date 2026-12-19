"""Read the supply summary from an explicitly connected Google Sheet."""

import asyncio
import csv
import io
import re
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from urllib.parse import parse_qs, urljoin, urlsplit

import httpx

from .db import timestamp
from .store import get, put

KEY = "supply_summary"
SNAPSHOT = "sheet_snapshot"
MAX_BYTES = 15 * 1024 * 1024
MAX_ROWS = 50_000
FIELDS = {
    "cabinet": "Кабинет", "article": "Артикул продавца", "name": "Наименование",
    "barcode": "Баркод", "key": "Ключ", "status": "Статус",
    "stock": "Остаток на WB РФ, всего", "in_transit": "В пути на WB, всего",
    "needed": "Нужно довезти на WB", "ship": "К отгрузке сейчас", "produce": "Нужно произвести",
}
TOTALS = ("stock", "in_transit", "needed", "ship", "produce")
TARGET_COLUMN = "Нужно на WB на горизонт"
CATALOG_FIELDS = ("Кабинет", "Артикул продавца", "Баркод", "Предмет", "Ключ товара")


class SheetError(ValueError):
    pass


def source_from_url(url):
    parsed = urlsplit(url)
    match = re.fullmatch(r"/spreadsheets/d/([A-Za-z0-9_-]{15,100})(?:/edit)?/?", parsed.path)
    gids = parse_qs(parsed.query).get("gid") or parse_qs(parsed.fragment).get("gid")
    if parsed.scheme != "https" or parsed.netloc != "docs.google.com" or not match or not gids or not re.fullmatch(r"[0-9]{1,12}", gids[0]):
        raise SheetError("Укажите ссылку Google Sheets именно на вкладку «Свод».")
    identifier = match.group(1)
    gid = gids[0]
    return {
        "spreadsheet_id": identifier, "gid": gid,
        "url": f"https://docs.google.com/spreadsheets/d/{identifier}/edit?gid={gid}#gid={gid}",
    }


async def read_csv(client, url):
    for _ in range(4):
        async with client.stream("GET", url, headers={"Accept": "text/csv"}) as response:
            if response.is_redirect and (location := response.headers.get("Location")):
                url = urljoin(url, location)
                destination = urlsplit(url)
                if destination.scheme != "https" or not (
                    destination.hostname == "docs.google.com" or
                    (destination.hostname or "").endswith(".googleusercontent.com")
                ):
                    raise SheetError("Google Sheets не разрешает скачать вкладку по ссылке.")
                continue
            if response.status_code in (401, 403, 404) or "text/html" in response.headers.get("Content-Type", ""):
                raise SheetError("Google Sheets не разрешает скачать вкладку по ссылке.")
            if not response.is_success:
                raise SheetError(f"Google Sheets вернул HTTP {response.status_code}.")
            content = bytearray()
            async for chunk in response.aiter_bytes():
                if len(content) + len(chunk) > MAX_BYTES:
                    raise SheetError("Вкладка превышает допустимый размер для синхронизации.")
                content.extend(chunk)
            rows = []
            for row in csv.reader(io.StringIO(content.decode("utf-8-sig"))):
                if len(rows) >= MAX_ROWS:
                    raise SheetError("Вкладка превышает 50 000 строк.")
                rows.append(row)
            return rows
    raise SheetError("Google Sheets перенаправил запрос слишком много раз.")


def header_map(rows, required, tab):
    for index, row in enumerate(rows[:10]):
        headings = [cell.strip() for cell in row]
        if set(required).issubset(headings):
            return index, headings, {name: headings.index(name) for name in required}
    raise SheetError(f"Во вкладке «{tab}» не найдены ожидаемые столбцы.")


def cell(row, index):
    return row[index].strip() if index < len(row) else ""


def category_index(catalog):
    start, _, columns = header_map(catalog, CATALOG_FIELDS, "Карточки")
    by_key, by_barcode, by_article = (defaultdict(set) for _ in range(3))
    for row in catalog[start + 1:]:
        account, article, barcode, category, key = (cell(row, columns[name]) for name in CATALOG_FIELDS)
        if not account or not category:
            continue
        account = account.casefold()
        if key:
            by_key[key.casefold()].add(category)
        if barcode:
            by_barcode[account, barcode].add(category)
        if article:
            by_article[account, article.casefold()].add(category)
    return by_key, by_barcode, by_article


def parse_summary(report, catalog):
    start, columns, index = header_map(report, FIELDS.values(), "Свод")
    fields = {key: index[name] for key, name in FIELDS.items()}
    by_key, by_barcode, by_article = category_index(catalog)
    items = []
    for row in report[start + 1:]:
        key, account, article, barcode = (cell(row, fields[name]) for name in ("key", "cabinet", "article", "barcode"))
        if not key or not account or not (article or barcode):
            continue
        choices = (by_key.get(key.casefold()), by_barcode.get((account.casefold(), barcode)),
                   by_article.get((account.casefold(), article.casefold())))
        category = next((next(iter(match)) for match in choices if match and len(match) == 1), "Без категории")
        items.append({"category": category, "cells": [cell(row, index) for index in range(len(columns))]})
    horizon = next((value for row in report[:start] for value in row if re.search(r"Горизонт:\s*\d+", value)), "")
    return {"columns": columns, "fields": fields, "rows": items, "horizon": horizon}


async def fetch_summary(source):
    base = f"https://docs.google.com/spreadsheets/d/{source['spreadsheet_id']}"
    async with httpx.AsyncClient(timeout=20, follow_redirects=False) as client:
        report, catalog = await asyncio.gather(
            read_csv(client, base + f"/export?format=csv&gid={source['gid']}"),
            read_csv(client, base + "/gviz/tq?tqx=out:csv&sheet=%D0%9A%D0%B0%D1%80%D1%82%D0%BE%D1%87%D0%BA%D0%B8&headers=0"),
        )
    return parse_summary(report, catalog)


async def sync_summary(db, cabinet, *, source=None, manual=False):
    settings = await get(db, cabinet, "settings", KEY)
    previous = settings.payload if settings else {}
    if source is None and not previous:
        return {}
    now = datetime.now(UTC)
    if not manual and previous.get("last_attempt_at") and (
        now - datetime.fromisoformat(previous["last_attempt_at"]) < timedelta(minutes=max(15, cabinet.interval))
    ):
        return previous
    values = previous | (source or {}) | {"last_attempt_at": timestamp()}
    try:
        snapshot = await fetch_summary(values)
    except (httpx.HTTPError, UnicodeError, csv.Error, SheetError) as error:
        message = str(error) if isinstance(error, SheetError) else "Не удалось получить данные из Google Sheets."
        if source is not None:
            raise SheetError(message) from None
        return await put(db, cabinet, "settings", KEY, values | {"error": message})
    await put(db, cabinet, SNAPSHOT, KEY, snapshot)
    return await put(db, cabinet, "settings", KEY, values | {"synced_at": timestamp(), "error": None})


def quantity(value):
    try:
        result = Decimal(re.sub(r"\s", "", value).replace(",", "."))
        return result if result.is_finite() else Decimal(0)
    except InvalidOperation:
        return Decimal(0)


def item_risk(cells, fields):
    status = cells[fields["status"]].casefold()
    if quantity(cells[fields["needed"]]) > 0 or "не хватает" in status or "дефицит" in status:
        return "shortage"
    if "избыток" in status or "излиш" in status:
        return "excess"
    target_index = fields.get("target")
    if target_index is not None:
        try:
            target = Decimal(re.sub(r"\s", "", cells[target_index]).replace(",", "."))
        except InvalidOperation:
            return None
        available = quantity(cells[fields["stock"]]) + quantity(cells[fields["in_transit"]])
        if target.is_finite() and target >= 0 and available > target:
            return "excess"
    return None


def group_items(items, fields, group):
    grouped = {}
    for item in items:
        label = group(item)
        entry = grouped.setdefault(label, {"label": label, "count": 0, "totals": dict.fromkeys(TOTALS, Decimal(0)),
                                           "risks": {"shortage": 0, "excess": 0}})
        entry["count"] += 1
        if risk := item_risk(item["cells"], fields):
            entry["risks"][risk] += 1
        for key in TOTALS:
            entry["totals"][key] += quantity(item["cells"][fields[key]])
    return sorted(grouped.values(), key=lambda group: (group["label"] == "Без категории", group["label"].casefold()))


async def summary_view(db, cabinet, *, query="", account="", status="", category=None, article=None, page=1,
                       column_filters=None):
    settings = await get(db, cabinet, "settings", KEY)
    cached = await get(db, cabinet, SNAPSHOT, KEY)
    result = {key: settings.payload.get(key) if settings else None for key in ("url", "synced_at", "last_attempt_at", "error")}
    result["configured"] = settings is not None
    if cached is None:
        return result | {"categories": [], "accounts": [], "statuses": [], "columns": [], "fields": {}, "total": 0, "horizon": ""}
    snapshot = cached.payload
    fields = dict(snapshot["fields"])
    if TARGET_COLUMN in snapshot["columns"]:
        fields["target"] = snapshot["columns"].index(TARGET_COLUMN)
    rows = snapshot["rows"]
    needle = query.casefold().strip()
    filtered = [item for item in rows if (not account or item["cells"][fields["cabinet"]] == account)
                and (not status or item["cells"][fields["status"]] == status)
                and all(column < len(item["cells"]) and term in item["cells"][column].casefold()
                        for column, term in (column_filters or {}).items())
                and (not needle or any(needle in item["cells"][fields[key]].casefold() for key in ("article", "name", "barcode")))]
    if category is None:
        options = {key: sorted({row["cells"][fields[key]] for row in rows if row["cells"][fields[key]]})
                   for key in ("cabinet", "status")}
        return result | {"categories": group_items(filtered, fields, lambda item: item["category"]),
                         "accounts": options["cabinet"], "statuses": options["status"], "total": len(filtered),
                         "horizon": snapshot["horizon"], "columns": snapshot["columns"], "fields": fields}
    filtered = [item for item in filtered if item["category"] == category]
    article_of = lambda item: item["cells"][fields["article"]] or "Без артикула"
    if article is None:
        items = group_items(filtered, fields, article_of)
        size = 25
    else:
        items = [item for item in filtered if article_of(item) == article]
        size = 50
    visible = items[(page - 1) * size:page * size]
    if article is not None:
        visible = [item | {"risk": item_risk(item["cells"], fields)} for item in visible]
    return {"items": visible, "total": len(items),
            "page_size": size, "columns": snapshot["columns"], "fields": fields}
