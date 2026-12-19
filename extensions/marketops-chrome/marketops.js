(() => {
  if (globalThis.marketOpsPriceBridge) return
  globalThis.marketOpsPriceBridge = true
  window.addEventListener('message', async event => {
    const command = event.data
    const singleCard = command?.type === 'marketops:check-card-price'
    if (event.source !== window || event.origin !== location.origin || (!singleCard && command?.type !== 'marketops:check-prices')
        || typeof command.requestId !== 'string' || command.requestId.length > 80) return
    if (singleCard && (typeof command.sku !== 'string' || !/^[1-9]\d{0,24}$/.test(command.sku))) return
    const cabinetId = document.querySelector('[data-marketops-cabinet][data-marketops-browser-prices]')?.dataset.marketopsCabinet
    if (!cabinetId || cabinetId !== command.cabinetId) return
    const reply = data => window.postMessage({ type: 'marketops:price-check-result', requestId: command.requestId, ...data }, location.origin)
    reply({ accepted: true })
    try {
      const result = await chrome.runtime.sendMessage({ action: 'site-check', cabinetId, sku: singleCard ? command.sku : undefined })
      reply({ result })
    } catch {
      reply({ result: { error: 'Обновите вкладку и заново подключите расширение MarketOps.' } })
    }
  })
})()
