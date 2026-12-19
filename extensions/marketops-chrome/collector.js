(() => {
  function skuFromPath(path) {
    return path.match(/^\/catalog\/([1-9]\d{0,24})\/detail\.aspx\/?$/i)?.[1] ?? null
  }

  function amount(text) {
    const cleaned = (text ?? '').trim().replace(/[\s\u00a0\u202f]/gu, '').replace(/(?:₽|руб\.?)$/iu, '').replace(',', '.')
    if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(cleaned) || Number(cleaned) <= 0) return null
    return cleaned
  }

  function visible(container, selector) {
    return [...container.querySelectorAll(selector)].find(element => element.getClientRects().length)
  }

  function read() {
    const sku = skuFromPath(location.pathname)
    if (!sku) return null
    const productPage = document.querySelector('.product-page[data-testid]')
    if (productPage && /^\d+$/.test(productPage.dataset.testid ?? '') && productPage.dataset.testid !== sku) return null
    const marked = document.querySelector(`[data-testid="${sku}"]`)
    const scope = productPage ?? (marked?.querySelector('[data-testid="product-price-final"], .price-block__final-price') ? marked : document)
    const currentPrice = visible(scope, '[data-testid="product-price-final"], .price-block__final-price, ins[class*="priceBlockFinalPrice"]')
    const finalPrice = amount(currentPrice?.textContent)
    if (!finalPrice) return null
    const wallet = visible(scope, '[data-testid="product-price-wallet"], button[class*="priceBlockWalletPrice"]')
    const walletPrice = amount((wallet?.querySelector('h3, [role="heading"]') ?? wallet)?.textContent)
    return { sku, final_price: finalPrice, wallet_price: walletPrice }
  }

  function inspect() {
    const sample = read()
    if (sample) return { sample }
    const text = document.title + ' ' + (document.body?.textContent ?? '').slice(0, 1400)
    const blocked = /доступ ограничен|подтвердите, что вы не робот|access denied|too many requests|security check/i.test(text)
    return { reason: blocked ? 'blocked' : 'no_price' }
  }

  globalThis.MarketOpsPriceReader = { read, inspect }
})()
