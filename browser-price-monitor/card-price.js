// Runs in Chrome's isolated world. Only the rendered price leaves the product tab.
export function readDisplayedWbPrice(sku) {
  const pathSku = location.pathname.match(/^\/catalog\/([1-9]\d{0,15})\/detail\.aspx\/?$/)?.[1];
  if (pathSku !== sku || !["https://www.wildberries.ru", "https://wildberries.ru"].includes(location.origin)) return null;

  const prices = new Set();
  for (const element of document.querySelectorAll('[data-testid="product-price-final"]')) {
    if (!element.getClientRects().length) continue;
    const text = element.innerText.replace(/\s+/g, " ").trim();
    const match = text.match(/^(\d+(?: \d{3})*)(?:[.,](\d{1,2}))?\s*(?:₽|руб\.?)?$/i);
    if (!match) continue;
    const rubles = Number(match[1].replaceAll(" ", ""));
    const kopecks = rubles * 100 + Number((match[2] || "").padEnd(2, "0"));
    if (Number.isSafeInteger(kopecks) && kopecks > 0) prices.add(kopecks);
  }
  return prices.size === 1 ? prices.values().next().value : null;
}
