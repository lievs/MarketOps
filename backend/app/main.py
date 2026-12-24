import asyncio
import logging
import os
import secrets
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime, date, timedelta
from decimal import Decimal
from io import BytesIO
from pathlib import Path
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import APIRouter, Body, Depends, FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError
from sqlalchemy import delete, func, or_, select
from sqlalchemy.exc import IntegrityError

from . import analytics
from .automation import automation, daily_alert_message, enqueue
from .db import Cabinet, CabinetViewer, Login, ROOT, Record, Session, User, initialize, timestamp
from .demo import seed
from .finance_balance import balance_statement, finance_windows, is_covered
from .finance_load import ACTIVE as LOAD_ACTIVE, KIND as FINANCE_LOAD, MIN_INTERVAL, queue_months, retry_load, run_worker as run_finance_worker
from .finance_operations import OPERATION, finance_scope, operation_filters, operation_groups, operation_row, operations_xlsx
from .ingest import audit, ingest
from .models import (Account, AccountName, BidSettings, BrowserPriceSample, CabinetInput, CompetitorInput, FinanceOpening, FinancePayout, ImportBatch, InventoryPolicy,
                     NotificationPreferences, PriceSample, Rule, SheetSummaryInput, TelegramDiscovery, TelegramInput)
from .notification_content import (EVENTS, METRICS, delivery_status, digest_text, enabled,
                                   event_for_key, notification_deliveries, preferences, telegram_recipients)
from .providers import PROVIDERS, ProviderError, telegram, telegram_read, wb_public_prices
from .reconciliation import ACT_KIND, MAX_BYTES as MAX_ACT_BYTES, extract_act, reconcile_act, save_act
from .security import (COOKIE, check_csrf, current_user, decrypt, encrypt, login,
                       new_user, password_hash, session_cookies, token_hash)
from .sheet_summary import SheetError, source_from_url, summary_view, sync_summary
from .store import get, put, records
from .wb_data import STREAMS as WB_STREAMS, fetch_balance, stream_statuses, sync_wb_data

LOGGER = logging.getLogger("marketops")
LOCKS = tuple(asyncio.Lock() for _ in range(64))


def cabinet_lock(cabinet_id):
    return LOCKS[hash(cabinet_id) % len(LOCKS)]

DEMO_ENABLED = os.getenv("MARKETOPS_DEMO", "1") == "1"


def cabinet_view(cabinet, user_id=None):
    return {
        "id": cabinet.id, "name": cabinet.name, "marketplace": cabinet.marketplace, "demo": cabinet.demo,
        "timezone": cabinet.timezone, "status": cabinet.status, "last_sync_at": cabinet.last_sync_at,
        "sync_error": cabinet.sync_error, "currency": "RUB", "ads_sync_interval_minutes": cabinet.interval,
        "digest_time": cabinet.digest_time,
        "access_role": "owner" if user_id is None or cabinet.owner_id == user_id else "member",
        "streams": ["demo"] if cabinet.demo else (
            ["advertising", "bids", *WB_STREAMS, "seller_stocks"] if cabinet.marketplace == "wildberries" else ["catalog"]),
    }


async def sync_cabinet(db, cabinet):
    if cabinet.demo:
        cabinet.last_sync_at = timestamp()
        cabinet.status = "ready"
        return
    provider = PROVIDERS[cabinet.marketplace](decrypt(cabinet.credentials))
    if cabinet.marketplace == "wildberries":
        if not await get(db, cabinet, "settings", "wb_seller_identity"):
            try:
                seller = await provider.seller_id()
            except (ProviderError, AttributeError, TypeError):
                pass
            else:
                await put(db, cabinet, "settings", "wb_seller_identity", {"seller_id": seller})
        now = analytics.clock(cabinet)
        queued = any(row.payload["status"] in LOAD_ACTIVE for row in await records(db, cabinet, FINANCE_LOAD))
        request = await get(db, cabinet, "settings", "finance_request")
        recently_loaded = request and now - datetime.fromisoformat(request.payload["at"]) < MIN_INTERVAL
        await sync_wb_data(db, cabinet, provider, now, include_finance=not (queued or recently_loaded))
    try:
        batch = await provider.fetch(analytics.clock(cabinet).date())
        async with db.begin_nested():
            await ingest(db, cabinet, batch)
        if cabinet.marketplace == "wildberries" and batch.campaigns:
            try:
                bids = await provider.fetch_bids(batch.campaigns)
                async with db.begin_nested():
                    await ingest(db, cabinet, ImportBatch(campaigns=bids))
            except (ProviderError, KeyError, TypeError, ValueError, ArithmeticError, AttributeError) as error:
                await put(db, cabinet, "wb_sync", "bids", {"error": getattr(error, "code", "provider_invalid_response")})
            else:
                await put(db, cabinet, "wb_sync", "bids", {"synced_at": timestamp(), "count": len(bids), "error": None})
    except ProviderError as error:
        cabinet.sync_error = error.code
        cabinet.status = "error"
    except (KeyError, TypeError, ValueError, ArithmeticError):
        cabinet.sync_error = "provider_invalid_response"
        cabinet.status = "error"
    else:
        cabinet.last_sync_at = timestamp()
        cabinet.sync_error = None
        cabinet.status = "ready"


async def deliver(cabinet_id):
    delivered = await deliver_one(cabinet_id)
    if delivered:
        key, chat_id, status = delivered
        if status == "sent" and key.startswith("digest:"):
            await deliver_one(cabinet_id, followup="digest-alerts:" + key.split(":", 1)[1], recipient=chat_id)
    return bool(delivered)


async def deliver_one(cabinet_id, *, followup=None, recipient=None):
    async with cabinet_lock(cabinet_id), Session.begin() as db:
        cabinet = await db.get(Cabinet, cabinet_id, with_for_update=True)
        if cabinet is None:
            return
        destination = await get(db, cabinet, "settings", "telegram")
        if destination is None:
            return
        token = telegram_token(destination)
        if not token:
            return
        settings = await preferences(db, cabinet)
        candidate = None
        recipients = set(telegram_recipients(destination))
        now = timestamp()
        if followup:
            row = await get(db, cabinet, "notification", followup)
            rows = [row] if row else []
        else:
            rows = await records(db, cabinet, "notification")
            rows.sort(key=lambda row: row.payload["created_at"])
        for row in rows:
            if row.payload["status"] != "queued":
                continue
            event = row.payload.get("event") or event_for_key(row.key)
            deliveries = notification_deliveries(row.payload)
            retry_at = row.payload.get("retry_at", {})
            available = [chat for chat, state in deliveries.items() if state == "queued"]
            for chat in available:
                if chat not in recipients or not enabled(settings, event):
                    deliveries[chat] = "skipped"
            if event == "digest_alerts":
                parent = await get(db, cabinet, "notification", "digest:" + row.key.split(":", 1)[1])
                parent_statuses = notification_deliveries(parent.payload) if parent else {}
                for chat in available:
                    if parent_statuses.get(chat) in {"failed", "skipped"} or chat not in parent_statuses:
                        deliveries[chat] = "skipped"
            if deliveries != notification_deliveries(row.payload):
                row.payload = row.payload | {"deliveries": deliveries, "status": delivery_status(deliveries), "updated_at": now}
            chat_id = next((chat for chat in available if deliveries[chat] == "queued" and retry_at.get(chat, "") <= now
                            and (recipient is None or chat == recipient)
                            and (event != "digest_alerts" or parent_statuses.get(chat) == "sent")), None)
            if chat_id is None:
                continue
            candidate = row
            if event == "digest" and not row.payload["attempts"]:
                report = await analytics.pulse(db, cabinet, date.fromisoformat(row.key.split(":", 1)[1]))
                row.payload = row.payload | {"text": digest_text(cabinet.name, report, settings)}
            deliveries[chat_id] = "unknown"
            row.payload = row.payload | {"deliveries": deliveries, "status": delivery_status(deliveries),
                                         "attempts": row.payload["attempts"] + 1, "updated_at": now}
            break
        if candidate is None:
            return
        key, partner = candidate.key, candidate.payload
    status = await telegram(token, chat_id, partner["text"])
    async with cabinet_lock(cabinet_id), Session.begin() as db:
        cabinet = await db.get(Cabinet, cabinet_id, with_for_update=True)
        if cabinet:
            row = await get(db, cabinet, "notification", key)
            if row is not None:
                deliveries = notification_deliveries(row.payload)
                deliveries[chat_id] = status
                retry_at = dict(row.payload.get("retry_at", {}))
                if status == "queued":
                    retry_at[chat_id] = (datetime.now(UTC) + timedelta(seconds=60)).isoformat(timespec="seconds")
                else:
                    retry_at.pop(chat_id, None)
                row.payload = row.payload | {"deliveries": deliveries, "status": delivery_status(deliveries),
                                             "retry_at": retry_at, "updated_at": timestamp()}
    return key, chat_id, status


async def scheduler():
    while True:
        try:
            async with Session() as db:
                ids = list((await db.scalars(select(Cabinet.id))).all())
            for cabinet_id in ids:
                try:
                    async with cabinet_lock(cabinet_id), Session.begin() as db:
                        cabinet = await db.get(Cabinet, cabinet_id, with_for_update=True)
                        now = analytics.clock(cabinet)
                        attempt = await get(db, cabinet, "settings", "last_attempt")
                        if not cabinet.demo and (attempt is None or
                            now - datetime.fromisoformat(attempt.payload["at"]) >= timedelta(minutes=cabinet.interval)):
                            await put(db, cabinet, "settings", "last_attempt", {"at": timestamp()})
                            await sync_cabinet(db, cabinet)
                        if not cabinet.demo:
                            await refresh_competitors(db, cabinet)
                            await sync_summary(db, cabinet)
                        await automation(db, cabinet)
                    for _ in range(10):
                        if not await deliver(cabinet_id):
                            break
                        await asyncio.sleep(1)
                except Exception as error:
                    LOGGER.warning("cabinet_job_failed cabinet=%s type=%s", cabinet_id, type(error).__name__)
        except Exception as error:
            LOGGER.warning("scheduler_failed type=%s", type(error).__name__)
        await asyncio.sleep(60)


@asynccontextmanager
async def lifespan(_app):
    await initialize()
    tasks = []
    if os.getenv("MARKETOPS_SCHEDULER", "1") == "1":
        tasks.append(asyncio.create_task(scheduler()))
        tasks.append(asyncio.create_task(run_finance_worker(cabinet_lock)))
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        for task in tasks:
            with suppress(asyncio.CancelledError):
                await task


app = FastAPI(title="MarketOps", version="0.1.0", lifespan=lifespan)
api = APIRouter(prefix="/api/v1")


@app.exception_handler(RequestValidationError)
async def validation_handler(_request, error):
    return JSONResponse({"detail": [{"field": ".".join(map(str, item["loc"])), "message": item["msg"]}
                                    for item in error.errors()]}, status_code=422)


@app.get("/health")
async def health():
    return {"status": "ok"}


@api.post("/auth/register", status_code=201)
async def register(payload: Account, request: Request, response: Response):
    check_csrf(request)
    try:
        async with Session.begin() as db:
            user = await new_user(db, payload.name.lower(), payload.password)
            return await login(db, user, request, response)
    except IntegrityError:
        raise HTTPException(409, "Имя уже занято") from None


@api.post("/auth/login")
async def sign_in(payload: Account, request: Request, response: Response):
    check_csrf(request)
    async with Session.begin() as db:
        user = await db.scalar(select(User).where(User.name == payload.name.lower()))
        if not user or not secrets.compare_digest(password_hash(payload.password, user.password.split(":")[0]), user.password):
            raise HTTPException(401, "Неверное имя или пароль")
        return await login(db, user, request, response)


@api.post("/auth/demo", status_code=201)
async def demo(request: Request, response: Response):
    check_csrf(request)
    if not DEMO_ENABLED:
        raise HTTPException(404, "Демо отключено")
    async with Session.begin() as db:
        user = await new_user(db, f"demo-{uuid4().hex[:12]}")
        cabinet = Cabinet(id=str(uuid4()), owner_id=user.id, name="Studio North", marketplace="wildberries",
                          demo=True, last_sync_at=timestamp())
        db.add(cabinet)
        await db.flush()
        await seed(db, cabinet)
        return await login(db, user, request, response)


@api.get("/auth/me")
async def me(user=Depends(current_user)):
    return {"id": user.id, "name": user.name}


@api.post("/auth/logout", status_code=204)
async def logout(request: Request, user=Depends(current_user)):
    check_csrf(request)
    async with Session.begin() as db:
        session = await db.get(Login, token_hash(request.cookies[COOKIE]))
        if session:
            await db.delete(session)
    answer = Response(status_code=204)
    session_cookies(request, answer)
    return answer


@api.get("/cabinets")
async def list_cabinets(user=Depends(current_user)):
    async with Session() as db:
        shared = select(CabinetViewer.cabinet_id).where(CabinetViewer.user_id == user.id)
        cabinets = await db.scalars(select(Cabinet).where(or_(Cabinet.owner_id == user.id, Cabinet.id.in_(shared)))
                                   .order_by(Cabinet.name, Cabinet.id))
        return {"items": [cabinet_view(item, user.id) for item in cabinets]}


async def verify_credentials(marketplace, credentials):
    try:
        await PROVIDERS[marketplace](credentials).verify()
    except ProviderError as error:
        status = 503 if error.code in {"provider_unavailable", "provider_rate_limited"} else 422
        raise HTTPException(status, error.code) from None


@api.post("/cabinets", status_code=201)
async def create_cabinet(payload: CabinetInput, request: Request, response: Response, user=Depends(current_user)):
    check_csrf(request)
    if payload.demo and not DEMO_ENABLED:
        raise HTTPException(422, "Демо отключено")
    if not payload.demo:
        await verify_credentials(payload.marketplace, payload.credentials)
    async with Session.begin() as db:
        cabinet = Cabinet(id=str(uuid4()), owner_id=user.id, name=payload.name, marketplace=payload.marketplace,
                          demo=payload.demo, timezone=payload.timezone, interval=payload.ads_sync_interval_minutes,
                          digest_time=payload.digest_time, credentials=None if payload.demo else encrypt(payload.credentials),
                          last_sync_at=timestamp() if payload.demo else None)
        db.add(cabinet)
        await db.flush()
        if payload.demo:
            await seed(db, cabinet)
        response.headers["Location"] = f"/api/v1/cabinets/{cabinet.id}"
        return cabinet_view(cabinet)


async def scoped(cabinet_id: str, request: Request, user=Depends(current_user)):
    check_csrf(request)
    write = request.method not in {"GET", "HEAD"}

    @asynccontextmanager
    async def transaction():
        async with Session.begin() as db:
            query = select(Cabinet).where(Cabinet.id == cabinet_id)
            cabinet = await db.scalar(query.with_for_update() if write else query)
            if cabinet is None or (cabinet.owner_id != user.id and
                                   await db.get(CabinetViewer, (cabinet_id, user.id)) is None):
                raise HTTPException(404, "Кабинет не найден")
            yield db, cabinet

    if write:
        async with cabinet_lock(cabinet_id), transaction() as context:
            yield context
    else:
        async with transaction() as context:
            yield context


cabinets = APIRouter(prefix="/cabinets/{cabinet_id}", dependencies=[Depends(current_user)])


async def owner_scope(context=Depends(scoped), user=Depends(current_user)):
    if context[1].owner_id != user.id:
        raise HTTPException(403, "Доступно только владельцу кабинета.")
    return context


@cabinets.get("/viewers")
async def list_viewers(context=Depends(owner_scope)):
    db, cabinet = context
    users = await db.scalars(select(User).join(CabinetViewer, CabinetViewer.user_id == User.id)
                             .where(CabinetViewer.cabinet_id == cabinet.id).order_by(User.name))
    return {"items": [{"id": user.id, "name": user.name} for user in users]}


@cabinets.post("/viewers", status_code=201)
async def add_viewer(body: AccountName, context=Depends(owner_scope)):
    db, cabinet = context
    user = await db.scalar(select(User).where(User.name == body.name.lower()))
    if user is None:
        raise HTTPException(404, "Пользователь с таким логином не зарегистрирован.")
    if user.id == cabinet.owner_id:
        raise HTTPException(409, "У владельца уже есть полный доступ.")
    if await db.get(CabinetViewer, (cabinet.id, user.id)) is None:
        db.add(CabinetViewer(cabinet_id=cabinet.id, user_id=user.id))
    return {"id": user.id, "name": user.name}


@cabinets.delete("/viewers/{user_id}", status_code=204)
async def remove_viewer(user_id: str, context=Depends(owner_scope)):
    row = await context[0].get(CabinetViewer, (context[1].id, user_id))
    if row:
        await context[0].delete(row)


@cabinets.get("")
@cabinets.get("/sync-status")
async def cabinet_detail(context=Depends(scoped), user=Depends(current_user)):
    return cabinet_view(context[1], user.id) | {"stream_statuses": await stream_statuses(*context)}


@cabinets.put("/credentials/{purpose}")
async def replace_credentials(purpose: str, credentials: dict[str, str], context=Depends(scoped), user=Depends(current_user)):
    db, cabinet = context
    if cabinet.demo or purpose != ("wb_token" if cabinet.marketplace == "wildberries" else "seller_api"):
        raise HTTPException(422, "Неподдерживаемый тип реквизитов")
    old = decrypt(cabinet.credentials)
    if cabinet.marketplace == "ozon" and credentials.get("client_id") != old.get("client_id"):
        raise HTTPException(409, "Для другого Client-Id создайте отдельный кабинет")
    if cabinet.marketplace == "wildberries":
        saved = await get(db, cabinet, "settings", "wb_seller_identity")
        if saved:
            previous_seller = saved.payload["seller_id"]
        else:
            try:
                previous_seller = await PROVIDERS["wildberries"](old).seller_id()
            except ProviderError:
                raise HTTPException(409, "Не удалось подтвердить владельца прежнего токена WB.") from None
        provider = PROVIDERS["wildberries"](credentials)
        try:
            seller = await provider.seller_id()
            if seller != previous_seller:
                raise HTTPException(409, "Новый токен принадлежит другому кабинету Wildberries.")
            await fetch_balance(provider)
        except ProviderError as error:
            status = 503 if error.code in {"provider_unavailable", "provider_rate_limited"} else 422
            raise HTTPException(status, "WB не подтвердил доступ нового токена к финансам.") from None
        await put(db, cabinet, "settings", "wb_seller_identity", {"seller_id": seller})
    await verify_credentials(cabinet.marketplace, credentials)
    cabinet.credentials = encrypt(credentials)
    await audit(db, cabinet, "credentials_updated", "cabinet", cabinet.id, {}, {"purpose": purpose})
    return cabinet_view(cabinet, user.id)


@cabinets.post("/sync-runs")
async def sync(context=Depends(scoped), user=Depends(current_user)):
    db, cabinet = context
    await put(db, cabinet, "settings", "last_attempt", {"at": timestamp()})
    await sync_cabinet(db, cabinet)
    await sync_summary(db, cabinet, manual=True)
    return {"cabinet": cabinet_view(cabinet, user.id), "automation": await automation(db, cabinet)}


@cabinets.get("/sheet-summary")
async def sheet_summary(query: str = Query("", max_length=150), account: str = Query("", max_length=150),
                        status: str = Query("", max_length=150), category: str | None = Query(None, max_length=150),
                        article: str | None = Query(None, max_length=150), page: int = Query(1, ge=1, le=10_000),
                        group_by_article: bool = False,
                        column_filter: list[str] | None = Query(None, max_length=50),
                        context=Depends(scoped)):
    filters = {}
    for value in column_filter or ():
        column, separator, term = value.partition(":")
        if not separator or not column.isascii() or not column.isdecimal() or len(column) > 3 or len(term) > 120:
            raise HTTPException(422, "Неверный фильтр столбца.")
        if term.strip():
            filters[int(column)] = term.strip().casefold()
    return await summary_view(*context, query=query, account=account, status=status,
                              category=category, article=article, page=page,
                              group_by_article=group_by_article, column_filters=filters)


@cabinets.put("/sheet-summary")
async def connect_sheet_summary(body: SheetSummaryInput, context=Depends(scoped)):
    try:
        source = source_from_url(body.url)
        result = await sync_summary(*context, source=source, manual=True)
    except ValueError as error:
        raise HTTPException(422, str(error) if isinstance(error, SheetError) else "Неверная ссылка Google Sheets.") from None
    return {"synced_at": result["synced_at"]}


@cabinets.post("/sheet-summary/sync")
async def refresh_sheet_summary(context=Depends(scoped)):
    result = await sync_summary(*context, manual=True)
    if not result:
        raise HTTPException(409, "Сначала подключите таблицу Google Sheets.")
    return {"synced_at": result.get("synced_at"), "error": result.get("error")}


@cabinets.post("/imports")
async def import_batch(payload: ImportBatch, context=Depends(scoped)):
    try:
        counts = await ingest(*context, payload, source="user")
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    return {"counts": counts, "automation": await automation(*context)}


@cabinets.get("/campaigns")
async def campaigns(status: str | None = Query(None, max_length=24), context=Depends(scoped)):
    return {"items": [row.payload for row in await records(*context, "campaign")
                      if status is None or row.payload["status"] == status]}


async def require(context, kind, key):
    row = await get(*context, kind, key)
    if row is None or row.payload.get("archived"):
        raise HTTPException(404, "Запись не найдена")
    return row


def version_check(row, if_match):
    if if_match is None:
        raise HTTPException(428, "Передайте If-Match")
    if if_match != f'"{row.payload["version"]}"':
        raise HTTPException(412, "Данные обновились. Загрузите их снова.")


def etag(response, payload):
    response.headers["ETag"] = f'"{payload["version"]}"'
    return payload


@cabinets.get("/campaigns/{campaign_id}/bid-settings")
async def bid_settings(campaign_id: str, response: Response, context=Depends(scoped)):
    row = await require(context, "campaign", campaign_id)
    return etag(response, {key: row.payload[key] for key in ("mode", "dry_run", "version")})


@cabinets.patch("/campaigns/{campaign_id}/bid-settings")
async def update_bids(campaign_id: str, body: BidSettings, response: Response,
                      if_match: str | None = Header(None), context=Depends(scoped)):
    row = await require(context, "campaign", campaign_id)
    version_check(row, if_match)
    if body.mode == "auto" and not body.dry_run and not context[1].demo:
        raise HTTPException(409, "Для реального кабинета доступен Dry Run")
    return etag(response, await apply_bid_mode(context, row, body))


async def apply_bid_mode(context, row, body):
    previous = {key: row.payload[key] for key in ("mode", "dry_run", "version")}
    if all(previous[key] == value for key, value in body.model_dump().items()):
        return previous
    after = body.model_dump() | {"version": previous["version"] + 1}
    row.payload = row.payload | after
    await audit(*context, "bid_settings_changed", "campaign", row.key, previous, after, sku=row.payload["sku"])
    return after


@cabinets.patch("/campaigns/bulk-bid-settings")
async def bulk_bid_settings(body: BidSettings, context=Depends(scoped)):
    if body.mode == "auto" and not body.dry_run and not context[1].demo:
        raise HTTPException(409, "Для реального кабинета доступен Dry Run")
    campaigns = [row for row in await records(*context, "campaign") if row.payload["status"] in {"active", "paused", "ready"}]
    updated = 0
    for row in campaigns:
        previous_version = row.payload["version"]
        after = await apply_bid_mode(context, row, body)
        updated += after["version"] != previous_version
    return {"eligible": len(campaigns), "updated": updated}


@cabinets.get("/ad-rules")
async def ad_rules(scope: str | None = None, kind: str | None = None, context=Depends(scoped)):
    result = [row.payload for row in await records(*context, "rule") if not row.payload.get("archived")
              and scope in (None, row.payload["scope"]) and kind in (None, row.payload["kind"])]
    return {"items": sorted(result, key=lambda item: (item["priority"], item["id"]))}


async def validate_rule(context, payload):
    if payload.campaign_id:
        await require(context, "campaign", payload.campaign_id)


@cabinets.post("/ad-rules", status_code=201)
async def add_rule(payload: Rule, response: Response, context=Depends(scoped)):
    await validate_rule(context, payload)
    identifier = str(uuid4())
    result = payload.model_dump(mode="json") | {"id": identifier, "version": 1}
    await put(*context, "rule", identifier, result)
    await audit(*context, "ad_rule_changed", "rule", identifier, {}, result)
    return etag(response, result)


@cabinets.get("/ad-rules/{rule_id}")
async def rule_detail(rule_id: str, response: Response, context=Depends(scoped)):
    return etag(response, (await require(context, "rule", rule_id)).payload)


@cabinets.patch("/ad-rules/{rule_id}")
async def update_rule(rule_id: str, body: dict, response: Response,
                      if_match: str | None = Header(None), context=Depends(scoped)):
    row = await require(context, "rule", rule_id)
    version_check(row, if_match)
    previous = row.payload
    try:
        payload = Rule.model_validate({key: value for key, value in previous.items() if key in Rule.model_fields} | body)
    except ValidationError:
        raise HTTPException(422, "Проверьте поля правила") from None
    await validate_rule(context, payload)
    row.payload = payload.model_dump(mode="json") | {"id": rule_id, "version": previous["version"] + 1}
    await audit(*context, "ad_rule_changed", "rule", rule_id, previous, row.payload)
    return etag(response, row.payload)


@cabinets.delete("/ad-rules/{rule_id}", status_code=204)
async def archive_rule(rule_id: str, if_match: str | None = Header(None), context=Depends(scoped)):
    row = await require(context, "rule", rule_id)
    version_check(row, if_match)
    previous = row.payload
    row.payload = previous | {"archived": True, "enabled": False, "version": previous["version"] + 1}
    await audit(*context, "ad_rule_changed", "rule", rule_id, previous, row.payload)


def period(cabinet, start, end, *, maximum=366, default_days=30):
    end = end or analytics.clock(cabinet).date() - timedelta(days=1)
    start = start or end - timedelta(days=default_days - 1)
    if not 0 <= (end - start).days < maximum:
        raise HTTPException(422, f"Выберите период до {maximum} дней")
    return start, end


@cabinets.get("/reports/pulse")
async def pulse(day: date | None = Query(None, alias="date"), date_from: date | None = None,
                date_to: date | None = None, category_id: str | None = None, context=Depends(scoped)):
    if date_from is not None or date_to is not None:
        if date_from is None or date_to is None or day is not None:
            raise HTTPException(422, "Укажите начало и конец периода.")
        start, end = period(context[1], date_from, date_to)
    else:
        start = end = day or analytics.clock(context[1]).date() - timedelta(days=1)
    if start.toordinal() <= (end - start).days + 1:
        raise HTTPException(422, "Выберите период с доступной датой сравнения.")
    return await analytics.pulse(*context, end, category_id, start=start)


@cabinets.get("/reports/pulse/series")
async def series(date_from: date | None = None, date_to: date | None = None, category_id: str | None = None,
                 context=Depends(scoped)):
    start, end = period(context[1], date_from, date_to, maximum=90, default_days=14)
    return {"items": await analytics.series(*context, start, end, category_id)}


@cabinets.get("/reports/advertising")
async def ad_report(days: int = Query(14, ge=1, le=90), context=Depends(scoped)):
    end = analytics.clock(context[1]).date()
    return await analytics.advertising(*context, end - timedelta(days=days - 1), end)


@cabinets.get("/reports/abc")
async def abc(metric: str = "net_revenue", date_from: date | None = None, date_to: date | None = None,
              category_id: str | None = None, context=Depends(scoped)):
    if metric not in {"net_revenue", "margin_rub", "orders_units"}:
        raise HTTPException(422, "Неизвестный показатель ABC")
    start, end = period(context[1], date_from, date_to)
    return {"items": await analytics.abc(*context, start, end, metric, category_id)}


@cabinets.get("/reports/pnl")
async def pnl(date_from: date | None = None, date_to: date | None = None, category_id: str | None = None,
              sku: str | None = None, context=Depends(scoped)):
    start, end = period(context[1], date_from, date_to, default_days=90)
    return {"items": await analytics.pnl(*context, start, end, category_id, sku)}


@cabinets.get("/finance-operations")
async def finance_operations(date_from: date | None = None, date_to: date | None = None,
                             operation: str | None = Query(None, max_length=160),
                             sku: str | None = Query(None, max_length=80),
                             grouped: bool = False,
                             page: int = Query(1, ge=1, le=100_000), context=Depends(scoped)):
    db, cabinet = context
    start, end = period(cabinet, date_from, date_to)
    interval = operation_filters(cabinet, start, end)
    types = sorted(name for name in (await db.scalars(select(OPERATION).where(*interval).distinct())).all() if name)
    filters = operation_filters(cabinet, start, end, operation, sku)
    groups = await operation_groups(db, filters) if grouped else []
    count = sum(group["count"] for group in groups) if grouped else await db.scalar(select(func.count()).select_from(Record).where(*filters))
    rows = [] if grouped else (await db.scalars(select(Record).where(*filters).order_by(Record.day.desc(), Record.key.desc())
                            .offset((page - 1) * 50).limit(50))).all()
    first, last = (await db.execute(select(func.min(Record.day), func.max(Record.day)).where(*finance_scope(cabinet)))).one()
    return {"items": [operation_row(row) for row in rows], "operations": types, "total": count, "page_size": 50,
            "groups": groups,
            "date_from": str(start), "date_to": str(end), "first_date": first, "last_date": last}


@cabinets.get("/finance-operations/export.xlsx")
async def finance_operations_export(date_from: date | None = None, date_to: date | None = None,
                                    operation: str | None = Query(None, max_length=160),
                                    sku: str | None = Query(None, max_length=80), context=Depends(scoped)):
    db, cabinet = context
    start, end = period(cabinet, date_from, date_to)
    covered = is_covered(await finance_windows(db, cabinet), start, end)
    report = await operations_xlsx(db, operation_filters(cabinet, start, end, operation, sku), start, end, covered)
    return Response(report, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="marketops-finance-{start}-{end}.xlsx"',
                             "Cache-Control": "private, no-store"})


@cabinets.get("/finance-balance")
async def finance_balance(date_from: date | None = None, date_to: date | None = None, context=Depends(scoped)):
    start, end = period(context[1], date_from, date_to)
    return await balance_statement(*context, start, end)


async def set_finance_input(context, kind, body):
    if body.date > analytics.clock(context[1]).date():
        raise HTTPException(422, "Дата не может быть позже сегодняшнего дня.")
    day = str(body.date)
    current = await get(*context, kind, day)
    previous = current.payload if current else {}
    values = body.model_dump(mode="json")
    if previous != values:
        await put(*context, kind, day, values, day=day)
        await audit(*context, f"{kind}_changed", "finance", day, previous, values)
    return values


@cabinets.put("/finance-balance/opening")
async def set_opening(body: FinanceOpening, context=Depends(scoped)):
    return await set_finance_input(context, "finance_opening", body)


@cabinets.put("/finance-balance/payout")
async def set_payout(body: FinancePayout, context=Depends(scoped)):
    return await set_finance_input(context, "finance_payout", body)


@cabinets.post("/finance-operations/sync", status_code=202)
async def sync_finance_interval(date_from: date, date_to: date, context=Depends(scoped)):
    db, cabinet = context
    if cabinet.demo or cabinet.marketplace != "wildberries":
        raise HTTPException(409, "Для загрузки финансовых операций подключите реальный кабинет Wildberries.")
    start, end = period(cabinet, date_from, date_to)
    if end >= analytics.clock(cabinet).date():
        raise HTTPException(422, "Выберите период до вчерашнего дня включительно.")
    return {"items": await queue_months(db, cabinet, start, end)}


@cabinets.get("/finance-acts")
async def finance_acts(context=Depends(scoped)):
    rows = await records(*context, ACT_KIND)
    return {"items": [row.payload for row in reversed(rows)]}


@cabinets.post("/finance-acts", status_code=201)
async def upload_finance_act(request: Request, filename: str = Query(..., max_length=250), context=Depends(scoped)):
    db, cabinet = context
    if cabinet.demo or cabinet.marketplace != "wildberries":
        raise HTTPException(409, "Загрузите акт в подключённый кабинет Wildberries.")
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_ACT_BYTES:
            raise HTTPException(413, "Архив или PDF должен быть не больше 8 МБ.")
        data.extend(chunk)
    try:
        act = await asyncio.to_thread(extract_act, bytes(data))
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    except RuntimeError as error:
        raise HTTPException(503, str(error)) from None
    start, end = period(cabinet, date.fromisoformat(act["date_from"]), date.fromisoformat(act["date_to"]))
    if end >= analytics.clock(cabinet).date():
        raise HTTPException(422, "Период акта должен быть закрыт.")
    return await save_act(db, cabinet, act, Path(filename).name)


@cabinets.get("/finance-acts/{identifier}")
async def finance_act(identifier: str, context=Depends(scoped)):
    row = await require(context, ACT_KIND, identifier)
    return await reconcile_act(*context, row.payload)


@cabinets.get("/finance-operations/loads")
async def finance_loads(context=Depends(scoped)):
    jobs = [row.payload for row in await records(*context, FINANCE_LOAD)]
    jobs.sort(key=lambda job: job["date_from"], reverse=True)
    jobs.sort(key=lambda job: job["created_at"], reverse=True)
    return {"items": jobs[:100]}


@cabinets.post("/finance-operations/loads/{identifier}/retry", status_code=202)
async def retry_finance_load(identifier: str, context=Depends(scoped)):
    row = await require(context, FINANCE_LOAD, identifier)
    return await retry_load(row)


@cabinets.get("/inventory")
async def inventory(days: int = 14, context=Depends(scoped)):
    if days not in {7, 14, 30}:
        raise HTTPException(422, "Поддерживаются 7, 14 и 30 дней")
    return {"items": await analytics.inventory(*context, days)}


@cabinets.put("/inventory/{sku}/policy")
async def inventory_policy(sku: str, policy: InventoryPolicy, context=Depends(scoped)):
    row = await require(context, "product", sku)
    values = policy.model_dump(mode="json")
    unit_cost = values.pop("unit_cost")
    if "unit_cost" in policy.model_fields_set:
        row.payload = row.payload | {"unit_cost": unit_cost}
    return await put(*context, "stock_policy", sku, values)


@cabinets.get("/competitors")
async def competitors(context=Depends(scoped)):
    return {"items": [row.payload for row in await records(*context, "competitor")]}


@cabinets.get("/competitors/browser-targets")
async def browser_price_targets(context=Depends(scoped)):
    links = await records(*context, "competitor")
    return {"cabinet_name": context[1].name, "items": sorted({
        row.payload["external_sku"] for row in links if row.payload["marketplace"] == "wildberries"
    })}


@cabinets.post("/competitors/browser-samples", status_code=201)
async def browser_price_sample(body: BrowserPriceSample, context=Depends(scoped)):
    rows = [row for row in await records(*context, "competitor") if row.payload["marketplace"] == "wildberries"
            and row.payload["external_sku"] == body.sku]
    if not rows:
        raise HTTPException(404, "Сначала добавьте эту карточку WB в конкуренты выбранного кабинета.")
    metadata = body.model_dump()
    # Older extension builds sent prices without the product metadata. Fill the
    # missing fields from the same public WB card endpoint used on creation.
    if not all(rows[0].payload.get(field) for field in ("brand", "name")):
        try:
            storefront = await wb_public_prices(body.sku)
        except ProviderError:
            storefront = {}
        for field in ("brand", "name"):
            if not metadata.get(field) and storefront.get(field):
                metadata[field] = storefront[field]
    for row in rows:
        save_competitor_metadata(row, metadata)
        changes = []
        for kind, price in (("discounted", body.final_price), ("wallet", body.wallet_price), ("regular", body.regular_price)):
            if price is not None:
                await save_price_sample(context, row, kind, price, "wb_browser", changes=changes)
        if changes:
            await enqueue(*context, f"competitor:{uuid4()}", f"{context[1].name} · Цена конкурента\n"
                          f"{competitor_label(row.payload)}\n" + "\n".join(changes) + f"\n{row.payload['url']}")
    return {"updated": len(rows), "sku": body.sku, "observed_at": timestamp()}


def competitor_label(entry):
    label = " · ".join(value for value in (entry.get("brand"), entry.get("name")) if value)
    article = f"Артикул конкурента {entry['external_sku']}"
    return f"{label} · {article}" if label else article


def save_competitor_metadata(row, values):
    fields = {key: value.strip()[:limit] for key, limit in (("brand", 300), ("name", 500))
              if isinstance(value := values.get(key), str) and value.strip()}
    if fields:
        row.payload = row.payload | fields


def competitor_url(body):
    return (f"https://www.wildberries.ru/catalog/{body.external_sku}/detail.aspx"
            if body.marketplace == "wildberries" else f"https://www.ozon.ru/product/{body.external_sku}/")


@cabinets.post("/competitors", status_code=201)
async def add_standalone_competitor(body: CompetitorInput, context=Depends(scoped)):
    # Old links and their histories keep their original keys. New cards need no own SKU.
    if any(row.payload["marketplace"] == body.marketplace and row.payload["external_sku"] == body.external_sku
           for row in await records(*context, "competitor")):
        raise HTTPException(409, "Конкурент уже добавлен в этот кабинет")
    identifier = f"{body.marketplace}:{body.external_sku}"
    entry = body.model_dump(mode="json") | {"id": identifier, "sku": None, "url": competitor_url(body),
                                            "brand": None, "name": None, "prices": {}}
    initial_samples = []
    if body.marketplace == "wildberries":
        price_error = None
        try:
            observed = await wb_public_prices(body.external_sku)
            for key, limit in (("brand", 300), ("name", 500)):
                value = observed.get(key)
                if isinstance(value, str) and value.strip():
                    entry[key] = value.strip()[:limit]
            observed_at = timestamp()
            for kind in ("regular", "discounted"):
                if (price := observed.get(kind)) is not None:
                    sample = {"price": str(price), "price_kind": kind, "observed_at": observed_at,
                              "source": "wb_storefront"}
                    entry["prices"][kind] = sample
                    initial_samples.append(sample)
        except ProviderError as error:
            # Chrome and scheduled storefront checks can fill the missing data later.
            price_error = error.code
        entry["price_check"] = {"at": timestamp(), "error": price_error or (
            None if initial_samples else "storefront_price_unavailable")}
    await put(*context, "competitor", identifier, entry, subject=body.external_sku)
    for sample in initial_samples:
        await put(*context, "price_sample", str(uuid4()), sample, subject=identifier)
    return entry


@cabinets.post("/inventory/{sku}/competitors", status_code=201)
async def add_competitor(sku: str, body: CompetitorInput, context=Depends(scoped)):
    await require(context, "product", sku)
    identifier = f"{sku}:{body.marketplace}:{body.external_sku}"
    if await get(*context, "competitor", identifier):
        raise HTTPException(409, "Конкурент уже добавлен")
    canonical = (f"https://www.wildberries.ru/catalog/{body.external_sku}/detail.aspx" if body.marketplace == "wildberries"
                 else f"https://www.ozon.ru/product/{body.external_sku}/")
    return await put(*context, "competitor", identifier,
                     body.model_dump(mode="json") | {"url": canonical, "id": identifier, "sku": sku, "prices": {}}, subject=sku)


@cabinets.get("/competitors/{link_id}/samples")
async def price_history(link_id: str, context=Depends(scoped)):
    await require(context, "competitor", link_id)
    rows = await records(*context, "price_sample", subject=link_id)
    return {"items": sorted((row.payload for row in rows), key=lambda item: item["observed_at"], reverse=True)[:100]}


@cabinets.delete("/competitors/{link_id}", status_code=204)
async def delete_competitor(link_id: str, context=Depends(scoped)):
    db, cabinet = context
    row = await require(context, "competitor", link_id)
    await db.execute(delete(Record).where(Record.cabinet_id == cabinet.id, Record.kind == "price_sample",
                                           Record.subject == link_id))
    await db.delete(row)


@cabinets.post("/competitors/{link_id}/samples", status_code=201)
async def record_price(link_id: str, body: PriceSample, context=Depends(scoped)):
    row = await require(context, "competitor", link_id)
    return await save_price_sample(context, row, body.price_kind, body.price, "manual")


async def save_price_sample(context, row, kind, price, source, *, changes=None):
    bucket = "browser_prices" if source == "wb_browser" else "prices"
    prices = dict(row.payload.get(bucket, {}))
    previous = prices.get(kind)
    sample = {"price": str(price), "price_kind": kind, "observed_at": timestamp(), "source": source}
    prices[kind] = sample
    row.payload = row.payload | {bucket: prices}
    if previous and price == Decimal(previous["price"]) and previous.get("source") == source:
        return sample
    identifier = str(uuid4())
    await put(*context, "price_sample", identifier, sample, subject=row.key)
    if previous and (source != "wb_browser" or kind != "regular"):
        difference = abs(price - Decimal(previous["price"]))
        percent = analytics.divide(difference, Decimal(previous["price"]), 100)
        delta_rub = row.payload["change_rub"]
        if difference and ((delta_rub is not None and difference >= Decimal(delta_rub)) or
                           (percent is not None and percent >= Decimal(row.payload["change_pct"]))):
            delta = f"{previous['price']} → {price} ₽"
            if changes is not None:
                label = "С WB Кошельком" if kind == "wallet" else "Без кошелька"
                changes.append(f"{label}: {delta}")
            else:
                await enqueue(*context, f"competitor:{identifier}", f"{context[1].name} · Цена конкурента\n"
                              f"{competitor_label(row.payload)} · {delta}\n{row.payload['url']}")
    return sample


async def refresh_competitors(db, cabinet, *, force=False):
    rows = await records(db, cabinet, "competitor")
    now = analytics.clock(cabinet)
    fetched = {}
    updated = attempted = 0
    for row in rows:
        entry = row.payload
        if entry["marketplace"] != "wildberries":
            continue
        last = entry.get("price_check", {})
        minutes = 1 if force else 1440 if last.get("error") == "storefront_blocked" else 60
        if last.get("at") and now - datetime.fromisoformat(last["at"]) < timedelta(minutes=minutes):
            continue
        sku = entry["external_sku"]
        if sku not in fetched:
            try:
                fetched[sku] = (await wb_public_prices(sku), None)
            except ProviderError as error:
                fetched[sku] = ({}, error.code)
        observed, error = fetched[sku]
        save_competitor_metadata(row, observed)
        prices = {kind: value for kind, value in observed.items() if kind in ("regular", "discounted")}
        for kind, value in prices.items():
            await save_price_sample((db, cabinet), row, kind, value, "wb_storefront")
        row.payload = row.payload | {"price_check": {"at": timestamp(), "error": error or (None if prices else "storefront_price_unavailable")}}
        updated += bool(prices)
        attempted += 1
    return {"attempted": attempted, "updated": updated}


@cabinets.post("/competitors/refresh")
async def competitor_refresh(context=Depends(scoped)):
    return await refresh_competitors(*context, force=True)


@cabinets.get("/audit-events")
async def audit_events(action: str | None = None, source: str | None = None, outcome: str | None = None,
                       entity_id: str | None = None, entity_type: str | None = None,
                       start: datetime | None = Query(None, alias="from"), end: datetime | None = Query(None, alias="to"),
                       cursor: str | None = None, limit: int = Query(50, ge=1, le=100), context=Depends(scoped)):
    if any(time is not None and time.tzinfo is None for time in (start, end)):
        raise HTTPException(422, "Укажите часовой пояс даты")
    filters = {"action": action, "source": source, "outcome": outcome, "entity_type": entity_type}
    items = sorted((row.payload for row in await records(*context, "audit", subject=entity_id)
                    if all(value is None or row.payload[key] == value for key, value in filters.items())
                    and (start is None or datetime.fromisoformat(row.payload["occurred_at"]) >= start)
                    and (end is None or datetime.fromisoformat(row.payload["occurred_at"]) < end)),
                   key=lambda item: (item["occurred_at"], item["id"]), reverse=True)
    if cursor:
        boundary = next((pos for pos, item in enumerate(items) if item["id"] == cursor), None)
        if boundary is None:
            raise HTTPException(422, "Курсор отсутствует в текущем наборе")
        items = items[boundary + 1:]
    return {"items": items[:limit], "next_cursor": items[limit - 1]["id"] if len(items) > limit else None}


@cabinets.get("/audit-events/{event_id}")
async def audit_detail(event_id: str, context=Depends(scoped)):
    return (await require(context, "audit", event_id)).payload


@cabinets.get("/audit-events/{event_id}/impact")
async def audit_impact(event_id: str, days: int = Query(7, ge=1, le=30), context=Depends(scoped)):
    event = (await require(context, "audit", event_id)).payload
    if event["outcome"] not in {"applied", "observed"} or event["sku"] is None:
        raise HTTPException(409, "Для этого события сравнение недоступно")
    return await analytics.impact(*context, event, days)


@cabinets.get("/notifications")
async def notifications(context=Depends(scoped)):
    rows = await records(*context, "notification")
    items = sorted((row.payload | {"id": row.key} for row in rows),
                   key=lambda item: item["created_at"], reverse=True)[:100]
    return {"items": items}


async def preview_digest(context, settings):
    day = analytics.clock(context[1]).date() - timedelta(days=1)
    report = await analytics.pulse(*context, day)
    return digest_text(context[1].name, report, settings) if settings.metrics else ""


@cabinets.get("/notification-preferences")
async def notification_preferences(context=Depends(scoped)):
    settings = await preferences(*context)
    return {"settings": settings.model_dump(), "metrics": {key: label for key, (label, _) in METRICS.items()},
            "events": EVENTS, "preview": await preview_digest(context, settings), "digest_time": context[1].digest_time}


@cabinets.put("/notification-preferences")
async def save_notification_preferences(body: NotificationPreferences, context=Depends(scoped)):
    settings = body.model_dump()
    await put(*context, "settings", "notification_preferences", settings)
    return {"settings": settings, "preview": await preview_digest(context, body)}


@cabinets.post("/notification-preferences/preview")
async def notification_preview(body: NotificationPreferences, context=Depends(scoped)):
    return {"preview": await preview_digest(context, body)}


def telegram_token(destination):
    encrypted = destination.payload.get("encrypted_token") if destination else None
    return decrypt(encrypted)["bot_token"] if encrypted else os.getenv("MARKETOPS_TELEGRAM_TOKEN")


async def read_telegram(token, method, **params):
    if not token:
        raise HTTPException(422, "Укажите токен бота от BotFather.")
    try:
        return await telegram_read(token, method, **params)
    except ProviderError as error:
        messages = {
            "telegram_invalid_token": "Telegram не принял токен бота.",
            "telegram_chat_unavailable": "Бот не видит этот чат. Напишите ему /start или добавьте его в группу.",
            "telegram_updates_conflict": "У бота уже настроена другая обработка сообщений. Введите ID чата вручную.",
            "telegram_unavailable": "Telegram временно недоступен.",
            "telegram_relay_unavailable": "Telegram-мост недоступен. Проверьте его адрес и ключ доступа.",
            "telegram_relay_upstream_unavailable": "Cloudflare Worker не получил ответ от Telegram.",
        }
        temporary = error.code in {"telegram_unavailable", "telegram_relay_unavailable", "telegram_relay_upstream_unavailable"}
        raise HTTPException(503 if temporary else 422, messages[error.code]) from None


@cabinets.get("/telegram")
async def telegram_status(context=Depends(scoped)):
    destination = await get(*context, "settings", "telegram")
    chats = telegram_recipients(destination)
    result = {"chat_id": chats[0] if chats else None,
              "token_configured": bool(telegram_token(destination)), "digest_time": context[1].digest_time}
    if destination and "chat_ids" in destination.payload:
        result["chat_ids"] = chats
    return result


@cabinets.post("/telegram/chats")
async def telegram_chats(body: TelegramDiscovery, context=Depends(scoped)):
    destination = await get(*context, "settings", "telegram")
    updates = await read_telegram(body.bot_token or telegram_token(destination), "getUpdates", limit=100, timeout=0)
    chats = {}
    for update in updates:
        message = next((update[key] for key in ("message", "channel_post", "my_chat_member") if key in update), {})
        chat = message.get("chat")
        if chat and chat.get("id") is not None:
            chat_id = str(chat["id"])
            chats[chat_id] = {"id": chat_id, "title": chat.get("title") or chat.get("first_name") or chat_id}
    return {"items": list(chats.values())}


@cabinets.put("/telegram")
async def telegram_settings(body: TelegramInput, context=Depends(scoped)):
    destination = await get(*context, "settings", "telegram")
    token = body.bot_token or telegram_token(destination)
    chats = body.chat_ids if body.chat_ids is not None else [body.chat_id]
    for chat_id in chats:
        await read_telegram(token, "getChat", chat_id=chat_id)
    encrypted = encrypt({"bot_token": body.bot_token}) if body.bot_token else (
        destination.payload.get("encrypted_token") if destination else None)
    values = {"chat_id": chats[0], "encrypted_token": encrypted}
    if body.chat_ids is not None:
        values["chat_ids"] = chats
    await put(*context, "settings", "telegram", values)
    if body.digest_time is not None:
        context[1].digest_time = body.digest_time
    result = {"chat_id": chats[0], "token_configured": True, "digest_time": context[1].digest_time}
    if body.chat_ids is not None:
        result["chat_ids"] = chats
    return result


@cabinets.post("/telegram/test")
async def telegram_test(settings: NotificationPreferences | None = Body(default=None, embed=True), context=Depends(scoped)):
    db, cabinet = context
    destination = await get(*context, "settings", "telegram")
    token = telegram_token(destination)
    chats = telegram_recipients(destination)
    if not chats or not token:
        raise HTTPException(422, "Сначала сохраните настройки Telegram.")
    settings = settings or await preferences(*context)
    now = analytics.clock(cabinet)
    messages = []
    if settings.digest_enabled:
        report = await analytics.pulse(db, cabinet, now.date() - timedelta(days=1))
        messages.append(digest_text(cabinet.name, report, settings))
    if settings.events:
        messages.append(await daily_alert_message(db, cabinet, now, settings))
    if not messages:
        raise HTTPException(422, "Включите сводку или выберите хотя бы один тип алертов.")
    statuses = {}
    for chat_id in chats:
        for index, message in enumerate(messages):
            status = await telegram(token, chat_id, f"Тест уведомлений\n{message}")
            statuses[chat_id] = "partial" if index and status != "sent" else status
            if status != "sent":
                break
    if len(chats) > 1:
        status = "partial" if "partial" in statuses.values() else delivery_status(statuses)
        return {"status": status, "deliveries": statuses}
    if statuses[chats[0]] == "partial":
        raise HTTPException(502, "Сводка отправлена, но Telegram не подтвердил доставку списка алертов.")
    if statuses[chats[0]] != "sent":
        raise HTTPException(502, "Telegram не подтвердил доставку. Проверьте, что бот может писать в выбранный чат.")
    return {"status": "sent"}


api.include_router(cabinets)
app.include_router(api)


@app.get("/downloads/chrome", response_class=HTMLResponse, include_in_schema=False)
async def chrome_download_page():
    return """<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Расширение MarketOps для Chrome</title>
</head>
<body>
  <main>
    <h1>Расширение MarketOps для Chrome</h1>
    <p><a href="/downloads/marketops-chrome.zip">Скачать marketops-chrome.zip</a></p>
    <ol>
      <li>Распакуйте ZIP.</li>
      <li>Откройте <code>chrome://extensions</code> в Chrome и включите режим разработчика.</li>
      <li>Нажмите «Загрузить распакованное расширение» и выберите распакованную папку с файлом <code>manifest.json</code>.</li>
    </ol>
  </main>
</body>
</html>"""


@app.api_route("/downloads/marketops-chrome.zip", methods=["GET", "HEAD"], include_in_schema=False)
async def chrome_extension():
    directory = ROOT / "extensions" / "marketops-chrome"
    files = ("manifest.json", "background.js", "collector.js", "auto.js", "marketops.js", "popup.html", "popup.js", "popup.css", "README.txt")
    if not all((directory / filename).is_file() for filename in files):
        raise HTTPException(404, "Архив расширения недоступен.")
    archive = BytesIO()
    with ZipFile(archive, "w", ZIP_DEFLATED) as zip_file:
        for filename in files:
            zip_file.write(directory / filename, filename)
    return Response(archive.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": 'attachment; filename="marketops-chrome.zip"'})

dist = Path(os.getenv("MARKETOPS_FRONTEND", ROOT / "frontend" / "dist"))
if (dist / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")


@app.get("/", include_in_schema=False)
async def index():
    page = dist / "index.html"
    if page.is_file():
        return FileResponse(page, headers={"Cache-Control": "no-cache"})
    return JSONResponse({"service": "MarketOps", "docs": "/docs", "frontend": "Run npm --prefix frontend run build"})
