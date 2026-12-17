import test from "node:test";
import assert from "node:assert/strict";
import { abcReportCsv, buildAbcReport, classifyAbc } from "../src/abc-report.mjs";

test("ABC включает товар, который пересёк порог, в завершаемую группу", () => {
  const { rows, totalRevenue } = classifyAbc([90, 6, 4, 0, -2, null].map((revenue, sku) => ({ revenue, sku })));
  assert.deepEqual(rows.map((row) => row.group), ["A", "B", "C", "C", null, null]);
  assert.deepEqual(rows.map((row) => row.cumulativePercent), [90, 96, 100, 100, null, null]);
  assert.equal(totalRevenue, 100);
  assert.deepEqual(classifyAbc([{ revenue: 80 }, { revenue: 15 }, { revenue: 5 }]).rows.map((row) => row.group), ["A", "B", "C"]);
});

test("ABC пересчитывается внутри категории, а фильтры группы и поиска сохраняют исходные доли", () => {
  const account = { id: "wb", label: "Магазин", marketplace: "wildberries", enabled: true, dataMode: "api",
    lastSyncAt: "2026-12-17T10:00:00Z", capabilityStatus: { orders: { state: "ok" }, products: { state: "ok" } } };
  const products = [
    { accountId: "wb", sku: "100", category: "Обувь", current: { revenue: 90 } },
    { accountId: "wb", sku: "101", category: "Обувь", current: { revenue: 10 } },
    { accountId: "wb", sku: "102", category: "Одежда", current: { revenue: 900 } },
    { accountId: "demo", sku: "100", category: "Обувь", current: { revenue: 9999 } }
  ];
  const state = { connections: [account, { id: "demo", enabled: true, dataMode: "demo" }], products };
  const report = buildAbcReport(state, { category: "Обувь", group: "B", query: "101" });
  assert.deepEqual(report.accounts.map((item) => item.id), ["wb"]);
  assert.equal(report.totalRevenue, 100);
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].sharePercent, 10);
  account.capabilityStatus.orders.state = "unavailable";
  assert.equal(buildAbcReport(state).unclassified, 3);
  assert.equal(buildAbcReport(state).rows[0].revenue, null);
});

test("CSV выгружает выбранные строки, пропуски и безопасный текст", () => {
  const csv = abcReportCsv({ rows: [{ sku: "=1+1", name: 'Товар;"2"', revenue: 33.25 }] });
  assert.ok(csv.startsWith("\uFEFF"));
  assert.match(csv, /Без класса.*"'=1\+1".*"Товар;""2""";33,25;;\r\n$/);
});
