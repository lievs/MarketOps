const moscowCalendar = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Moscow", dateStyle: "short" });
export const moscowDay = (now = new Date()) => moscowCalendar.format(now);
export const shiftDay = (day, offset) => new Date(Date.parse(day + "T00:00:00Z") + offset * 86400000).toISOString().slice(0, 10);
export const closedDays = (now = new Date()) => [shiftDay(moscowDay(now), -1), shiftDay(moscowDay(now), -2)];

export function fact(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
}

export function total(values) {
  return values.every(Number.isFinite) ? values.reduce((sum, value) => sum + value, 0) : null;
}

export function ratio(top, bottom) {
  return Number.isFinite(top) && bottom > 0 ? top / bottom * 100 : null;
}

function growth(current, previous) {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return (current - previous) / Math.abs(previous) * 100;
}

const definitions = [
  ["orders", "Заказы, шт.", " шт."], ["orderRub", "Заказы, ₽", " ₽"],
  ["sales", "Продажи, шт.", " шт."], ["saleRub", "Продажи, ₽", " ₽"],
  ["drrOrders", "ДРР в заказы", "%"], ["drrSales", "ДРР в продажи", "%"],
  ["adSpend", "РК факт", " ₽"], ["margin", "Маржа", "%"],
  ["marginRub", "Маржа, ₽", " ₽"], ["carts", "Корзины факт", " шт."]
];

function metrics(day, keys, all, marketplace) {
  const from = (source, field, productKeys = keys) => {
    if (all && source && Object.hasOwn(source, "sum")) return source.sum;
    if (!productKeys.length) return source?.missingMeansZero ? 0 : null;
    return total(productKeys.map((key) => {
      const item = source?.byProduct?.[key];
      const value = item?.[field] ?? day?.manual?.byProduct?.[key]?.[field];
      if (Number.isFinite(value)) return value;
      return !item && source?.missingMeansZero && (!source.zeroFields || source.zeroFields.includes(field)) ? 0 : null;
    }));
  };
  const funnelKeys = (field) => marketplace === "wildberries" && day?.orders
    ? keys.filter((key) => Object.hasOwn(day.orders.byProduct || {}, key) || Number.isFinite(day.manual?.byProduct?.[key]?.[field])) : keys;
  const orderFact = (field) => {
    const source = day?.orders;
    const statistics = day?.orderStatistics;
    const missingOrders = statistics && keys.some((key) => statistics.byProduct?.[key]?.orders > 0 && !Object.hasOwn(source?.byProduct || {}, key));
    const value = from(source, field, funnelKeys(field));
    if ((value === null || missingOrders) && statistics) {
      const fallback = from(statistics, field);
      if (fallback !== null) return { value: fallback, basis: "wb-statistics" };
    }
    return { value: missingOrders ? null : value };
  };
  const { value: orders, basis: ordersBasis } = orderFact("orders");
  const { value: orderRub, basis: orderRubBasis } = orderFact("orderRub");
  const sales = from(day?.sales, "sales");
  const saleRub = from(day?.sales, "saleRub");
  const adSpend = from(day?.advertising, "adSpend");
  const marginRub = from(day?.finance, "marginRub");
  return { values: {
    orders, orderRub, sales, saleRub, adSpend, marginRub, carts: from(day?.orders, "carts", funnelKeys("carts")),
    drrOrders: ratio(adSpend, orderRub), drrSales: ratio(adSpend, saleRub), margin: ratio(marginRub, saleRub)
  }, basis: { orders: ordersBasis, orderRub: orderRubBasis, drrOrders: orderRubBasis },
  partialAd: all && adSpend === null ? day?.advertisingPartial : null };
}

export function monitoredConnections(state) {
  const enabled = (state.connections || []).filter((account) => account.enabled);
  const work = enabled.filter((account) => account.dataMode !== "demo");
  return work.length ? work : enabled;
}

export function buildMonitoringReport(state, now = new Date(), reportDay = closedDays(now)[0]) {
  const previousDay = shiftDay(reportDay, -1);
  const accounts = monitoredConnections(state).map((account) => {
    const today = account.monitoringDays?.[reportDay];
    const prior = account.monitoringDays?.[previousDay];
    const categories = new Map();
    const catalog = new Map((state.products || []).filter((item) => item.accountId === account.id)
      .map((item) => [String(item.nmId || item.analyticsSku || item.sku), item.content?.category || item.category || "Без категории"]));
    for (const day of [today, prior]) {
      for (const source of [day?.orders, day?.orderStatistics, day?.sales, day?.advertising, day?.finance, day?.manual]) {
        for (const [id, item] of Object.entries(source?.byProduct || {})) {
          if (!catalog.has(id) || catalog.get(id) === "Без категории") catalog.set(id, item.category || "Без категории");
        }
      }
    }
    for (const [key, category] of catalog) {
      if (!categories.has(category)) categories.set(category, []);
      categories.get(category).push(key);
    }
    const compare = (keys, all = false) => {
      const current = metrics(today, keys, all, account.marketplace);
      const previous = metrics(prior, keys, all, account.marketplace);
      return definitions.map(([key, label, unit]) => {
        const comparable = current.basis[key] === previous.basis[key];
        const value = current.values[key];
        const base = previous.values[key];
        const partial = key === "adSpend" ? current.partialAd : null;
        return {
          key, label, unit, value: partial?.sum ?? value, previous: base, basis: current.basis[key], partial,
          change: comparable ? growth(value, base) : null,
          delta: comparable && unit === "%" && Number.isFinite(value) && Number.isFinite(base) ? value - base : null
        };
      });
    };
    return {
      id: account.id, name: account.label || account.accountName || account.id, mode: account.dataMode,
      metrics: compare([...catalog.keys()], true),
      categories: [...categories].sort(([a], [b]) => a.localeCompare(b, "ru"))
        .map(([name, keys]) => ({ name, metrics: compare(keys) }))
    };
  });
  return { day: reportDay, previousDay, accounts };
}

const importColumns = {
  orders: "заказы шт", orderRub: "заказы руб", sales: "продажи шт", saleRub: "продажи руб",
  adSpend: "реклама руб", carts: "корзины", marginRub: "маржа руб"
};

export function importMonitoringFacts(account, products, rows, now = new Date()) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 10000) throw new Error("В файле должно быть от 1 до 10 000 строк.");
  const yesterday = closedDays(now)[0];
  const catalog = new Map();
  for (const item of products.filter((product) => product.accountId === account.id)) {
    for (const key of new Set([item.sku, item.nmId, item.analyticsSku].filter(Boolean).map(String))) {
      catalog.set(key, catalog.has(key) ? null : item);
    }
  }
  const incoming = Object.create(null);
  for (const [index, row] of rows.entries()) {
    const line = index + 2;
    const date = String(row?.date ?? row?.дата ?? "").trim();
    const dateValue = new Date(date + "T00:00:00Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(dateValue.getTime()) ||
        dateValue.toISOString().slice(0, 10) !== date || date > yesterday || date < shiftDay(yesterday, -39)) {
      throw new Error(`Строка ${line}: укажите завершённый день в формате ГГГГ-ММ-ДД за последние 40 дней.`);
    }
    const sku = String(row?.sku ?? row?.артикул ?? "").trim();
    const product = catalog.get(sku);
    if (!product) throw new Error(`Строка ${line}: артикул не найден однозначно в выбранном кабинете.`);
    const id = String(product.nmId || product.analyticsSku || product.sku);
    const byProduct = (incoming[date] ||= { manual: { byProduct: Object.create(null) } }).manual.byProduct;
    if (Object.hasOwn(byProduct, id)) throw new Error(`Строка ${line}: повтор дня и артикула.`);
    const data = Object.fromEntries(Object.entries(importColumns).flatMap(([field, column]) => {
      const value = row[field] ?? row[field.toLowerCase()] ?? row[column];
      if (value === undefined || value === null || String(value).trim() === "") return [];
      const numeric = Number(String(value).replace(/\s/g, "").replace(",", "."));
      if (!Number.isFinite(numeric) || (field !== "marginRub" && numeric < 0) ||
          (["orders", "sales", "carts"].includes(field) && !Number.isSafeInteger(numeric))) {
        throw new Error(`Строка ${line}: некорректное значение «${column}».`);
      }
      return [[field, numeric]];
    }));
    if (!Object.keys(data).length) throw new Error(`Строка ${line}: заполните хотя бы один показатель.`);
    const previous = account.monitoringDays?.[date]?.manual?.byProduct || {};
    byProduct[id] = { ...previous[id], ...data, category: product.content?.category || product.category || "Без категории" };
  }
  for (const [date, entry] of Object.entries(incoming)) {
    entry.manual.byProduct = { ...account.monitoringDays?.[date]?.manual?.byProduct, ...entry.manual.byProduct };
  }
  return incoming;
}

function wbPlacementCode(value) {
  if (typeof value !== "string" && !Number.isSafeInteger(value)) return null;
  const code = String(value).trim();
  return code.length && code.length <= 60 ? code : null;
}

function homeImpressionsForRow(row, mainPlacements) {
  const views = fact(row.views ?? row.impressions);
  if (views === null) return null;
  const count = fact(row.mainPageImpressions);
  if (count !== null) return count <= views ? count : null;
  if (views === 0) return 0;
  const share = fact(row.mainPageSharePercent);
  if (share !== null) return share <= 100 ? views * (share / 100) : null;
  const code = wbPlacementCode(row.placement);
  return code && mainPlacements.size ? (mainPlacements.has(code) ? views : 0) : null;
}

export function promotionFacts(rows, campaignIds, days, mainPlacements = []) {
  const ids = new Set(campaignIds.map(String));
  const configuredMain = new Set(mainPlacements.map(wbPlacementCode).filter(Boolean));
  const byCampaign = new Map();
  for (const row of rows) {
    const id = String(row.advertId ?? row.advert_id ?? "");
    if (!ids.has(id) || (row.currency && row.currency !== "RUB")) continue;
    const items = byCampaign.get(id) || [];
    items.push(row);
    byCampaign.set(id, items);
  }
  return Object.fromEntries([...byCampaign].map(([id, items]) => {
    const fields = (rowsToSum, select) => total(rowsToSum.map((row) => fact(select(row))));
    const direct = items.filter((row) => !row.conversionType || row.conversionType === "direct");
    const knownConversions = items.every((row) => !row.conversionType || ["direct", "associated", "multicard"].includes(row.conversionType));
    const spend = direct.length ? fields(direct, (row) => row.sum ?? row.spend) : null;
    const revenue = fields(items, (row) => row.sumPrice ?? row.sum_price ?? row.orderSum);
    const carts = fields(items, (row) => row.atbs);
    const impressions = direct.length ? fields(direct, (row) => row.views ?? row.impressions) : null;
    const placementCodes = [...new Set(direct.map((row) => wbPlacementCode(row.placement)).filter(Boolean))].sort().slice(0, 20);
    const mainImpressions = direct.length && knownConversions
      ? total(direct.map((row) => homeImpressionsForRow(row, configuredMain))) : null;
    const explicitShare = direct.length === 1 && impressions === null ? fact(direct[0].mainPageSharePercent) : null;
    const homeShare = ratio(mainImpressions, impressions) ?? explicitShare;
    const dayFacts = Object.fromEntries(days.map((day) => {
      const relevant = direct.filter((row) => String(row.date || "").slice(0, 10) === day);
      const spend = relevant.length && knownConversions ? fields(relevant, (row) => row.sum ?? row.spend) : null;
      const byProduct = {};
      if (relevant.length && relevant.every((row) => row.nmId && fact(row.sum ?? row.spend) !== null)) {
        for (const row of relevant) {
          const key = String(row.nmId);
          byProduct[key] = (byProduct[key] || 0) + fact(row.sum ?? row.spend);
        }
      }
      return [day, { spend, byProduct: Object.keys(byProduct).length ? byProduct : null }];
    }));
    return [id, {
      spend: knownConversions ? spend : null, revenue: knownConversions ? revenue : null,
      carts: knownConversions ? carts : null, impressions, placementCodes,
      mainPageImpressions: mainImpressions,
      clicks: fields(direct, (row) => row.clicks), orders: fields(items, (row) => row.orders),
      basketPrice: knownConversions && Number.isFinite(spend) && carts > 0 ? spend / carts : null,
      homePageSharePercent: knownConversions && homeShare !== null && homeShare <= 100 ? homeShare : null,
      dayFacts
    }];
  }));
}

export function campaignDay(campaigns, day) {
  const parts = campaigns.map((item) => item?.dayFacts?.[day]);
  const sum = total(parts.map((item) => item?.spend));
  if (sum === null) return null;
  if (parts.some((item) => !item.byProduct)) return { sum };
  const byProduct = Object.create(null);
  for (const item of parts) {
    for (const [id, spend] of Object.entries(item.byProduct)) {
      byProduct[id] = { adSpend: (byProduct[id]?.adSpend ?? 0) + spend };
    }
  }
  return { sum, byProduct, missingMeansZero: true };
}

export function partialCampaignDay(campaigns, day) {
  const confirmed = campaigns.map((item) => item?.dayFacts?.[day]?.spend).filter(Number.isFinite);
  return confirmed.length && confirmed.length < campaigns.length
    ? { sum: total(confirmed), confirmed: confirmed.length, campaigns: campaigns.length } : null;
}

// Forecast stock, not immediately available inventory. Already returning units
// are counted once; only the non-buyout share of outbound units is added.
export function projectedStock(product) {
  const stock = fact(product.stock);
  const toClient = fact(product.stockToClient);
  const fromClient = fact(product.stockFromClient);
  const rate = fact(product.stockBuyoutPercent);
  const buyoutPercent = rate !== null && rate <= 100 ? rate : null;
  const expectedNonBuyouts = toClient === 0 ? 0
    : toClient !== null && buyoutPercent !== null ? toClient * (100 - buyoutPercent) / 100 : null;
  const expectedReturns = total([fromClient, expectedNonBuyouts]);
  const projected = total([stock, expectedReturns]);
  // A known minimum can establish excess even if some pipeline data are missing.
  const lowerBound = stock === null ? null : stock + (fromClient ?? 0) + (expectedNonBuyouts ?? 0);
  return { stock, toClient, fromClient, buyoutPercent, expectedReturns,
    projectedStock: projected, lowerBound, stockBasis: projected !== null ? "forecast" : "minimum" };
}

export function buildMonitoringAlerts(state, analysis, { includeDemo = true } = {}) {
  const notifications = state.notifications || {};
  const accounts = new Map(monitoredConnections(state).filter((account) => includeDemo || account.dataMode !== "demo")
    .map((account) => [account.id, account]));
  const enabledAccount = (id, module) => {
    const account = accounts.get(id);
    return account && (account.dataMode !== "api" ||
      (account.status !== "error" && account.capabilityStatus?.[module]?.state === "ok"));
  };
  const thresholds = [
    ["drr", "ДРР", "targetDrr", 14, "%", (campaign) => ratio(fact(campaign.spend), fact(campaign.revenue))],
    ["basket", "Цена корзины", "maxBasketPrice", 600, " ₽", (campaign) => fact(campaign.basketPrice)],
    ["home-share", "Доля главной", "maxHomePageSharePercent", 35, "%", (campaign) => fact(campaign.homePageSharePercent)]
  ];
  const display = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
  const active = [];
  const cleared = [];
  const excess = [];
  const [yesterday] = closedDays();
  const recentDays = Array.from({ length: 30 }, (_, index) => shiftDay(yesterday, -index));
  const check = (item, { type, label, value, limit, unit, breach }) => {
    if (value === null) return;
    const key = JSON.stringify([type, item.accountId, item.id ?? item.sku]);
    if (!breach) {
      cleared.push(key);
      return;
    }
    active.push({ type, key, sku: item.sku, name: item.name, accountId: item.accountId, value, limit,
      account: accounts.get(item.accountId)?.label || accounts.get(item.accountId)?.accountName || item.accountId,
      detail: `${label} ${display.format(value)}${unit} при пороге ${display.format(limit)}${unit}` });
  };
  for (const campaign of analysis.campaigns) {
    if (!enabledAccount(campaign.accountId, "advertising")) continue;
    for (const [type, label, setting, fallback, unit, metric] of thresholds) {
      if ({ drr: notifications.notifyDrrExceeded, basket: notifications.notifyBasketPrice, "home-share": notifications.notifyHomeShare }[type] === false) continue;
      const limit = fact(state.settings?.[setting]) ?? fallback;
      const value = metric(campaign);
      check(campaign, { type, label, value, limit, unit, breach: value > limit });
    }
  }
  for (const product of analysis.products) {
    if (!enabledAccount(product.accountId, "stocks") || product.stockObserved === false) continue;
    if (accounts.get(product.accountId)?.dataMode === "api" && product.stockObserved !== true) continue;
    const value = fact(product.stock);
    const key = JSON.stringify([product.accountId, product.sku]);
    const limit = fact(notifications.stockThresholds?.[key] ?? notifications.lowStockThreshold ?? state.settings?.minStockUnits) ?? 10;
    if (notifications.notifyLowStock !== false) {
      check(product, { type: "low-stock", label: "Остаток", value, limit, unit: " шт.", breach: value < limit });
    }
    const account = accounts.get(product.accountId);
    const productId = String(product.nmId || product.analyticsSku || product.sku);
    const sold = fact(product.stockSales30d) ?? total(recentDays.map((day) =>
      account.monitoringDays?.[day]?.manual?.byProduct?.[productId]?.sales));
    const isWb = (product.marketplace || account.marketplace) === "wildberries";
    const projection = isWb ? projectedStock(product) : { stock: value, lowerBound: value, stockBasis: "available" };
    const basis = projection.lowerBound;
    const days = sold > 0 && basis !== null ? basis * 30 / sold : null;
    if (basis > 0 && (days > 60 || sold === 0)) {
      excess.push({
        ...projection, accountId: product.accountId, marketplace: product.marketplace || account.marketplace,
        sku: product.sku, name: product.name, sales30d: sold,
        category: product.content?.category || product.category || "Без категории", coverageDays: days,
        excessUnits: sold === 0 ? basis : Math.max(0, basis - sold * 2)
      });
    }
  }
  const trackers = new Set((state.competitorTrackers || []).filter((item) => item.enabled !== false).map((item) => item.id));
  const competitors = notifications.notifyCompetitorPrices === false ? [] : (state.competitorAlerts || []).filter((item) =>
    item.id && trackers.has(item.trackerId) && Date.now() - Date.parse(item.at) <= 48 * 3600000 &&
      item.reasons?.some((reason) => reason.startsWith("цена:"))
  ).map((item) => ({
    ...item, key: `price:${item.id}`, type: "competitor-price", detail: item.reasons.find((reason) => reason.startsWith("цена:"))
  }));
  return {
    advertising: active.filter((item) => item.type !== "low-stock"),
    lowStock: active.filter((item) => item.type === "low-stock"),
    competitors, excess, cleared
  };
}

export function analyzeJournalEntry(account, entry, product) {
  if (!account || !entry.at || !Number.isFinite(Date.parse(entry.at))) return null;
  const observed = moscowDay(new Date(entry.at));
  const beforeDay = shiftDay(observed, -1);
  const afterDay = shiftDay(observed, 1);
  if (entry.entityType === "campaign") {
    const facts = account.monitoringCampaigns?.[entry.entityId];
    const before = facts?.[beforeDay]?.spend;
    const after = facts?.[afterDay]?.spend;
    return Number.isFinite(before) && Number.isFinite(after)
      ? { label: "Расход РК", unit: " ₽", beforeDay, afterDay, before, after, change: growth(after, before) } : null;
  }
  const key = String(product?.nmId || product?.analyticsSku || entry.entityId);
  const orders = (day) => account.monitoringDays?.[day]?.orders?.byProduct?.[key]?.orders;
  const before = orders(beforeDay);
  const after = orders(afterDay);
  return Number.isFinite(before) && Number.isFinite(after)
    ? { label: "Заказы", unit: " шт.", beforeDay, afterDay, before, after, change: growth(after, before) } : null;
}
