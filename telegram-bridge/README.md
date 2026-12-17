# Telegram bridge

Внешний отправитель отчётов MarketOps. Он запускается на машине, с которой доступен `api.telegram.org`, и сам забирает защищённый отчёт с `wms-imba.ru`. Основной VPS при этом не обращается к Telegram API.

Переменные окружения:

- `MARKETOPS_URL` — например, `https://wms-imba.ru`;
- `MARKETOPS_BRIDGE_SECRET` — такой же секрет, как `TELEGRAM_BRIDGE_SECRET` на MarketOps;
- `TELEGRAM_BOT_TOKEN` — токен бота;
- `TELEGRAM_CHAT_ID` — ID пользователя или группы;
- `POLL_INTERVAL_MS` — интервал проверки, по умолчанию 5 минут;
- `BRIDGE_STATE_FILE` — путь к файлу защиты от повторных сообщений.

Запуск:

```bash
MARKETOPS_URL=https://wms-imba.ru \
MARKETOPS_BRIDGE_SECRET='сложный-секрет' \
TELEGRAM_BOT_TOKEN='токен-бота' \
TELEGRAM_CHAT_ID='chat-id' \
node telegram-bridge/index.mjs
```

Bridge отправляет только новый отчёт: fingerprint хранится локально в `state.json`.
