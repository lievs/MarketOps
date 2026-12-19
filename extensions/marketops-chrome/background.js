const ALARM = 'marketops-wb-prices'
const SITE_BRIDGE = 'marketops-site-price-check'
const BATCH_LIMIT = 12
const scheduledTabs = new Set()
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

function wbSku(url) {
  if (!url) return null
  const page = new URL(url)
  if (page.protocol !== 'https:' || !['www.wildberries.ru', 'wildberries.ru'].includes(page.hostname)) return null
  return page.pathname.match(/^\/catalog\/([1-9]\d{0,24})\/detail\.aspx\/?$/i)?.[1] ?? null
}

function marketOpsPattern(origin) {
  const url = new URL(origin)
  if (url.origin === 'https://wms-imba.ru') return 'https://wms-imba.ru/*'
  if (url.protocol === 'https:' && url.hostname.endsWith('.preview.chatgpt.site')) return `${origin}/*`
  if (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)) {
    return `http://${url.hostname}/*`
  }
  return null
}

// This runs in the selected MarketOps tab. Its session cookies stay in that tab.
async function marketOpsRequest(origin, cabinetId, sample) {
  if (location.origin !== origin) return { error: 'Вкладка MarketOps сменила адрес.' }
  const marker = document.querySelector('[data-marketops-cabinet][data-marketops-browser-prices]')
  const id = cabinetId ?? marker?.dataset.marketopsCabinet
  if (!id || !/^[a-f\d-]{36}$/i.test(id)) {
    return { error: 'На вкладке MarketOps откройте «Конкуренты» нужного кабинета.' }
  }
  const base = `/api/v1/cabinets/${id}/competitors`
  const options = { credentials: 'same-origin' }
  let endpoint = '/browser-targets'
  if (sample) {
    endpoint = '/browser-samples'
    const csrf = document.cookie.split('; ').find(item => item.startsWith('marketops_csrf='))?.slice('marketops_csrf='.length)
    if (!csrf) return { error: 'Войдите в MarketOps во вкладке приложения.', retry: true }
    options.method = 'POST'
    options.headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': decodeURIComponent(csrf) }
    options.body = JSON.stringify(sample)
  }
  try {
    const response = await fetch(base + endpoint, options)
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      if ([401, 403].includes(response.status)) return { error: 'Откройте MarketOps в отдельной вкладке и войдите снова.', retry: true }
      if (response.status === 404 && sample) return { error: 'Карточка больше не числится в конкурентах выбранного кабинета.', skip: true }
      return { error: typeof data?.detail === 'string' ? data.detail : 'MarketOps временно недоступен.', retry: response.status >= 500 }
    }
    if (!data || typeof data !== 'object') return { error: 'На вкладке не удалось открыть API MarketOps.', retry: true }
    if (!sample && (!Array.isArray(data.items) || typeof data.cabinet_name !== 'string')) {
      return { error: 'На вкладке не удалось открыть список конкурентов MarketOps.', retry: true }
    }
    if (sample) document.dispatchEvent(new Event('marketops:browser-price-saved'))
    return { ok: true, cabinetId: id, data }
  } catch {
    return { error: 'Не удалось связаться с MarketOps.', retry: true }
  }
}

async function runRequest(tabId, origin, cabinetId, sample = null) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] }, func: marketOpsRequest, args: [origin, cabinetId, sample],
    })
    return result.result
  } catch {
    return { error: 'Откройте связанную вкладку MarketOps.', retry: true }
  }
}

async function pair(tabId) {
  const tab = await chrome.tabs.get(tabId)
  const origin = tab.url ? new URL(tab.url).origin : ''
  const pattern = origin && marketOpsPattern(origin)
  if (!pattern || !await chrome.permissions.contains({ origins: [pattern] })) {
    return { error: 'Разрешите доступ к вкладке MarketOps.' }
  }
  const result = await runRequest(tabId, origin, null)
  if (!result.ok) return result
  await registerSiteBridge(pattern)
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['marketops.js'] })
  const binding = { origin, cabinetId: result.cabinetId, name: result.data.cabinet_name,
    targets: result.data.items, refreshedAt: Date.now() }
  await chrome.storage.local.set({ binding, lastCapture: null, scheduledOffset: 0, scheduleResult: null })
  return { ok: true, name: binding.name, targets: binding.targets.length }
}

async function registerSiteBridge(pattern) {
  const script = { id: SITE_BRIDGE, matches: [pattern], js: ['marketops.js'] }
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SITE_BRIDGE] })
  if (existing.length) await chrome.scripting.updateContentScripts([script])
  else await chrome.scripting.registerContentScripts([script])
}

async function appTab(binding) {
  const pattern = marketOpsPattern(binding.origin)
  if (!pattern) return null
  const tabs = await chrome.tabs.query({ url: pattern })
  return tabs.find(tab => tab.id != null && tab.url && new URL(tab.url).origin === binding.origin) ?? null
}

async function upload(sample, automatic) {
  const { binding } = await chrome.storage.local.get('binding')
  if (!binding) return { error: 'Сначала подключите вкладку MarketOps.', retry: true }
  const sku = sample.sku
  const refreshTargets = !automatic || Date.now() - binding.refreshedAt > 60 * 1000
  if (!refreshTargets && !binding.targets.includes(sku)) return { skip: true }
  const tab = await appTab(binding)
  if (!tab) return { error: 'Откройте связанную вкладку MarketOps, чтобы сохранить цену.', retry: true }

  if (refreshTargets) {
    const result = await runRequest(tab.id, binding.origin, binding.cabinetId)
    if (!result.ok) return result
    binding.targets = result.data.items
    binding.refreshedAt = Date.now()
    const stored = await chrome.storage.local.get('binding')
    if (stored.binding?.cabinetId !== binding.cabinetId || stored.binding?.origin !== binding.origin) {
      return { error: 'Подключённый кабинет изменился. Повторите считывание.' }
    }
    await chrome.storage.local.set({ binding })
  }
  if (!binding.targets.includes(sku)) {
    return { skip: true, error: 'Добавьте этот артикул WB в список конкурентов MarketOps.' }
  }
  const result = await runRequest(tab.id, binding.origin, binding.cabinetId, sample)
  if (result.ok) {
    const summary = { sample, time: Date.now(), updated: result.data.updated }
    await chrome.storage.local.set({ lastCapture: summary })
    return { ok: true, summary }
  }
  return result
}

async function captureNow(tabId) {
  const tab = await chrome.tabs.get(tabId)
  const sku = wbSku(tab.url)
  if (!sku) return { error: 'Откройте карточку конкурента на Wildberries.' }
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['collector.js'] })
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: async () => {
      for (let attempt = 0; attempt < 20; attempt++) {
        const sample = globalThis.MarketOpsPriceReader.read()
        if (sample) return sample
        await new Promise(resolve => setTimeout(resolve, 200))
      }
      return null
    },
  })
  if (!result || result.sku !== sku) return { error: 'Цена на карточке ещё не видна. Выберите размер и повторите.' }
  return upload(result, false)
}

async function closeBackgroundTab(id) {
  try {
    const tab = await chrome.tabs.get(id)
    if (!tab.active) await chrome.tabs.remove(id)
  } catch {
    // The user already closed the tab.
  }
}

async function readScheduledCard(sku) {
  const tab = await chrome.tabs.create({ url: `https://www.wildberries.ru/catalog/${sku}/detail.aspx`, active: false })
  scheduledTabs.add(tab.id)
  try {
    let reason = 'not_loaded'
    for (let attempt = 0; attempt < 25; attempt++) {
      const response = await chrome.tabs.sendMessage(tab.id, { action: 'read-scheduled' }).catch(() => null)
      const sample = response?.sample ?? response
      if (sample?.sku === sku) return { sample }
      if (response?.reason === 'blocked') return { reason: 'blocked' }
      reason = response?.reason ?? reason
      await delay(900)
    }
    return { reason }
  } finally {
    scheduledTabs.delete(tab.id)
    await closeBackgroundTab(tab.id)
  }
}

async function checkNewCard(tabId, binding, sku) {
  if (typeof sku !== 'string' || !/^[1-9]\d{0,24}$/.test(sku)) return { error: 'Укажите артикул Wildberries.' }
  const targets = await runRequest(tabId, binding.origin, binding.cabinetId)
  if (!targets.ok) return targets
  if (!targets.data.items.includes(sku)) return { error: 'Карточка не найдена в списке конкурентов этого кабинета.' }
  const { sample, reason } = await readScheduledCard(sku)
  if (!sample) return { ok: true, summary: { attempted: 1, saved: 0, unavailable: 1, reasons: { [reason]: 1 } } }
  const result = await runRequest(tabId, binding.origin, binding.cabinetId, sample)
  if (!result.ok) return result
  return { ok: true, summary: { attempted: 1, saved: 1, unavailable: 0 } }
}

async function runSchedule(fromAlarm = false) {
  const { binding, scheduledOffset = 0 } = await chrome.storage.local.get(['binding', 'scheduledOffset'])
  if (!binding) return { error: 'Сначала подключите вкладку MarketOps.' }
  const summary = { attempted: 0, saved: 0, unavailable: 0, reasons: {}, startedAt: Date.now(), running: true, error: null }
  await chrome.storage.local.set({ scheduleResult: summary })
  let temporary = null
  try {
    let tab = await appTab(binding)
    if (!tab) {
      temporary = await chrome.tabs.create({ url: binding.origin + '/#competitors', active: false })
      tab = temporary
    }
    let check
    for (let attempt = 0; attempt < 8; attempt++) {
      check = await runRequest(tab.id, binding.origin, binding.cabinetId)
      if (check.ok) break
      await delay(750)
    }
    if (!check?.ok) throw new Error(check?.error ?? 'Войдите в MarketOps, чтобы продолжить проверку.')
    const targets = check.data.items
    binding.targets = targets
    binding.refreshedAt = Date.now()
    await chrome.storage.local.set({ binding })
    const start = scheduledOffset % (targets.length || 1)
    const batch = targets.slice(start).concat(targets.slice(0, start)).slice(0, BATCH_LIMIT)
    for (const sku of batch) {
      if (fromAlarm && !(await chrome.storage.local.get('scheduled')).scheduled) break
      const { sample, reason } = await readScheduledCard(sku)
      if (sample) {
        const result = await runRequest(tab.id, binding.origin, binding.cabinetId, sample)
        if (!result.ok && !result.skip) throw new Error(result.error ?? 'Не удалось сохранить цену в MarketOps.')
        if (result.ok) summary.saved++
        else summary.unavailable++
      } else {
        summary.unavailable++
        summary.reasons[reason] = (summary.reasons[reason] ?? 0) + 1
      }
      summary.attempted++
      await chrome.storage.local.set({ scheduleResult: { ...summary }, scheduledOffset: (start + summary.attempted) % targets.length })
      await delay(1500)
    }
  } catch (error) {
    summary.error = error instanceof Error ? error.message : 'Не удалось завершить проверку.'
  } finally {
    if (temporary) await closeBackgroundTab(temporary.id)
    summary.running = false
    await chrome.storage.local.set({ scheduleResult: summary })
  }
  return summary.error ? { error: summary.error } : { ok: true, summary }
}

async function configureSchedule(value) {
  const scheduled = value === true
  await chrome.storage.local.set({ scheduled })
  if (scheduled) await chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: 60 })
  else await chrome.alarms.clear(ALARM)
  return { ok: true }
}

let pending = Promise.resolve()
function serialized(task) {
  pending = pending.catch(() => {}).then(task)
  return pending
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== ALARM) return
  void serialized(async () => {
    if ((await chrome.storage.local.get('scheduled')).scheduled) await runSchedule(true)
  }).catch(() => {})
})
chrome.runtime.onStartup.addListener(() => {
  void chrome.storage.local.get('scheduled').then(({ scheduled }) => {
    if (scheduled) return chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: 60 })
  })
})
chrome.runtime.onInstalled.addListener(() => {
  void chrome.storage.local.get('binding').then(async ({ binding }) => {
    const pattern = binding && marketOpsPattern(binding.origin)
    if (pattern && await chrome.permissions.contains({ origins: [pattern] })) await registerSiteBridge(pattern)
  }).catch(() => {})
})

chrome.runtime.onMessage.addListener((message, sender, answer) => {
  if (sender.id !== chrome.runtime.id) return false
  const popup = sender.url === chrome.runtime.getURL('popup.html')
  const automatic = message?.action === 'capture-auto'
  const capture = message?.action === 'capture-now'
  const pairing = message?.action === 'pair'
  const unlink = message?.action === 'unlink'
  const schedule = message?.action === 'configure-schedule'
  const scheduledNow = message?.action === 'scheduled-now'
  const siteCheck = message?.action === 'site-check' && sender.tab?.id != null && sender.frameId === 0
  if (!(automatic || siteCheck || (popup && (capture || pairing || unlink || schedule || scheduledNow)))) return false
  if (automatic && (sender.frameId !== 0 || wbSku(sender.url) !== message.sample?.sku || !message.sample?.sku)) return false
  if (automatic && scheduledTabs.has(sender.tab?.id)) {
    answer({ skip: true })
    return false
  }
  if (schedule) {
    configureSchedule(message.enabled).then(answer, () => answer({ error: 'Не удалось настроить расписание.' }))
    return true
  }

  serialized(async () => {
    if (pairing) return pair(message.tabId)
    if (unlink) {
      await configureSchedule(false)
      await chrome.storage.local.remove(['binding', 'lastCapture', 'scheduledOffset', 'scheduleResult'])
      await chrome.storage.local.set({ automatic: false })
      await chrome.scripting.unregisterContentScripts({ ids: [SITE_BRIDGE] }).catch(() => {})
      return { ok: true }
    }
    if (siteCheck) {
      const { binding } = await chrome.storage.local.get('binding')
      if (!binding || new URL(sender.url).origin !== binding.origin || message.cabinetId !== binding.cabinetId) {
        return { error: 'Подключите в расширении вкладку этого кабинета MarketOps.' }
      }
      if (message.sku != null) return checkNewCard(sender.tab.id, binding, message.sku)
      return runSchedule()
    }
    if (scheduledNow) return runSchedule()
    if (capture) return captureNow(message.tabId)
    if (!(await chrome.storage.local.get('automatic')).automatic) return { skip: true }
    return upload(message.sample, true)
  }).then(answer, () => answer({ error: 'Не удалось выполнить действие. Откройте приложение или карточку заново.', retry: true }))
  return true
})
