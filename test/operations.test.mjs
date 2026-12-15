import test from "node:test";
import assert from "node:assert/strict";
import { createDemoState } from "../src/demo-data.mjs";
import { analyzeState } from "../src/analytics.mjs";
import { buildDailySnapshot, buildOperationsView } from "../src/operations.mjs";

test("операционный контур сохраняет дневной срез и сравнивает его с предыдущим", () => {
  const state = createDemoState();
  const analysis = analyzeState(state);
  const first = buildDailySnapshot(state, analysis, new Date("2026-12-14T10:00:00Z"));
  const second = buildDailySnapshot(state, analysis, new Date("2026-12-15T10:00:00Z"));
  state.dailySnapshots = [second, first];
  const view = buildOperationsView(state, analysis);
  assert.equal(view.dailySnapshots.length, 2);
  assert.ok(view.comparison);
  assert.ok(view.comparison.current.summary.revenue > 0);
});

test("операционный контур считает просроченные наблюдения и рекомендации без автосогласования", () => {
  const state = createDemoState();
  state.competitorTrackers = [{ id: "c1", name: "Конкурент", enabled: true, lastCheckedAt: "2020-01-01T00:00:00Z", checkIntervalHours: 24 }];
  state.productLaunches = [{ id: "l1", name: "Тест", status: "at-risk" }];
  state.complianceDocuments = [{ id: "d1", title: "Сертификат", expiresAt: "2020-01-01" }];
  const view = buildOperationsView(state, analyzeState(state));
  assert.equal(view.alerts.staleCompetitors, 1);
  assert.equal(view.alerts.launchesAtRisk, 1);
  assert.equal(view.alerts.expiringDocuments, 1);
  assert.equal(view.recommendationStats.approved, 0);
});
