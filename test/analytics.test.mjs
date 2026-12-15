import test from "node:test";
import assert from "node:assert/strict";
import { analyzeState } from "../src/analytics.mjs";
import { createDemoState } from "../src/demo-data.mjs";
import { importProductRows } from "../src/importer.mjs";
import { ensureAgents, buildAgentView } from "../src/agents.mjs";

test("рассчитывает итоговые показатели демо-кабинета", () => {
  const result = analyzeState(createDemoState());
  assert.equal(result.summary.revenue, 1853640);
  assert.equal(result.summary.sales, 836);
  assert.equal(result.marketplaceSummary.length, 2);
  assert.ok(result.summary.activeActions > 0);
  assert.ok(result.summary.urgentActions > 0);
});

test("выявляет риск дефицита и сохраняет статус действия", () => {
  const state = createDemoState();
  let result = analyzeState(state);
  const action = result.actions.find((item) => item.id === "stockout:wildberries-WB-1002");
  assert.ok(action);
  state.actionStatuses[action.id] = "approved";
  result = analyzeState(state);
  assert.equal(result.actions.find((item) => item.id === action.id).status, "approved");
});

test("импортирует русские заголовки CSV после клиентского разбора", () => {
  const state = importProductRows([
    { "Артикул продавца": "SKU-1", "Название": "Тест", "Остаток": "15", "Продажи": "30", "Выручка": "45 000" }
  ], createDemoState(), { marketplace: "ozon", accountId: "import-ozon" });
  const imported = state.products.find((product) => product.sku === "SKU-1");
  assert.equal(imported.current.revenue, 45000);
  assert.equal(imported.marketplace, "ozon");
});

test("формирует десять цифровых сотрудников с текущими комментариями", () => {
  const state = ensureAgents(createDemoState());
  const agents = buildAgentView(state, analyzeState(state));
  assert.equal(agents.length, 10);
  assert.ok(agents.every((agent) => agent.currentSituation.length > 20));
  assert.equal(agents.find((agent) => agent.id === "sales-analyst").enabled, true);
  assert.equal(agents.find((agent) => agent.id === "product-analyst").enabled, true);
  assert.match(agents.find((agent) => agent.id === "product-analyst").currentSituation, /Три ведущих товара/);
});
