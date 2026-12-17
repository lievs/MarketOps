# Telegram bridge

Внешний отправитель MarketOps. Он забирает сообщения из защищённой очереди и подтверждает каждую часть после ответа Telegram. Для очереди требуется обновлённый MarketOps.

## Вариант без отдельного сервера

Workflow `.github/workflows/telegram-bridge.yml` опрашивает очередь каждые 15 минут из ветки по умолчанию. Для быстрой проверки новой версии выберите ветку с обновлённым workflow в `Actions → Telegram report bridge → Run workflow` после нажатия «Тестовая отправка в Telegram» в MarketOps.

В GitHub откройте `Settings → Secrets and variables → Actions` и добавьте secrets:

- `MARKETOPS_URL` — `https://wms-imba.ru`;
- `MARKETOPS_BRIDGE_SECRET` — тот же случайный секрет, что и `TELEGRAM_BRIDGE_SECRET` на сервере;
- `TELEGRAM_BOT_TOKEN` — токен бота от BotFather;
- `TELEGRAM_CHAT_ID` — ID получателя или группы.

Достаточно разрешения `contents: read`. MarketOps хранит очередь и подтверждения. Используйте один запущенный отправитель на сайт. Если ответ Telegram получен, но подтверждение потерялось, при повторе текущей части возможен дубль.

Переменные окружения:

- `MARKETOPS_URL` — например, `https://wms-imba.ru`;
- `MARKETOPS_BRIDGE_SECRET` — такой же секрет, как `TELEGRAM_BRIDGE_SECRET` на MarketOps;
- `TELEGRAM_BOT_TOKEN` — токен бота;
- `TELEGRAM_CHAT_ID` — ID пользователя или группы;
- `POLL_INTERVAL_MS` — интервал проверки, по умолчанию 5 минут.

Запуск:

```bash
MARKETOPS_URL=https://wms-imba.ru \
MARKETOPS_BRIDGE_SECRET='сложный-секрет' \
TELEGRAM_BOT_TOKEN='токен-бота' \
TELEGRAM_CHAT_ID='chat-id' \
node telegram-bridge/index.mjs
```

Флаг `--once` обрабатывает порцию очереди и завершает процесс. Для выбора времени дневной сводки включите «Ежедневный отчёт» в уведомлениях MarketOps и укажите время МСК. Отправка начнётся при первом опросе очереди после указанного времени.

## Настройка секрета на MarketOps

При первой настройке создайте закрытый файл окружения. Если секрет уже работает, сохраните существующее значение и остальные переменные в файле.

```bash
sudo install -o marketops -g marketops -m 600 /dev/null /etc/marketops.env
sudo sh -c 'printf "TELEGRAM_BRIDGE_SECRET=%s\n" "$(openssl rand -hex 32)" > /etc/marketops.env'
sudo chown marketops:marketops /etc/marketops.env
sudo chmod 600 /etc/marketops.env
```

Добавьте к unit-файлу `marketops.service` override:

```ini
[Service]
EnvironmentFile=/etc/marketops.env
```

Значение `TELEGRAM_BRIDGE_SECRET` из этого файла нужно один раз внести в GitHub secret `MARKETOPS_BRIDGE_SECRET`. Сам секрет не публикуйте в чате, Git и логи. После изменения unit выполните `sudo systemctl daemon-reload && sudo systemctl restart marketops.service`.
