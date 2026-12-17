# Telegram bridge

Внешний отправитель отчётов MarketOps. Основной VPS отдаёт только защищённый компактный отчёт, а отправка выполняется с машины, у которой есть доступ к `api.telegram.org`. Основной VPS при этом не обращается к Telegram API.

## Вариант без отдельного сервера

В репозитории есть workflow `.github/workflows/telegram-bridge.yml`. GitHub Actions запускает его каждые 15 минут и вручную через `Actions → Telegram report bridge → Run workflow`. Он забирает отчёт с сайта, отправляет его в Telegram и сохраняет fingerprint в переменной репозитория `TELEGRAM_LAST_FINGERPRINT`, поэтому одинаковые отчёты повторно не отправляются.

В GitHub откройте `Settings → Secrets and variables → Actions` и добавьте secrets:

- `MARKETOPS_URL` — `https://wms-imba.ru`;
- `MARKETOPS_BRIDGE_SECRET` — тот же случайный секрет, что и `TELEGRAM_BRIDGE_SECRET` на сервере;
- `TELEGRAM_BOT_TOKEN` — токен бота от BotFather;
- `TELEGRAM_CHAT_ID` — ID получателя или группы.

Для workflow нужен доступ `Actions: Read and write` в настройках репозитория, потому что fingerprint хранится как repository variable. После добавления secrets запустите workflow вручную один раз и проверьте результат в Telegram.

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

## Настройка секрета на MarketOps

На сервере с сайтом создайте закрытый env-файл, доступный пользователю `marketops`:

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
