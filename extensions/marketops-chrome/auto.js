(() => {
  let timer
  let enabled = false
  let lastSignature = ''
  let observedPath = location.pathname
  let inFlight = false
  let retryAfter = 0

  function schedule(delay = 250) {
    if (!enabled || timer) return
    timer = setTimeout(() => {
      timer = null
      void scan()
    }, Math.max(delay, retryAfter - Date.now()))
  }

  async function scan() {
    if (!enabled || inFlight) return
    const sample = MarketOpsPriceReader.read()
    if (!sample) return
    if (observedPath !== location.pathname) {
      observedPath = location.pathname
      lastSignature = ''
    }
    const signature = JSON.stringify(sample)
    if (signature === lastSignature) return
    inFlight = true
    try {
      const result = await chrome.runtime.sendMessage({ action: 'capture-auto', sample })
      if (result?.ok || result?.skip) {
        lastSignature = signature
        schedule()
      }
      else if (result?.retry) {
        retryAfter = Date.now() + 15000
        if (timer) clearTimeout(timer)
        timer = null
        schedule()
      }
    } catch {
      // Extension has been reloaded while the tab was open.
    } finally {
      inFlight = false
    }
  }

  const observer = new MutationObserver(() => schedule())
  function setEnabled(value) {
    enabled = value === true
    observer.disconnect()
    clearTimeout(timer)
    timer = null
    if (enabled) {
      lastSignature = ''
      observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true })
      schedule(0)
    }
  }

  chrome.storage.local.get('automatic').then(({ automatic }) => setEnabled(automatic))
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.automatic) setEnabled(changes.automatic.newValue)
  })
  window.addEventListener('pageshow', () => schedule())
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.action !== 'read-scheduled') return false
    reply(MarketOpsPriceReader.inspect())
  })
})()
