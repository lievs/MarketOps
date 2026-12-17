import test from "node:test";
import assert from "node:assert/strict";
import { importProductRows } from "../src/importer.mjs";
import { buildOverview } from "../src/overview.mjs";

function cabinet(id, { date = "2026-12-17T13:00:00Z", complete = true, marketplace = "wildberries" } = {}) {
  return {
    id, marketplace, enabled: true, dataMode: "api", status: "connected", lastSyncAt: date,
    capabilityStatus: {
      products: { state: "ok" },
      orders: { state: "ok", overviewComplete: true, updatedAt: date },
      advertising: { state: "ok", overviewComplete: complete }
    }
  };
}

test("сводка группирует одинаковые артикулы по кабинету и взвешивает ДРР по выручке", () => {
  const state = {
    connections: [cabinet("first"), cabinet("second"), { id: "demo", enabled: true, dataMode: "demo" }],
    products: [
      { accountId: "first", sku: "sku", current: { orders: 3, revenue: 100 } },
      { accountId: "second", sku: "sku", current: { orders: 5, revenue: 900 } },
      { accountId: "demo", sku: "sku", current: { orders: 100, revenue: 1000 } }
    ],
    campaigns: [{ accountId: "first", spend: 30 }, { accountId: "second", spend: 20 }]
  };
  const { accounts, totals } = buildOverview(state);
  assert.equal(accounts[0].metrics.drr, 30);
  assert.equal(accounts[1].metrics.orders, 5);
  assert.equal(accounts[2].included, false);
  assert.equal(totals.orders, 8);
  assert.equal(totals.drr, 5);
  assert.equal(totals.ordersRevenue, null);
  assert.equal(totals.previousOrders, null);
});

test("сводка не выдаёт неполный расход за ноль и не объединяет срезы за разные даты", () => {
  const state = {
    connections: [cabinet("first", { complete: false }), cabinet("second", { date: "2026-12-16T13:00:00Z" })],
    products: [
      { accountId: "first", current: { orders: 0, revenue: 100 } },
      { accountId: "second", current: { orders: 1, revenue: 100 } }
    ],
    campaigns: [{ accountId: "first", spend: 10 }]
  };
  const { accounts, totals, comparable } = buildOverview(state);
  assert.equal(accounts[0].metrics.orders, 0);
  assert.equal(accounts[0].metrics.adSpend, null);
  assert.equal(accounts[0].metrics.drr, null);
  assert.equal(accounts[1].metrics.adSpend, 0);
  assert.equal(comparable, false);
  assert.equal(totals.orders, null);
});

test("импорт сохраняет фактическую сумму заказов и отличает ноль от пустой ячейки", () => {
  const state = importProductRows([{ Артикул: "SKU", Заказы: 0, "Сумма заказов": "1 234,50 ₽", Выручка: "" }], { meta: {} });
  const { totals } = buildOverview(state);
  assert.equal(totals.orders, 0);
  assert.equal(totals.ordersRevenue, 1234.5);
  assert.equal(totals.revenue, null);
  assert.equal(totals.adSpend, null);
});

test("цена корзины WB использует общий расход и число рекламных добавлений", () => {
  const state = {
    connections: [cabinet("wb1"), cabinet("wb2"), cabinet("ozon", { marketplace: "ozon" })],
    campaigns: [
      { accountId: "wb1", wbStatus: 9, spend: 30, carts: 1 },
      { accountId: "wb1", wbStatus: 4, spend: null, carts: null },
      { accountId: "wb2", wbStatus: 11, spend: 20, carts: 4 },
      { accountId: "ozon", spend: 1000 }
    ]
  };
  const { accounts, totals } = buildOverview(state);
  assert.equal(accounts[0].metrics.basketPrice, 30);
  assert.equal(accounts[1].metrics.basketPrice, 5);
  assert.equal(accounts[2].metrics.basketPrice, null);
  assert.equal(totals.adSpend, 1050);
  assert.equal(totals.advertisingCarts, 5);
  assert.equal(totals.basketPrice, 10);
});

test("сводка WB берёт рубли из воронки и взвешивает долю главной по показам", () => {
  const connection = cabinet("wb");
  connection.capabilityStatus.overviewOrders = { state: "ok", overviewOrders: {
    end: "2026-12-17", orders: 10, ordersRevenue: 1500, previousOrders: 8
  }};
  const state = { connections: [connection], products: [
    { accountId: "wb", current: { orders: 8, ordersRevenue: null } }
  ], campaigns: [
    { accountId: "wb", spend: 50, carts: 5, impressions: 10, mainPageImpressions: 4 },
    { accountId: "wb", spend: 100, carts: 5, impressions: 90, mainPageImpressions: 6 }
  ] };
  const { totals } = buildOverview(state);
  assert.equal(totals.orders, 10);
  assert.equal(totals.ordersRevenue, 1500);
  assert.equal(totals.basketPrice, 15);
  assert.equal(totals.homePageSharePercent, 10);
  delete state.campaigns[1].mainPageImpressions;
  assert.equal(buildOverview(state).totals.homePageSharePercent, null);
});

test("цена корзины сохраняет пропуски и не смешивает рекламные окна", () => {
  const state = {
    connections: [cabinet("wb1"), cabinet("wb2")],
    campaigns: [{ accountId: "wb1", spend: 30 }, { accountId: "wb2", spend: 50, carts: 0 }]
  };
  let overview = buildOverview(state);
  assert.equal(overview.accounts[0].metrics.advertisingCarts, null);
  assert.equal(overview.accounts[1].metrics.advertisingCarts, 0);
  assert.equal(overview.accounts[1].metrics.basketPrice, null);
  assert.equal(overview.totals.basketPrice, null);

  state.campaigns[0].carts = 3;
  state.connections[0].advertisingScan = { start: "2026-11-17", end: "2026-12-16" };
  state.connections[1].advertisingScan = { start: "2026-11-18", end: "2026-12-17" };
  overview = buildOverview(state);
  assert.equal(overview.accounts[0].metrics.basketPrice, 10);
  assert.equal(overview.totals.basketPrice, null);
});
