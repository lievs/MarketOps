from datetime import date
from decimal import Decimal
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Amount = Annotated[Decimal, Field(max_digits=20, decimal_places=6)]
Nonnegative = Annotated[Decimal, Field(ge=0, max_digits=20, decimal_places=6)]
Label = Annotated[str, Field(min_length=1, max_length=100, pattern=r"^\S(?:.*\S)?$")]
Key = Annotated[str, Field(min_length=1, max_length=80, pattern=r"^[a-zA-Z0-9_.:-]+$")]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class AccountName(Input):
    name: Annotated[str, Field(min_length=3, max_length=64, pattern=r"^[a-zA-Z0-9_.-]+$")]


class Account(AccountName):
    password: Annotated[str, Field(min_length=10, max_length=200)]


class SheetSummaryInput(Input):
    url: Annotated[str, Field(min_length=20, max_length=600)]


class CabinetInput(Input):
    name: Label
    marketplace: Literal["wildberries", "ozon"]
    timezone: str = "Europe/Moscow"
    ads_sync_interval_minutes: int = Field(30, ge=15, le=60)
    digest_time: str = Field("09:00", pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    credentials: dict[str, str] = Field(default_factory=dict, max_length=6)
    demo: bool = False

    @field_validator("timezone")
    @classmethod
    def valid_zone(cls, value):
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Укажите часовой пояс IANA") from None
        return value


class Daily(Input):
    date: date
    sku: Key
    name: Label
    category: Label
    orders_units: int = Field(ge=0)
    orders_revenue: Nonnegative
    sales_units: int = Field(ge=0)
    sales_revenue: Nonnegative
    returns_units: int = Field(0, ge=0)
    returns: Nonnegative = Decimal(0)
    cogs: Nonnegative | None = None
    commissions: Nonnegative | None = None
    logistics: Nonnegative | None = None
    storage: Nonnegative | None = None
    acceptance: Nonnegative | None = None
    penalties: Nonnegative | None = None
    ad_spend: Nonnegative | None = None
    carts: int | None = Field(None, ge=0)
    impressions: int | None = Field(None, ge=0)
    clicks: int | None = Field(None, ge=0)


class Product(Input):
    sku: Key
    name: Label
    category: Label
    stock: int = Field(ge=0)
    price: Nonnegative
    unit_cost: Nonnegative | None = None
    main_image_url: str | None = Field(None, max_length=1000)
    content_hash: str | None = Field(None, max_length=128)


class Campaign(Input):
    id: Key
    name: Label
    sku: Key | None = None
    category: Label | None = None
    status: Literal["active", "paused", "archived", "completed", "ready", "declined", "deleting", "unknown"] = "unknown"
    bid: Nonnegative | None = None
    bid_min: Nonnegative | None = None
    bid_max: Nonnegative | None = None
    bid_unit: Literal["cpc", "cpm"] | None = None


class AdFact(Input):
    campaign_id: Key
    date: date
    hour: int | None = Field(None, ge=0, le=23)
    impressions: int = Field(ge=0)
    clicks: int = Field(ge=0)
    carts: int | None = Field(None, ge=0)
    orders_revenue: Nonnegative
    sales_revenue: Nonnegative | None = None
    spend: Nonnegative
    sku_spend: dict[Key, Nonnegative] = Field(default_factory=dict)


class ImportBatch(Input):
    daily: list[Daily] = Field(default_factory=list, max_length=3000)
    products: list[Product] = Field(default_factory=list, max_length=2000)
    campaigns: list[Campaign] = Field(default_factory=list, max_length=1000)
    ad_facts: list[AdFact] = Field(default_factory=list, max_length=3000)


class Condition(Input):
    metric: Literal["drr_orders_pct", "drr_sales_pct", "ctr_pct", "cpc", "cpm", "spend",
                    "impressions", "clicks", "cart_conversion_pct", "cart_conversion_delta_pp"]
    window: Literal["1h", "24h", "local_day"] = "local_day"
    op: Literal["gt", "gte", "lt", "lte", "eq"]
    value: Amount


class Action(Input):
    type: Literal["change_bid_pct", "notify_telegram"]
    value: Amount | None = None
    min_bid: Nonnegative | None = None
    max_bid: Nonnegative | None = None
    cooldown_minutes: int = Field(120, ge=1, le=10080)
    max_changes_per_day: int = Field(3, ge=1, le=24)

    @model_validator(mode="after")
    def validate_bounds(self):
        if self.type == "change_bid_pct" and (
            self.value is None or not 0 < abs(self.value) <= 100 or self.min_bid is None
            or self.max_bid is None or self.min_bid > self.max_bid
        ):
            raise ValueError("Для ставки укажите изменение до 100% и корректные границы")
        return self


class Rule(Input):
    name: Label
    scope: Literal["cabinet", "category", "campaign"]
    category_id: Label | None = None
    campaign_id: Key | None = None
    kind: Literal["bid", "alert"]
    conditions: list[Condition] = Field(min_length=1, max_length=12)
    action: Action
    enabled: bool = False
    priority: int = Field(100, ge=0)

    @model_validator(mode="after")
    def validate_scope_and_action(self):
        if bool(self.category_id) != (self.scope == "category") or bool(self.campaign_id) != (self.scope == "campaign"):
            raise ValueError("Идентификатор должен соответствовать области правила")
        if (self.kind == "bid") != (self.action.type == "change_bid_pct"):
            raise ValueError("Тип действия должен соответствовать типу правила")
        return self


class BidSettings(Input):
    mode: Literal["manual", "auto"]
    dry_run: bool = True


class StockPolicy(Input):
    lookback_days: Literal[7, 14, 30] = 14
    low_units: int | None = Field(None, ge=0)
    low_days: Nonnegative | None = None
    critical_units: int | None = Field(None, ge=0)
    price_raise_pct: Nonnegative | None = Field(None, gt=0, le=100)
    max_price: Nonnegative | None = None

    @model_validator(mode="after")
    def validate_price(self):
        if self.price_raise_pct is not None and (self.critical_units is None or self.max_price is None):
            raise ValueError("Укажите критический остаток и потолок цены")
        return self


class InventoryPolicy(StockPolicy):
    unit_cost: Nonnegative | None = None
    excess_days: Nonnegative | None = Field(None, gt=0)


class CompetitorInput(Input):
    marketplace: Literal["wildberries", "ozon"]
    external_sku: Annotated[str, Field(pattern=r"^\d{1,25}$")]
    url: str | None = Field(None, max_length=500)
    change_pct: Nonnegative = Decimal(5)
    change_rub: Nonnegative | None = None


class PriceSample(Input):
    price: Nonnegative
    price_kind: Literal["regular", "discounted"] = "regular"


VisiblePrice = Annotated[Decimal, Field(gt=0, max_digits=14, decimal_places=2)]


class BrowserPriceSample(Input):
    sku: Annotated[str, Field(pattern=r"^[1-9]\d{0,24}$")]
    final_price: VisiblePrice | None = None
    wallet_price: VisiblePrice | None = None
    regular_price: VisiblePrice | None = None
    brand: Annotated[str, Field(min_length=1, max_length=300)] | None = None
    name: Annotated[str, Field(min_length=1, max_length=500)] | None = None

    @model_validator(mode="after")
    def require_current_price(self):
        if self.final_price is None and self.wallet_price is None:
            raise ValueError("На карточке не найдена текущая цена")
        return self


class FinanceOpening(Input):
    date: date
    amount: Amount


class FinancePayout(Input):
    date: date
    amount: Nonnegative


TelegramChatId = Annotated[str, Field(pattern=r"^-?\d{1,22}$")]


class TelegramInput(Input):
    chat_id: TelegramChatId | None = None
    chat_ids: list[TelegramChatId] | None = Field(None, min_length=1, max_length=20)
    bot_token: Annotated[str, Field(pattern=r"^\d{5,16}:[A-Za-z0-9_-]{25,100}$")] | None = None
    digest_time: Annotated[str, Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")] | None = None

    @model_validator(mode="after")
    def check_recipients(self):
        if self.chat_ids is not None and self.chat_id is not None:
            raise ValueError("Укажите список чатов или один чат.")
        if self.chat_ids is None and self.chat_id is None:
            raise ValueError("Укажите хотя бы один ID чата.")
        if self.chat_ids is not None:
            self.chat_ids = list(dict.fromkeys(self.chat_ids))
        return self


class TelegramDiscovery(Input):
    bot_token: Annotated[str, Field(pattern=r"^\d{5,16}:[A-Za-z0-9_-]{25,100}$")] | None = None


DigestMetric = Literal["orders_units", "orders_revenue", "sales_units", "sales_revenue", "ad_spend",
                       "drr_orders_pct", "drr_sales_pct", "margin_rub", "margin_pct", "carts"]
NotificationEvent = Literal["ad_alert", "low_stock", "overstock", "price_protection", "competitor_price"]


class NotificationPreferences(Input):
    digest_enabled: bool = True
    metrics: list[DigestMetric] = Field(default_factory=lambda: [
        "orders_units", "orders_revenue", "sales_units", "sales_revenue", "ad_spend",
        "drr_orders_pct", "drr_sales_pct", "margin_rub", "margin_pct", "carts",
    ], max_length=10)
    events: list[NotificationEvent] = Field(default_factory=lambda: [
        "ad_alert", "low_stock", "overstock", "price_protection", "competitor_price",
    ], max_length=5)
    include_delta: bool = False

    @model_validator(mode="after")
    def validate_choices(self):
        if self.digest_enabled and not self.metrics:
            raise ValueError("Выберите хотя бы один показатель сводки.")
        self.metrics = list(dict.fromkeys(self.metrics))
        self.events = list(dict.fromkeys(self.events))
        return self
