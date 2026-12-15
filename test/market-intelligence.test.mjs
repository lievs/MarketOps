import test from "node:test";
import assert from "node:assert/strict";
import { createDemoState } from "../src/demo-data.mjs";
import { buildMarketRadar, calculateOpportunityScenario } from "../src/market-intelligence.mjs";
import { importMarketRows } from "../src/market-importer.mjs";

test("радар ранжирует ниши и явно маркирует происхождение данных", () => {
  const radar = buildMarketRadar(createDemoState());
  assert.equal(radar.sourceMode, "demo");
  assert.equal(radar.opportunities.length, 5);
  assert.ok(radar.summary.priority > 0);
  assert.ok(radar.opportunities.every((item) => Number.isInteger(item.score) && item.score >= 0 && item.score <= 100));
  assert.ok(radar.opportunities.every((item) => item.evidence.some((evidence) => evidence.type === "estimated")));
  assert.match(radar.notice, /демонстрационные/i);
  assert.equal(radar.dataQuality.sources.length, 3);
  assert.ok(radar.assortment.products > 0);
  assert.ok(radar.opportunities.every((item) => ["all", "adjacent", "fit"].every((mode) => Number.isInteger(item.modeScores[mode]))));
  assert.ok(radar.opportunities.every((item) => ["all", "adjacent", "fit"].every((mode) => typeof item.modeEligibility[mode] === "boolean")));
  assert.ok(radar.opportunities.every((item) => item.businessFit.checks.length >= 5));
});

test("три режима радара используют рынок, ассортимент и ограничения бизнеса", () => {
  const state = createDemoState();
  state.marketResearch.candidates.push({ ...state.marketResearch.candidates[0], id: "market-unrelated", name: "Игровая мышь", category: "Электроника", keyword: "игровая мышь" });
  state.marketProfile = { ...state.marketProfile, availableBudget: 100000, maxLaunchBudget: 120000, targetMarginPercent: 25 };
  const radar = buildMarketRadar(state);
  assert.ok(radar.summary.modes.all.topScore > 0);
  assert.ok(radar.summary.modes.adjacent.topScore > 0);
  assert.ok(radar.summary.modes.fit.priority <= radar.summary.modes.all.priority);
  assert.ok(radar.summary.modes.adjacent.total < radar.summary.modes.all.total);
  assert.ok(radar.opportunities.filter((item) => item.modeEligibility.adjacent).every((item) => ["core_extension", "adjacent"].includes(item.affinity.role)));
  assert.ok(radar.opportunities.some((item) => item.businessFit.blockers.length > 0));
});

test("импорт рыночных срезов валидирует источник и нормализует показатели", () => {
  const rows = importMarketRows([{ Площадка: "Wildberries", Название: "Органайзер тест", Категория: "Хранение и порядок", "Спрос в месяц": "12 500", "Средняя цена": "1 990", Себестоимость: "650", Уверенность: "74" }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].marketplace, "wildberries");
  assert.equal(rows[0].monthlyDemandUnits, 12500);
  assert.equal(rows[0].sourceMode, "external-import");
  assert.throws(() => importMarketRows([{ Площадка: "WB", Название: "Без спроса", Цена: 1000 }]), /нужны площадка/i);
});

test("рабочий кабинет не сравнивается с демонстрационными нишами", () => {
  const state = createDemoState();
  state.connections[0].dataMode = "api";
  const radar = buildMarketRadar(state);
  assert.equal(radar.sourceMode, "empty");
  assert.equal(radar.opportunities.length, 0);
  assert.equal(radar.summary.excludedDemo, state.marketResearch.candidates.length);
  assert.match(radar.notice, /Seller API/i);
});

test("новая категория одежды считается смежной действующему направлению", () => {
  const state = createDemoState();
  state.products = [{ ...state.products[0], name: "Свитер женский", content: { category: "Свитеры" } }];
  state.marketResearch.candidates = [{ ...state.marketResearch.candidates[0], id: "dress", name: "Платье женское", category: "Платья", keyword: "платье женское" }];
  const opportunity = buildMarketRadar(state).opportunities[0];
  assert.equal(opportunity.affinity.role, "adjacent");
  assert.equal(opportunity.modeEligibility.adjacent, true);
  assert.match(opportunity.affinity.reason, /Одежда/i);
});

test("симулятор пересчитывает прибыль, окупаемость и точку безубыточности", () => {
  const candidate = createDemoState().marketResearch.candidates[0];
  const base = calculateOpportunityScenario(candidate, {}, { taxRate: 6 });
  const optimistic = calculateOpportunityScenario(candidate, { price: candidate.price * 1.1, attainableSharePercent: 3 }, { taxRate: 6 });
  assert.ok(base.units > 0);
  assert.ok(Number.isFinite(base.monthlyProfit));
  assert.ok(base.breakEvenUnits > 0);
  assert.ok(optimistic.revenue > base.revenue);
  assert.ok(optimistic.monthlyProfit > base.monthlyProfit);
});

test("переданная гипотеза отображается на этапе проверки", () => {
  const state = createDemoState();
  state.marketHypotheses.push({ id: "hypothesis-1", candidateId: "market-001", status: "validation" });
  const radar = buildMarketRadar(state);
  assert.equal(radar.opportunities.find((item) => item.id === "market-001").stage, "validation");
  assert.equal(radar.summary.inValidation, 1);
});
