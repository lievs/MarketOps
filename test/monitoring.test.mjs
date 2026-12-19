import test from "node:test";
import assert from "node:assert/strict";
import { analyzeState } from "../src/analytics.mjs";
import { analyzeJournalEntry, buildMonitoringAlerts, buildMonitoringReport, projectedStock, campaignDay, closedDays, importMonitoringFacts, promotionFacts, shiftDay } from "../src/monitoring.mjs";
import { acknowledgeTelegramPage, dailyReportDue, dispatchTelegramBridge, formatMonitoringDaily, nextTelegramJob, telegramMessages } from "../src/telegram-delivery.mjs";
import { collectCompetitorObservation, compareCompetitor } from "../src/competitor-monitor.mjs";
import { syncMarketplaceData } from "../src/marketplaces.mjs";

const now = new Date("2026-12-16T22:30:00Z");
const [day, prior] = closedDays(now);
const account = (id, monitoringDays = {}) => ({
  id, label: id, enabled: true, dataMode: "api", monitoringDays,
  capabilityStatus: { advertising: { state: "ok" }, stocks: { state: "ok" } }
});

test("сводка сравнивает два завершённых дня МСК, кабинеты и категории независимо", () => {
  assert.deepEqual([day, prior], ["2026-12-16", "2026-12-15"]);
  const rows = [
    { orders: 4, orderRub: 400, sales: 2, saleRub: 300, carts: 10, adSpend: 30, marginRub: 30 },
    { orders: 2, orderRub: 250, sales: 1, saleRub: 150, carts: 0, adSpend: 30, marginRub: -15 }
  ];
  const state = {
    connections: [account("WB 1", {
      [day]: { manual: { byProduct: { SKU: rows[0] } } },
      [prior]: { manual: { byProduct: { SKU: rows[1] } } }
    }), account("WB 2"), { id: "demo", enabled: true, dataMode: "demo" }],
    products: ["WB 1", "WB 2"].map((accountId) => ({ accountId, sku: "SKU", category: "Одежда" }))
  };
  const report = buildMonitoringReport(state, now);
  const find = (metrics, key) => metrics.find((item) => item.key === key);
  assert.equal(report.accounts.length, 2);
  const first = report.accounts[0];
  assert.equal(find(first.metrics, "orders").change, 100);
  assert.equal(find(first.metrics, "drrSales").delta, -10);
  assert.equal(find(first.metrics, "margin").delta, 20);
  assert.equal(find(first.metrics, "carts").change, null);
  assert.equal(find(first.categories[0].metrics, "orderRub").value, 400);
  assert.equal(find(report.accounts[1].metrics, "orders").value, null);
  assert.match(formatMonitoringDaily(report, { excess: [], advertising: [] }), /WB 1[\s\S]*Одежда[\s\S]*WB 2/);
});

test("проверяет разные лимиты РК и SKU, не выдаёт пропущенный остаток за ноль", () => {
  const state = {
    connections: [account("a"), account("b")],
    settings: { targetDrr: 10, maxBasketPrice: 100, maxHomePageSharePercent: 40 },
    notifications: { lowStockThreshold: 4, stockThresholds: { '["a","SKU"]': 0 } },
    campaigns: [
      { accountId: "a", id: "1", spend: 30, revenue: 100, basketPrice: 180, homePageSharePercent: 55 },
      { accountId: "b", id: "1", spend: null, revenue: 100, basketPrice: null, homePageSharePercent: 0 }
    ],
    products: [
      { accountId: "a", sku: "SKU", stockObserved: true, stock: 0 },
      { accountId: "b", sku: "SKU", stockObserved: true, stock: 0 },
      { accountId: "a", sku: "unknown", stockObserved: false, stock: 0 },
      { accountId: "a", sku: "lots", stockObserved: true, stock: 90, stockSales30d: 30 }
    ]
  };
  const alerts = buildMonitoringAlerts(state, analyzeState(state));
  assert.deepEqual(alerts.advertising.map((item) => item.type), ["drr", "basket", "home-share"]);
  assert.deepEqual(alerts.lowStock.map((item) => item.accountId), ["b"]);
  assert.equal(alerts.excess[0].coverageDays, 90);
});

test("реклама разделяет прямые расходы и атрибуцию, рекомендации не означают главную", () => {
  const rollup = promotionFacts([
    { advertId: 18, date: day, nmId: 3, placement: "recommendations", conversionType: "direct", currency: "RUB", sum: 20, views: 100, atbs: 2, sumPrice: 70 },
    { advertId: 18, date: day, nmId: 4, placement: "recommendations", conversionType: "associated", currency: "RUB", sum: 20, views: 100, atbs: 3, sumPrice: 30 }
  ], [18, 19], [day, prior]);
  assert.equal(rollup["18"].basketPrice, 4);
  assert.equal(rollup["18"].homePageSharePercent, null);
  assert.equal(rollup["18"].revenue, 100);
  assert.equal(campaignDay([rollup["18"]], day).byProduct["3"].adSpend, 20);
  assert.equal(campaignDay([rollup["18"], rollup["19"]], day), null);
  assert.equal(campaignDay([rollup["18"]], prior), null);
});

test("реклама взвешивает долю главной по прямым показам и учитывает подтверждённые коды", () => {
  const rows = [
    { advertId: 1, views: 100, mainPageSharePercent: 20, placement: "recommendations" },
    { advertId: 1, views: 300, mainPageImpressions: 30 },
    { advertId: 1, views: 100, placement: 7 },
    { advertId: 1, views: 0 },
    { advertId: 1, views: 1000, mainPageSharePercent: 80, conversionType: "associated" }
  ];
  let stats = promotionFacts(rows, [1], [day])["1"];
  assert.equal(stats.homePageSharePercent, null);
  stats = promotionFacts(rows, [1], [day], ["7"])["1"];
  assert.equal(stats.impressions, 500);
  assert.equal(stats.mainPageImpressions, 150);
  assert.equal(stats.homePageSharePercent, 30);
  assert.deepEqual(stats.placementCodes, ["7", "recommendations"]);
  assert.equal(promotionFacts([{ advertId: 2, views: 10, mainPageImpressions: 11 }], [2], [day])["2"].homePageSharePercent, null);
});

test("WB повторяет пакет РК после 429 и обходит все страницы", async (t) => {
  const [current, previous] = closedDays();
  const batchRequests = [];
  let throttle = false;
  let extraCampaign = false;
  let ordersCalls = 0;
  const row = (id) => ({ advertId: id, status: 9, nms: [{ nmId: 3, bids_kopecks: { search: 3000 } }] });
  t.mock.method(globalThis, "fetch", async (value, options) => {
    const url = new URL(value);
    if (url.pathname.endsWith("/adverts")) return Response.json(url.searchParams.has("next")
      ? { adverts: extraCampaign ? [row(51), row(52)] : [row(51)] }
      : { adverts: Array.from({ length: 50 }, (_, index) => row(index + 1)), next: "tail" });
    if (url.pathname.endsWith("/fullstats")) {
      const ids = url.searchParams.get("advertIds").split(",");
      batchRequests.push(ids);
      if (throttle && ids.length === 1) return Response.json({}, { status: 429, headers: { "X-Ratelimit-Retry": "3600" } });
      if (batchRequests.length === 2) return new Response(JSON.stringify({ message: "too many requests" }), { status: 429, headers: { "retry-after": "0" } });
      return Response.json({ rows: ids.filter((id) => !throttle || id !== "1").flatMap((advertId) => [current, previous].map((date) =>
        ({ advertId, date, nmId: 3, sum: 10, views: 30, clicks: 4, orders: 1, sumPrice: 50, atbs: 2, placement: "search" }))) });
    }
    if (url.pathname.endsWith("/products")) {
      const { selectedPeriod, pastPeriod } = JSON.parse(options.body);
      const stats = (period) => ({ period, orderCount: 3, orderSum: 150, cartCount: 6, buyoutCount: 2, cancelCount: 1, conversions: { buyoutPercent: 67 } });
      return Response.json({ data: { products: [{ product: { nmId: 3, subjectName: "Куртки" },
        statistic: { selected: stats(selectedPeriod), past: stats(pastPeriod) } }] } });
    }
    if (url.pathname.includes("/cards/list")) return Response.json({ cards: [
      { nmID: 3, vendorCode: "SKU", title: "Куртка" }, { nmID: 4, vendorCode: "NO-ORDERS", title: "Карточка без заказов" }
    ] });
    if (url.pathname.includes("/stocks-report/")) return Response.json({ items: [{ nmId: 3, quantity: 10, inWayToClient: 20, inWayFromClient: 4 }, { nmId: 3, quantity: 5, inWayToClient: 10, inWayFromClient: 2 }] });
    if (url.pathname.endsWith("/sales")) return Response.json([{ nmId: 3, date: current, saleID: "S1", finishedPrice: 70 }]);
    if (url.pathname.endsWith("/orders")) {
      ordersCalls += 1;
      if (throttle) return Response.json({}, { status: 429, headers: { "X-Ratelimit-Retry": "3600" } });
      return Response.json([{ nmId: 3, supplierArticle: "SKU", date: current, priceWithDisc: 125, srid: "order-1", isCancel: false }]);
    }
    if (url.pathname.endsWith("/goods/filter")) return Response.json({ data: { listGoods: [{ nmID: 3, sizes: [{ discountedPrice: 100 }] }] } });
    if (url.pathname.endsWith("/feedbacks")) return Response.json({ data: { feedbacks: [] } });
    assert.fail(`Unexpected endpoint: ${url.pathname}`);
  });
  const seller = account("a");
  const first = await syncMarketplaceData("wildberries", { token: "fake" }, seller);
  assert.equal(first.campaigns.length, 51);
  assert.equal(first.advertisingScan.pending, false);
  assert.equal(first.capabilityStatus.advertising.overviewComplete, true);
  assert.deepEqual(first.capabilityStatus.advertising.placementCodes, ["search"]);
  assert.deepEqual(batchRequests.map((ids) => ids.length), [50, 1, 1]);
  assert.equal(first.monitoringDays[current].advertising.sum, 510);
  assert.equal(first.monitoringDays[current].orders.byProduct["3"].orderRub, 150);
  assert.equal(first.monitoringDays[current].sales.byProduct["3"].saleRub, 70);
  assert.equal(first.products[0].current.ordersRevenue, 125);
  assert.equal(first.products[0].stock, 15);
  assert.equal(first.products[0].stockToClient, 30);
  assert.equal(first.products[0].stockFromClient, 6);
  assert.equal(first.products[0].stockBuyoutPercent, 67);
  assert.equal(first.capabilityStatus.overviewOrders.overviewOrders.ordersRevenue, 150);
  assert.equal(first.capabilityStatus.dailyFunnel.records, 1);
  const reportFor = (data) => buildMonitoringReport({ products: data.products,
    connections: [{ ...seller, marketplace: "wildberries", monitoringDays: data.monitoringDays }] }, new Date(), current);
  const readMetric = (report, key) => report.accounts[0].metrics.find((item) => item.key === key);
  assert.equal(readMetric(reportFor(first), "orders").value, 3);
  assert.equal(readMetric(reportFor(first), "orderRub").value, 150);

  throttle = true;
  const throttled = await syncMarketplaceData("wildberries", { token: "fake" }, seller, first.products);
  assert.equal(throttled.advertisingScan.pending, true);
  assert.equal(Object.keys(throttled.advertisingScan.entries).length, 50);
  assert.equal(throttled.campaigns.filter((item) => Number.isFinite(item.spend)).length, 49);
  assert.ok(throttled.advertisingScan.retryAt > Date.now() + 3_500_000);
  assert.ok(throttled.capabilityStatus.orders.retryAt > Date.now() + 3_500_000);
  assert.equal(throttled.products[0].current.ordersRevenue, 125);
  const partialReport = reportFor(throttled);
  assert.equal(readMetric(partialReport, "adSpend").value, 490);
  assert.deepEqual(readMetric(partialReport, "adSpend").partial, { confirmed: 49, campaigns: 51, sum: 490 });
  assert.equal(readMetric(partialReport, "adSpend").change, null);
  assert.equal(readMetric(partialReport, "drrOrders").value, null);
  assert.match(formatMonitoringDaily(partialReport, {}, { reportSections: ["kpis"] }), /490 ₽ \(частично, 49 из 51 РК\)/);
  const delayed = { ...seller, advertisingScan: throttled.advertisingScan, capabilityStatus: throttled.capabilityStatus };
  extraCampaign = true;
  await syncMarketplaceData("wildberries", { token: "fake" }, delayed, first.products);
  assert.equal(ordersCalls, 2);
  assert.deepEqual(batchRequests.map((ids) => ids.length), [50, 1, 1, 50, 1]);
  throttle = false;
  delayed.advertisingScan.retryAt = Date.now() - 1;
  const resumed = await syncMarketplaceData("wildberries", { token: "fake" }, delayed, first.products);
  const remainingId = batchRequests[4][0];
  assert.deepEqual(batchRequests.at(-1), [remainingId, "52"].sort());
  assert.equal(batchRequests.length, 6);
  assert.equal(resumed.campaigns.length, 52);
  assert.equal(resumed.campaigns.find((item) => item.id === "1").spend, null);
  assert.equal(resumed.capabilityStatus.advertising.overviewComplete, false);
  assert.equal(resumed.advertisingScan.pending, false);
  assert.match(resumed.capabilityStatus.advertising.message, /проверено 52 из 52, расходы подтверждены для 51/);
  await syncMarketplaceData("wildberries", { token: "fake" }, { ...seller, advertisingScan: resumed.advertisingScan }, first.products);
  assert.equal(batchRequests.length, 6);
  const afterWait = { ...resumed.advertisingScan, recheckAt: Date.now() - 1 };
  const verified = await syncMarketplaceData("wildberries", { token: "fake" }, { ...seller, advertisingScan: afterWait }, first.products);
  assert.deepEqual(batchRequests[6], ["1"]);
  assert.equal(batchRequests.length, 7);
  assert.equal(verified.capabilityStatus.advertising.overviewComplete, true);
  assert.equal(verified.monitoringDays[current].advertising.sum, 520);
});

test("дневной отчёт WB показывает заказы по статистике при недоступной воронке и продажах", async (t) => {
  const [current, previous] = closedDays();
  const seller = { ...account("wb-fallback"), marketplace: "wildberries" };
  t.mock.method(globalThis, "fetch", async (value) => {
    const url = new URL(value);
    if (url.pathname.endsWith("/orders")) return Response.json([
      { nmId: 3, date: `${previous}T22:12:01Z`, srid: "first", isCancel: false, priceWithDisc: 125 },
      { nmId: 4, date: `${current}T01:50:32`, srid: "second", isCancel: false, priceWithDisc: 330 },
      { nmId: 4, date: `${current}T04:20:15`, srid: "cancelled", isCancel: true, priceWithDisc: 200 },
      { nmId: 3, date: previous, srid: "old", isCancel: false, priceWithDisc: 50 }
    ]);
    return Response.json({}, { status: 429, headers: { "X-Ratelimit-Retry": "3600" } });
  });
  const synced = await syncMarketplaceData("wildberries", { token: "fake" }, seller);
  assert.deepEqual(synced.monitoringDays[current].orderStatistics.byProduct["3"], { orders: 1, orderRub: 125 });
  assert.equal(synced.monitoringDays[current].orders, undefined);
  assert.equal(synced.monitoringDays[current].sales, undefined);
  const state = { products: synced.products, connections: [{ ...seller, monitoringDays: synced.monitoringDays }] };
  const report = buildMonitoringReport(state, new Date(), current);
  const read = (key) => report.accounts[0].metrics.find((item) => item.key === key);
  assert.equal(read("orders").value, 2);
  assert.equal(read("orders").change, 100);
  assert.equal(read("orderRub").value, 455);
  assert.equal(read("carts").value, null);
  assert.match(formatMonitoringDaily(report, {}, { reportSections: ["kpis"] }), /455 ₽.*статистика WB, без отмен/);

  synced.monitoringDays[previous].orders = { byProduct: { "3": { orders: 4, orderRub: 100 } } };
  const mixed = buildMonitoringReport(state, new Date(), current).accounts[0].metrics.find((item) => item.key === "orderRub");
  assert.equal(mixed.previous, 100);
  assert.equal(mixed.change, null);
});

test("WB повторно проверяет старую статистику размещений, сохраняя расходы и лимит", async (t) => {
  const statsRequests = [];
  const seller = account("legacy-wb");
  const end = new Date().toISOString().slice(0, 10);
  const days = closedDays();
  seller.advertisingScan = {
    placementsKey: "[]", start: shiftDay(end, -29), end, days, complete: false, pending: false,
    retryAt: Date.now() + 60_000, recheckAt: Date.now() + 120_000,
    entries: { 1: { spend: 30, impressions: 10 }, 2: { spend: 20, impressions: 5 }, 3: null,
      4: { spend: 5, impressions: 15, placementCodes: [] } }
  };
  t.mock.method(globalThis, "fetch", async (value) => {
    const url = new URL(value);
    if (url.pathname.endsWith("/adverts")) {
      return Response.json({ adverts: [1, 2, 3, 4].map((advertId) => ({ advertId, status: 9 })) });
    }
    if (url.pathname.endsWith("/fullstats")) {
      statsRequests.push(url.searchParams.get("advertIds"));
      return Response.json({ rows: [{ advertId: 1, date: days[0], nmId: 1, views: 10, mainPageImpressions: 2 }] });
    }
    return new Response(null, { status: 404 });
  });

  const paused = await syncMarketplaceData("wildberries", { token: "fake" }, seller);
  assert.deepEqual(statsRequests, []);
  assert.equal(paused.capabilityStatus.advertising.placementCoverage.pending, 2);
  assert.equal(paused.campaigns[0].spend, 30);

  const ready = { ...seller, advertisingScan: { ...paused.advertisingScan, retryAt: Date.now() - 1 } };
  const refreshed = await syncMarketplaceData("wildberries", { token: "fake" }, ready);
  assert.deepEqual(statsRequests, ["1,2"]);
  assert.equal(refreshed.campaigns[0].homePageSharePercent, 20);
  assert.equal(refreshed.campaigns[0].spend, 30);
  assert.equal(refreshed.campaigns[1].spend, 20);
  assert.equal(refreshed.campaigns[1].homePageSharePercent, undefined);
  assert.deepEqual(refreshed.capabilityStatus.advertising.placementCoverage,
    { pending: 0, unavailable: 1, withoutBreakdown: 1, nextRequestAt: null });
  await syncMarketplaceData("wildberries", { token: "fake" }, { ...seller, advertisingScan: refreshed.advertisingScan });
  assert.deepEqual(statsRequests, ["1,2"]);
});

test("реклама WB после полуночи МСК обновляет дневные расходы отдельно от периода", async (t) => {
  const now = new Date("2026-12-17T21:10:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const [current, previous] = closedDays();
  assert.deepEqual([current, previous], ["2026-12-17", "2026-12-16"]);
  const seller = account("wb-midnight");
  const oldEntry = { spend: 10, placementCodes: [], dayFacts: { [previous]: { spend: 2 } } };
  const period = { start: "2026-11-18", end: "2026-12-17" };
  seller.advertisingScan = { ...period, placementsKey: "[]", days: [previous, shiftDay(previous, -1)],
    entries: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [String(i + 1), oldEntry])),
    pending: true, complete: false, retryAt: Date.now() + 60_000 };

  const requests = [];
  t.mock.method(globalThis, "fetch", async (value) => {
    const url = new URL(value);
    if (url.pathname.endsWith("/adverts")) {
      return Response.json({ adverts: Array.from({ length: 52 }, (_, i) => ({ advertId: i + 1, status: 9 })) });
    }
    if (!url.pathname.endsWith("/fullstats")) return new Response(null, { status: 404 });
    const ids = url.searchParams.get("advertIds").split(",");
    requests.push({ ids, start: url.searchParams.get("beginDate"), end: url.searchParams.get("endDate") });
    if (requests.length === 1) return Response.json({}, { status: 429, headers: { "X-Ratelimit-Retry": "60" } });
    return Response.json({ rows: ids.filter((id) => id !== "1").map((advertId) => ({ advertId, date: current, nmId: 3, sum: 3, views: 30 })) });
  });
  const sync = (data) => syncMarketplaceData("wildberries", { token: "fake" },
    data ? { ...seller, advertisingScan: data.advertisingScan } : seller);
  const blocked = await sync();
  assert.equal(requests.length, 0);
  assert.equal(blocked.advertisingScan.dailyRefresh.pending, true);
  assert.equal(blocked.monitoringDays[current].advertisingPartial, null);
  t.mock.timers.tick(61_000);
  const throttled = await sync(blocked);
  assert.equal(throttled.advertisingScan.retryAt, Date.now() + 60_000);
  assert.deepEqual(throttled.advertisingScan.dailyRefresh.checked, []);
  const stillBlocked = await sync(throttled);
  assert.equal(requests.length, 1);

  t.mock.timers.tick(61_000);
  const partial = await sync(stillBlocked);
  assert.deepEqual(requests[1], requests[0]);
  assert.equal(requests[1].ids.length, 50);
  assert.equal(requests[1].start, previous);
  assert.equal(requests[1].end, current);
  assert.equal(partial.advertisingScan.start, period.start);
  assert.equal(partial.advertisingScan.entries[1].spend, 10);
  assert.deepEqual(partial.monitoringDays[current].advertisingPartial, { sum: 147, confirmed: 49, campaigns: 52 });

  const continued = await sync(partial);
  assert.equal(requests[2].ids.length, 1);
  assert.equal(continued.advertisingScan.dailyRefresh.pending, false);
  const finished = await sync(continued);
  assert.deepEqual(requests[3], { ids: ["52"], ...period });
  assert.equal(finished.advertisingScan.entries[1].spend, 10);
  assert.deepEqual(finished.monitoringDays[current].advertisingPartial, { sum: 153, confirmed: 51, campaigns: 52 });
  assert.equal(finished.monitoringDays[current].advertising, null);
});

test("MarketOps запускает bridge через GitHub Actions", async (t) => {
  const bridge = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.github.com/repos/lievs/MarketOps/actions/workflows/telegram-bridge.yml/dispatches");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, "Bearer test-token");
    assert.deepEqual(JSON.parse(options.body), { ref: "master" });
    return new Response(null, { status: 204 });
  });
  await dispatchTelegramBridge("test-token");
  assert.equal(bridge.mock.callCount(), 1);
});

test("импорт фактов ограничен кабинетом и завершённой датой, поддерживает убыток и явный ноль", () => {
  const item = { accountId: "a", sku: "SKU", nmId: "12" };
  const patch = importMonitoringFacts(account("a"), [item], [{ date: day, sku: "SKU", "маржа руб": "-500,5", "корзины": "0" }], now);
  assert.equal(patch[day].manual.byProduct["12"].marginRub, -500.5);
  assert.equal(patch[day].manual.byProduct["12"].carts, 0);
  assert.throws(() => importMonitoringFacts(account("b"), [item], [{ date: day, sku: "SKU", carts: 0 }], now), /выбранном кабинете/);
  assert.throws(() => importMonitoringFacts(account("a"), [item], [{ date: "2026-12-17", sku: "SKU", carts: 0 }], now), /завершённый/);
});

test("рассылка подтверждает каждую часть и не ставит повторную дневную сводку или отправленный сигнал", () => {
  const empty = { advertising: [], lowStock: [], competitors: [], excess: [] };
  const state = { connections: [account("a")], notifications: { dailyReportEnabled: true, dailyReportTime: "01:00" } };
  assert.equal(dailyReportDue(state.notifications, now), true);
  assert.equal(dailyReportDue({ ...state.notifications, dailyReportTime: "09:00" }, now), false);
  const job = nextTelegramJob(state, empty, now);
  assert.equal(job.kind, "daily");
  state.notifications.deliveryJob = { ...job, messages: ["one", "two"] };
  assert.equal(acknowledgeTelegramPage(state.notifications, job.id, 1, now), null);
  Object.assign(state.notifications, acknowledgeTelegramPage(state.notifications, job.id, 0, now));
  assert.equal(state.notifications.lastDailySentAt, undefined);
  assert.equal(nextTelegramJob(state, empty, now).index, 1);
  Object.assign(state.notifications, acknowledgeTelegramPage(state.notifications, job.id, 1, now));
  assert.equal(nextTelegramJob(state, empty, now), null);
  const alerts = { ...empty, lowStock: [{ key: "stock_A", type: "low-stock", name: "SKU" }] };
  state.notifications.deliveryJob = nextTelegramJob(state, alerts, now);
  Object.assign(state.notifications, acknowledgeTelegramPage(state.notifications, state.notifications.deliveryJob.id, 0, now));
  assert.equal(nextTelegramJob(state, alerts, now), null);
  const pages = telegramMessages("📈".repeat(6000));
  assert.ok(pages.length > 1);
  assert.ok(pages.every((text) => text.length < 4096 && text.isWellFormed()));
});

test("ручной отчёт через bridge ставится в очередь и помечается доставленным", () => {
  const state = {
    connections: [account("a")],
    notifications: {
      manualReportRequest: { id: "manual-1", status: "queued" },
      reportSections: ["summary", "kpis"]
    }
  };
  const job = nextTelegramJob(state, { advertising: [], lowStock: [], competitors: [] }, new Date("2026-12-17T10:00:00Z"));
  assert.equal(job.kind, "manual");
  assert.equal(job.id, "manual-1");
  const patch = acknowledgeTelegramPage({ ...state.notifications, deliveryJob: job }, job.id, 0, new Date("2026-12-17T10:01:00Z"));
  assert.equal(patch.manualReportRequest.status, "sent");
  assert.equal(patch.deliveryJob, null);
});

test("журнал сравнивает полные дни и цены конкурентов переживают пропущенный ответ", () => {
  const item = { entityType: "product", entityId: "X", at: "2026-12-16T06:00:00.000Z" };
  const result = analyzeJournalEntry(account("a", {
    "2026-12-15": { orders: { byProduct: { X: { orders: 20 } } } },
    "2026-12-17": { orders: { byProduct: { X: { orders: 40 } } } }
  }), item);
  assert.equal(result.change, 100);
  const comparison = compareCompetitor({ observations: [{ price: 100 }, { price: null }] }, { price: 120 });
  assert.ok(comparison.reasons.includes("цена: 100 → 120"));
});

test("конкурент WB: цена без кошелька берётся из карточки и сравнивается с той же ценой", async (t) => {
  const tracker = { url: "https://www.wildberries.ru/catalog/223878041/detail.aspx", currentPrice: 1786 };
  const ambiguousPrice = '<script type="application/ld+json">{"@type":"Product","offers":{"price":1786}}</script>' +
    '<button data-testid="product-price-wallet"><h3>1&nbsp;786&nbsp;₽</h3></button>';
  let html = `${ambiguousPrice}<ins class="price" data-testid="product-price-final">1&nbsp;842&nbsp;₽</ins>`;
  let status = 200;
  t.mock.method(globalThis, "fetch", async () => new Response(html, { status }));
  const current = await collectCompetitorObservation(tracker);
  assert.equal(current.price, 1842);
  assert.equal(compareCompetitor({ ...tracker, observations: [{ price: 1786, fingerprint: "old" }] }, current).changed, false);
  assert.ok(compareCompetitor({ ...tracker, observations: [{ ...current, price: 1800 }, { ...current, price: null }] }, current)
    .reasons.includes("цена: 1800 → 1842"));

  html = ambiguousPrice;
  assert.equal((await collectCompetitorObservation(tracker)).price, null);
  assert.equal((await collectCompetitorObservation({ url: "https://www.ozon.ru/product/example/" })).price, 1786);
  status = 498;
  await assert.rejects(collectCompetitorObservation(tracker), /HTTP 498/);
});

test("избыточный сток WB включает возвраты и не учитывает ожидаемые выкупы", () => {
  const product = { marketplace: "wildberries", accountId: "a", sku: "SKU", stockObserved: true,
    stock: 100, stockToClient: 100, stockFromClient: 20, stockBuyoutPercent: 40, stockSales30d: 60 };
  const state = { connections: [account("a")], products: [product], campaigns: [] };
  const alerts = buildMonitoringAlerts(state, analyzeState(state));
  assert.equal(alerts.excess.length, 1);
  assert.equal(alerts.excess[0].expectedReturns, 80);
  assert.equal(alerts.excess[0].projectedStock, 180);
  assert.equal(alerts.excess[0].coverageDays, 90);
  assert.equal(alerts.excess[0].excessUnits, 60);
  assert.equal(projectedStock({ ...product, stockBuyoutPercent: 100 }).projectedStock, 120);
  assert.equal(projectedStock({ ...product, stockBuyoutPercent: 0 }).projectedStock, 220);
  const incomplete = projectedStock({ ...product, stockBuyoutPercent: null });
  assert.equal(incomplete.projectedStock, null);
  assert.equal(incomplete.lowerBound, 120);
  assert.equal(incomplete.stockBasis, "minimum");
});

test("возвраты могут создать избыточный сток при нулевом остатке", () => {
  const product = { marketplace: "wildberries", accountId: "a", sku: "SKU", stockObserved: true,
    stock: 0, stockToClient: 100, stockFromClient: 40, stockBuyoutPercent: 40, stockSales30d: 0 };
  const state = { connections: [account("a")], products: [product], campaigns: [] };
  const alerts = buildMonitoringAlerts(state, analyzeState(state));
  assert.equal(alerts.excess[0].projectedStock, 100);
  assert.equal(alerts.excess[0].coverageDays, null);
  assert.equal(alerts.excess[0].excessUnits, 100);
  assert.equal(alerts.lowStock.length, 1);
});
