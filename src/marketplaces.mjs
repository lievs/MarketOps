import { createHash } from "node:crypto";
import { campaignDay, closedDays, fact, moscowDay, partialCampaignDay, promotionFacts, ratio, shiftDay, total } from "./monitoring.mjs";

const timeoutMs = 20000;
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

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
  if (!response.ok) {
    const error = new Error(String(errorDetail(body, response.status)));
    error.status = response.status;
    const wbRetry = new URL(url).hostname.endsWith(".wildberries.ru")
      ? response.headers.get("x-ratelimit-retry") : null;
    const retry = response.headers.get("retry-after");
    const delays = [wbRetry, retry].filter((value) => value?.trim()).map((value) =>
      /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - Date.now()
    ).filter(Number.isFinite);
    if (delays.length) error.retryAfterMs = Math.max(0, ...delays);
    throw error;
  }
  return body;
}

function wbHeaders(credentials, json = false) {
  return { Authorization: credentials.token, Accept: "application/json", ...(json ? { "Content-Type": "application/json" } : {}) };
}

async function requestWbFullStats(url, headers) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await requestJson(url, { headers });
    } catch (error) {
      if (error.status !== 429) throw error;
      const delay = error.retryAfterMs ?? 65_000;
      if (attempt === 0 && delay <= 5_000) {
        if (delay) await sleep(delay);
        continue;
      }
      error.retryAt = Date.now() + Math.max(delay, 1_000);
      throw error;
    }
  }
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
  const spendByDay = Object.create(null);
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
    const date = String(reportField(row, ["date", "day", "Дата"]) || "");
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && hasReportAmount(spend)) {
      spendByDay[date] = { sum: (spendByDay[date]?.sum ?? 0) + numericReportValue(spend) };
    }
    aggregates.set(campaignId, current);
  }
  return { aggregates, records: rows.length, complete, spendByDay };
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
  const knownIds = new Set(rows.map((row) => String(row.id || row.campaignId || row.campaign_id)));
  const overviewComplete = Array.isArray(sourceRows) && !statisticsWarning &&
    (rows.length ? stats.complete === true : stats.records === 0) &&
    [...stats.aggregates.keys()].every((id) => knownIds.has(id));
  return {
    campaigns: rows.map((row) => {
      const rawState = String(row.state || row.status || "").toUpperCase();
      const campaignId = String(row.id || row.campaignId || row.campaign_id);
      const metrics = stats.aggregates.get(campaignId) || { spend: null, impressions: null, clicks: null, orders: null, revenue: null };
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
    overviewComplete, advertisingDays: overviewComplete ? stats.spendByDay : undefined,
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

async function collect(name, statuses, warnings, task, optional = true, previousStatus = null) {
  if (previousStatus?.retryAt > Date.now()) {
    statuses[name] = previousStatus;
    warnings.push(`${capabilityLabel(name)}: ${previousStatus.message}`);
    return null;
  }
  try {
    const result = await task();
    const records = Array.isArray(result) ? result.length : Number(result?.records || 0);
    statuses[name] = capability("ok", result?.message || "Данные получены", records);
    if (typeof result?.overviewComplete === "boolean") statuses[name].overviewComplete = result.overviewComplete;
    if (result?.overviewOrders) statuses[name].overviewOrders = result.overviewOrders;
    if (result?.placementCodes) statuses[name].placementCodes = result.placementCodes;
    if (result?.placementCoverage) statuses[name].placementCoverage = result.placementCoverage;
    return result;
  } catch (error) {
    const message = error.message || String(error);
    statuses[name] = capability(optional ? "unavailable" : "error", message, 0);
    if (previousStatus?.overviewOrders) statuses[name].overviewOrders = previousStatus.overviewOrders;
    if (error.status === 429) statuses[name].retryAt = error.retryAt ?? Date.now() + Math.max(error.retryAfterMs ?? 65_000, 1_000);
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
  const pipelineByNm = new Map();
  const warehousesByNm = new Map();
  const incomplete = new Set();
  for (const row of rows) {
    const key = String(row.nmId || row.nmID || "");
    if (!key) continue;
    const quantity = fact(row.quantity ?? row.stock);
    if (quantity === null) {
      incomplete.add(key);
      continue;
    }
    stockByNm.set(key, (stockByNm.get(key) || 0) + quantity);
    const pipeline = pipelineByNm.get(key) || { toClient: 0, fromClient: 0 };
    pipeline.toClient = total([pipeline.toClient, fact(row.inWayToClient)]);
    pipeline.fromClient = total([pipeline.fromClient, fact(row.inWayFromClient)]);
    pipelineByNm.set(key, pipeline);
    const warehouses = warehousesByNm.get(key) || [];
    warehouses.push({ id: String(row.warehouseId || row.warehouseID || row.warehouseName || warehouses.length), name: row.warehouseName || row.regionName || "Склад WB", region: row.regionName || null, stock: quantity });
    warehousesByNm.set(key, warehouses);
  }
  for (const id of incomplete) {
    stockByNm.delete(id);
    pipelineByNm.delete(id);
    warehousesByNm.delete(id);
  }
  return { rows, stockByNm, pipelineByNm, warehousesByNm, records: rows.length };
}

function requestWbStatistics(credentials, bounds) {
  const base = "https://statistics-api.wildberries.ru/api/v1/supplier";
  const query = `dateFrom=${encodeURIComponent(isoDate(bounds.previousStart))}&flag=0`;
  return Promise.allSettled([
    requestJson(`${base}/orders?${query}`, { method: "GET", headers: wbHeaders(credentials), timeoutMs: 60_000 }),
    requestJson(`${base}/sales?${query}`, { method: "GET", headers: wbHeaders(credentials), timeoutMs: 60_000 })
  ]);
}

function wbSalesTotals(results, bounds) {
  const failures = results.filter((item) => item.status === "rejected").map((item) => item.reason);
  if (failures.length) {
    const throttles = failures.filter((error) => error.status === 429);
    if (throttles.length) {
      const delay = Math.max(...throttles.map((error) => error.retryAfterMs ?? 65_000), 1_000);
      throttles[0].retryAt = Date.now() + delay;
      throw throttles[0];
    }
    throw failures[0];
  }
  const [orders, sales] = results.map((item) => item.value);
  if (!Array.isArray(orders) || !Array.isArray(sales)) throw new Error("Некорректный ответ статистики заказов или продаж WB.");
  const current = new Map();
  const previous = new Map();
  for (const row of Array.isArray(orders) ? orders : []) {
    const date = parseDate(row.date || row.lastChangeDate);
    const target = date && date >= bounds.currentStart ? current : previous;
    if (date && date >= bounds.previousStart && !row.isCancel) {
      const key = String(row.nmId || row.nmID || productKey(row));
      if (!key) throw new Error("В заказе WB отсутствует идентификатор товара.");
      addMetric(target, key, "orders", 1);
      const metrics = target.get(key);
      const rawAmount = [row.priceWithDisc, row.priceWithDiscRub, row.finishedPrice, row.totalPrice,
        row.priceWithDiscount, row.retailPriceWithDisc, row.retail_price_withdisc_rub]
        .find((value) => hasReportAmount(value));
      if (!Object.hasOwn(metrics, "ordersRevenue")) {
        metrics.ordersRevenue = 0;
        metrics.ordersRevenueComplete = true;
      }
      if (rawAmount === undefined) metrics.ordersRevenueComplete = false;
      else if (metrics.ordersRevenueComplete) metrics.ordersRevenue += numericReportValue(rawAmount);
    }
  }
  for (const row of Array.isArray(sales) ? sales : []) {
    const date = parseDate(row.date || row.saleDate || row.lastChangeDate);
    if (!date || date < bounds.previousStart) continue;
    const target = date >= bounds.currentStart ? current : previous;
    const isReturn = row.saleID?.startsWith("R") || Number(row.quantity) < 0;
    const key = String(row.nmId || row.nmID || productKey(row));
    addMetric(target, key, isReturn ? "returns" : "sales", 1);
    if (!isReturn) addMetric(target, key, "revenue", Number(row.forPay || row.finishedPrice || row.priceWithDisc || 0));
  }
  for (const metrics of [...current.values(), ...previous.values()]) {
    if (!metrics.ordersRevenueComplete) metrics.ordersRevenue = metrics.orders === 0 ? 0 : null;
    delete metrics.ordersRevenueComplete;
  }
  return { current, previous, sales, records: (orders?.length || 0) + (sales?.length || 0) };
}

function wbOrderDays(rows, days) {
  // The Statistics API may truncate a large response. Totals require a complete feed.
  if (!Array.isArray(rows) || rows.length >= 80000) return {};
  const byDay = Object.fromEntries(days.map((date) => [date, { byProduct: Object.create(null), missingMeansZero: true }]));
  const seen = new Set();
  for (const row of rows) {
    const dateValue = typeof row.date === "string" && parseDate(row.date);
    if (!dateValue) return {};
    const date = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(row.date) ? moscowDay(dateValue) : row.date.slice(0, 10);
    if (!Object.hasOwn(byDay, date)) continue;
    const sku = String(row.nmId ?? row.nmID ?? "");
    if (!sku || typeof row.srid !== "string" || !row.srid || seen.has(row.srid) || typeof row.isCancel !== "boolean") {
      delete byDay[date];
      continue;
    }
    seen.add(row.srid);
    if (row.isCancel) continue;
    const metrics = byDay[date].byProduct[sku] ||= { orders: 0, orderRub: 0 };
    metrics.orders += 1;
    const price = hasReportAmount(row.priceWithDisc) ? fact(numericReportValue(row.priceWithDisc)) : null;
    metrics.orderRub = total([metrics.orderRub, price]);
  }
  return byDay;
}

function wbSaleDays(rows, days) {
  // The statistics feed can truncate large responses. Keep those days unavailable.
  if (!Array.isArray(rows) || rows.length >= 80000) return {};
  const byDay = Object.fromEntries(days.map((date) => [date, { byProduct: Object.create(null), missingMeansZero: true }]));
  const saleIds = new Set();
  for (const row of rows) {
    const date = String(row.date || row.saleDate || "").slice(0, 10);
    const id = String(row.nmId ?? row.nmID ?? "");
    const saleId = String(row.saleID ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !id || !saleId) return {};
    if (!Object.hasOwn(byDay, date) || saleId.startsWith("R") || row.quantity < 0 || saleIds.has(saleId)) continue;
    saleIds.add(saleId);
    const item = byDay[date].byProduct[id] ||= { sales: 0, saleRub: 0 };
    item.sales += 1;
    item.saleRub = total([item.saleRub, fact(row.finishedPrice)]);
  }
  return byDay;
}

async function getWbFunnel(credentials, days, starts = days) {
  const [current, prior] = days;
  const result = Object.fromEntries(days.map((date) => [date, { byProduct: Object.create(null) }]));
  for (let offset = 0; offset < 20000; offset += 1000) {
    if (offset) await new Promise((resolve) => setTimeout(resolve, 21000));
    const body = await requestJson("https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/products", {
      method: "POST", headers: wbHeaders(credentials, true), body: JSON.stringify({
        selectedPeriod: { start: starts[0], end: current }, pastPeriod: { start: starts[1], end: prior },
        skipDeletedNm: false, limit: 1000, offset
      })
    });
    const products = body.data?.products;
    if (!Array.isArray(products) || products.length > 1000) throw new Error("Некорректный ответ воронки WB.");
    for (const item of products) {
      const id = String(item.product?.nmId || "");
      if (!id || Object.hasOwn(result[current].byProduct, id)) throw new Error("Дубли или отсутствующий nmId в воронке WB.");
      for (const [index, kind] of ["selected", "past"].entries()) {
        const date = days[index];
        const stats = item.statistic?.[kind];
        if (stats?.period?.start !== starts[index] || stats?.period?.end !== date) throw new Error("Воронка WB вернула другой период.");
        result[date].byProduct[id] = {
          category: item.product.subjectName || "Без категории", orders: fact(stats.orderCount),
          orderRub: fact(stats.orderSum), carts: fact(stats.cartCount),
          buyoutPercent: fact(stats.conversions?.buyoutPercent),
          buyouts: fact(stats.buyoutCount), cancellations: fact(stats.cancelCount)
        };
      }
    }
    if (products.length < 1000) return result;
  }
  throw new Error("Не удалось выгрузить все страницы воронки WB.");
}

async function getWbOverviewOrders(credentials, bounds) {
  const [end, previousEnd] = [isoDate(bounds.end), isoDate(bounds.previousEnd)];
  const start = isoDate(bounds.currentStart);
  const result = await getWbFunnel(credentials, [end, previousEnd], [start, isoDate(bounds.previousStart)]);
  const current = Object.values(result[end].byProduct);
  const previous = Object.values(result[previousEnd].byProduct);
  return { records: current.length, productConversion: result[end].byProduct, overviewOrders: {
    start, end, orders: total(current.map((row) => row.orders)),
    ordersRevenue: total(current.map((row) => row.orderRub)),
    previousOrders: total(previous.map((row) => row.orders))
  }};
}

async function getWbPrices(credentials) {
  const prices = new Map();
  for (let offset = 0; offset < 20000; offset += 1000) {
    const body = await requestJson(`https://discounts-prices-api.wildberries.ru/api/v2/list/goods/filter?limit=1000&offset=${offset}`,
      { headers: wbHeaders(credentials) });
    const items = body.data?.listGoods;
    if (!Array.isArray(items)) throw new Error("Некорректный ответ цен WB.");
    for (const item of items) {
      const values = new Set((item.sizes || []).map((size) => fact(size.discountedPrice)));
      if (values.size === 1 && !values.has(null)) prices.set(String(item.nmID), [...values][0]);
    }
    if (items.length < 1000) return prices;
  }
  throw new Error("Не удалось выгрузить все страницы цен WB.");
}

function photoSignature(photos) {
  if (!Array.isArray(photos)) return undefined;
  const urls = photos.map((photo) => (typeof photo === "string" ? photo : photo.big || photo.c516x688 || photo.url)?.split("?")[0]);
  if (urls.some((url) => !url)) return undefined;
  return createHash("sha256").update(JSON.stringify(urls)).digest("hex").slice(0, 16);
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

async function getWbPromotionFacts(credentials, ids, start, end, days, mainPlacements) {
  const params = new URLSearchParams({ advertIds: ids.join(","), beginDate: start, endDate: end });
  const body = await requestWbFullStats(`https://advert-api.wildberries.ru/api/advert/v4/fullstats?${params}`, wbHeaders(credentials));
  const rows = Array.isArray(body) ? body : body.rows;
  if (!Array.isArray(rows)) throw new Error("Некорректный формат рекламы WB.");
  return promotionFacts(rows, ids, days.filter((day) => day >= start && day <= end), mainPlacements);
}

function confirmedWbAdDays(previous, incoming, days) {
  return Object.fromEntries(days.flatMap((day) => {
    const value = Number.isFinite(incoming?.[day]?.spend) ? incoming[day] : previous?.[day];
    return Number.isFinite(value?.spend) ? [[day, value]] : [];
  }));
}

async function getWbCampaigns(credentials, bounds, previousScan, days, mainPlacements) {
  const catalog = new Map();
  const cursors = new Set();
  let next = "";
  for (let page = 0; page < 100; page += 1) {
    const params = new URLSearchParams({ statuses: "4,7,9,11", limit: "50" });
    if (next) params.set("next", next);
    const body = await requestJson(`https://advert-api.wildberries.ru/api/advert/v3/adverts?${params}`, { headers: wbHeaders(credentials) });
    if (!Array.isArray(body.adverts)) throw new Error("Некорректный список рекламных кампаний WB.");
    for (const row of body.adverts) {
      const id = String(row.advertId ?? "");
      if (!id || catalog.has(id)) throw new Error("Дубли или отсутствующий ID в списке РК WB.");
      catalog.set(id, row);
    }
    next = body.next ? String(body.next) : "";
    if (!next) break;
    if (cursors.has(next) || page === 99) throw new Error("Не удалось выгрузить все страницы РК WB.");
    cursors.add(next);
  }
  const statusOrder = [9, 11, 7];
  const eligible = [...catalog.keys()].filter((id) => statusOrder.includes(Number(catalog.get(id).status))).sort();
  const placementsKey = JSON.stringify(mainPlacements);
  const legacyKey = createHash("sha256").update(JSON.stringify([eligible, mainPlacements])).digest("hex");
  const legacy = previousScan?.placementsKey === undefined && previousScan?.key === legacyKey;
  const prior = legacy || previousScan?.placementsKey === placementsKey ? previousScan : null;
  const todayStart = isoDate(bounds.currentStart);
  const todayEnd = isoDate(bounds.end);
  const needsPlacementRefresh = (entry) => Number.isFinite(entry?.spend) &&
    !Array.isArray(entry.placementCodes) && !entry.placementRefreshUnavailable;
  const sameWindow = prior?.start === todayStart && prior.end === todayEnd;
  const refreshingPlacements = prior && (prior.placementRefreshPending || sameWindow) &&
    eligible.some((id) => needsPlacementRefresh(prior.entries?.[id]));
  const sameDailyRefresh = prior?.dailyRefresh?.day === days[0];
  const continuing = prior && (refreshingPlacements || (sameDailyRefresh && prior.dailyRefresh.pending) ||
    (!prior.complete && (prior.pending || prior.cursor > 0 || prior.retryAt || sameWindow)));
  const start = continuing ? prior.start : todayStart;
  const end = continuing ? prior.end : todayEnd;
  const now = Date.now();
  const entries = Object.fromEntries(continuing ? eligible.filter((id) => Object.hasOwn(prior.entries || {}, id) &&
    (!legacy || Number.isFinite(prior.entries[id]?.spend))).map((id) => [id, prior.entries[id]]) : []);
  const eligibleIds = new Set(eligible);
  const rejected = new Set(continuing ? (prior.rejected || []).filter((id) => eligibleIds.has(id)) : []);
  let rejection = rejected.size ? prior.rejection : "";
  let failure = "";
  let retryAt = previousScan?.retryAt > now ? previousScan.retryAt : null;
  const byStatus = (a, b) => statusOrder.indexOf(Number(catalog.get(a).status)) - statusOrder.indexOf(Number(catalog.get(b).status));
  const refreshDaily = continuing && (sameDailyRefresh || !prior.days?.includes(days[0]));
  const dailyChecked = new Set(refreshDaily && sameDailyRefresh ? prior.dailyRefresh.checked : []);
  const needsDailyRefresh = (id) => Number.isFinite(entries[id]?.spend) &&
    !Number.isFinite(entries[id].dayFacts?.[days[0]]?.spend) && !dailyChecked.has(id);
  const dailyIds = refreshDaily ? eligible.filter(needsDailyRefresh).sort(byStatus).slice(0, 50) : [];
  const refreshDailyNow = dailyIds.length > 0 && !retryAt;
  if (refreshDailyNow) {
    // Read the newly closed dates independently of the older rolling period. Keep its totals intact.
    try {
      const parsed = await getWbPromotionFacts(credentials, dailyIds, days[1], days[0], days, mainPlacements);
      for (const id of dailyIds) {
        const dayFacts = confirmedWbAdDays(entries[id].dayFacts, parsed[id]?.dayFacts, days);
        entries[id] = { ...entries[id], dayFacts };
        dailyChecked.add(id);
      }
    } catch (error) {
      failure = `Дневная реклама за ${days[0]}: ${error.message}`;
      if (error.status === 429) retryAt = error.retryAt;
      if (error.status === 400) for (const id of dailyIds) dailyChecked.add(id);
    }
  }
  const dailyPending = refreshDaily ? eligible.filter(needsDailyRefresh).length : 0;
  const recheck = !refreshDailyNow && !retryAt && continuing && prior.recheckAt && prior.recheckAt <= now;
  if (recheck) {
    for (const id of Object.keys(entries)) if (!Number.isFinite(entries[id]?.spend)) delete entries[id];
    rejected.clear();
    rejection = "";
  }
  // An absent row leaves spend unknown, but the campaign has been checked for this pass.
  const pendingIds = eligible.filter((id) => !rejected.has(id) &&
    (!Object.hasOwn(entries, id) || needsPlacementRefresh(entries[id])));
  pendingIds.sort((a, b) => byStatus(a, b) || Number(needsPlacementRefresh(entries[b])) - Number(needsPlacementRefresh(entries[a])));
  for (let offset = 0; offset < pendingIds.length && !retryAt && !refreshDailyNow; offset += 50) {
    const ids = pendingIds.slice(offset, offset + 50);
    try {
      const parsed = await getWbPromotionFacts(credentials, ids, start, end, days, mainPlacements);
      for (const id of ids) {
        const dayFacts = confirmedWbAdDays(entries[id]?.dayFacts, parsed[id]?.dayFacts, days);
        if (needsPlacementRefresh(entries[id]) && !Number.isFinite(parsed[id]?.spend)) {
          // Keep the confirmed spend if refreshing the placement data produces no usable spend.
          if (parsed[id]) {
            const { impressions, mainPageImpressions, homePageSharePercent, placementCodes } = parsed[id];
            entries[id] = { ...entries[id], impressions, mainPageImpressions, homePageSharePercent, placementCodes, dayFacts };
          } else {
            entries[id] = { ...entries[id], placementRefreshUnavailable: true };
          }
        } else {
          entries[id] = parsed[id] ? { ...parsed[id], dayFacts } : null;
        }
      }
    } catch (error) {
      if (error.status === 400) {
        for (const id of ids) {
          if (needsPlacementRefresh(entries[id])) entries[id] = { ...entries[id], placementRefreshUnavailable: true };
          else rejected.add(id);
        }
        rejection ||= error.message;
        continue;
      }
      failure = error.message;
      if (error.status === 429) retryAt = error.retryAt;
      break;
    }
  }
  if (retryAt) failure = `Лимит WB. Следующий запрос не раньше ${new Date(retryAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })} МСК.`;
  const checked = Object.keys(entries).length;
  const verified = eligible.filter((id) => Number.isFinite(entries[id]?.spend)).length;
  const pending = checked + rejected.size < eligible.length;
  const complete = !pending && verified === eligible.length;
  const recheckAt = !pending && !complete
    ? (continuing && !recheck && prior.recheckAt) || Date.now() + 60 * 60_000 : null;
  const campaigns = [...catalog].map(([id, row]) => {
    const bids = (row.nms || []).flatMap((item) => {
      const values = Object.entries(item.bids_kopecks || {}).filter(([, value]) => fact(value) !== null).sort(([a], [b]) => a.localeCompare(b));
      return values.length ? [[String(item.nmId), Object.fromEntries(values)]] : [];
    }).sort(([a], [b]) => a.localeCompare(b));
    const observed = entries[id];
    return {
      id, name: row.settings?.name || row.name || `Кампания ${id}`,
      status: Number(row.status) === 9 ? "active" : "paused", wbStatus: Number(row.status),
      ...(observed || { spend: null, revenue: null, basketPrice: null, homePageSharePercent: null }),
      bid: bids.length ? JSON.stringify(bids) : undefined,
      bidUnit: bids.length ? "коп." : undefined,
      diagnostics: observed ? "Получены" : "Нет статистики",
      paymentType: row.settings?.paymentType || null,
      sku: row.nms?.length === 1 ? String(row.nms[0].nmId) : row.nms?.length ? `${row.nms.length} товаров` : "—"
    };
  });
  const observedCampaigns = eligible.map((id) => entries[id]);
  const placementCodes = [...new Set(observedCampaigns.flatMap((item) => item?.placementCodes || []))].sort().slice(0, 20);
  const placementCoverage = {
    pending: observedCampaigns.filter(needsPlacementRefresh).length,
    unavailable: observedCampaigns.filter((item) => item?.placementRefreshUnavailable).length,
    withoutBreakdown: observedCampaigns.filter((item) => item?.impressions > 0 && Array.isArray(item.placementCodes) &&
      !item.placementCodes.length && !Number.isFinite(item.homePageSharePercent)).length,
    nextRequestAt: retryAt
  };
  const advertisingDays = Object.fromEntries(days.map((day) => [day, campaignDay(observedCampaigns, day)]));
  const advertisingPartialDays = Object.fromEntries(days.map((day) => [day, partialCampaignDay(observedCampaigns, day)]));
  return {
    campaigns, advertisingDays, advertisingPartialDays, placementCodes, placementCoverage,
    scan: { placementsKey, entries, rejected: [...rejected], rejection, pending, start, end, days, retryAt, recheckAt, complete,
      placementRefreshPending: placementCoverage.pending > 0,
      dailyRefresh: refreshDaily ? { day: days[0], checked: [...dailyChecked], pending: dailyPending > 0 } : null },
    overviewComplete: complete, records: campaigns.length,
    message: [
      `РК: ${campaigns.length}; проверено ${checked} из ${eligible.length}, расходы подтверждены для ${verified}.`,
      checked > verified && `WB не передал подтверждённые расходы для ${checked - verified} проверенных РК.`,
      rejected.size && `WB отклонил запросы по ${rejected.size} РК (${rejection}).`,
      dailyPending > 0 && `Ожидают проверки за ${days[0]} МСК: ${dailyPending} РК.`,
      failure
    ].filter(Boolean).join(" ")
  };
}

async function syncWildberries(credentials, connection, existingProducts) {
  const warnings = [];
  const capabilityStatus = {};
  const bounds = periodBounds();
  const days = closedDays(bounds.end);
  const existing = existingProducts.filter((product) => product.accountId === connection.id);
  const cards = await collect("products", capabilityStatus, warnings, () => getWbCards(credentials), true);
  capabilityStatus.content = cards
    ? capability("ok", `Получен контент ${cards.length} карточек`, cards.length)
    : capability("unavailable", "Контент карточек недоступен для этого токена.");
  const stockData = await collect("stocks", capabilityStatus, warnings, () => getWbStocks(credentials), true);
  let orderStatistics = {};
  const salesData = await collect("orders", capabilityStatus, warnings, async () => {
    const results = await requestWbStatistics(credentials, bounds);
    if (results[0].status === "fulfilled") orderStatistics = wbOrderDays(results[0].value, days);
    return wbSalesTotals(results, bounds);
  }, true, connection.capabilityStatus?.orders);
  const reviews = await collect("reviews", capabilityStatus, warnings, () => getWbReviews(credentials), true);
  const campaignData = await collect("advertising", capabilityStatus, warnings, () =>
    getWbCampaigns(credentials, bounds, connection.advertisingScan, days, connection.mainPlacements || []),
    true, connection.capabilityStatus?.advertising);
  if (campaignData && !campaignData.overviewComplete) warnings.push(`Реклама: ${campaignData.message}`);
  const prices = await collect("prices", capabilityStatus, warnings, () => getWbPrices(credentials), true);
  const funnel = await collect("dailyFunnel", capabilityStatus, warnings, async () => {
    const rows = await getWbFunnel(credentials, days);
    const records = Object.keys(rows[days[0]].byProduct).length;
    if (!records) throw new Error("Дневная воронка WB не вернула ни одного товара.");
    return { rows, records };
  }, true, connection.capabilityStatus?.dailyFunnel);
  const overview = await collect("overviewOrders", capabilityStatus, warnings, () =>
    getWbOverviewOrders(credentials, bounds), true, connection.capabilityStatus?.overviewOrders);
  const salesDates = Array.from({ length: 30 }, (_, index) => shiftDay(days[0], -index));
  const sold = wbSaleDays(salesData?.sales, salesDates);
  const recentSales = new Map();
  for (const salesDay of Object.values(sold)) for (const [id, item] of Object.entries(salesDay.byProduct)) {
    recentSales.set(id, (recentSales.get(id) || 0) + item.sales);
  }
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
      stockObserved: Boolean(stockData?.stockByNm?.has(nmId)),
      stockToClient: stockData?.pipelineByNm?.get(nmId)?.toClient ?? null,
      stockFromClient: stockData?.pipelineByNm?.get(nmId)?.fromClient ?? null,
      stockBuyoutPercent: (() => {
        const conversion = overview?.productConversion?.[nmId];
        const percent = conversion?.buyoutPercent;
        const completed = total([conversion?.buyouts, conversion?.cancellations]);
        return Number.isFinite(percent) && percent <= 100 && completed > 0 ? percent : null;
      })(),
      stockSales30d: sold[days[0]] ? recentSales.get(nmId) || 0 : null,
      warehouses: stockData?.warehousesByNm?.get(nmId) || previousProduct?.warehouses || [],
      content: cards ? {
        source: "api", category: card.subjectName || undefined, brand: card.brand || undefined,
        photosCount: Array.isArray(card.mediaFiles) ? card.mediaFiles.filter((item) => !/video/i.test(String(item?.type || item))).length : Array.isArray(card.photos) ? card.photos.length : undefined,
        photoSignature: photoSignature(card.photos),
        hasVideo: Array.isArray(card.mediaFiles) ? card.mediaFiles.some((item) => /video/i.test(String(item?.type || item))) : undefined,
        descriptionLength: typeof card.description === "string" ? card.description.length : undefined,
        characteristicsCount: Array.isArray(card.characteristics) ? card.characteristics.length : undefined,
        mainImageScore: undefined, seoKeywords: undefined
      } : previousProduct?.content,
      leadTimeDays: previousProduct?.leadTimeDays || 14, safetyStockDays: previousProduct?.safetyStockDays || 7,
      price: prices?.get(nmId) ?? previousProduct?.price ?? 0,
      priceObserved: prices?.has(nmId) === true, cost: previousProduct?.cost || 0,
      current: salesData ? { ordersRevenue: 0, ...metricFor(salesData.current, nmId, sku) } : previousProduct?.current || emptyMetrics(),
      previous: salesData ? { ordersRevenue: 0, ...metricFor(salesData.previous, nmId, sku) } : previousProduct?.previous || emptyMetrics()
    };
  });
  const campaigns = campaignData?.campaigns.map((campaign) => ({ ...campaign, marketplace: "wildberries", accountId: connection.id }));
  const monitoringDays = Object.fromEntries([...new Set([...days, ...Object.keys(campaignData?.advertisingDays || {})])].map((day) => [day, {
    orders: funnel?.rows[day], orderStatistics: orderStatistics[day], sales: sold[day],
    advertising: campaignData?.advertisingDays[day], advertisingPartial: campaignData?.advertisingPartialDays[day]
  }]));
  return {
    products, campaigns, warnings, capabilityStatus, monitoringDays, advertisingScan: campaignData?.scan,
    communications: reviews || null, finance: null, syncedAt: new Date().toISOString()
  };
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

async function getOzonDailyOrders(headers, days) {
  const [current, prior] = days;
  const result = Object.fromEntries(days.map((day) => [day, { byProduct: Object.create(null), missingMeansZero: true, zeroFields: ["orders", "orderRub"] }]));
  for (let offset = 0; offset < 30000; offset += 1000) {
    const body = await requestJson("https://api-seller.ozon.ru/v1/analytics/data", {
      method: "POST", headers, body: JSON.stringify({
        date_from: prior, date_to: current, metrics: ["ordered_units", "revenue"], dimensions: ["sku", "day"],
        filters: [], sort: [{ key: "ordered_units", order: "DESC" }], limit: 1000, offset
      })
    });
    const rows = body.result?.data || body.data;
    if (!Array.isArray(rows) || rows.length > 1000) throw new Error("Некорректная дневная аналитика Ozon.");
    for (const row of rows) {
      const [product, date] = row.dimensions || [];
      const key = String(product?.id || "");
      const day = result[date?.id];
      if (!day || !key || Object.hasOwn(day.byProduct, key)) throw new Error("Повторяющиеся или неполные строки аналитики Ozon.");
      day.byProduct[key] = { orders: fact(row.metrics?.[0]), orderRub: fact(row.metrics?.[1]), carts: null };
    }
    if (rows.length < 1000) return result;
  }
  throw new Error("Не удалось выгрузить все страницы дневной аналитики Ozon.");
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
  const entries = item.stocks ?? item.stock;
  if (Array.isArray(entries)) return total(entries.map((row) => {
    const present = fact(row.present);
    const reserved = fact(row.reserved);
    return fact(row.available) ?? (present !== null && reserved !== null ? Math.max(0, present - reserved) : null);
  }));
  return fact(item.available ?? item.stock);
}

async function syncOzon(credentials, connection, existingProducts) {
  const headers = ozonHeaders(credentials);
  const warnings = [];
  const capabilityStatus = {};
  const bounds = periodBounds();
  const days = closedDays(bounds.end);
  const existing = existingProducts.filter((product) => product.accountId === connection.id);
  const items = await collect("products", capabilityStatus, warnings, () => getOzonProducts(headers), false);
  const attributes = await collect("content", capabilityStatus, warnings, () => getOzonAttributes(headers), true);
  const stocks = await collect("stocks", capabilityStatus, warnings, () => getOzonStocks(headers), true);
  const prices = await collect("prices", capabilityStatus, warnings, () => getOzonPrices(headers), true);
  const analytics = await collect("orders", capabilityStatus, warnings, () => getOzonAnalytics(headers, bounds), true);
  const dailyOrders = await collect("dailyOrders", capabilityStatus, warnings, () => getOzonDailyOrders(headers, days), true);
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
    const stock = stockItem ? ozonStockTotal(stockItem) : null;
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
      analyticsSku: String(contentItem?.sources?.[0]?.sku || stockItem?.stocks?.[0]?.sku || previousProduct?.analyticsSku || "") || undefined,
      name: contentItem?.name || item.name || previousProduct?.name || sku,
      stock: stock ?? previousProduct?.stock ?? 0,
      stockObserved: stock !== null,
      warehouses: warehouseRows,
      content: contentItem ? {
        source: "api", category: contentItem.description_category_id ? `Категория ${contentItem.description_category_id}` : undefined,
        brand: Array.isArray(contentItem.attributes) ? String(contentItem.attributes.find((attribute) => /бренд|brand/i.test(String(attribute.name || attribute.attribute_name || "")))?.values?.[0]?.value || "") || undefined : undefined,
        photosCount: Array.isArray(contentItem.images) ? contentItem.images.length : undefined,
        photoSignature: photoSignature(contentItem.images),
        hasVideo: Array.isArray(contentItem.video_urls) ? contentItem.video_urls.length > 0 : undefined,
        descriptionLength: typeof contentItem.description === "string" ? contentItem.description.length : undefined,
        characteristicsCount: Array.isArray(contentItem.attributes) ? contentItem.attributes.length : undefined,
        mainImageScore: undefined, seoKeywords: undefined
      } : previousProduct?.content,
      leadTimeDays: previousProduct?.leadTimeDays || 14, safetyStockDays: previousProduct?.safetyStockDays || 7,
      price: Number(rawPrice) || previousProduct?.price || 0, priceObserved: fact(rawPrice) > 0, cost: previousProduct?.cost || 0,
      current: analytics ? metricFor(analytics.current, sku, productId) : previousProduct?.current || emptyMetrics(),
      previous: analytics ? metricFor(analytics.previous, sku, productId) : previousProduct?.previous || emptyMetrics()
    };
  });
  const campaigns = campaignData?.campaigns.map((campaign) => ({ ...campaign, marketplace: "ozon", accountId: connection.id, sku: "—" }));
  const monitoringDays = Object.fromEntries(days.map((day) => [day, {
    orders: dailyOrders?.[day], advertising: campaignData?.advertisingDays?.[day]
  }]));
  return { products, campaigns, warnings, capabilityStatus, monitoringDays, finance: finance || null, communications: reviews || null, syncedAt: new Date().toISOString() };
}

export async function syncMarketplaceData(marketplace, credentials, connection, existingProducts = []) {
  if (marketplace === "wildberries") return syncWildberries(credentials, connection, existingProducts);
  if (marketplace === "ozon") return syncOzon(credentials, connection, existingProducts);
  throw new Error("Неподдерживаемая площадка.");
}

export function marketplaceLabel(marketplace) {
  return marketplace === "wildberries" ? "Wildberries" : marketplace === "ozon" ? "Ozon" : marketplace;
}
