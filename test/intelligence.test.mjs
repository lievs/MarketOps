import test from "node:test";
import assert from "node:assert/strict";
import { createDemoState } from "../src/demo-data.mjs";
import { analyzeState } from "../src/analytics.mjs";
import { buildAgentView, ensureAgents } from "../src/agents.mjs";
import { buildIntelligence, enrichAgents, userCan } from "../src/intelligence.mjs";
import { executeAction, previewExecution, rollbackExecution } from "../src/executor.mjs";

function completeState() {
  const state = ensureAgents(createDemoState());
  state.economics = { commissionRate: 18, logisticsPerSale: 110, storagePerUnit: 4, taxRate: 6, otherCostRate: 1.5 };
  state.executionPolicy = { enabled: true, requireApproval: true };
  state.users = [{ id: "owner", name: "Владелец", role: "owner", active: true }];
  state.activeUserId = "owner";
  return state;
}

test("строит прибыль, прогноз поставок и ежедневный отчёт", () => {
  const state = completeState();
  const analysis = analyzeState(state);
  const intelligence = buildIntelligence(state, analysis);
  assert.equal(intelligence.profitability.products.length, state.products.length);
  assert.ok(Number.isFinite(intelligence.profitability.totals.profit));
  assert.equal(intelligence.supplyPlan.rows.length, state.products.length);
  assert.ok(intelligence.supplyPlan.summary.recommendedUnits > 0);
  assert.ok(intelligence.dailyBrief.highlights.length >= 5);
  assert.ok(intelligence.dailyBrief.kpis.some((item) => item.id === "orders-units"));
  assert.ok(intelligence.dailyBrief.categories.length > 0);
  assert.ok(Array.isArray(intelligence.dailyBrief.excessStock));
  assert.ok(intelligence.contentAudit.rows.every((row) => row.checks.length >= 10));
  assert.ok(intelligence.contentAudit.rows.some((row) => row.primaryIssue?.problem));
  assert.ok(intelligence.contentAudit.rows.flatMap((row) => row.issues).every((issue) => issue.evidence && issue.recommendation && issue.verification));
});

test("не придумывает склады и честно отмечает недоступные контентные поля", () => {
  const state = completeState();
  state.products[0] = { ...state.products[0], warehouses: [], content: { source: "api" } };
  const intelligence = buildIntelligence(state, analyzeState(state));
  const supply = intelligence.supplyPlan.rows.find((row) => row.accountId === state.products[0].accountId && row.sku === state.products[0].sku);
  const content = intelligence.contentAudit.rows.find((row) => row.accountId === state.products[0].accountId && row.sku === state.products[0].sku);
  assert.equal(supply.warehouseDataQuality, "unknown");
  assert.equal(supply.warehouses[0].name, "Без детализации по складам");
  assert.ok(content.unknown.some((item) => item.id === "photos"));
  assert.match(content.unknown.find((item) => item.id === "photos").evidence, /не передал/i);
});

test("агенты раскрывают задачи, шаги и предложения", () => {
  const state = completeState();
  const analysis = analyzeState(state);
  const intelligence = buildIntelligence(state, analysis);
  const agents = enrichAgents(buildAgentView(state, analysis), { analysis, ...intelligence });
  assert.equal(agents.length, 10);
  assert.ok(agents.some((agent) => agent.tasks.length > 0));
  assert.ok(agents.every((agent) => agent.proposals.length > 0));
  assert.ok(agents.find((agent) => agent.id === "product-analyst").proposals.some((item) => /ниш/i.test(item.title)));
  assert.match(agents.find((agent) => agent.id === "cabinet-controller").currentSituation, /активных РК/i);
  assert.ok(agents.flatMap((agent) => agent.tasks).every((task) => task.steps.length >= 3));
});

test("исполнитель соблюдает политику и поддерживает откат демо-операции", async () => {
  const state = completeState();
  const action = analyzeState(state).actions.find((item) => item.operation.scope === "external" && item.marketplace === "wildberries");
  const connection = state.connections.find((item) => item.id === action.accountId);
  const preview = previewExecution(action, connection, state.executionPolicy);
  assert.equal(preview.ready, true);
  const execution = await executeAction({ action, connection, credentials: null, policy: state.executionPolicy });
  assert.equal(execution.result.type, "simulated_external");
  const rollback = await rollbackExecution({ execution: { rollback: execution.rollback }, credentials: null });
  assert.equal(rollback.state, "restored");
  assert.equal(userCan(state, "execute"), true);
});

test("рекламный адаптер распознаёт согласованную операцию Ozon", () => {
  const action = { marketplace: "ozon", operation: { type: "pause_campaign", scope: "external", reversible: true } };
  const preview = previewExecution(action, { dataMode: "api" }, { enabled: true, allowedOperations: ["pause_campaign"] });
  assert.equal(preview.supported, true);
  assert.equal(preview.ready, true);
  const blocked = previewExecution(action, { dataMode: "api" }, { enabled: true, allowedOperations: [] });
  assert.equal(blocked.ready, false);
  assert.match(blocked.blockers.join(" "), /белый список/i);
});
