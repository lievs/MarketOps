"""Read-only reconciliation of WB supply acceptance and returns to the seller."""

import asyncio
import hashlib
import json
import logging
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

from cryptography.fernet import InvalidToken
from sqlalchemy import delete, func, select

from .db import Cabinet, Record, Session, timestamp
from .providers import ProviderError, WildberriesClient
from .security import decrypt
from .store import get, put
from .wb_data import ANALYTICS

SUPPLIES = "https://supplies-api.wildberries.ru/api/v1/supplies"
RETURNS = ANALYTICS + "/api/analytics/v1/item-returns"
JOB = "lost_goods_scan"
FINDING = "lost_goods_finding"
ACTIVE = ("queued", "running", "waiting")
PAGE_SIZE = 1000
MAX_PAGES = 100
LOGGER = logging.getLogger("marketops")
ERRORS = {
    "credentials_required": "Подключите токен Wildberries.",
    "invalid_credentials": "Проверьте срок действия токена и доступ к разделу «Поставки» или «Аналитика».",
    "provider_rate_limited": "Достигнут лимит WB. Проверка продолжится после паузы.",
    "provider_unavailable": "WB временно недоступен.",
    "provider_rejected_request": "WB отклонил запрос. Проверьте доступ к отчёту и указанные даты.",
    "provider_invalid_response": "WB вернул неполные данные или неожиданный формат.",
    "provider_pagination_stalled": "WB вернул повторную страницу. Попробуйте сократить период.",
    "provider_pagination_limit": "Отчёт слишком велик. Попробуйте сократить период.",
    "storage_error": "Проверка прервана. Повторите запуск.",
}


def iso(moment):
    return moment.isoformat(timespec="seconds")


def wb_date(value):
    return date.fromisoformat(value[:10]) if value else None


def count(value):
    if type(value) is not int or value < 0:
        raise ValueError("Invalid quantity")
    return value


def scan_summary(job):
    if job is None:
        return None
    return {key: job[key] for key in (
        "id", "date_from", "date_to", "wait_days", "status", "processed", "total", "error",
        "next_attempt_at", "updated_at",
    )}


async def queue(db, cabinet, source, start, end, wait_days, today):
    existing = await get(db, cabinet, JOB, source)
    if existing and existing.payload["status"] in ACTIVE:
        return scan_summary(existing.payload)
    job = {
        "id": str(uuid4()), "date_from": str(start), "date_to": str(end), "wait_days": wait_days,
        "today": str(today), "status": "queued", "processed": 0, "total": None, "offset": 0,
        "phase": source, "supplies": [], "fingerprint": None, "retries": 0, "error": None,
        "next_attempt_at": timestamp(), "updated_at": timestamp(),
    }
    return scan_summary(await put(db, cabinet, JOB, source, job))


async def report(db, cabinet, source, page):
    row = await get(db, cabinet, JOB, source)
    if row is None:
        return {"scan": None, "items": [], "total": 0, "size": 50}
    job = row.payload
    scope = (Record.cabinet_id == cabinet.id, Record.kind == FINDING, Record.subject == job["id"])
    total = await db.scalar(select(func.count()).select_from(Record).where(*scope))
    status = Record.payload["status"].as_string()
    items = await db.scalars(select(Record).where(*scope).order_by(
        status.in_(("in_progress", "ready")), Record.day, Record.key,
    ).offset((page - 1) * 50).limit(50))
    return {"scan": scan_summary(job), "items": [item.payload | {"id": item.key} for item in items],
            "total": total, "size": 50}


async def request_page(client, job):
    params = {"limit": PAGE_SIZE, "offset": job["offset"]}
    phase = job["phase"]
    if phase == "supplies":
        raw = await client.request("POST", SUPPLIES, headers=client.headers, params=params, json={
            "dates": [{"from": job["date_from"], "till": job["date_to"], "type": "factDate"}],
            "statusIDs": [4, 5, 6],
        })
    elif phase == "goods":
        supply = job["supplies"][job["processed"]]
        raw = await client.request("GET", f"{SUPPLIES}/{supply['id']}/goods",
                                   headers=client.headers, params=params)
    else:
        start = date.fromisoformat(job["date_from"])
        if job["date_from"] == job["date_to"] and start > date.min:
            start -= timedelta(days=1)
        response = await client.request("GET", RETURNS, headers=client.headers, allow_empty=True,
                                        params=params | {"dateFrom": str(start), "dateTo": job["date_to"],
                                                         "status": "active", "locale": "ru"})
        if response == []:
            if job["offset"]:
                raise ProviderError("provider_invalid_response")
            return [], 0
        raw = response["report"]
        total = count(response["count"])
        if not isinstance(raw, list) or (job["offset"] + len(raw) < total and not raw):
            raise ProviderError("provider_invalid_response")
        return raw, total
    if not isinstance(raw, list):
        raise ProviderError("provider_invalid_response")
    return raw, None


def supply_page(job, rows):
    known = {item["id"]: item for item in job["supplies"]}
    for row in rows:
        state = count(row["statusID"])
        if state not in {4, 5, 6}:
            continue
        actual = wb_date(row.get("factDate"))
        if actual and not job["date_from"] <= str(actual) <= job["date_to"]:
            continue
        identifier = count(row["supplyID"])
        if not identifier:
            raise ValueError("Missing supply ID")
        known[identifier] = {"id": identifier, "state": state, "date": str(actual) if actual else None}
    return list(known.values())


def goods_findings(job, rows):
    supply = job["supplies"][job["processed"]]
    today = date.fromisoformat(job["today"])
    actual = wb_date(supply["date"])
    age = (today - actual).days if actual else None
    for row in rows:
        declared = count(row["quantity"])
        accepted = row["acceptedQuantity"]
        accepted = count(accepted) if accepted is not None else None
        corrected = row.get("correctedQuantity")
        corrected = count(corrected) if corrected is not None else 0
        gap = max(declared - accepted - corrected, 0) if accepted is not None else None
        if not declared or gap == 0:
            continue
        if age is None or accepted is None:
            status = "insufficient"
        elif supply["state"] == 5:
            status = "acceptance_gap"
        elif age >= job["wait_days"]:
            status = "acceptance_delayed"
        else:
            status = "in_progress"
        sku = str(count(row["nmID"]))
        yield {
            "reference": str(supply["id"]), "sku": sku, "seller_sku": row.get("vendorCode"),
            "barcode": row["barcode"], "size": row.get("techSize"), "date": supply["date"], "days": age,
            "status": status, "declared": declared, "accepted": accepted, "corrected": corrected, "gap": gap,
        }


def return_findings(job, rows):
    today = date.fromisoformat(job["today"])
    for row in rows:
        if row.get("completedDt"):
            continue
        created = wb_date(row["orderDt"])
        ready = wb_date(row.get("readyToReturnDt"))
        expires = wb_date(row.get("expiredDt"))
        if created is None:
            raise ValueError("Missing return date")
        if not job["date_from"] <= str(created) <= job["date_to"]:
            continue
        days = (today - created).days
        if expires and expires < today:
            status = "expired"
        elif ready:
            status = "ready"
        elif days >= job["wait_days"]:
            status = "return_delayed"
        else:
            status = "in_progress"
        reference = row.get("srid") or row.get("stickerId") or row.get("orderId")
        if not reference:
            raise ValueError("Missing return ID")
        yield {
            "reference": str(reference), "sku": str(count(row["nmId"])), "barcode": row.get("sku"),
            "size": row.get("techSize"), "date": str(created), "days": days, "status": status,
            "wb_status": row.get("returnStatus"), "expires": str(expires) if expires else None,
            "sticker": str(row["stickerId"]) if row.get("stickerId") else None,
        }


def advance(job, rows, total):
    phase = job["phase"]
    offset = job["offset"] + len(rows)
    fingerprint = hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()
    if rows and fingerprint == job["fingerprint"]:
        raise ProviderError("provider_pagination_stalled")
    more = offset < total if total is not None else len(rows) == PAGE_SIZE
    if more and offset >= MAX_PAGES * PAGE_SIZE:
        raise ProviderError("provider_pagination_limit")
    update = {"offset": offset if more else 0, "fingerprint": fingerprint if more else None}
    findings = []
    done = False
    if phase == "supplies":
        supplies = supply_page(job, rows)
        update["supplies"] = supplies
        if not more:
            update.update(phase="goods", total=len(supplies))
            done = not supplies
    elif phase == "goods":
        findings = list(goods_findings(job, rows))
        if not more:
            update["processed"] = job["processed"] + 1
            done = update["processed"] == job["total"]
    else:
        findings = list(return_findings(job, rows))
        update.update(processed=offset, total=total)
        done = not more
    return update, findings, done


async def claim(cabinet_id, source):
    now = datetime.now(UTC)
    async with Session.begin() as db:
        cabinet = await db.get(Cabinet, cabinet_id, with_for_update=True)
        if cabinet is None:
            return None
        row = await get(db, cabinet, JOB, source)
        if row is None or row.payload["status"] not in ACTIVE or row.payload["next_attempt_at"] > iso(now):
            return None
        job = row.payload | {"status": "running", "updated_at": iso(now),
                             "next_attempt_at": iso(now + timedelta(minutes=3))}
        row.payload = job
        return cabinet.credentials, job


async def finish(cabinet_id, source, job, result=None, error=None):
    now = datetime.now(UTC)
    async with Session.begin() as db:
        cabinet = await db.get(Cabinet, cabinet_id, with_for_update=True)
        if cabinet is None:
            return
        row = await get(db, cabinet, JOB, source)
        if row is None or row.payload != job:
            return
        if error:
            retries = job["retries"] + 1
            delay = 1860 if error == "provider_rate_limited" else 60
            retry = error in {"provider_rate_limited", "provider_unavailable"} and retries <= 3
            row.payload = job | {
                "status": "waiting" if retry else "failed", "retries": retries, "updated_at": iso(now),
                "next_attempt_at": iso(now + timedelta(seconds=delay)),
                "error": ERRORS.get(error, ERRORS["storage_error"]),
            }
            return
        update, findings, done = result
        for index, item in enumerate(findings):
            if source == "returns":
                identifier = f"{item['reference']}:{item['sticker']}:{item['barcode']}:{item['sku']}"
            else:
                identifier = f"{item['reference']}:{job['offset']}:{index}"
            await put(db, cabinet, FINDING, f"{job['id']}:{identifier}", item,
                      day=item["date"] or "", subject=job["id"], category=source)
        row.payload = job | update | {
            "status": "complete" if done else "queued", "updated_at": iso(now), "retries": 0, "error": None,
            "next_attempt_at": iso(now + timedelta(seconds=65 if source == "returns" else 3)),
        }
        if done:
            await db.execute(delete(Record).where(
                Record.cabinet_id == cabinet_id, Record.kind == FINDING,
                Record.category == source, Record.subject != job["id"],
            ))


async def run_step(cabinet_id, source):
    claimed = await claim(cabinet_id, source)
    if claimed is None:
        return
    credentials, job = claimed
    try:
        if not credentials:
            raise ProviderError("credentials_required")
        client = WildberriesClient(decrypt(credentials))
        result = advance(job, *await request_page(client, job))
    except ProviderError as exc:
        await finish(cabinet_id, source, job, error=exc.code)
    except InvalidToken:
        await finish(cabinet_id, source, job, error="invalid_credentials")
    except (AttributeError, KeyError, TypeError, ValueError):
        await finish(cabinet_id, source, job, error="provider_invalid_response")
    else:
        try:
            await finish(cabinet_id, source, job, result=result)
        except Exception:
            await finish(cabinet_id, source, job, error="storage_error")
            LOGGER.warning("lost_goods_save_failed cabinet=%s", cabinet_id)


async def run_worker(cabinet_lock):
    while True:
        try:
            async with Session() as db:
                candidates = (await db.execute(select(Record.cabinet_id, Record.key).where(
                    Record.kind == JOB, Record.payload["status"].as_string().in_(ACTIVE),
                    Record.payload["next_attempt_at"].as_string() <= timestamp(),
                ))).all()
            for cabinet_id, source in candidates:
                lock = cabinet_lock(cabinet_id)
                if not lock.locked():
                    async with lock:
                        await run_step(cabinet_id, source)
        except Exception as exc:
            LOGGER.warning("lost_goods_worker_failed type=%s", type(exc).__name__)
        await asyncio.sleep(3)
