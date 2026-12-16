import test from "node:test";
import assert from "node:assert/strict";
import { compareReconciliationMonths } from "../src/reconciliation.mjs";

test("сравнивает продажи акта и финансового отчёта WB по месяцу", () => {
  const result = compareReconciliationMonths(
    [{ month: "2026-01", sales: 1000, debit: 1200, credit: 300 }],
    [{ month: "2026-01", sales: 980, payouts: 700 }]
  );
  assert.equal(result[0].difference, 20);
  assert.equal(result[0].status, "difference");
  assert.equal(result[0].comparedMetric, "sales");
});

test("помечает месяц без ответа WB API как неполный", () => {
  const result = compareReconciliationMonths([{ month: "2026-02", sales: 100 }], []);
  assert.equal(result[0].status, "api_missing");
  assert.equal(result[0].difference, null);
});
