# Telegram bridge

Внешний отправитель MarketOps. Он забирает сообщения из защищённой очереди и подтверждает каждую часть после ответа Telegram. Для очереди требуется обновлённый MarketOps.

## Вариант без отдельного сервера

Workflow `.github/workflows/telegram-bridge.yml` опрашивает очередь по расписанию GitHub каждые 5 минут из ветки по умолчанию. GitHub может задержать запуск.

Чтобы MarketOps сам запускал workflow при ручной отправке и по расписанию сайта, добавьте `TELEGRAM_ACTIONS_TOKEN` в существующий `/etc/marketops.env` и перезапустите сервис. Используйте fine-grained токен только для `lievs/MarketOps` с правом **Actions → Read and write**. Сервис обращается к GitHub при постановке ручной сводки или тестового сообщения в очередь и проверяет очередь раз в минуту для автоматической доставки. При необходимости задайте `TELEGRAM_ACTIONS_REPO` и `TELEGRAM_ACTIONS_REF`. По умолчанию используются `lievs/MarketOps` и `master`.

В MarketOps откройте «Уведомления», выберите разделы отчёта и включите «Ежедневный отчёт» с нужным временем МСК. Нажмите «Сохранить настройки отчёта». Кнопка «Отправить сводку сейчас» ставит ручную сводку в очередь. Статус «Доставлено» появляется после подтверждения Telegram. Настройка работает отдельно от синхронизации WB и Ozon.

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
