"""Persistent jobs for importing closed periods from the Wildberries finance API."""

import asyncio
import logging
from calendar import monthrange
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

from cryptography.fernet import InvalidToken
from sqlalchemy import select

from .db import Cabinet, Record, Session, timestamp
from .finance_balance import finance_windows, is_covered
from .providers import ProviderError, WildberriesClient
from .security import decrypt
from .store import get, put, records
from .wb_data import fetch_finance, import_stream

KIND = "finance_load"
ACTIVE = ("queued", "running", "waiting")
STEP_DAYS = 30
MIN_INTERVAL = timedelta(seconds=70)
LEASE = timedelta(minutes=35)
LOGGER = logging.getLogger("marketops")
ERRORS = {
    "provider_rate_limited": "Лимит запросов WB. Дождитесь паузы перед продолжением.",
    "invalid_credentials": "Проверьте, что токен WB действителен и имеет доступ к финансам.",
    "credentials_required": "В кабинете отсутствует токен Wildberries.",
    "provider_unavailable": "WB временно недоступен. Повторите после восстановления связи.",
    "provider_rejected_request": "WB отклонил запрос к финансовому отчёту. Проверьте даты периода.",
    "provider_invalid_response": "WB вернул данные в неожидаемом формате. Повторите позже.",
    "provider_pagination_stalled": "WB вернул повторную страницу. Попробуйте загрузить меньший период.",
    "provider_pagination_limit": "Слишком много операций для этого запроса. Выберите меньший период.",
    "import_error": "Не удалось сохранить операции. Повторите загрузку.",
}


def iso(moment):
    return moment.isoformat(timespec="seconds")


async def create_load(db, cabinet, start, end):
    for row in await records(db, cabinet, KIND, since=str(start), until=str(start)):
        if row.payload["date_to"] == str(end) and row.payload["status"] in ACTIVE:
            return row.payload
    identifier = str(uuid4())
    values = {
        "id": identifier, "date_from": str(start), "date_to": str(end),
        "next_date": str(start), "total_days": (end - start).days + 1,
        "done_days": 0, "rows_received": 0, "status": "queued",
        "created_at": timestamp(), "updated_at": timestamp(), "next_attempt_at": timestamp(),
        "segment_from": None, "segment_to": None, "error_code": None, "error": None, "retries": 0,
    }
    return await put(db, cabinet, KIND, identifier, values, day=str(start))


async def queue_months(db, cabinet, start, end):
    jobs = []
    windows = await finance_windows(db, cabinet)
    while start <= end:
        last = min(end, start.replace(day=monthrange(start.year, start.month)[1]))
        existing = next((row for row in await records(db, cabinet, KIND, since=str(start), until=str(start))
                         if row.payload["date_to"] == str(last) and row.payload.get("calendar_month")), None)
        if existing:
            value = existing.payload
            if value["status"] != "complete" and is_covered(windows, start, last):
                value = value | {"status": "complete", "done_days": value["total_days"],
                                 "already_loaded": not value["rows_received"], "next_date": str(last + timedelta(days=1)),
                                 "error_code": None, "error": None, "updated_at": timestamp()}
                existing.payload = value
            jobs.append(value)
        else:
            value = await create_load(db, cabinet, start, last)
            covered = is_covered(windows, start, last)
            value = value | {"calendar_month": str(start)[:7], "skip_covered": True}
            if covered and not value["done_days"]:
                value |= {"status": "complete", "done_days": value["total_days"], "already_loaded": True,
                          "next_date": str(last + timedelta(days=1)), "error_code": None, "error": None}
            jobs.append(await put(db, cabinet, KIND, value["id"], value, day=str(start)))
        start = last + timedelta(days=1)
    return jobs


async def retry_load(row):
    if row.payload["status"] != "failed":
        return row.payload
    row.payload = row.payload | {
        "status": "queued", "next_attempt_at": timestamp(), "updated_at": timestamp(),
        "error_code": None, "error": None, "retries": 0,
    }
    return row.payload


async def claim(cabinet_id, identifier):
    now = datetime.now(UTC)
    async with Session.begin() as db:
        cabinet = await db.get(Cabinet, cabinet_id, with_for_update=True)
        if cabinet is None:
            return None
        row = await db.get(Record, (cabinet_id, KIND, identifier), with_for_update=True)
        if row is None or row.payload["status"] not in ACTIVE or row.payload["next_attempt_at"] > iso(now):
            return None
        start = date.fromisoformat(row.payload["next_date"])
        final = date.fromisoformat(row.payload["date_to"])
        end = min(start + timedelta(days=STEP_DAYS - 1), final)
        if row.payload.get("skip_covered"):
            windows = await finance_windows(db, cabinet)
            previous = start
            while start <= final and is_covered(windows, start, start):
                start += timedelta(days=1)
            if start != previous:
                closed = start > final
                row.payload = row.payload | {"next_date": str(start),
                      "done_days": row.payload["done_days"] + (start - previous).days,
                      "status": "complete" if closed else "queued", "updated_at": iso(now)}
                if closed:
                    row.payload = row.payload | {"already_loaded": not row.payload["rows_received"],
                                                 "error": None, "error_code": None}
                    return None
            end = min(start + timedelta(days=STEP_DAYS - 1), final)
            end = min((lo - timedelta(days=1) for lo, _ in windows if start < lo <= end), default=end)
        last = await get(db, cabinet, "settings", "finance_request")
        automatic = await get(db, cabinet, "wb_sync", "finance")
        last_requests = [r.payload.get("at") or r.payload.get("attempt_at") for r in (last, automatic) if r]
        last_requests = [datetime.fromisoformat(item) for item in last_requests if item]
        if last_requests and (available := max(last_requests) + MIN_INTERVAL) > now:
            row.payload = row.payload | {"status": "waiting", "next_attempt_at": iso(available), "updated_at": iso(now)}
            return None
        row.payload = row.payload | {
            "status": "running", "segment_from": str(start), "segment_to": str(end),
            "next_attempt_at": iso(now + LEASE), "updated_at": iso(now), "error": None, "error_code": None,
        }
        await put(db, cabinet, "settings", "finance_request", {"at": iso(now)})
        return cabinet.credentials, start, end


async def finish(cabinet_id, identifier, start, end, events, error=None):
    now = datetime.now(UTC)
    async with Session.begin() as db:
        cabinet = await db.get(Cabinet, cabinet_id, with_for_update=True)
        if cabinet is None:
            return
        row = await db.get(Record, (cabinet_id, KIND, identifier), with_for_update=True)
        if row is None or row.payload["status"] != "running" or row.payload["segment_from"] != str(start):
            return
        result = row.payload | {"updated_at": iso(now)}
        if error == "interrupted":
            result.update(status="queued", next_attempt_at=iso(now))
        elif error:
            retries = result["retries"] + 1
            recoverable = error in {"provider_rate_limited", "provider_unavailable"} and retries <= 3
            result.update(status="waiting" if recoverable else "failed", error_code=error,
                          error=ERRORS.get(error, ERRORS["import_error"]), retries=retries,
                          next_attempt_at=iso(now + timedelta(seconds=90 * retries)))
        else:
            await import_stream(db, cabinet, "finance", events, end)
            await put(db, cabinet, "wb_finance_window", f"{start}:{end}",
                      {"coverage_from": str(start), "coverage_to": str(end)}, day=str(start))
            finished = str(end) == result["date_to"]
            result.update(status="complete" if finished else "waiting",
                          done_days=result["done_days"] + (end - start).days + 1,
                          rows_received=result["rows_received"] + len(events),
                          next_date=str(end + timedelta(days=1)), retries=0,
                          next_attempt_at=iso(now if finished else now + MIN_INTERVAL))
        row.payload = result


async def run_step(cabinet_id, identifier):
    job = await claim(cabinet_id, identifier)
    if job is None:
        return
    credentials, start, end = job
    events, error = None, None
    try:
        if not credentials:
            raise ProviderError("credentials_required")
        client = WildberriesClient(decrypt(credentials))
        events = await fetch_finance(client, start, end)
    except asyncio.CancelledError:
        await finish(cabinet_id, identifier, start, end, None, "interrupted")
        raise
    except ProviderError as exc:
        error = exc.code
    except (InvalidToken, KeyError, TypeError, ValueError, ArithmeticError, AttributeError) as exc:
        error = "invalid_credentials" if isinstance(exc, InvalidToken) else "provider_invalid_response"
    try:
        await finish(cabinet_id, identifier, start, end, events, error)
    except asyncio.CancelledError:
        await finish(cabinet_id, identifier, start, end, None, "interrupted")
        raise
    except Exception:
        await finish(cabinet_id, identifier, start, end, None, "import_error")
        LOGGER.warning("finance_load_store_failed cabinet=%s job=%s", cabinet_id, identifier)


async def run_worker(cabinet_lock):
    while True:
        try:
            now = timestamp()
            async with Session() as db:
                candidates = (await db.execute(
                    select(Record.cabinet_id, Record.key)
                    .where(Record.kind == KIND, Record.payload["status"].as_string().in_(ACTIVE),
                           Record.payload["next_attempt_at"].as_string() <= now)
                    .order_by(Record.payload["created_at"].as_string(), Record.day)
                )).all()
            visited = set()
            for cabinet_id, identifier in candidates:
                if cabinet_id in visited:
                    continue
                lock = cabinet_lock(cabinet_id)
                if lock.locked():
                    continue
                visited.add(cabinet_id)
                async with lock:
                    await run_step(cabinet_id, identifier)
        except Exception as exc:
            LOGGER.warning("finance_load_worker_failed type=%s", type(exc).__name__)
        await asyncio.sleep(4)
