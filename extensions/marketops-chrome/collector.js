(() => {
  function skuFromPath(path) {
    return path.match(/^\/catalog\/([1-9]\d{0,24})\/detail\.aspx\/?$/i)?.[1] ?? null
  }

  function amount(text) {
    const cleaned = (text ?? '').trim().replace(/[\s\u00a0\u202f]/gu, '').replace(/(?:₽|руб\.?)$/iu, '').replace(',', '.')
    if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(cleaned) || Number(cleaned) <= 0) return null
    return cleaned
  }

  function visible(container, id) {
    return [...container.querySelectorAll(`[data-testid="${id}"]`)].find(element => element.getClientRects().length)
  }

  function read() {
    const sku = skuFromPath(location.pathname)
    if (!sku) return null
    const card = document.querySelector(`[data-testid="${sku}"]`)
    const productPage = document.querySelector('.product-page[data-testid]')
    if (!card && productPage && /^\d+$/.test(productPage.dataset.testid ?? '') && productPage.dataset.testid !== sku) return null
    const scope = card ?? document
    const finalPrice = amount(visible(scope, 'product-price-final')?.textContent)
    if (!finalPrice) return null
    const wallet = visible(scope, 'product-price-wallet')
    const walletPrice = amount((wallet?.querySelector('h3, [role="heading"]') ?? wallet)?.textContent)
    return { sku, final_price: finalPrice, wallet_price: walletPrice }
  }

  globalThis.MarketOpsPriceReader = { read }
})()
