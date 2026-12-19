import asyncio
import os
import random
from abc import ABC, abstractmethod
from datetime import timedelta
from decimal import Decimal

import httpx

from .models import AdFact, Campaign, ImportBatch, Product


class ProviderError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


class BaseMarketplaceClient(ABC):
    def __init__(self, credentials):
        self.credentials = credentials

    @abstractmethod
    async def verify(self):
        """Check credentials with the marketplace before storing them."""

    @abstractmethod
    async def fetch(self, today):
        """Return normalized data for supported streams."""

    async def request(self, method, url, *, headers, allow_empty=False, **kwargs):
        async with httpx.AsyncClient(timeout=15, verify=True, follow_redirects=False) as client:
            for attempt in range(3):
                try:
                    response = await client.request(method, url, headers=headers, **kwargs)
                except httpx.RequestError:
                    if attempt == 2:
                        raise ProviderError("provider_unavailable") from None
                    await asyncio.sleep(2 ** attempt + random.random())
                    continue
                if response.status_code in (401, 403):
                    raise ProviderError("invalid_credentials")
                if response.status_code == 429 or response.status_code >= 500:
                    if attempt == 2:
                        raise ProviderError("provider_rate_limited" if response.status_code == 429 else "provider_unavailable")
                    delay = response.headers.get("Retry-After", "")
                    if delay.isdecimal() and int(delay) > 30:
                        raise ProviderError("provider_rate_limited")
                    await asyncio.sleep(max(int(delay) if delay.isdecimal() else 0, 2 ** attempt + random.random()))
                    continue
                if not response.is_success:
                    raise ProviderError("provider_rejected_request")
                if allow_empty and response.status_code == 204:
                    return []
                try:
                    return response.json()
                except ValueError:
                    raise ProviderError("provider_invalid_response") from None


class WildberriesClient(BaseMarketplaceClient):
    base = "https://advert-api.wildberries.ru"

    @property
    def headers(self):
        token = self.credentials.get("wb_token")
        if not token:
            raise ProviderError("credentials_required")
        return {"Authorization": token}

    async def verify(self):
        await self.request("GET", self.base + "/ping", headers=self.headers)

    async def seller_id(self):
        result = await self.request("GET", "https://common-api.wildberries.ru/api/v1/seller-info", headers=self.headers)
        if not isinstance(result.get("sid"), str) or not result["sid"]:
            raise ProviderError("provider_invalid_response")
        return result["sid"]

    async def fetch(self, today):
        response = await self.request("GET", self.base + "/adv/v1/promotion/count", headers=self.headers)
        campaigns = {}
        ids = []
        start = str(today - timedelta(days=2))
        for group in response.get("adverts", []):
            status = {9: "active", 11: "paused", 7: "completed", 4: "ready",
                      8: "declined", -1: "deleting"}.get(group.get("status"), "unknown")
            for entry in group.get("advert_list", []):
                identifier = str(entry["advertId"])
                if identifier not in campaigns and (status in {"active", "paused"} or
                                                     (status == "completed" and (entry.get("changeTime") or "")[:10] >= start)):
                    ids.append(identifier)
                campaigns[identifier] = Campaign(id=identifier, name=f"Кампания {identifier}", status=status)
        facts = []
        for offset in range(0, len(ids), 50):
            if offset:
                await asyncio.sleep(21)
            data = await self.request("GET", self.base + "/adv/v3/fullstats", headers=self.headers,
                                      params={"ids": ",".join(ids[offset:offset + 50]),
                                              "beginDate": start, "endDate": str(today)})
            for row in data:
                for day in row.get("days", []):
                    sku_spend = {}
                    for app in day.get("apps", []):
                        for item in app.get("nms", []):
                            sku = str(item["nmId"])
                            sku_spend[sku] = sku_spend.get(sku, Decimal(0)) + Decimal(str(item["sum"]))
                    facts.append(AdFact(campaign_id=str(row["advertId"]), date=day["date"][:10],
                                        impressions=day["views"], clicks=day["clicks"], carts=day.get("atbs"),
                                        orders_revenue=Decimal(str(day["sum_price"])), spend=Decimal(str(day["sum"])),
                                        sku_spend=sku_spend))
        return ImportBatch(campaigns=list(campaigns.values()), ad_facts=facts)

    async def fetch_bids(self, campaigns):
        result = []
        identifiers = [item.id for item in campaigns if item.status in {"active", "paused"}]
        by_id = {item.id: item for item in campaigns}
        for offset in range(0, len(identifiers), 50):
            data = await self.request("GET", self.base + "/api/advert/v2/adverts", headers=self.headers,
                                      params={"ids": ",".join(identifiers[offset:offset + 50])})
            for item in data["adverts"]:
                original = by_id[str(item["id"])]
                settings = item["settings"]
                placements = settings.get("placements", {})
                bids = [Decimal(bid) / 100 for sku in item.get("nm_settings", [])
                        for placement, bid in sku.get("bids_kopecks", {}).items()
                        if placements.get(placement, True) and bid > 0]
                bid_min, bid_max = (min(bids), max(bids)) if bids else (None, None)
                unit = settings.get("payment_type")
                result.append(Campaign(
                    id=original.id, name=(settings.get("name") or original.name).strip()[:100] or original.name,
                    status=original.status, bid=bid_min if bid_min == bid_max else None,
                    bid_min=bid_min, bid_max=bid_max, bid_unit=unit if unit in {"cpc", "cpm"} else None,
                ))
        return result


class OzonClient(BaseMarketplaceClient):
    base = "https://api-seller.ozon.ru"

    @property
    def headers(self):
        client_id = self.credentials.get("client_id")
        api_key = self.credentials.get("api_key")
        if not client_id or not api_key:
            raise ProviderError("credentials_required")
        return {"Client-Id": client_id, "Api-Key": api_key}

    async def listing(self, last_id=""):
        return await self.request("POST", self.base + "/v3/product/list", headers=self.headers,
                                  json={"filter": {"visibility": "ALL"}, "last_id": last_id, "limit": 100})

    async def verify(self):
        await self.listing()

    async def fetch(self, today):
        products = []
        cursor = ""
        seen = set()
        while True:
            result = (await self.listing(cursor))["result"]
            items = result["items"]
            if not items:
                break
            info = await self.request("POST", self.base + "/v3/product/info/list", headers=self.headers,
                                      json={"product_id": [str(item["product_id"]) for item in items]})
            for item in info["items"]:
                stock_info = item.get("stocks", {}).get("stocks", [])
                price = item.get("price")
                if price in (None, ""):
                    continue
                products.append(Product(sku=str(item["id"]), name=item["name"],
                                        category=str(item.get("description_category_id") or "Без категории"),
                                        price=Decimal(price), stock=sum(max(int(row["present"]) - int(row["reserved"]), 0)
                                                                        for row in stock_info),
                                        main_image_url=(item.get("primary_image") or [None])[0]))
            cursor = result.get("last_id")
            if not cursor:
                break
            if cursor in seen or len(products) > 2000:
                raise ProviderError("provider_catalog_limit")
            seen.add(cursor)
        return ImportBatch(products=products)


PROVIDERS = {"wildberries": WildberriesClient, "ozon": OzonClient}


async def wb_public_prices(sku):
    async with httpx.AsyncClient(timeout=10, follow_redirects=False) as client:
        try:
            response = await client.get("https://card.wb.ru/cards/v4/detail",
                                        params={"appType": 1, "curr": "rub", "dest": -1257786, "nm": str(int(sku))})
            if response.status_code in {401, 403, 498}:
                raise ProviderError("storefront_blocked")
            if response.status_code == 429:
                raise ProviderError("storefront_rate_limited")
            if response.status_code == 404:
                raise ProviderError("storefront_product_unavailable")
            if not response.is_success:
                raise ProviderError("storefront_unavailable")
            payload = response.json()
            products = payload.get("products", (payload.get("data") or {}).get("products", []))
            product = next((row for row in products if str(row.get("id")) == str(int(sku))), None)
            if product is None:
                raise ProviderError("storefront_product_unavailable")
            candidates = [size["price"] for size in product.get("sizes", [])
                          if isinstance(size.get("price"), dict) and int(size["price"].get("product") or 0) > 0]
            result = {key: value.strip()[:limit] for key, limit in (("brand", 300), ("name", 500))
                      if isinstance(value := product.get(key), str) and value.strip()}
            if not candidates:
                if result:
                    return result
                raise ProviderError("storefront_price_unavailable")
            price = min(candidates, key=lambda option: int(option["product"]))
            result["discounted"] = Decimal(int(price["product"])) / 100
            if int(price.get("basic") or 0) > 0:
                result["regular"] = Decimal(int(price["basic"])) / 100
            return result
        except (httpx.HTTPError, TypeError, ValueError, AttributeError):
            raise ProviderError("storefront_unavailable") from None


async def telegram_request(client, token, method, params):
    relay_url = os.getenv("MARKETOPS_TELEGRAM_RELAY_URL", "").strip()
    relay_secret = os.getenv("MARKETOPS_TELEGRAM_RELAY_SECRET", "").strip()
    if not relay_url and not relay_secret:
        return await client.post(f"https://api.telegram.org/bot{token}/{method}", json=params)
    try:
        endpoint = httpx.URL(relay_url)
    except httpx.InvalidURL:
        raise ProviderError("telegram_relay_unavailable") from None
    if endpoint.scheme != "https" or not endpoint.host or not relay_secret or endpoint.userinfo:
        raise ProviderError("telegram_relay_unavailable")
    response = await client.post(endpoint, headers={"Authorization": f"Bearer {relay_secret}"},
                                 json={"bot_token": token, "method": method, "params": params})
    relay_error = response.headers.get("X-MarketOps-Relay-Error")
    if relay_error in {"telegram_connection_lost", "telegram_connection_timeout", "telegram_unexpected_redirect"}:
        raise ProviderError("telegram_relay_upstream_unavailable")
    if relay_error:
        raise ProviderError("telegram_relay_unavailable")
    return response


async def telegram(token, chat_id, message):
    async with httpx.AsyncClient(timeout=10, follow_redirects=False) as client:
        try:
            response = await telegram_request(client, token, "sendMessage", {"chat_id": chat_id, "text": message})
            if response.is_success and response.json().get("ok"):
                return "sent"
            if response.status_code == 429:
                return "queued"
            return "failed" if response.status_code < 500 else "unknown"
        except ProviderError as error:
            return "unknown" if error.code == "telegram_relay_upstream_unavailable" else "queued"
        except (httpx.RequestError, ValueError):
            return "unknown"


async def telegram_read(token, method, **params):
    if method not in {"getUpdates", "getChat"}:
        raise ValueError("Unsupported Telegram read method")
    async with httpx.AsyncClient(timeout=12, follow_redirects=False) as client:
        try:
            response = await telegram_request(client, token, method, params)
            result = response.json()
        except (httpx.RequestError, ValueError):
            raise ProviderError("telegram_unavailable") from None
    if not response.is_success or not result.get("ok"):
        code = {400: "telegram_chat_unavailable", 401: "telegram_invalid_token", 403: "telegram_chat_unavailable",
                404: "telegram_invalid_token", 409: "telegram_updates_conflict"}.get(response.status_code, "telegram_unavailable")
        raise ProviderError(code)
    return result["result"]
