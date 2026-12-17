const timeoutMs = 20000;

function errorDetail(body, status) {
  return body?.message || body?.detail || body?.errorText || body?.error?.message || body?.error || `HTTP ${status}`;
}

async function requestJson(url, options = {}) {
  const { timeoutMs: requestTimeoutMs = timeoutMs, ...fetchOptions } = options;
  const response = await fetch(url, { ...fetchOptions, signal: AbortSignal.timeout(requestTimeoutMs) });
  if (response.status === 204) return {};
  const text = await response.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { message: text.slice(0, 300) }; }
  if (!response.ok) throw new Error(String(errorDetail(body, response.status)));
  return body;
}

function wbHeaders(credentials, json = false) {
  return { Authorization: credentials.token, Accept: "application/json", ...(json ? { "Content-Type": "application/json" } : {}) };
}

function ozonHeaders(credentials) {
  return { "Client-Id": credentials.clientId, "Api-Key": credentials.apiKey, "Content-Type": "application/json" };
}

function hasOzonPerformanceCredentials(credentials) {
  return Boolean(credentials.performanceClientId && credentials.performanceClientSecret);
}

async function getOzonPerformanceToken(credentials) {
  if (!hasOzonPerformanceCredentials(credentials)) throw new Error("Укажите Client ID и Client Secret Performance API.");
  const body = await requestJson("https://api-performance.ozon.ru/api/client/token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: credentials.performanceClientId,
      client_secret: credentials.performanceClientSecret,
      grant_type: "client_credentials"
    })
  });
  if (!body.access_token) throw new Error("Performance API не вернул токен доступа.");
  return body.access_token;
}

function numericReportValue(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  return Number(String(value ?? "0").replace(/\s/g, "").replace(",", ".").replace(/[^\d.-]/g, "")) || 0;
}

function hasReportAmount(value) {
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value === "string" && /^-?\d+(?:[.,]\d+)?$/.test(value.replace(/[\s₽]/g, ""));
}

function parseDelimitedReport(text) {
  const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const delimiter = lines[0].includes(";") ? ";" : ",";
  const headers = lines[0].split(delimiter).map((item) => item.trim().replace(/^"|"$/g, ""));
  return lines.slice(1).map((line) => {
    const values = line.split(delimiter).map((item) => item.trim().replace(/^"|"$/g, ""));
    return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]));
  });
}

function reportRows(body) {
  if (Array.isArray(body)) return body;
  if (typeof body === "string") return parseDelimitedReport(body);
  for (const key of ["rows", "items", "data", "result", "report"]) {
    if (Array.isArray(body?.[key])) return body[key];
  }
  for (const key of ["_raw", "content", "reportData", "report_data"]) {
    if (typeof body?.[key] === "string") return parseDelimitedReport(body[key]);
  }
  return [];
}

function reportField(row, candidates, pattern = null) {
  for (const key of candidates) if (row[key] !== undefined) return row[key];
  if (pattern) {
    const key = Object.keys(row).find((name) => pattern.test(name));
    if (key) return row[key];
  }
  return undefined;
}

async function getOzonPerformanceDaily(credentials, bounds) {
  const token = await getOzonPerformanceToken(credentials);
  const params = new URLSearchParams({ dateFrom: isoDate(bounds.currentStart), dateTo: isoDate(bounds.end) });
  const response = await fetch(`https://api-performance.ozon.ru/api/client/statistics/daily/json?${params}`, {
    method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = text; }
  if (!response.ok) throw new Error(typeof body === "string" ? body.slice(0, 300) : String(errorDetail(body, response.status)));
  const aggregates = new Map();
  const rows = reportRows(body);
  let complete = rows.length > 0;
  for (const row of rows) {
    const campaignId = String(reportField(row, ["campaignId", "campaign_id", "id", "ID", "Id"], /^ID$/i) || "");
    const spend = reportField(row, ["spend", "expense", "moneySpent", "Расход, ₽", "Расход"], /расход/i);
    if (!campaignId || !hasReportAmount(spend)) complete = false;
    if (!campaignId) continue;
    const current = aggregates.get(campaignId) || { spend: 0, impressions: 0, clicks: 0, orders: 0, revenue: 0 };
    current.impressions += numericReportValue(reportField(row, ["views", "impressions", "shows", "Показы"], /показ/i));
    current.clicks += numericReportValue(reportField(row, ["clicks", "Клики"], /клик/i));
    current.spend += numericReportValue(spend);
    current.orders += numericReportValue(reportField(row, ["orders", "ordersCount", "Заказы, шт.", "Заказы, шт"], /заказ.*шт/i));
    current.revenue += numericReportValue(reportField(row, ["revenue", "ordersMoney", "ordersSum", "Заказы, ₽"], /заказ.*₽/i));
    aggregates.set(campaignId, current);
  }
  return { aggregates, records: rows.length, complete };
}

async function getOzonCampaigns(credentials, bounds = null) {
  const token = await getOzonPerformanceToken(credentials);
  const body = await requestJson("https://api-performance.ozon.ru/api/client/campaign", {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }
  });
  const sourceRows = body.list || body.campaigns;
  const rows = Array.isArray(sourceRows) ? sourceRows : [];
  let stats = { aggregates: new Map(), records: 0 };
  let statisticsWarning = "";
  if (bounds) {
    try { stats = await getOzonPerformanceDaily(credentials, bounds); }
    catch (error) { statisticsWarning = ` Статистика не загружена: ${error.message}`; }
  }
  return {
    campaigns: rows.map((row) => {
      const rawState = String(row.state || row.status || "").toUpperCase();
      const campaignId = String(row.id || row.campaignId || row.campaign_id);
      const metrics = stats.aggregates.get(campaignId) || { spend: 0, impressions: 0, clicks: 0, orders: 0, revenue: 0 };
      return {
        id: campaignId,
        name: row.title || row.name || `Кампания ${row.id || row.campaignId}`,
        status: rawState.includes("RUNNING") || rawState.includes("ACTIVE") ? "active" : "paused",
        ...metrics,
        weeklyBudget: Number(row.weeklyBudget || row.weekly_budget || 0),
        paymentType: row.PaymentType || row.paymentType || null,
        placement: Array.isArray(row.placement) ? row.placement.join(", ") : row.placement || null,
        sourceState: row.state || row.status || null
      };
    }),
    records: rows.length,
    overviewComplete: Array.isArray(sourceRows) && !statisticsWarning &&
      (rows.length ? stats.complete === true : stats.records === 0) &&
      [...stats.aggregates.keys()].every((id) => rows.some((row) => String(row.id || row.campaignId || row.campaign_id) === id)),
    message: `${rows.length} кампаний из Ozon Performance API; ${stats.records} строк дневной статистики за 30 дней.${statisticsWarning}`
  };
}

async function testWildberries(credentials) {
  if (!credentials.token) throw new Error("Укажите API-токен Wildberries.");
  const body = await requestJson("https://common-api.wildberries.ru/api/v1/seller-info", { method: "GET", headers: wbHeaders(credentials) });
  return {
    accountName: body.name || body.tradeMark || "Кабинет Wildberries",
    externalId: body.sid || body.supplierId || null,
    capabilities: ["products", "content", "stocks", "orders", "finance", "advertising", "reviews"]
  };
}

async function testOzon(credentials) {
  if (!credentials.clientId || !credentials.apiKey) throw new Error("Укажите Client ID и API-ключ Ozon.");
  const body = await requestJson("https://api-seller.ozon.ru/v3/product/list", {
    method: "POST", headers: ozonHeaders(credentials),
    body: JSON.stringify({ filter: { visibility: "ALL" }, last_id: "", limit: 1 })
  });
  let performance = null;
  if (credentials.performanceClientId || credentials.performanceClientSecret) {
    if (!hasOzonPerformanceCredentials(credentials)) throw new Error("Для Performance API нужны оба поля: Client ID и Client Secret.");
    const campaignData = await getOzonCampaigns(credentials);
    performance = { connected: true, campaigns: campaignData.records };
  }
  return {
    accountName: `Ozon · ${credentials.clientId}`,
    externalId: credentials.clientId,
    capabilities: ["products", "content", "stocks", "orders", "finance", "reviews", ...(performance ? ["advertising"] : [])],
    performance,
    sampleCount: body?.result?.items?.length || body?.items?.length || 0
  };
}

export async function testMarketplaceConnection(marketplace, credentials) {
  if (marketplace === "wildberries") return testWildberries(credentials);
  if (marketplace === "ozon") return testOzon(credentials);
  throw new Error("Поддерживаются только Wildberries и Ozon.");
}

function emptyMetrics() { return { orders: 0, sales: 0, revenue: 0, returns: 0 }; }

function preserveProduct(existingProducts, accountId, ...keys) {
  return existingProducts.find((product) => product.accountId === accountId && keys.some((key) => key && [product.sku, product.nmId, product.productId].map(String).includes(String(key))));
}

function isoDate(date) { return date.toISOString().slice(0, 10); }

function periodBounds(periodDays = 30) {
  const end = new Date();
  const currentStart = new Date(end);
  currentStart.setUTCDate(currentStart.getUTCDate() - periodDays + 1);
  const previousEnd = new Date(currentStart);
  previousEnd.setUTCDate(previousEnd.getUTCDate() - 1);
  const previousStart = new Date(previousEnd);
  previousStart.setUTCDate(previousStart.getUTCDate() - periodDays + 1);
  return { end, currentStart, previousEnd, previousStart };
}

function capability(state, message, records = 0) {
  return { state, message, records, updatedAt: new Date().toISOString() };
}

function capabilityLabel(name) {
  return ({ products: "Каталог", content: "Карточки", stocks: "Остатки", prices: "Цены", orders: "Продажи", finance: "Финансы", advertising: "Реклама", reviews: "Отзывы" })[name] || name;
}

async function collect(name, statuses, warnings, task, optional = true) {
  try {
    const result = await task();
    const records = Array.isArray(result) ? result.length : Number(result?.records || 0);
    statuses[name] = capability("ok", result?.message || "Данные получены", records);
    if (typeof result?.overviewComplete === "boolean") statuses[name].overviewComplete = result.overviewComplete;
    return result;
  } catch (error) {
    const message = error.message || String(error);
    statuses[name] = capability(optional ? "unavailable" : "error", message, 0);
    warnings.push(`${capabilityLabel(name)}: ${message}`);
    return null;
  }
}

function productKey(row) {
  return String(row.vendorCode || row.supplierArticle || row.offer_id || row.offerId || row.nmId || row.nmID || row.product_id || row.productId || "");
}

function parseDate(value) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date : null;
}

function addMetric(map, key, field, amount) {
  if (!key) return;
  const metrics = map.get(String(key)) || emptyMetrics();
  metrics[field] += Number(amount) || 0;
  map.set(String(key), metrics);
}

function metricFor(map, ...keys) {
  for (const key of keys) if (key !== undefined && map.has(String(key))) return map.get(String(key));
  return emptyMetrics();
}

function metricNumber(value) {
  return Number(value?.value ?? value?.amount ?? value ?? 0) || 0;
}

async function getWbCards(credentials) {
  const cards = [];
  let cursor = { limit: 100 };
  for (let page = 0; page < 20; page += 1) {
    const body = await requestJson("https://content-api.wildberries.ru/content/v2/get/cards/list", {
      method: "POST", headers: wbHeaders(credentials, true), body: JSON.stringify({ settings: { cursor, filter: { withPhoto: -1 } } })
    });
    const pageCards = body.cards || body.data?.cards || [];
    cards.push(...pageCards);
    if (pageCards.length < 100) return cards;
    const next = body.cursor || body.data?.cursor;
    if (!next?.updatedAt || !next?.nmID) return cards;
    cursor = { limit: 100, updatedAt: next.updatedAt, nmID: next.nmID };
  }
  return cards;
}

async function getWbStocks(credentials) {
  const rows = [];
  for (let offset = 0; offset < 500000; offset += 250000) {
    const body = await requestJson("https://seller-analytics-api.wildberries.ru/api/analytics/v1/stocks-report/wb-warehouses", {
      method: "POST", headers: wbHeaders(credentials, true),
      body: JSON.stringify({ nmIds: [], chrtIds: [], limit: 250000, offset })
    });
    const page = body.data?.items || body.items || [];
    rows.push(...page);
    if (page.length < 250000) break;
  }
  const stockByNm = new Map();
  const warehousesByNm = new Map();
  for (const row of rows) {
    const key = String(row.nmId || row.nmID || "");
    const quantity = Number(row.quantity || row.stock || row.quantityFull || 0);
    stockByNm.set(key, (stockByNm.get(key) || 0) + quantity);
    const warehouses = warehousesByNm.get(key) || [];
    warehouses.push({ id: String(row.warehouseId || row.warehouseID || row.warehouseName || warehouses.length), name: row.warehouseName || row.regionName || "Склад WB", region: row.regionName || null, stock: quantity });
    warehousesByNm.set(key, warehouses);
  }
  return { rows, stockByNm, warehousesByNm, records: rows.length };
}

async function getWbSales(credentials, bounds) {
  const base = "https://statistics-api.wildberries.ru/api/v1/supplier";
  const query = `dateFrom=${encodeURIComponent(isoDate(bounds.previousStart))}&flag=0`;
  const [orders, sales] = await Promise.all([
    requestJson(`${base}/orders?${query}`, { method: "GET", headers: wbHeaders(credentials), timeoutMs: 60_000 }),
    requestJson(`${base}/sales?${query}`, { method: "GET", headers: wbHeaders(credentials), timeoutMs: 60_000 })
  ]);
  const current = new Map();
  const previous = new Map();
  for (const row of Array.isArray(orders) ? orders : []) {
    const date = parseDate(row.date || row.lastChangeDate);
    const target = date && date >= bounds.currentStart ? current : previous;
    if (date && date >= bounds.previousStart && !row.isCancel) addMetric(target, productKey(row), "orders", 1);
  }
  for (const row of Array.isArray(sales) ? sales : []) {
    const date = parseDate(row.date || row.saleDate || row.lastChangeDate);
    if (!date || date < bounds.previousStart) continue;
    const target = date >= bounds.currentStart ? current : previous;
    const isReturn = row.saleID?.startsWith("R") || Number(row.quantity) < 0;
    addMetric(target, productKey(row), isReturn ? "returns" : "sales", 1);
    if (!isReturn) addMetric(target, productKey(row), "revenue", Number(row.forPay || row.finishedPrice || row.priceWithDisc || 0));
  }
  return { current, previous, records: (orders?.length || 0) + (sales?.length || 0) };
}

export async function fetchWildberriesFinanceReport(credentials, { from, to }) {
  const rows = [];
  let rrdid = 0;
  for (let page = 0; page < 30; page += 1) {
    const body = await requestJson("https://finance-api.wildberries.ru/api/finance/v1/sales-reports/detailed", { method: "POST", headers: wbHeaders(credentials, true), body: JSON.stringify({ dateFrom: from, dateTo: to, period: "daily", limit: 10000, rrdId: rrdid }), timeoutMs: 60000 });
    const batch = reportRows(body);
    rows.push(...batch);
    if (!batch.length) break;
    const next = Number(batch.at(-1)?.rrdId || batch.at(-1)?.rrd_id || batch.at(-1)?.rrdid || 0);
    if (!next || next === rrdid) break;
    rrdid = next;
  }
  const months = new Map();
  for (const row of rows) {
    const rawDate = reportField(row, ["rr_dt", "sale_dt", "date", "rrd_date", "order_dt"]);
    const date = rawDate ? new Date(rawDate) : null;
    if (!date || Number.isNaN(date.getTime())) continue;
    const month = date.toISOString().slice(0, 7);
    const item = months.get(month) || { month, rows: 0, sales: 0, payouts: 0, deductions: 0, returns: 0, delivery: 0, storage: 0, penalties: 0, acquiring: 0 };
    const operation = String(reportField(row, ["supplier_oper_name", "supplier_oper", "operation_name"]) || "").toLowerCase();
    const sales = numericReportValue(reportField(row, ["retail_price_withdisc_rub", "retail_price", "retail_amount"]));
    const payout = numericReportValue(reportField(row, ["ppvz_for_pay", "for_pay", "supplier_amount"]));
    item.sales += /продаж|реализац|sale/.test(operation) ? sales : 0;
    item.payouts += payout;
    item.delivery += numericReportValue(reportField(row, ["delivery_rub", "delivery"]));
    item.storage += numericReportValue(reportField(row, ["storage_fee", "storage"]));
    item.penalties += numericReportValue(reportField(row, ["penalty", "penalties"]));
    item.acquiring += numericReportValue(reportField(row, ["acquiring_fee", "acquiring"]));
    item.deductions += numericReportValue(reportField(row, ["deduction", "deductions", "commission"]));
    item.returns += /возврат|return/.test(operation) ? Math.abs(sales) : 0;
    item.rows += 1;
    months.set(month, item);
  }
  return { rows: rows.length, months: [...months.values()].map((item) => Object.fromEntries(Object.entries(item).map(([key, value]) => [key, typeof value === "number" ? Math.round(value * 100) / 100 : value]))), source: "wb-finance-detailed-sales-report" };
}

async function getWbReviews(credentials) {
  const body = await requestJson("https://feedbacks-api.wildberries.ru/api/v1/feedbacks?isAnswered=false&take=100&skip=0&order=dateDesc", { method: "GET", headers: wbHeaders(credentials) });
  const rows = body.data?.feedbacks || body.feedbacks || [];
  return { unanswered: rows.length, recent: rows.slice(0, 20), records: rows.length, message: `${rows.length} отзывов ждут ответа` };
}

async function getWbCampaigns(credentials, bounds) {
  const rows = [];
  let next = "";
  let listComplete = false;
  for (let page = 0; page < 20; page += 1) {
    // WB currently validates V3GetAdvertsParams.limit with a maximum of 50.
    // Keep pagination explicit so a large account is still fully traversed.
    const params = new URLSearchParams({ statuses: "4,7,9,11", limit: "50" });
    if (next) params.set("next", next);
    const body = await requestJson(`https://advert-api.wildberries.ru/api/advert/v3/adverts?${params}`, { method: "GET", headers: wbHeaders(credentials) });
    if (!Array.isArray(body.adverts)) break;
    rows.push(...body.adverts);
    if (!body.next) {
      listComplete = true;
      break;
    }
    if (body.next === next) break;
    next = body.next;
  }
  const eligibleIds = rows.filter((row) => [7, 9, 11].includes(Number(row.status))).map((row) => row.advertId);
  const statisticIds = eligibleIds.slice(0, 50);
  const aggregateByCampaign = new Map();
  const verifiedSpendIds = new Set();
  let statisticsWarning = "";
  if (statisticIds.length) {
    const params = new URLSearchParams({
      advertIds: statisticIds.join(","), beginDate: isoDate(bounds.currentStart), endDate: isoDate(bounds.end)
    });
    try {
      const statsBody = await requestJson(`https://advert-api.wildberries.ru/api/advert/v4/fullstats?${params}`, { method: "GET", headers: wbHeaders(credentials) });
      const statRows = Array.isArray(statsBody?.rows) ? statsBody.rows : Array.isArray(statsBody) ? statsBody : [];
      for (const item of statRows) {
        const key = String(item.advertId || item.advert_id || "");
        if (!key) continue;
        if (hasReportAmount(item.sum ?? item.spend)) verifiedSpendIds.add(key);
        const current = aggregateByCampaign.get(key) || { spend: 0, impressions: 0, clicks: 0, orders: 0, revenue: 0 };
        current.spend += numericReportValue(item.sum ?? item.spend);
        current.impressions += Number(item.views || item.impressions || 0);
        current.clicks += Number(item.clicks || 0);
        current.orders += Number(item.orders || 0);
        current.revenue += Number(item.sumPrice || item.sum_price || item.orderSum || 0);
        aggregateByCampaign.set(key, current);
      }
    } catch (error) {
      statisticsWarning = ` Статистика не загружена: ${error.message}`;
    }
  }
  return {
    campaigns: rows.map((row) => {
      const metrics = aggregateByCampaign.get(String(row.advertId)) || { spend: 0, impressions: 0, clicks: 0, orders: 0, revenue: 0 };
      return {
        id: String(row.advertId), name: row.settings?.name || row.name || `Кампания ${row.advertId}`,
        status: Number(row.status) === 9 ? "active" : "paused", ...metrics,
        paymentType: row.settings?.paymentType || null,
        sku: row.nms?.length === 1 ? String(row.nms[0].nmId) : row.nms?.length ? `${row.nms.length} товаров` : "—"
      };
    }),
    overviewComplete: listComplete && !statisticsWarning && eligibleIds.every((id) => verifiedSpendIds.has(String(id))),
    records: rows.length, message: `${rows.length} кампаний; статистика за 30 дней для ${statisticIds.length} кампаний.${statisticsWarning}`
  };
}

async function syncWildberries(credentials, connection, existingProducts) {
  const warnings = [];
  const capabilityStatus = {};
  const bounds = periodBounds();
  const existing = existingProducts.filter((product) => product.accountId === connection.id);
  const cards = await collect("products", capabilityStatus, warnings, () => getWbCards(credentials), true);
  capabilityStatus.content = cards
    ? capability("ok", `Получен контент ${cards.length} карточек`, cards.length)
    : capability("unavailable", "Контент карточек недоступен для этого токена.");
  const stockData = await collect("stocks", capabilityStatus, warnings, () => getWbStocks(credentials), true);
  const salesData = await collect("orders", capabilityStatus, warnings, () => getWbSales(credentials, bounds), true);
  const reviews = await collect("reviews", capabilityStatus, warnings, () => getWbReviews(credentials), true);
  const campaignData = await collect("advertising", capabilityStatus, warnings, () => getWbCampaigns(credentials, bounds), true);
  capabilityStatus.finance = capability("unavailable", "Продажи и выручка загружаются из статистики; детальная сверка удержаний WB пока выполняется через импорт отчёта.");

  const sourceCards = cards || existing.map((product) => ({ vendorCode: product.sku, nmID: product.nmId, title: product.name }));
  const products = sourceCards.map((card) => {
    const sku = String(card.vendorCode || card.nmID || card.nmId);
    const nmId = String(card.nmID || card.nmId || "");
    const previousProduct = preserveProduct(existingProducts, connection.id, sku, nmId);
    return {
      marketplace: "wildberries", accountId: connection.id, sku, nmId,
      name: card.title || card.subjectName || previousProduct?.name || sku,
      stock: stockData?.stockByNm?.get(nmId) ?? previousProduct?.stock ?? 0,
      warehouses: stockData?.warehousesByNm?.get(nmId) || previousProduct?.warehouses || [],
      content: cards ? {
        source: "api", category: card.subjectName || undefined, brand: card.brand || undefined,
        photosCount: Array.isArray(card.mediaFiles) ? card.mediaFiles.filter((item) => !/video/i.test(String(item?.type || item))).length : Array.isArray(card.photos) ? card.photos.length : undefined,
        hasVideo: Array.isArray(card.mediaFiles) ? card.mediaFiles.some((item) => /video/i.test(String(item?.type || item))) : undefined,
        descriptionLength: typeof card.description === "string" ? card.description.length : undefined,
        characteristicsCount: Array.isArray(card.characteristics) ? card.characteristics.length : undefined,
        mainImageScore: undefined, seoKeywords: undefined
      } : previousProduct?.content,
      leadTimeDays: previousProduct?.leadTimeDays || 14, safetyStockDays: previousProduct?.safetyStockDays || 7,
      price: previousProduct?.price || 0, cost: previousProduct?.cost || 0,
      current: salesData ? metricFor(salesData.current, sku, nmId) : previousProduct?.current || emptyMetrics(),
      previous: salesData ? metricFor(salesData.previous, sku, nmId) : previousProduct?.previous || emptyMetrics()
    };
  });
  const campaigns = (campaignData?.campaigns || []).map((campaign) => ({ ...campaign, marketplace: "wildberries", accountId: connection.id }));
  return { products, campaigns, warnings, capabilityStatus, communications: reviews || null, finance: null, syncedAt: new Date().toISOString() };
}

async function getOzonProducts(headers) {
  const items = [];
  let lastId = "";
  for (let page = 0; page < 20; page += 1) {
    const body = await requestJson("https://api-seller.ozon.ru/v3/product/list", {
      method: "POST", headers, body: JSON.stringify({ filter: { visibility: "ALL" }, last_id: lastId, limit: 1000 })
    });
    const rows = body.result?.items || body.items || [];
    items.push(...rows);
    const nextId = body.result?.last_id || body.last_id || "";
    if (rows.length < 1000 || !nextId || nextId === lastId) return items;
    lastId = nextId;
  }
  return items;
}

async function getOzonAttributes(headers) {
  const items = [];
  let lastId = "";
  for (let page = 0; page < 20; page += 1) {
    const body = await requestJson("https://api-seller.ozon.ru/v3/products/info/attributes", {
      method: "POST", headers,
      body: JSON.stringify({ filter: { visibility: "ALL" }, last_id: lastId, limit: 1000, sort_dir: "ASC" })
    });
    const rows = Array.isArray(body.result) ? body.result : body.result?.items || body.items || [];
    items.push(...rows);
    const next = body.last_id || body.result?.last_id || "";
    if (rows.length < 1000 || !next || next === lastId) break;
    lastId = next;
  }
  return items;
}

async function getOzonPaged(endpoint, headers, payload) {
  const items = [];
  let cursor = "";
  for (let page = 0; page < 30; page += 1) {
    const body = await requestJson(`https://api-seller.ozon.ru${endpoint}`, { method: "POST", headers, body: JSON.stringify({ ...payload, cursor }) });
    const rows = body.items || body.result?.items || [];
    items.push(...rows);
    const next = body.cursor || body.result?.cursor || "";
    if (!next || next === cursor || rows.length === 0) return items;
    cursor = next;
  }
  return items;
}

async function getOzonStocks(headers) { return getOzonPaged("/v4/product/info/stocks", headers, { filter: { visibility: "ALL" }, limit: 1000 }); }
async function getOzonPrices(headers) { return getOzonPaged("/v5/product/info/prices", headers, { filter: { visibility: "ALL" }, limit: 1000 }); }

async function getOzonAnalytics(headers, bounds) {
  const body = await requestJson("https://api-seller.ozon.ru/v1/analytics/data", {
    method: "POST", headers,
    body: JSON.stringify({
      date_from: isoDate(bounds.previousStart), date_to: isoDate(bounds.end),
      metrics: ["ordered_units", "revenue", "returns", "delivered_units"], dimensions: ["sku", "day"],
      filters: [], sort: [], limit: 1000, offset: 0
    })
  });
  const rows = body.result?.data || body.data || [];
  const current = new Map();
  const previous = new Map();
  for (const row of rows) {
    const dimensions = row.dimensions || [];
    const sku = String(dimensions.find((item) => item.id === "sku")?.value || dimensions[0]?.id || dimensions[0]?.value || "");
    const date = parseDate(dimensions.find((item) => item.id === "day")?.value || dimensions[1]?.id || dimensions[1]?.value);
    if (!sku || !date) continue;
    const values = Array.isArray(row.metrics) ? row.metrics : [];
    const target = date >= bounds.currentStart ? current : previous;
    const aggregate = target.get(sku) || emptyMetrics();
    aggregate.orders += metricNumber(values[0]);
    aggregate.revenue += metricNumber(values[1]);
    aggregate.returns += metricNumber(values[2]);
    aggregate.sales += metricNumber(values[3]) || metricNumber(values[0]);
    target.set(sku, aggregate);
  }
  return { current, previous, records: rows.length, overviewComplete: rows.length < 1000 };
}

async function getOzonFinance(headers) {
  const today = new Date();
  const totals = { amount: 0, accruals: 0, days: 0 };
  for (let dayIndex = 0; dayIndex < 7; dayIndex += 1) {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() - dayIndex);
    let lastId = "";
    for (let page = 0; page < 100; page += 1) {
      const body = await requestJson("https://api-seller.ozon.ru/v1/finance/accrual/by-day", { method: "POST", headers, body: JSON.stringify({ date: isoDate(date), last_id: lastId }) });
      const accruals = body.accruals || body.result?.accruals || [];
      for (const row of accruals) {
        const amount = row.total_amount?.amount ?? row.amount?.amount ?? row.total_amount ?? row.amount ?? 0;
        totals.amount += Number(amount) || 0;
        totals.accruals += 1;
      }
      const next = body.last_id || body.result?.last_id || "";
      if (!next || next === lastId || !accruals.length) break;
      lastId = next;
    }
    totals.days += 1;
  }
  return { ...totals, records: totals.accruals, message: `Начисления за ${totals.days} дней` };
}

async function getOzonReviews(headers) {
  const body = await requestJson("https://api-seller.ozon.ru/v1/review/list", { method: "POST", headers, body: JSON.stringify({ limit: 100, sort_dir: "DESC" }) });
  const rows = body.reviews || body.result?.reviews || [];
  const unanswered = rows.filter((row) => !row.comments_amount && !row.is_processed).length;
  return { unanswered, recent: rows.slice(0, 20), records: rows.length, message: `${unanswered} отзывов без ответа` };
}

function ozonStockTotal(item) {
  const entries = item.stocks || item.stock || [];
  if (Array.isArray(entries)) return entries.reduce((total, row) => total + Math.max(0, Number(row.present || row.available || 0) - Number(row.reserved || 0)), 0);
  return Number(item.present || item.available || item.stock || 0);
}

async function syncOzon(credentials, connection, existingProducts) {
  const headers = ozonHeaders(credentials);
  const warnings = [];
  const capabilityStatus = {};
  const bounds = periodBounds();
  const existing = existingProducts.filter((product) => product.accountId === connection.id);
  const items = await collect("products", capabilityStatus, warnings, () => getOzonProducts(headers), false);
  const attributes = await collect("content", capabilityStatus, warnings, () => getOzonAttributes(headers), true);
  const stocks = await collect("stocks", capabilityStatus, warnings, () => getOzonStocks(headers), true);
  const prices = await collect("prices", capabilityStatus, warnings, () => getOzonPrices(headers), true);
  const analytics = await collect("orders", capabilityStatus, warnings, () => getOzonAnalytics(headers, bounds), true);
  const finance = await collect("finance", capabilityStatus, warnings, () => getOzonFinance(headers), true);
  const reviews = await collect("reviews", capabilityStatus, warnings, () => getOzonReviews(headers), true);
  const campaignData = hasOzonPerformanceCredentials(credentials)
    ? await collect("advertising", capabilityStatus, warnings, () => getOzonCampaigns(credentials, bounds), true)
    : null;
  if (!campaignData) capabilityStatus.advertising = capability("unavailable", "Добавьте отдельные Client ID и Client Secret Ozon Performance API.");

  const stockByKey = new Map((stocks || []).flatMap((item) => [[String(item.offer_id || item.offerId || ""), item], [String(item.product_id || item.productId || ""), item]]));
  const priceByKey = new Map((prices || []).flatMap((item) => [[String(item.offer_id || item.offerId || ""), item], [String(item.product_id || item.productId || ""), item]]));
  const attributesByKey = new Map((attributes || []).flatMap((item) => [[String(item.offer_id || item.offerId || ""), item], [String(item.id || item.product_id || item.productId || ""), item]]));
  const sourceItems = items || existing.map((product) => ({ offer_id: product.sku, product_id: product.productId, name: product.name }));
  const products = sourceItems.map((item) => {
    const sku = String(item.offer_id || item.offerId || item.product_id || item.productId);
    const productId = String(item.product_id || item.productId || "");
    const previousProduct = preserveProduct(existingProducts, connection.id, sku, productId);
    const stockItem = stockByKey.get(sku) || stockByKey.get(productId);
    const priceItem = priceByKey.get(sku) || priceByKey.get(productId);
    const contentItem = attributesByKey.get(sku) || attributesByKey.get(productId);
    const priceObject = priceItem?.price || priceItem || {};
    const rawPrice = priceObject.marketing_seller_price || priceObject.marketing_price || priceObject.price || 0;
    const warehouseRows = Array.isArray(stockItem?.stocks) ? stockItem.stocks.map((row, index) => ({
      id: String(row.warehouse_id || row.warehouseId || row.type || index), name: row.warehouse_name || row.name || row.type || "Склад Ozon",
      stock: Math.max(0, Number(row.present || row.available || 0) - Number(row.reserved || 0))
    })) : previousProduct?.warehouses || [];
    return {
      marketplace: "ozon", accountId: connection.id, sku, productId,
      name: contentItem?.name || item.name || previousProduct?.name || sku,
      stock: stockItem ? ozonStockTotal(stockItem) : previousProduct?.stock || 0,
      warehouses: warehouseRows,
      content: contentItem ? {
        source: "api", category: contentItem.description_category_id ? `Категория ${contentItem.description_category_id}` : undefined,
        brand: Array.isArray(contentItem.attributes) ? String(contentItem.attributes.find((attribute) => /бренд|brand/i.test(String(attribute.name || attribute.attribute_name || "")))?.values?.[0]?.value || "") || undefined : undefined,
        photosCount: Array.isArray(contentItem.images) ? contentItem.images.length : undefined,
        hasVideo: Array.isArray(contentItem.video_urls) ? contentItem.video_urls.length > 0 : undefined,
        descriptionLength: typeof contentItem.description === "string" ? contentItem.description.length : undefined,
        characteristicsCount: Array.isArray(contentItem.attributes) ? contentItem.attributes.length : undefined,
        mainImageScore: undefined, seoKeywords: undefined
      } : previousProduct?.content,
      leadTimeDays: previousProduct?.leadTimeDays || 14, safetyStockDays: previousProduct?.safetyStockDays || 7,
      price: Number(rawPrice) || previousProduct?.price || 0, cost: previousProduct?.cost || 0,
      current: analytics ? metricFor(analytics.current, sku, productId) : previousProduct?.current || emptyMetrics(),
      previous: analytics ? metricFor(analytics.previous, sku, productId) : previousProduct?.previous || emptyMetrics()
    };
  });
  const campaigns = (campaignData?.campaigns || []).map((campaign) => ({ ...campaign, marketplace: "ozon", accountId: connection.id, sku: "—" }));
  return { products, campaigns, warnings, capabilityStatus, finance: finance || null, communications: reviews || null, syncedAt: new Date().toISOString() };
}

export async function syncMarketplaceData(marketplace, credentials, connection, existingProducts = []) {
  if (marketplace === "wildberries") return syncWildberries(credentials, connection, existingProducts);
  if (marketplace === "ozon") return syncOzon(credentials, connection, existingProducts);
  throw new Error("Неподдерживаемая площадка.");
}

export function marketplaceLabel(marketplace) {
  return marketplace === "wildberries" ? "Wildberries" : marketplace === "ozon" ? "Ozon" : marketplace;
}
