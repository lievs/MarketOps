const elements = Object.fromEntries(
  ['binding', 'hint', 'pair', 'read', 'automatic', 'scheduled', 'check', 'scheduleResult', 'last', 'message', 'unlink']
    .map(id => [id, document.getElementById(id)]),
)
let tab
let pattern
let isWB = false
let busy = false
let connected = false

function tabOriginPattern(url) {
  if (!url) return null
  const parsed = new URL(url)
  if (parsed.origin === 'https://wms-imba.ru') return 'https://wms-imba.ru/*'
  if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.preview.chatgpt.site')) return `${parsed.origin}/*`
  if (parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname)) return `http://${parsed.hostname}/*`
  return null
}

function status(text, error = false) {
  elements.message.hidden = !text
  elements.message.textContent = text
  elements.message.dataset.error = String(error)
}

async function render() {
  const { binding, automatic, scheduled, scheduleResult, lastCapture } = await chrome.storage.local.get(
    ['binding', 'automatic', 'scheduled', 'scheduleResult', 'lastCapture'],
  )
  connected = Boolean(binding)
  elements.binding.textContent = binding ? `Кабинет: ${binding.name}` : 'Кабинет не подключён'
  elements.hint.textContent = pattern ? 'Откройте раздел «Конкуренты» нужного кабинета.'
    : isWB ? 'Сохраняются цены, видимые на карточке в этом браузере.'
      : 'Откройте вкладку MarketOps или карточку Wildberries.'
  elements.pair.disabled = busy || !pattern
  elements.read.disabled = busy || !isWB || !connected
  elements.automatic.disabled = busy || !connected
  elements.automatic.checked = Boolean(automatic)
  elements.scheduled.checked = Boolean(scheduled)
  elements.scheduled.disabled = busy || !connected
  elements.check.disabled = busy || !connected || Boolean(scheduleResult?.running && Date.now() - scheduleResult.startedAt < 300000)
  elements.scheduleResult.textContent = scheduleResult
    ? `${scheduleResult.running && Date.now() - scheduleResult.startedAt < 300000 ? 'Идёт проверка. ' : ''}Проверено: ${scheduleResult.attempted}. Сохранено: ${scheduleResult.saved}. Без цены: ${scheduleResult.unavailable}.${scheduleResult.reasons?.blocked ? ' WB ограничил доступ: ' + scheduleResult.reasons.blocked + '.' : ''}${scheduleResult.reasons?.not_loaded ? ' Не загрузились: ' + scheduleResult.reasons.not_loaded + '.' : ''}${scheduleResult.error ? ' ' + scheduleResult.error : ''}`
    : 'До 12 карточек за проверку. Нужен запущенный Chrome.'
  elements.unlink.hidden = !connected
  elements.unlink.disabled = busy
  elements.last.textContent = lastCapture
    ? `${lastCapture.sample.sku} · ${lastCapture.sample.final_price} ₽ · ${new Date(lastCapture.time).toLocaleString('ru-RU')}`
    : ''
}

async function processRequest(action, success) {
  busy = true
  status('')
  await render()
  try {
    const result = await chrome.runtime.sendMessage({ action, tabId: tab?.id })
    if (result?.ok) status(success(result))
    else status(result?.error || 'Цена пока недоступна.', true)
  } catch {
    status('Заново откройте вкладку и повторите действие.', true)
  } finally {
    busy = false
    await render()
  }
}

elements.pair.addEventListener('click', async () => {
  if (!pattern) return
  // The permission prompt must begin directly from the user's click.
  try {
    const granted = await chrome.permissions.request({ origins: [pattern] })
    if (!granted) return status('Для подключения нужно разрешить доступ к этой вкладке.', true)
    await processRequest('pair', result => `Кабинет подключён. Карточек WB: ${result.targets}.`)
  } catch {
    status('Не удалось запросить доступ к вкладке.', true)
  }
})

elements.read.addEventListener('click', () => void processRequest('capture-now', result => {
  const { final_price, wallet_price } = result.summary.sample
  const prices = [final_price && `${final_price} ₽ без кошелька`, wallet_price && `${wallet_price} ₽ с кошельком`]
  return `Сохранено: ${prices.filter(Boolean).join(' · ')}.`
}))
elements.unlink.addEventListener('click', () => void processRequest('unlink', () => 'Кабинет отключён.'))
elements.check.addEventListener('click', () => void processRequest('scheduled-now', result =>
  `Проверка завершена. Сохранено цен: ${result.summary.saved}.`))
elements.automatic.addEventListener('change', async () => {
  await chrome.storage.local.set({ automatic: elements.automatic.checked })
  status(elements.automatic.checked ? 'Автосбор включён для отслеживаемых карточек WB.' : 'Автосбор выключен.')
})
elements.scheduled.addEventListener('change', async () => {
  const enabled = elements.scheduled.checked
  try {
    const result = await chrome.runtime.sendMessage({ action: 'configure-schedule', enabled })
    status(result?.ok ? (enabled ? 'Проверка по расписанию включена.' : 'Расписание выключено.') : result?.error, !result?.ok)
  } catch {
    status('Не удалось настроить расписание.', true)
  }
  await render()
})
chrome.storage.onChanged.addListener((_changes, area) => { if (area === 'local') void render() })

async function initialize() {
  const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true })
  tab = activeTabs[0]
  pattern = tabOriginPattern(tab?.url)
  const url = tab?.url ? new URL(tab.url) : null
  isWB = Boolean(url && url.protocol === 'https:' && ['wildberries.ru', 'www.wildberries.ru'].includes(url.hostname)
    && /^\/catalog\/[1-9]\d{0,24}\/detail\.aspx\/?$/i.test(url.pathname))
  await render()
}
void initialize().catch(() => status('Не удалось прочитать текущую вкладку.', true))
