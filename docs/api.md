# Контракты FastAPI

Базовый путь — `/api/v1`. JSON использует `snake_case`. UUID, Decimal и даты передаются строками. Моменты времени передаются в RFC 3339. Проценты задаются в процентных единицах, например `"18.00"` означает 18%. Списки возвращают `{"items": [...], "next_cursor": null}`. По умолчанию размер страницы 50, максимум 100. Курсор непрозрачный и связан с фильтрами запроса.

Ошибки возвращают `code`, `message`, `request_id` и опциональные `details` с ошибками полей. Общие статусы: 401 без сессии, 403 при недостаточных полномочиях внутри доступного кабинета, 404 для отсутствующего ресурса или ресурса чужого кабинета, 422 при ошибке ввода, 409 при несовместимом состоянии, 412 при устаревшей версии, 428 при отсутствующей условной версии. Ответы об ошибках поставщика проходят фильтрацию.

## Подключение кабинетов

| Метод и путь | Вход | Результат |
| --- | --- | --- |
| `POST /cabinets` | `name, marketplace, timezone, credentials`; опционально `ads_sync_interval_minutes, digest_time, confirm_ads_binding` | 201 и `Location`. Возвращает кабинет и статусы реквизитов. В одной транзакции создаёт кабинет и членство владельца после успешной проверки |
| `GET /cabinets` | `limit, cursor` | 200. Кабинеты, которыми может пользоваться текущий пользователь |
| `GET /cabinets/{cabinet_id}` | — | 200. Кабинет, настройки и агрегированный `last_sync_at` |
| `PUT /cabinets/{cabinet_id}/credentials/{purpose}` | Полный комплект реквизитов для указанной цели, опционально `confirm_ads_binding` | 200. Результат проверки и дата обновления. Замена допускается только для того же внешнего аккаунта |
| `GET /cabinets/{cabinet_id}/sync-status` | — | 200. `status, last_sync_at, streams[]`. Для каждого потока: `status, coverage_through, last_sync_at, next_run_at, last_error` |
| `POST /cabinets/{cabinet_id}/sync-runs` | Список `streams` | 202, массив `run_ids`. Повторный запрос для уже активного потока возвращает существующий запуск |

`marketplace` принимает `wildberries` или `ozon`. WB передаёт `credentials.wb_token` с нужными правами. Ozon передаёт `credentials.seller_api` с `client_id, api_key` и при подключении рекламы `credentials.performance_api` с `client_id, client_secret`. Поверх проверки реквизитов адаптер определяет доступные потоки. Если реквизиты рекламного API отсутствуют, кабинет доступен с рекламой в статусе `not_configured`. Связь дополнительного рекламного комплекта с тем же аккаунтом проверяется по данным поставщика, когда он предоставляет такой идентификатор. В остальных случаях привязка требует явного подтверждения владельца через `confirm_ads_binding: true`. Отклонённые реквизиты возвращают 422 с кодом `invalid_credentials` или `insufficient_provider_scope`, временная недоступность проверки — 503.

Подключение выполняет аутентифицированный пользователь. Заменять реквизиты может владелец. Запускать синхронизацию могут владелец и менеджер. Для повторной отправки создания клиент передаёт `Idempotency-Key`. Ключ привязывается к пользователю и операции, а повторное применение к другому телу возвращает 409.

## Правила и режим кампании

Все пути в этом и следующих разделах имеют префикс `/cabinets/{cabinet_id}`.

| Метод и путь | Вход | Результат |
| --- | --- | --- |
| `GET /ad-rules` | Фильтры `scope, kind, enabled, category_id, campaign_id, cursor, limit` | 200. Страница правил |
| `POST /ad-rules` | Модель правила | 201. Правило с ID, версией и `ETag`; по умолчанию отключено |
| `GET /ad-rules/{rule_id}` | — | 200. Правило и `ETag` |
| `PATCH /ad-rules/{rule_id}` | Изменяемые поля, `If-Match` | 200. Обновлённое правило, версия и `ETag` |
| `DELETE /ad-rules/{rule_id}` | `If-Match` | 204. Архивирует правило, сохраняя оценки и историю |
| `GET /campaigns/{campaign_id}/bid-settings` | — | 200. `mode, dry_run, version` и `ETag` |
| `PATCH /campaigns/{campaign_id}/bid-settings` | `mode: manual\|auto, dry_run: bool`, `If-Match` | 200. Настройки с новой версией и `ETag` |

Пример правила по кампании:

```json
{
  "name": "Снизить ставку при росте ДРР",
  "scope": "campaign",
  "campaign_id": "bcabde17-207c-4ec0-8cf4-fa55d82821ea",
  "kind": "bid",
  "conditions": [
    {"metric": "drr_orders_pct", "window": "24h", "op": "gt", "value": "18.00"},
    {"metric": "spend", "window": "24h", "op": "gt", "value": "2500.00"}
  ],
  "action": {
    "type": "change_bid_pct",
    "value": "-10.00",
    "min_bid": "100.00",
    "max_bid": "450.00",
    "cooldown_minutes": 120,
    "max_changes_per_day": 3
  },
  "priority": 100,
  "enabled": false
}
```

`scope` равен `cabinet`, `category` или `campaign`. Нужен ровно один подходящий идентификатор для двух последних. Все условия объединяются через AND. Операторы: `gt, gte, lt, lte, eq`. Окна: `1h`, `24h` и `local_day`. Для падения конверсии в корзину используется изменение конверсии в корзину в процентных пунктах относительно предыдущего сопоставимого окна (`cart_conversion_delta_pp`, конверсия = корзины / клики). Остальные метрики: `drr_orders_pct, drr_sales_pct, ctr_pct, cpc, cpm, spend, impressions, clicks, cart_conversion_pct`. Ноль проверяется через `eq`. Правило вида `alert` задаёт действие `notify_telegram` с идентификаторами получателей того же кабинета. Категорийное правило изменения ставок применимо только к целям с однозначно определённой категорией.

Читать настройки могут все участники кабинета. Изменять правила и включать авторежим могут владелец и менеджер. Снятие Dry Run требует роли владельца и явной передачи `dry_run: false`. По умолчанию новая кампания создаётся в `manual` с `dry_run: true`. Если площадка не поддерживает изменение ставки для данного типа кампании, API возвращает 409 `bid_change_unsupported`.

## Отчёт «Рука на пульсе»

`GET /reports/pulse?date=2026-01-15&category_id={uuid}` возвращает 200. Дата опциональна, по умолчанию — вчера в часовом поясе кабинета. `category_id` ограничивает детализацию. `totals` всегда содержит показатели всего кабинета. Если импорт дня ещё продолжается, ответ содержит статус `partial` или `pending`. Для графика `GET /reports/pulse/series?date_from=2026-01-01&date_to=2026-01-15&category_id={uuid}` возвращает ежедневные точки и их статусы за включительный период до 90 дней. Без категории ряд строится по кабинету.

Общие поля сводки: `cabinet_id, date, comparison_date, timezone, currency, status, computed_at, revision, totals, categories, unallocated`. Каждый срез содержит следующие показатели:

| Поля показателей | Правило |
| --- | --- |
| `orders_units, orders_revenue, sales_units, sales_revenue, carts` | Факт, вчерашняя база сравнения и изменение к предыдущему календарному дню в процентах |
| `ad_spend` | Фактический оперативный расход на рекламу |
| `drr_orders_pct, drr_sales_pct` | Расход РК / оборот заказов или продаж × 100. Изменение в п.п. |
| `margin_rub, margin_pct` | Выручка за вычетом возвратов, себестоимости, комиссий, логистики, хранения, прочих учтённых затрат и оперативных расходов на рекламу. Маржа в % рассчитывается от чистой выручки. Изменение суммы — в процентах, доли — в п.п. |

Один показатель имеет поля `value, previous_value, change_pct, change_pp, status`. Значения передаются строкой, отсутствующие и неприменимые — `null`. DoD в процентах вычисляется как `(value − previous_value) / abs(previous_value) × 100`. При нулевой базе или неполном покрытии сравнения изменение остаётся `null`. Итоговые проценты рассчитываются из агрегированных числителей и знаменателей.

## Журнал действий

| Метод и путь | Вход | Результат |
| --- | --- | --- |
| `GET /audit-events` | `from, to, entity_type, entity_id, action, source, outcome, limit, cursor` | 200. Страница событий, сортировка по `occurred_at DESC, id DESC`, интервал времени `[from, to)` |
| `GET /audit-events/{event_id}` | — | 200. Событие со снимками и источником |
| `GET /audit-events/{event_id}/impact` | `days` от 1 до 30, по умолчанию 7 | 200. Окна `before` и `after`, объект сравнения, статус покрытия и метрики с изменениями. Окно после события может иметь статус `pending` |

Поля события: `id, cabinet_id, occurred_at, detected_at, action, source, outcome, entity_type, entity_id, product_id, campaign_id, actor_user_id, correlation_id, snapshot_before, snapshot_after`. Типы действий включают `bid_changed, price_changed, main_image_changed, content_changed, stock_changed, campaign_status_changed, bid_settings_changed, ad_rule_changed`. Источники: `user, automation, marketplace_sync`. Исходы: `applied, observed, simulated, failed, unknown`. Анализ эффекта рассчитывается для подтверждённых или обнаруженных изменений с доступным аналитическим срезом. Для остальных событий возвращается 409 `impact_unavailable`. Отчёты и журнал могут читать все участники кабинета.
