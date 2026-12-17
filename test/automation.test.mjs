import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { JsonStore } from "../src/store.mjs";
import { analyzeState } from "../src/analytics.mjs";
import { buildOverview } from "../src/overview.mjs";

test("сводка сохраняет последний подтверждённый срез WB после частичного сбоя и перезапуска", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "marketops-wb-snapshot-"));
  try {
    const file = path.join(directory, "state.json");
    const store = new JsonStore(file);
    await store.init();
    const state = store.get();
    const date = "2026-12-17T12:00:00Z";
    state.connections = [{ id: "wb", marketplace: "wildberries", dataMode: "api", enabled: true, lastSyncAt: date,
      capabilityStatus: { products: { state: "ok" }, orders: { state: "ok", updatedAt: date },
        advertising: { state: "ok", overviewComplete: true, updatedAt: date } } }];
    state.products = [{ sku: "SKU", accountId: "wb", current: { orders: 5, ordersRevenue: 500, revenue: 300 } }];
    state.campaigns = [{ id: "1", accountId: "wb", spend: 30, carts: 3, impressions: 120, mainPageImpressions: 30 }];
    await store.replace(state);
    await store.replaceConnectionData("wb", {
      products: [], campaigns: [{ id: "1", accountId: "wb", spend: null }],
      capabilityStatus: { products: { state: "ok" }, orders: { state: "unavailable" },
        advertising: { state: "ok", overviewComplete: false } }
    });
    const restarted = new JsonStore(file);
    await restarted.init();
    const { accounts, totals } = buildOverview(restarted.get());
    assert.equal(accounts[0].ordersSnapshotAt, date);
    assert.equal(accounts[0].adsSnapshotAt, date);
    assert.equal(totals.orders, 5);
    assert.equal(totals.ordersRevenue, 500);
    assert.equal(totals.adSpend, 30);
    assert.equal(totals.homePageSharePercent, 25);
    assert.equal(totals.drr, null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("агент только формирует рекомендации и ничего не согласовывает сам", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "marketops-store-test-"));
  try {
    const store = new JsonStore(path.join(directory, "state.json"));
    await store.init();
    await store.updateAgent("supply-planner", { enabled: true, mode: "auto" });
    await store.runEnabledAgents("supply-planner");
    const analysis = analyzeState(store.get());
    const supplyActions = analysis.actions.filter((action) => action.ownerAgentId === "supply-planner");
    const advertisingActions = analysis.actions.filter((action) => action.ownerAgentId === "ads-operator");
    assert.ok(supplyActions.length > 0);
    assert.ok(supplyActions.every((action) => action.status === "pending"));
    assert.ok(advertisingActions.every((action) => action.status === "pending"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("расписание, журнал и диагностика модулей сохраняются", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "marketops-scheduler-test-"));
  try {
    const store = new JsonStore(path.join(directory, "state.json"));
    await store.init();
    await store.updateAutomation({ syncIntervalMinutes: 30, agentIntervalMinutes: 10 });
    await store.addActivity({ type: "system", status: "success", title: "Проверка", detail: "Цикл сохранён" });
    let state = store.get();
    assert.equal(state.automation.syncIntervalMinutes, 30);
    assert.equal(state.automation.agentIntervalMinutes, 10);
    assert.equal(state.settings.excessStockDays, 60);
    assert.equal(state.activity[0].title, "Проверка");
    await store.resetDemo();
    state = store.get();
    assert.equal(state.automation.enabled, true);
    assert.ok(state.activity.length > 0);
    assert.equal(state.connections[0].capabilityStatus.products.state, "ok");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("профиль радара, повторные срезы и список наблюдения сохраняются", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "marketops-radar-store-test-"));
  try {
    const store = new JsonStore(path.join(directory, "state.json"));
    await store.init();
    await store.updateMarketProfile({ strategy: "conservative", availableBudget: 180000, marketplaces: ["ozon"] });
    const first = { id: "external-1", marketplace: "ozon", name: "Тестовая ниша", sourceMode: "external-import", price: 1000, monthlyDemandUnits: 5000, history: [], observedAt: "2026-11-01" };
    const second = { ...first, id: "external-2", price: 1150, monthlyDemandUnits: 5600, observedAt: "2026-11-19" };
    const firstImport = await store.importMarketCandidates([first]);
    await store.importMarketCandidates([second]);
    await store.setMarketWatch("external-1", true);
    const state = store.get();
    const saved = state.marketResearch.candidates.find((item) => item.id === "external-1");
    assert.equal(state.marketProfile.strategy, "conservative");
    assert.deepEqual(state.marketProfile.marketplaces, ["ozon"]);
    assert.equal(saved.price, 1150);
    assert.equal(saved.history.length, 1);
    assert.ok(state.marketWatchlist.includes("external-1"));
    assert.ok(firstImport.removedDemo > 0);
    assert.ok(state.marketResearch.candidates.every((item) => item.sourceMode !== "demo"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("при рабочем кабинете перезапуск удаляет устаревший демо-слой радара", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "marketops-radar-migration-test-"));
  try {
    const filePath = path.join(directory, "state.json");
    const store = new JsonStore(filePath);
    await store.init();
    const state = store.get();
    state.connections[0].dataMode = "api";
    await store.replace(state);
    const restarted = new JsonStore(filePath);
    await restarted.init();
    const migrated = restarted.get();
    assert.equal(migrated.marketResearch.sourceMode, "empty");
    assert.equal(migrated.marketResearch.candidates.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("журнал фиксирует изменения цены, карточки и рекламной кампании между синхронизациями", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "marketops-journal-test-"));
  try {
    const store = new JsonStore(path.join(directory, "state.json"));
    await store.init();
    const connection = store.get().connections[0];
    const product = store.get().products.find((item) => item.accountId === connection.id);
    const campaign = store.get().campaigns.find((item) => item.accountId === connection.id);
    await store.replaceConnectionData(connection.id, {
      products: [{ ...product, price: Number(product.price) + 100, content: { ...product.content, photosCount: Number(product.content?.photosCount || 0) + 1 } }],
      campaigns: campaign ? [{ ...campaign, status: campaign.status === "active" ? "paused" : "active" }] : [],
      syncedAt: "2026-12-15T10:00:00.000Z"
    });
    const fields = store.get().changeJournal.map((item) => item.field);
    assert.ok(fields.includes("price"));
    assert.ok(fields.includes("photosCount"));
    if (campaign) assert.ok(fields.includes("status"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("хранит мониторинг конкурента и его историю цен", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "marketops-competitor-test-"));
  try {
    const store = new JsonStore(path.join(directory, "state.json"));
    await store.init();
    const tracker = await store.addCompetitorTracker({ id: "competitor-1", marketplace: "wildberries", url: "https://www.wildberries.ru/catalog/123/detail.aspx", name: "Тестовый конкурент", enabled: true, currentPrice: 1000, history: [] });
    assert.equal(store.get().competitorTrackers[0].id, tracker.id);
    await store.updateCompetitorTracker(tracker.id, { currentPrice: 1100, previousPrice: 1000, priceChangePercent: 10, status: "ok", history: [{ at: "2026-12-16T10:00:00.000Z", price: 1100 }] });
    assert.equal(store.get().competitorTrackers[0].priceChangePercent, 10);
    assert.equal((await store.removeCompetitorTracker(tracker.id)), true);
    assert.equal(store.get().competitorTrackers.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
