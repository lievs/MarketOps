import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createDemoState } from "./demo-data.mjs";
import { ensureAgents } from "./agents.mjs";
import { analyzeState } from "./analytics.mjs";
import { buildOverview } from "./overview.mjs";
import { defaultMarketProfile } from "./market-intelligence.mjs";

function retainDailyFacts(history, incoming, days = 40) {
  const result = { ...history };
  for (const [date, values] of Object.entries(incoming || {})) {
    const verified = Object.fromEntries(Object.entries(values).filter(([, value]) => value != null));
    if (Object.keys(verified).length) result[date] = { ...result[date], ...verified };
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => b.localeCompare(a)).slice(0, days));
}

function marketSourceMode(candidates = []) {
  const modes = new Set(candidates.map((candidate) => candidate.sourceMode || "manual"));
  if (!modes.size) return "empty";
  if (modes.size > 1) return "mixed";
  return [...modes][0];
}

function removeDemoMarketLayer(state) {
  const candidates = state.marketResearch?.candidates || [];
  const demoIds = new Set(candidates.filter((candidate) => candidate.sourceMode === "demo").map((candidate) => candidate.id));
  if (!demoIds.size) return 0;
  state.marketResearch.candidates = candidates.filter((candidate) => !demoIds.has(candidate.id));
  state.marketResearch.sourceMode = marketSourceMode(state.marketResearch.candidates);
  state.marketWatchlist = (state.marketWatchlist || []).filter((id) => !demoIds.has(id));
  state.marketHypotheses = (state.marketHypotheses || []).filter((item) => !demoIds.has(item.candidateId));
  state.workItems = (state.workItems || []).filter((item) => !demoIds.has(item.payload?.candidateId));
  return demoIds.size;
}

export class JsonStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.state = null;
  }

  async init() {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      this.state = JSON.parse(await readFile(this.filePath, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
      this.state = createDemoState();
    }
    this.state.connections ||= [];
    this.state.connections = this.state.connections.map((connection) => ({
      ...connection,
      capabilityStatus: connection.capabilityStatus || Object.fromEntries((connection.capabilities || []).map((name) => [name, {
        state: "ok", message: connection.dataMode === "api" ? "Доступ будет проверен при синхронизации" : connection.dataMode === "import" ? "Импортированные данные доступны" : "Демо-данные доступны", records: 0, updatedAt: connection.lastSyncAt || null
      }]))
    }));
    this.state.activity ||= [];
    this.state.changeJournal ||= [];
    // This release is advisory-only: agents may analyse and propose, but never approve or execute actions.
    this.state.decisionMode = "advisory";
    this.state.settings = { targetDrr: 14, minCtr: 2, maxReturnRate: 16, maxStockDays: 90, salesDropThreshold: 15, maxBasketPrice: 600, maxHomePageSharePercent: 35, minStockUnits: 10, excessStockDays: 60, ...this.state.settings };
    this.state.competitorTrackers ||= [];
    this.state.competitorAlerts ||= [];
    this.state.dailySnapshots ||= [];
    this.state.productLaunches ||= [];
    this.state.suppliers ||= [];
    this.state.complianceDocuments ||= [];
    this.state.recommendationOutcomes ||= [];
    this.state.financePlan ||= { items: [], horizonDays: 90, updatedAt: null };
    this.state.readyToShip ||= [];
    this.state.stockPlanning = {
      sourceUrl: "https://docs.google.com/spreadsheets/d/1cjqGfgo-GB7NW7iHRrZdM5brolQzMQxDRQulGPZnspU/edit?gid=477161983#gid=477161983",
      sourceName: "Google Sheets · расчёт поставки WB РФ",
      syncedAt: null,
      rows: [],
      ...this.state.stockPlanning
    };
    this.state.economics = {
      commissionRate: 18, logisticsPerSale: 110, storagePerUnit: 4, taxRate: 6, otherCostRate: 1.5,
      ...this.state.economics
    };
    this.state.executionPolicy = {
      enabled: false, requireApproval: true, maxPriceChangePercent: 10, maxDailyAdSpend: 5000,
      allowedOperations: ["create_supply_plan", "create_content_task", "create_diagnostic", "create_work_item", "pause_campaign"],
      ...this.state.executionPolicy
    };
    this.state.executions ||= [];
    this.state.workItems ||= [];
    this.state.notifications = {
      telegramEnabled: false, notifyUrgent: true, dailyReportEnabled: false, dailyReportTime: "09:00", lastSentAt: null,
      lastUrgentSentAt: null, lastDailySentAt: null,
      reportPeriod: "source", lowStockThreshold: 10, notifyDrrExceeded: true, notifyLowStock: true,
      notifyCompetitorPrices: true,
      reportSections: ["summary", "kpis", "categories", "advertising", "stock", "competitors", "finance", "journal", "recommendations", "dataQuality"],
      ...this.state.notifications
    };
    this.state.users ||= [{ id: "owner", name: "Владелец", role: "owner", active: true }];
    this.state.activeUserId ||= this.state.users[0]?.id || "owner";
    this.state.savedReports ||= [];
    this.state.assistantMessages ||= [];
    this.state.reconciliationReports ||= [];
    this.state.aiSettings = { model: "gpt-6.2-astra", provider: "auto", ...this.state.aiSettings };
    this.state.marketResearch ||= createDemoState().marketResearch;
    this.state.marketResearch.candidates ||= [];
    this.state.marketResearch.candidates = this.state.marketResearch.candidates.map((candidate) => ({ history: [], observedAt: this.state.marketResearch.updatedAt, ...candidate }));
    this.state.marketResearch.updatedAt ||= new Date().toISOString();
    this.state.marketHypotheses ||= [];
    this.state.marketProfile = { ...defaultMarketProfile, ...(this.state.marketProfile || {}) };
    this.state.marketWatchlist ||= [];
    const hasWorkingConnection = this.state.connections.some((connection) => connection.enabled && ["api", "import"].includes(connection.dataMode));
    if (hasWorkingConnection) removeDemoMarketLayer(this.state);
    this.state.automation ||= {
      enabled: true,
      syncIntervalMinutes: 60,
      agentIntervalMinutes: 15,
      externalActionsEnabled: false,
      lastCycleAt: null,
      lastSyncCycleAt: null,
      lastAgentCycleAt: null,
      nextCycleAt: null
    };
    this.state.automation = {
      enabled: true, syncIntervalMinutes: 60, agentIntervalMinutes: 15,
      externalActionsEnabled: false, lastCycleAt: null, lastSyncCycleAt: null, lastAgentCycleAt: null, nextCycleAt: null,
      ...this.state.automation
    };
    this.state.products = (this.state.products || []).map((product) => ({ marketplace: product.marketplace || "wildberries", accountId: product.accountId || "legacy-wb", ...product }));
    this.state.campaigns = (this.state.campaigns || []).map((campaign) => ({ marketplace: campaign.marketplace || "wildberries", accountId: campaign.accountId || "legacy-wb", ...campaign }));
    ensureAgents(this.state);
    await this.save();
    return this.state;
  }

  get() {
    return structuredClone(this.state);
  }

  async replace(nextState) {
    this.state = ensureAgents(structuredClone(nextState));
    this.state.meta = { ...this.state.meta, updatedAt: new Date().toISOString() };
    await this.save();
    return this.get();
  }

  async updateActionStatus(actionId, status) {
    this.state.actionStatuses ||= {};
    this.state.actionStatuses[actionId] = status;
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
  }

  async updateAutomation(patch) {
    this.state.automation = { ...this.state.automation, ...patch };
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(this.state.automation);
  }

  async updateSettings(patch) {
    this.state.settings = { ...this.state.settings, ...patch };
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(this.state.settings);
  }

  async addCompetitorTracker(tracker) {
    this.state.competitorTrackers ||= [];
    this.state.competitorTrackers.unshift(tracker);
    this.state.competitorTrackers = this.state.competitorTrackers.slice(0, 200);
    await this.save();
    return structuredClone(tracker);
  }

  async updateCompetitorTracker(id, patch) {
    const tracker = (this.state.competitorTrackers || []).find((item) => item.id === id);
    if (!tracker) return null;
    Object.assign(tracker, patch);
    await this.save();
    return structuredClone(tracker);
  }

  async removeCompetitorTracker(id) {
    const before = (this.state.competitorTrackers || []).length;
    this.state.competitorTrackers = (this.state.competitorTrackers || []).filter((item) => item.id !== id);
    if (before === this.state.competitorTrackers.length) return false;
    await this.save();
    return true;
  }

  async updateEconomics(patch) {
    this.state.economics = { ...this.state.economics, ...patch };
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(this.state.economics);
  }

  async updateExecutionPolicy(patch) {
    this.state.executionPolicy = { ...this.state.executionPolicy, ...patch, requireApproval: true };
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(this.state.executionPolicy);
  }

  async updateNotifications(patch) {
    this.state.notifications = { ...this.state.notifications, ...patch };
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(this.state.notifications);
  }

  async updateMonitoringFacts(id, importer) {
    const account = this.state.connections.find((item) => item.id === id);
    if (!account) return false;
    account.monitoringDays = retainDailyFacts(account.monitoringDays, importer(account, this.state.products));
    await this.save();
    return true;
  }

  async updateAiSettings(patch) {
    this.state.aiSettings = { ...this.state.aiSettings, ...patch };
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(this.state.aiSettings);
  }

  async updateProduct(accountId, sku, patch) {
    const product = this.state.products.find((item) => item.accountId === accountId && String(item.sku) === String(sku));
    if (!product) return null;
    Object.assign(product, patch);
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(product);
  }

  async recordDailySnapshot(snapshot) {
    this.state.dailySnapshots ||= [];
    const index = this.state.dailySnapshots.findIndex((item) => item.id === snapshot.id);
    if (index >= 0) this.state.dailySnapshots[index] = snapshot;
    else this.state.dailySnapshots.unshift(snapshot);
    this.state.dailySnapshots = this.state.dailySnapshots.slice(0, 180);
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(snapshot);
  }

  async addOperationItem(collection, item) {
    this.state[collection] ||= [];
    this.state[collection].unshift(item);
    this.state[collection] = this.state[collection].slice(0, 500);
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(item);
  }

  async updateOperationItem(collection, id, patch) {
    const item = (this.state[collection] || []).find((entry) => String(entry.id) === String(id));
    if (!item) return null;
    Object.assign(item, patch, { updatedAt: new Date().toISOString() });
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(item);
  }

  async removeOperationItem(collection, id) {
    const before = (this.state[collection] || []).length;
    this.state[collection] = (this.state[collection] || []).filter((entry) => String(entry.id) !== String(id));
    if (this.state[collection].length === before) return false;
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return true;
  }

  async updateFinancePlan(plan) {
    this.state.financePlan = { ...this.state.financePlan, ...plan, updatedAt: new Date().toISOString() };
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(this.state.financePlan);
  }

  async updateStockPlanning(payload) {
    this.state.stockPlanning = { ...this.state.stockPlanning, ...payload };
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(this.state.stockPlanning);
  }

  async upsertReadyToShip(items) {
    const map = new Map((this.state.readyToShip || []).map((item) => [item.key, item]));
    for (const item of items) map.set(item.key, item);
    this.state.readyToShip = [...map.values()].sort((a, b) => String(a.readyAt || "").localeCompare(String(b.readyAt || ""))).slice(-5000);
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(this.state.readyToShip);
  }

  async addExecution(execution) {
    this.state.executions ||= [];
    this.state.executions.unshift(execution);
    this.state.executions = this.state.executions.slice(0, 200);
    await this.save();
    return structuredClone(execution);
  }

  async updateExecution(executionId, patch) {
    const execution = this.state.executions.find((item) => item.id === executionId);
    if (!execution) return null;
    Object.assign(execution, patch);
    await this.save();
    return structuredClone(execution);
  }

  async addWorkItem(workItem) {
    this.state.workItems ||= [];
    this.state.workItems.unshift(workItem);
    this.state.workItems = this.state.workItems.slice(0, 300);
    await this.save();
    return structuredClone(workItem);
  }

  async addMarketCandidate(candidate) {
    this.state.marketResearch ||= { sourceMode: "manual", updatedAt: null, candidates: [] };
    this.state.marketResearch.candidates ||= [];
    removeDemoMarketLayer(this.state);
    this.state.marketResearch.candidates.unshift(candidate);
    this.state.marketResearch.updatedAt = new Date().toISOString();
    this.state.meta.updatedAt = this.state.marketResearch.updatedAt;
    this.state.marketResearch.sourceMode = marketSourceMode(this.state.marketResearch.candidates);
    await this.save();
    return structuredClone(candidate);
  }

  async importMarketCandidates(candidates) {
    this.state.marketResearch ||= { sourceMode: "external-import", updatedAt: null, candidates: [] };
    this.state.marketResearch.candidates ||= [];
    const removedDemo = removeDemoMarketLayer(this.state);
    let created = 0;
    let updated = 0;
    for (const candidate of candidates) {
      const normalizedName = String(candidate.name || "").trim().toLowerCase();
      const existing = this.state.marketResearch.candidates.find((item) => item.marketplace === candidate.marketplace && String(item.name || "").trim().toLowerCase() === normalizedName);
      if (existing) {
        existing.history ||= [];
        existing.history.push({ observedAt: existing.observedAt || this.state.marketResearch.updatedAt, price: existing.price, monthlyDemandUnits: existing.monthlyDemandUnits, sellerCount: existing.sellerCount, medianReviews: existing.medianReviews });
        existing.history = existing.history.slice(-30);
        Object.assign(existing, candidate, { id: existing.id, history: existing.history });
        updated += 1;
      } else {
        this.state.marketResearch.candidates.unshift(candidate);
        created += 1;
      }
    }
    this.state.marketResearch.sourceMode = marketSourceMode(this.state.marketResearch.candidates);
    this.state.marketResearch.updatedAt = new Date().toISOString();
    this.state.meta.updatedAt = this.state.marketResearch.updatedAt;
    await this.save();
    return { created, updated, total: candidates.length, removedDemo };
  }

  async removeMarketDemoCandidates() {
    const removed = removeDemoMarketLayer(this.state);
    if (removed) {
      this.state.marketResearch.updatedAt = new Date().toISOString();
      this.state.meta.updatedAt = this.state.marketResearch.updatedAt;
      await this.save();
    }
    return removed;
  }

  async updateMarketProfile(patch) {
    this.state.marketProfile = { ...defaultMarketProfile, ...(this.state.marketProfile || {}), ...patch };
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(this.state.marketProfile);
  }

  async setMarketWatch(candidateId, watched) {
    this.state.marketWatchlist ||= [];
    this.state.marketWatchlist = this.state.marketWatchlist.filter((id) => id !== candidateId);
    if (watched) this.state.marketWatchlist.unshift(candidateId);
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(this.state.marketWatchlist);
  }

  async addMarketHypothesis(hypothesis) {
    this.state.marketHypotheses ||= [];
    const existing = this.state.marketHypotheses.find((item) => item.candidateId === hypothesis.candidateId && !["done", "cancelled"].includes(item.status));
    if (existing) return structuredClone(existing);
    this.state.marketHypotheses.unshift(hypothesis);
    this.state.marketHypotheses = this.state.marketHypotheses.slice(0, 200);
    await this.save();
    return structuredClone(hypothesis);
  }

  async addUser(user) {
    this.state.users.push(user);
    await this.save();
    return structuredClone(user);
  }

  async updateUser(userId, patch) {
    const user = this.state.users.find((item) => item.id === userId);
    if (!user) return null;
    Object.assign(user, patch);
    await this.save();
    return structuredClone(user);
  }

  async setActiveUser(userId) {
    if (!this.state.users.some((user) => user.id === userId && user.active !== false)) return false;
    this.state.activeUserId = userId;
    await this.save();
    return true;
  }

  async addReport(report) {
    this.state.savedReports ||= [];
    this.state.savedReports.unshift(report);
    this.state.savedReports = this.state.savedReports.slice(0, 90);
    await this.save();
    return structuredClone(report);
  }

  async addActivity(entry) {
    this.state.activity ||= [];
    this.state.activity.unshift({ id: entry.id || `${Date.now()}-${Math.random().toString(16).slice(2)}`, at: new Date().toISOString(), ...entry });
    this.state.activity = this.state.activity.slice(0, 150);
    await this.save();
  }

  async addAssistantMessage(message) {
    this.state.assistantMessages ||= [];
    this.state.assistantMessages.push({ id: `${Date.now()}-${Math.random().toString(16).slice(2)}`, at: new Date().toISOString(), ...message });
    this.state.assistantMessages = this.state.assistantMessages.slice(-40);
    await this.save();
  }

  async addReconciliationReport(report) {
    this.state.reconciliationReports ||= [];
    this.state.reconciliationReports.unshift({ id: `${Date.now()}-${Math.random().toString(16).slice(2)}`, createdAt: new Date().toISOString(), ...report });
    this.state.reconciliationReports = this.state.reconciliationReports.slice(0, 30);
    await this.save();
  }

  async resetDemo() {
    this.state = ensureAgents(createDemoState());
    this.state.economics = { commissionRate: 18, logisticsPerSale: 110, storagePerUnit: 4, taxRate: 6, otherCostRate: 1.5 };
    this.state.executionPolicy = { enabled: false, requireApproval: true, maxPriceChangePercent: 10, maxDailyAdSpend: 5000, allowedOperations: ["create_supply_plan", "create_content_task", "create_diagnostic", "create_work_item", "pause_campaign"] };
    this.state.executions = [];
    this.state.workItems = [];
    this.state.notifications = {
      telegramEnabled: false, notifyUrgent: true, dailyReportEnabled: false, dailyReportTime: "09:00",
      lastSentAt: null, lastUrgentSentAt: null, lastDailySentAt: null, reportPeriod: "source",
      lowStockThreshold: 10, notifyDrrExceeded: true, notifyLowStock: true, notifyCompetitorPrices: true,
      reportSections: ["summary", "kpis", "categories", "advertising", "stock", "competitors", "finance", "journal", "recommendations", "dataQuality"]
    };
    this.state.users = [{ id: "owner", name: "Владелец", role: "owner", active: true }, { id: "analyst", name: "Аналитик", role: "analyst", active: true }, { id: "operator", name: "Оператор", role: "operator", active: true }];
    this.state.activeUserId = "owner";
    this.state.savedReports = [];
    this.state.assistantMessages = [];
    this.state.reconciliationReports = [];
    this.state.changeJournal = [];
    this.state.competitorTrackers = [];
    this.state.connections = this.state.connections.map((connection) => ({
      ...connection,
      capabilityStatus: Object.fromEntries((connection.capabilities || []).map((name) => [name, {
        state: "ok", message: "Демо-данные доступны", records: 0, updatedAt: connection.lastSyncAt || null
      }]))
    }));
    await this.save();
    return this.get();
  }

  async updateAgent(agentId, patch) {
    const agent = this.state.agents.find((item) => item.id === agentId);
    if (!agent) return null;
    Object.assign(agent, patch);
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(agent);
  }

  async runEnabledAgents(agentId = null) {
    const now = new Date().toISOString();
    let matched = false;
    for (const agent of this.state.agents) {
      if ((agentId === null && agent.enabled) || agent.id === agentId) {
        agent.lastRunAt = now;
        agent.lastAutomationCount = 0;
        matched = true;
      }
    }
    if (matched) {
      this.state.actionStatuses ||= {};
      const analysis = analyzeState(this.state);
      for (const agent of this.state.agents) {
        // Deliberately do not approve actions here. Approval is always a human action
        // in the advisory-only release, regardless of the persisted legacy mode value.
        if (agent.enabled && (agentId === null || agent.id === agentId)) agent.lastAutomationCount = 0;
      }
      this.state.meta.updatedAt = now;
      await this.save();
    }
    return matched;
  }

  async upsertConnection(connection) {
    this.state.connections ||= [];
    const index = this.state.connections.findIndex((item) => item.id === connection.id);
    if (index >= 0) this.state.connections[index] = { ...this.state.connections[index], ...connection };
    else this.state.connections.push(connection);
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(connection);
  }

  async updateConnection(connectionId, patch) {
    const connection = (this.state.connections || []).find((item) => item.id === connectionId);
    if (!connection) return null;
    Object.assign(connection, patch);
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return structuredClone(connection);
  }

  async removeConnection(connectionId) {
    const before = (this.state.connections || []).length;
    const removedConnection = (this.state.connections || []).find((connection) => connection.id === connectionId);
    this.state.connections = (this.state.connections || []).filter((connection) => connection.id !== connectionId);
    this.state.products = (this.state.products || []).filter((product) => product.accountId !== connectionId);
    this.state.campaigns = (this.state.campaigns || []).filter((campaign) => campaign.accountId !== connectionId);
    if (this.state.connections.length === before) return false;
    if (removedConnection?.dataMode === "demo" && this.state.connections.some((connection) => connection.enabled && ["api", "import"].includes(connection.dataMode))) removeDemoMarketLayer(this.state);
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
    return true;
  }

  async replaceConnectionData(connectionId, data) {
    const observedAt = data.syncedAt || new Date().toISOString();
    const previousProducts = new Map((this.state.products || []).filter((product) => product.accountId === connectionId).map((product) => [String(product.sku), product]));
    const previousCampaigns = new Map((this.state.campaigns || []).filter((campaign) => campaign.accountId === connectionId).map((campaign) => [String(campaign.id), campaign]));
    const connection = (this.state.connections || []).find((item) => item.id === connectionId);
    if (connection?.marketplace === "wildberries" && connection.dataMode === "api" && data.capabilityStatus) {
      const next = data.capabilityStatus;
      const ordersReady = next.orders?.state === "ok" && next.products?.state === "ok";
      const adsReady = next.advertising?.overviewComplete === true;
      const snapshots = { ...connection.overviewSnapshots };
      if (!ordersReady || !adsReady) {
        const [saved] = buildOverview({
          connections: [connection], products: [...previousProducts.values()], campaigns: [...previousCampaigns.values()]
        }).accounts;
        if (!ordersReady && saved && saved.metrics.orders !== null && !saved.ordersSnapshotAt) {
          const { orders, ordersRevenue, revenue, previousOrders, previousRevenue } = saved.metrics;
          snapshots.orders = { orders, ordersRevenue, revenue, previousOrders, previousRevenue,
            at: connection.capabilityStatus.orders.updatedAt || connection.lastSyncAt, periodKey: saved.periodKey };
        }
        if (!adsReady && saved && saved.metrics.adSpend !== null && !saved.adsSnapshotAt) {
          const { adSpend, advertisingCarts, impressions, mainPageImpressions } = saved.metrics;
          snapshots.ads = { adSpend, advertisingCarts, impressions, mainPageImpressions, at: connection.capabilityStatus.advertising.updatedAt || connection.lastSyncAt,
            window: saved.basketWindow };
        }
      }
      if (ordersReady) delete snapshots.orders;
      if (adsReady) delete snapshots.ads;
      connection.overviewSnapshots = snapshots;
    }
    const changes = [];
    const record = (entityType, entityId, entityName, field, before, after, source = "marketplace-sync") => {
      if (before == null || after == null || before === "" || String(before) === String(after)) return;
      changes.push({ id: `${Date.now()}-${changes.length}`, at: observedAt, connectionId, entityType, entityId, entityName, field, before, after, source });
    };
    for (const product of data.products || []) {
      const previous = previousProducts.get(String(product.sku));
      if (!previous) continue;
      if (previous.priceObserved !== false && product.priceObserved !== false && previous.price > 0) {
        record("product", product.sku, product.name, "price", previous.price, product.price);
      }
      record("product", product.sku, product.name, "name", previous.name, product.name);
      record("product", product.sku, product.name, "photosCount", previous.content?.photosCount, product.content?.photosCount);
      record("product", product.sku, product.name, "photoSignature", previous.content?.photoSignature, product.content?.photoSignature);
      record("product", product.sku, product.name, "descriptionLength", previous.content?.descriptionLength, product.content?.descriptionLength);
    }
    for (const campaign of data.campaigns || []) {
      const previous = previousCampaigns.get(String(campaign.id));
      if (!previous) continue;
      record("campaign", campaign.id, campaign.name, "status", previous.status, campaign.status);
      record("campaign", campaign.id, campaign.name, "bid", previous.bid, campaign.bid);
      record("campaign", campaign.id, campaign.name, "basketPrice", previous.basketPrice, campaign.basketPrice);
    }
    if (changes.length) {
      this.state.changeJournal = [...changes.reverse(), ...(this.state.changeJournal || [])].slice(0, 500);
      this.state.activity ||= [];
      this.state.activity.unshift({ id: `changes-${Date.now()}`, at: observedAt, type: "execution", status: "warning", title: `Обнаружено изменений: ${changes.length}`, detail: "Цена, реклама или карточки изменились между синхронизациями; подробности сохранены в журнале изменений.", connectionId, source: "marketplace-sync" });
      this.state.activity = this.state.activity.slice(0, 150);
    }
    this.state.products = [
      ...(this.state.products || []).filter((product) => product.accountId !== connectionId),
      ...(data.products || [])
    ];
    if (Array.isArray(data.campaigns)) {
      this.state.campaigns = [
        ...(this.state.campaigns || []).filter((campaign) => campaign.accountId !== connectionId),
        ...data.campaigns
      ];
    }
    if (connection) {
      connection.capabilityStatus = data.capabilityStatus || connection.capabilityStatus || {};
      if (data.advertisingScan) connection.advertisingScan = data.advertisingScan;
      if (data.monitoringDays) connection.monitoringDays = retainDailyFacts(connection.monitoringDays, data.monitoringDays);
      if (Array.isArray(data.campaigns)) {
        const history = connection.monitoringCampaigns || {};
        connection.monitoringCampaigns = Object.fromEntries(data.campaigns.map((campaign) => [
          campaign.id, retainDailyFacts(history[campaign.id], campaign.dayFacts, 12)
        ]));
      }
      connection.finance = data.finance ?? connection.finance ?? null;
      connection.communications = data.communications ?? connection.communications ?? null;
      connection.lastSyncAt = observedAt;
    }
    this.state.meta.updatedAt = new Date().toISOString();
    await this.save();
  }

  async save() {
    const temporaryPath = `${this.filePath}.tmp`;
    const snapshot = JSON.stringify(this.state, null, 2);
    const write = (this.saveQueue || Promise.resolve()).catch(() => {}).then(async () => {
      await writeFile(temporaryPath, snapshot, "utf8");
      await rename(temporaryPath, this.filePath);
    });
    this.saveQueue = write;
    return write;
  }
}
