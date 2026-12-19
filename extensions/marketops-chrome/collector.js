(() => {
  const finalSelector = '[data-testid="product-price-final"], .price-block__final-price, ins[class*="priceBlockFinalPrice"]'
  const walletSelector = '[data-testid="product-price-wallet"], button[class*="priceBlockWalletPrice"]'

  function skuFromPath(path) {
    return path.match(/^\/catalog\/([1-9]\d{0,24})\/detail\.aspx\/?$/i)?.[1] ?? null
  }

  function amount(text) {
    const cleaned = (text ?? '').trim().replace(/[\s\u00a0\u202f]/gu, '').replace(/(?:₽|руб\.?)$/iu, '').replace(',', '.')
    if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(cleaned) || Number(cleaned) <= 0) return null
    return cleaned
  }

  function visibleAmount(container, selector, text = element => element.textContent) {
    for (const element of container.querySelectorAll(selector)) {
      if (!element.getClientRects().length || getComputedStyle(element).visibility !== 'visible') continue
      const price = amount(text(element))
      if (price) return price
    }
    return null
  }

  function visibleText(scope, selectors, limit) {
    for (const selector of selectors) {
      for (const node of scope.querySelectorAll(selector)) {
        if (!node.getClientRects().length || getComputedStyle(node).visibility !== 'visible') continue
        const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim()
        if (text) return text.slice(0, limit)
      }
    }
    return null
  }

  function read() {
    const sku = skuFromPath(location.pathname)
    if (!sku) return null
    const productPage = document.querySelector('.product-page[data-testid]')
    if (productPage && /^\d+$/.test(productPage.dataset.testid ?? '') && productPage.dataset.testid !== sku) return null
    const marked = document.querySelector(`[data-testid="${sku}"]`)
    const scope = productPage ?? (marked?.querySelector(`${finalSelector}, ${walletSelector}`) ? marked : document)
    const finalPrice = visibleAmount(scope, finalSelector)
    const walletPrice = visibleAmount(scope, walletSelector,
      element => (element.querySelector('h3, [role="heading"]') ?? element).textContent)
    if (!finalPrice && !walletPrice) return null
    const regularPrice = visibleAmount(scope, '[data-testid="product-price-old"], [data-testid="product-price-original"], .price-block__old-price, del[class*="priceBlockOldPrice"]')
    // WB periodically changes its generated class names. Keep semantic/test ids
    // first, then use stable fragments visible in the current product markup.
    const name = visibleText(scope, [
      '[data-testid="product-name"]', '[data-testid="product-title"]',
      '.product-page__title', '[class*="productPage"] h1',
      '[class*="productPage"] h2', 'h1', 'h2'
    ], 500)
    const brand = visibleText(scope, [
      '[data-testid="product-brand"]', '[data-testid="brand"]',
      '.product-page__brand', '.product-page__header .product-page__brand-name',
      '[class*="productBrandName"]', '[class*="categoryLinkBrand"]',
      '[class*="brandLink"]'
    ], 300)
    return { sku, final_price: finalPrice, wallet_price: walletPrice, regular_price: regularPrice, brand, name }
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
