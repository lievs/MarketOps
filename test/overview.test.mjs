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
