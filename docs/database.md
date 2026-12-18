# Схема PostgreSQL

## Соглашения

ID внутренних сущностей — UUID. Таблицы кабинета содержат `cabinet_id NOT NULL`. Для справочников и изменяемых объектов используется PK `(cabinet_id, id)`. Межтабличные ссылки внутри кабинета включают `cabinet_id`. Для фактов используются естественные составные ключи на указанном зерне. RLS ограничивает чтение и запись текущим кабинетом. Индексы ниже дополняют индексы первичных и уникальных ключей.

Момент времени хранится в `timestamptz`, календарная дата — в `date` по часовой зоне кабинета. Деньги, ставки и рассчитанные проценты обрабатываются через Python `Decimal`; для денежных полей PostgreSQL используется `numeric(20,6)`. Рабочая валюта кабинета на старте — RUB. Неизвестные значения сохраняются как NULL. Округление денежных значений до копеек выполняется при выдаче отчётов.

## Кабинеты, каталог, синхронизация

| Таблица | Поля и связи | Уникальность и индексы |
| --- | --- | --- |
| `users`, `user_sessions` | Пользователь: `id, email, password_hash`. Сессия: `id, user_id, token_hash, expires_at, revoked_at` | Уникальные нормализованный email и token_hash |
| `request_idempotency` | `user_id, operation, idempotency_key, request_fingerprint, cabinet_id NULL, status, expires_at` → пользователь и созданный кабинет. Отпечаток вычисляется через HMAC, тело с реквизитами не сохраняется | PK `(user_id, operation, idempotency_key)`; индекс по `expires_at` |
| `cabinets` | `id, marketplace, external_account_id, name, timezone, currency, ads_sync_interval_minutes, digest_time, status, created_at` | Индекс по площадке и внешнему аккаунту |
| `cabinet_members` | `cabinet_id, user_id, role` → пользователи и кабинеты | PK `(cabinet_id, user_id)`; индекс `(user_id, cabinet_id)` |
| `cabinet_credentials` | `purpose, ciphertext, key_version, status, binding_verified_at, binding_confirmed_by NULL, checked_at, updated_at`. Цель определяет комплект реквизитов | PK `(cabinet_id, purpose)` |
| `sync_state` | `stream, cursor, coverage_through, last_sync_at, last_error_code, next_run_at` | PK `(cabinet_id, stream)`; индекс расписания по `next_run_at` |
| `sync_runs` | `id, stream, window_start, window_end, run_key, status, attempts, started_at, finished_at, error_code` | Уникальный `(cabinet_id, run_key)`; индекс `(cabinet_id, stream, started_at DESC)` |
| `categories` | `id, external_id, name` | Уникальный `(cabinet_id, external_id)` |
| `products` | `id, external_sku, seller_sku, category_id, title, main_image_url, content_hash, current_price, current_available_units` → категории | Уникальный `(cabinet_id, external_sku)`; индексы `(cabinet_id, category_id)`, `(cabinet_id, seller_sku)` |
| `product_costs` | `product_id, effective_from, unit_cost` → товары. Версия действует до следующей даты | PK `(cabinet_id, product_id, effective_from)` |

## Реклама, правила, доставка

| Таблица | Поля и связи | Уникальность и индексы |
| --- | --- | --- |
| `campaigns` | `id, external_id, name, status, bid_mode, dry_run, settings_version` | Уникальный `(cabinet_id, external_id)` |
| `campaign_targets` | `id, campaign_id, product_id NULL, external_target_key, current_bid, bid_updated_at` → кампании и товары. Цель может быть кампанией или отдельной позицией по контракту площадки | Уникальный `(cabinet_id, campaign_id, external_target_key)` |
| `ad_metrics_hourly` | `campaign_id, subject_key, product_id NULL, category_id NULL, hour_start, impressions, clicks, carts, orders_units, order_revenue, sales_units, sales_revenue, spend, observed_at, coverage_status` | PK `(cabinet_id, campaign_id, subject_key, hour_start)`; индексы `(cabinet_id, hour_start, product_id)`, `(cabinet_id, category_id, hour_start)` |
| `ad_rules` | `id, name, scope, category_id NULL, campaign_id NULL, kind, conditions jsonb, action jsonb, enabled, priority, version, archived_at NULL, created_at, updated_at` → категории и кампании | CHECK на соответствие scope и FK; индекс `(cabinet_id, scope, enabled, priority, id)` |
| `rule_evaluations` | `id, rule_id, rule_version, campaign_id, target_id NULL, subject_key, window_end, observed jsonb, result, evaluated_at` → правила, кампании и цели | Уникальный `(cabinet_id, rule_id, rule_version, campaign_id, subject_key, window_end)` |
| `bid_operations` | `id, evaluation_id, campaign_id, target_id, bid_before, bid_requested, bid_confirmed, status, scheduled_at, confirmed_at` → оценки, кампании и цели | Уникальная оценка в кабинете; частичный уникальный индекс по кабинету и цели для `pending/applying/unknown`; индекс `(cabinet_id, campaign_id, confirmed_at)` |
| `alert_states` | `source_type, source_id, subject_key, active, opened_at, last_seen_at, episode` | PK `(cabinet_id, source_type, source_id, subject_key)` |
| `telegram_destinations` | `id, chat_id, enabled, verified_at` | Уникальный `(cabinet_id, chat_id)` |
| `notification_outbox` | `id, destination_id, dedupe_key, kind, payload jsonb, status, attempts, next_attempt_at, sent_at, external_message_id` → получатели | Уникальный `(cabinet_id, destination_id, dedupe_key)`; частичный индекс обработки `(next_attempt_at)` для ожидающих сообщений |

`subject_key` определяет зерно: SKU, вся кампания или остаточная часть кампании. Для каждого окна используется либо полный итог кампании, либо сумма SKU и остаточной части. Доступные интервалы зависят от API. Если поставщик возвращает только суточные данные, импорт записывает их отдельно в `ad_metrics_daily` с теми же измерениями и `date` вместо `hour_start`. Алерты с часовым окном для такого потока имеют статус недоступности данных. Сводка использует суточный источник как приоритетный при полном покрытии.

## Остатки, конкуренты, финансовые факты

| Таблица | Поля и связи | Уникальность и индексы |
| --- | --- | --- |
| `stock_snapshots` | `product_id, warehouse_key, as_of, available_units, reserved_units` → товары | PK `(cabinet_id, product_id, warehouse_key, as_of)`; индекс `(cabinet_id, as_of)` |
| `stock_policies` | `id, product_id, lookback_days, low_units NULL, low_days NULL, critical_units NULL, price_raise_pct NULL, max_price NULL, enabled` → товары | Уникальный `(cabinet_id, product_id)`; CHECK для окна 7/14/30, порогов и обязательной верхней границы при включённом подъёме |
| `price_operations` | `id, product_id, policy_id, episode, price_before, price_requested, price_confirmed, status, created_at, confirmed_at` | Уникальный `(cabinet_id, policy_id, episode)`; частичный уникальный индекс незавершённой операции по товару |
| `competitor_links` | `id, product_id, marketplace, external_sku, canonical_url NULL, change_pct NULL, change_rub NULL, enabled` → товары | Уникальный `(cabinet_id, product_id, marketplace, external_sku)` |
| `competitor_price_samples` | `link_id, observed_at, price_kind, price, currency` → сопоставления | PK `(cabinet_id, link_id, price_kind, observed_at)` |
| `product_daily` | `date, product_id, category_id, orders_units, orders_revenue, sales_units, sales_revenue, returns_units, carts, coverage_status` → товары и историческая категория | PK `(cabinet_id, date, product_id)`; индексы `(cabinet_id, product_id, date)`, `(cabinet_id, category_id, date)` |
| `finance_entries` | `id, source, external_operation_id, line_key, date, product_id NULL, category_id NULL, kind, amount, currency, observed_at`. Типы: выручка, возвраты, COGS, комиссии, логистика, хранение, приёмка, штрафы, реклама и прочие операции | Уникальный `(cabinet_id, source, external_operation_id, line_key)`; индексы `(cabinet_id, date, product_id)`, `(cabinet_id, category_id, date)` |
| `digest_daily` | `date, dimension_key, category_id NULL, values jsonb, coverage jsonb, computed_at, revision`. `dimension_key` — кабинет, категория или нераспределённые суммы | PK `(cabinet_id, date, dimension_key)`; индекс `(cabinet_id, category_id, date)` |

Нормализованные `finance_entries` сохраняют сумму с её влиянием на прибыль: расходы и возвраты отрицательные, их сторно положительные. COGS использует себестоимость, действовавшую на дату продажи, и сторнируется по исходной продаже. Объём продаж для покрытия запасов равен продажам в штуках за вычетом возвратов. Для ABC и P&L чистая выручка равна сумме выручки и строк возвратов. Рентабельность P&L равна чистой прибыли, делённой на чистую выручку. Для P&L по рекламе берутся финансовые начисления. В сводке используется оперативный расход РК, а при расчёте её маржи финансовая строка рекламы заменяется оперативной за те же даты. До получения обязательных затрат маржа имеет статус неполного покрытия. Операции без SKU включаются в итоги кабинета. Если известна категория, они включаются и в её итог. Суммы без категории видны в отдельной строке.

## Журнал изменений

| Таблица | Поля и связи | Уникальность и индексы |
| --- | --- | --- |
| `audit_events` | `id, occurred_at, detected_at, action, source, entity_type, entity_id, product_id NULL, campaign_id NULL, actor_user_id NULL, correlation_id NULL, event_key, snapshot_before jsonb, snapshot_after jsonb, outcome` | Уникальный `(cabinet_id, event_key)`; индексы `(cabinet_id, occurred_at DESC, id DESC)`, `(cabinet_id, entity_type, entity_id, occurred_at DESC)` |

Источники событий: пользователь, автоматизация, внешняя синхронизация. Внешнее изменение фиксируется в транзакции обновления локального снимка. Если площадка не передаёт момент изменения, используется время обнаружения. Переход из Dry Run в реальную операцию порождает новое событие. При загрузке нового снимка событие сопоставляется с подтверждённой операцией по цели и её ожидаемому состоянию. Для снимков и логов применяются списки допустимых полей, чтобы токены и данные сессий не попадали в журнал.
