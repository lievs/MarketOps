import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { analyzeState } from "./analytics.mjs";
import { buildOverview } from "./overview.mjs";
import { abcReportCsv, buildAbcReport } from "./abc-report.mjs";
import { buildAgentView } from "./agents.mjs";
import { importProductRows } from "./importer.mjs";
import { JsonStore } from "./store.mjs";
import { CredentialVault } from "./vault.mjs";
import { fetchWildberriesFinanceReport, marketplaceLabel, syncMarketplaceData, testMarketplaceConnection } from "./marketplaces.mjs";
import { buildIntelligence, enrichAgents, ROLE_PERMISSIONS, userCan } from "./intelligence.mjs";
import { executeAction, previewExecution, rollbackExecution } from "./executor.mjs";
import { formatDailyBrief, sendTelegramText, testTelegram } from "./notifier.mjs";
import { analyzeJournalEntry, buildMonitoringAlerts, buildMonitoringReport, importMonitoringFacts } from "./monitoring.mjs";
import { acknowledgeTelegramPage, dispatchTelegramBridge, formatMonitoringDaily, nextTelegramJob } from "./telegram-delivery.mjs";
import { calculateOpportunityScenario } from "./market-intelligence.mjs";
import { importMarketRows } from "./market-importer.mjs";
import { analyzeAgentWithAI, askMarketplaceAssistant, DEFAULT_AI_MODEL, discoverMarketNichesWithAI, testOpenAI } from "./ai.mjs";
import { completeChatGPTSignIn, disconnectChatGPT, getChatGPTAccess, getChatGPTConnection, startChatGPTSignIn } from "./chatgpt-auth.mjs";
import { buildDailySnapshot, buildOperationsView } from "./operations.mjs";
import { browserCompetitorTargets, refreshCompetitors, saveBrowserCompetitorPrice, wbBrowserProduct } from "./competitor-monitor.mjs";
import { fetchStockSheet } from "./stock-sheet.mjs";
import AdmZip from "adm-zip";
import XLSX from "xlsx";
import { compareReconciliationMonths, parseReconciliationArchive } from "./reconciliation.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.join(rootDir, "public");
const store = new JsonStore(path.join(rootDir, "data", "state.json"));
await store.init();
const vault = new CredentialVault(path.join(rootDir, "data"));
await vault.init();

const port = Number(process.env.PORT) || 4173;
const host = process.env.HOST || "127.0.0.1";
const bodyLimit = 25 * 1024 * 1024;

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8"
};

function sendJson(response, status, body) {
  response.writeHead(status, { "Content-Type": contentTypes[".json"], "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

function bridgeSecretMatches(request) {
  const expected = String(process.env.TELEGRAM_BRIDGE_SECRET || "");
  const received = String(request.headers["x-marketops-bridge-secret"] || "");
  return secretsMatch(expected, received);
}

function secretsMatch(expected, received) {
  if (!expected || !received) return false;
  const expectedBuffer = Buffer.from(expected);
  const receivedBuffer = Buffer.from(received);
  return expectedBuffer.length === receivedBuffer.length && timingSafeEqual(expectedBuffer, receivedBuffer);
}

function browserPriceSecret() {
  const secret = process.env.MARKETOPS_BROWSER_PRICE_SECRET || "";
  return /^[a-f0-9]{64}$/i.test(secret) ? secret : "";
}

function dashboardPayload() {
  const currentState = store.get();
  const analysis = analyzeState(currentState);
  const intelligence = buildIntelligence(currentState, analysis);
  const monitoring = buildMonitoringReport(currentState);
  const monitoringAlerts = buildMonitoringAlerts(currentState, analysis);
  const overview = buildOverview(currentState);
  const products = new Map(analysis.products.map((item) => [JSON.stringify([item.accountId, item.sku]), item]));
  const accounts = new Map((currentState.connections || []).map((account) => [account.id, account]));
  const operations = buildOperationsView(currentState, analysis);
  const agents = enrichAgents(buildAgentView(currentState, analysis), { analysis, ...intelligence });
  const activeUser = (currentState.users || []).find((user) => user.id === currentState.activeUserId) || currentState.users?.[0] || null;
  const activeDataModes = new Set((currentState.connections || []).filter((connection) => connection.enabled).map((connection) => connection.dataMode || "demo"));
  const dataMode = activeDataModes.has("api") && activeDataModes.size === 1 ? "live"
    : activeDataModes.has("api") || activeDataModes.size > 1 ? "mixed"
      : activeDataModes.has("import") ? "import" : "demo";
  const apiConnected = Boolean(process.env.OPENAI_API_KEY || vault.get("integration-openai"));
  const chatgpt = getChatGPTConnection(vault);
  const preferredProvider = currentState.aiSettings?.provider === "chatgpt" && chatgpt?.sharing ? "chatgpt"
    : currentState.aiSettings?.provider === "api" && apiConnected ? "api"
      : chatgpt?.sharing ? "chatgpt" : apiConnected ? "api" : null;
  return {
    ...analysis,
    ...intelligence,
    overview,
    monitoring, monitoringAlerts,
    monitoringPreview: formatMonitoringDaily(monitoring, monitoringAlerts, currentState.notifications, overview),
    operations,
    decisionMode: "advisory",
    decisionModeLabel: "Только анализ и рекомендации; решения подтверждает пользователь",
    connections: (currentState.connections || []).map(({ monitoringDays, monitoringCampaigns, advertisingScan, overviewSnapshots, ...item }) => item),
    agents,
    automation: currentState.automation,
    activity: (currentState.activity || []).slice(0, 50),
    assistantMessages: (currentState.assistantMessages || []).slice(-30),
    reconciliationReports: (currentState.reconciliationReports || []).slice(0, 10),
    economics: currentState.economics,
    executionPolicy: currentState.executionPolicy,
    executions: (currentState.executions || []).slice(0, 50),
    changeJournal: (currentState.changeJournal || []).slice(0, 100).map((entry) => ({
      ...entry, result: analyzeJournalEntry(accounts.get(entry.connectionId), entry,
        products.get(JSON.stringify([entry.connectionId, entry.entityId])))
    })),
    competitorTrackers: (currentState.competitorTrackers || []).slice(0, 200),
    workItems: (currentState.workItems || []).slice(0, 100),
    stockPlanning: {
      sourceUrl: currentState.stockPlanning?.sourceUrl || null,
      sourceName: currentState.stockPlanning?.sourceName || null,
      syncedAt: currentState.stockPlanning?.syncedAt || null,
      rows: (currentState.stockPlanning?.rows || []).slice(0, 5000),
      rowCount: currentState.stockPlanning?.rowCount || currentState.stockPlanning?.rows?.length || 0
    },
    notifications: { ...currentState.notifications, deliveryJob: undefined, deliveredAlertKeys: undefined },
    integrations: {
      competitorBrowser: { configured: Boolean(browserPriceSecret()) },
      telegram: {
        connected: Boolean(currentState.notifications?.telegramEnabled),
        bridgeConfigured: Boolean(process.env.TELEGRAM_BRIDGE_SECRET),
        dispatchConfigured: Boolean(process.env.TELEGRAM_BRIDGE_SECRET && process.env.TELEGRAM_ACTIONS_TOKEN),
        bridgeLastPollAt,
        bridgeDispatchError,
        chatHint: currentState.notifications?.telegramChatHint || null
      },
      openai: {
        connected: Boolean(apiConnected || chatgpt?.sharing),
        apiConnected,
        apiSource: process.env.OPENAI_API_KEY ? "environment" : apiConnected ? "vault" : null,
        chatgptConnected: Boolean(chatgpt?.sharing),
        source: preferredProvider === "chatgpt" ? "chatgpt-plan" : process.env.OPENAI_API_KEY ? "environment" : apiConnected ? "vault" : null,
        provider: preferredProvider,
        model: process.env.OPENAI_MODEL || currentState.aiSettings?.model || chatgpt?.models?.[0]?.slug || DEFAULT_AI_MODEL,
        account: chatgpt ? { email: chatgpt.email, name: chatgpt.name, sharing: chatgpt.sharing } : null,
        models: chatgpt?.models || []
      }
    },
    users: currentState.users || [],
    activeUser,
    permissions: activeUser ? ROLE_PERMISSIONS[activeUser.role] || [] : [],
    savedReports: (currentState.savedReports || []).slice(0, 30),
    dataMode
  };
}

function requirePermission(response, permission) {
  if (userCan(store.get(), permission)) return true;
  sendJson(response, 403, { error: `У активной роли нет права «${permission}».` });
  return false;
}

function competitorMarketplace(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    if (/(^|\.)wildberries\.ru$/.test(parsed.hostname)) return "wildberries";
    if (/(^|\.)ozon\.ru$/.test(parsed.hostname)) return "ozon";
  } catch {}
  return null;
}

let cycleRunning;
let bridgeLastPollAt = null;
let bridgeDispatchError = null;
let bridgeDispatchAfter = 0;
let telegramTickRunning = false;
let deliveryChain = Promise.resolve();
function withDeliveryLock(task) {
  const operation = deliveryChain.then(task);
  deliveryChain = operation.catch(() => {});
  return operation;
}

async function nextDelivery() {
  const current = store.get();
  const alerts = buildMonitoringAlerts(current, analyzeState(current), { includeDemo: false });
  const settings = current.notifications || {};
  const cleared = new Set(alerts.cleared);
  const before = settings.deliveredAlertKeys || [];
  const after = before.filter((key) => !cleared.has(key));
  if (after.length !== before.length) settings.deliveredAlertKeys = after;
  const job = nextTelegramJob(current, alerts, new Date(), current.changeJournal);
  if (job !== settings.deliveryJob || after.length !== before.length) {
    await store.updateNotifications({ deliveryJob: job, deliveredAlertKeys: after });
  }
  return job && { id: job.id, index: job.index, kind: job.kind, text: job.messages[job.index] };
}

async function confirmDelivery(id, index) {
  const settings = store.get().notifications;
  const patch = acknowledgeTelegramPage(settings, id, index);
  if (!patch) return false;
  await store.updateNotifications(patch);
  if (patch.deliveryJob === null) {
    const titles = { test: "Тестовое сообщение доставлено", daily: "Дневная сводка доставлена", manual: "Ручной отчёт доставлен", alerts: "Уведомления доставлены" };
    await store.addActivity({ type: "notification", status: "success", title: titles[settings.deliveryJob.kind], source: "telegram" });
  }
  return true;
}

async function deliverDirect() {
  const credentials = vault.get("integration-telegram");
  if (process.env.TELEGRAM_BRIDGE_SECRET || !credentials || !store.get().notifications?.telegramEnabled) return;
  return withDeliveryLock(async () => {
    for (let page = 0; page < 12; page += 1) {
      const pending = await nextDelivery();
      if (!pending) break;
      await sendTelegramText(credentials, pending.text);
      await confirmDelivery(pending.id, pending.index);
    }
  });
}

async function tickTelegram() {
  if (telegramTickRunning) return;
  telegramTickRunning = true;
  try {
    if (!process.env.TELEGRAM_BRIDGE_SECRET) return await deliverDirect();
    const token = process.env.TELEGRAM_ACTIONS_TOKEN;
    if (!token || Date.now() < bridgeDispatchAfter) return;
    if (!await withDeliveryLock(nextDelivery)) return;
    bridgeDispatchAfter = Date.now() + 120_000;
    try {
      await dispatchTelegramBridge(token, process.env.TELEGRAM_ACTIONS_REPO, process.env.TELEGRAM_ACTIONS_REF);
      bridgeDispatchError = null;
    } catch (error) {
      bridgeDispatchError = error.message;
    }
  } finally {
    telegramTickRunning = false;
  }
}

function wakeTelegram() {
  tickTelegram().catch((error) => console.error("Telegram delivery failed:", error.message));
}

const connectionSyncs = new Map();

function syncConnection(connection, source = "manual") {
  if (!connectionSyncs.has(connection.id)) {
    const pending = performConnectionSync(connection, source).finally(() => connectionSyncs.delete(connection.id));
    connectionSyncs.set(connection.id, pending);
  }
  return connectionSyncs.get(connection.id);
}

async function performConnectionSync(connection, source) {
  const startedAt = Date.now();
  if (!connection.enabled) throw new Error("Подключение отключено.");
  if (connection.dataMode === "demo" || connection.dataMode === "import") {
    await store.updateConnection(connection.id, { lastSyncAt: new Date().toISOString(), status: "connected", lastError: null });
    await store.addActivity({ type: "sync", status: "success", title: `Обновлён ${connection.label}`, detail: `${connection.dataMode === "demo" ? "Демо" : "Импорт"}-источник проверен`, connectionId: connection.id, source, durationMs: Date.now() - startedAt });
    return;
  }
  const credentials = vault.get(connection.id);
  if (!credentials) throw new Error("Учётные данные подключения отсутствуют.");
  try {
    const verification = await testMarketplaceConnection(connection.marketplace, credentials);
    const current = store.get();
    const synced = await syncMarketplaceData(connection.marketplace, credentials, {
      ...connection, mainPlacements: current.settings?.wbMainPlacements
    }, current.products);
    await store.replaceConnectionData(connection.id, synced);
    const unavailable = Object.values(synced.capabilityStatus || {}).filter((item) => item.state !== "ok").length;
    await store.updateConnection(connection.id, {
      accountName: verification.accountName,
      lastSyncAt: synced.syncedAt || new Date().toISOString(),
      status: synced.warnings.length ? "partial" : "connected",
      lastError: synced.warnings.join(" ") || null
    });
    await store.addActivity({
      type: "sync", status: synced.warnings.length ? "warning" : "success", title: `Синхронизирован ${connection.label}`,
      detail: `${synced.products.length} товаров · модулей с ограничениями: ${unavailable}`, connectionId: connection.id, source, durationMs: Date.now() - startedAt
    });
  } catch (error) {
    await store.updateConnection(connection.id, { status: "error", lastError: error.message });
    await store.addActivity({ type: "sync", status: "error", title: `Ошибка ${connection.label}`, detail: error.message, connectionId: connection.id, source, durationMs: Date.now() - startedAt });
    throw error;
  }
}

async function runSystemCycle(source = "manual", forceSync = true) {
  if (!cycleRunning) {
    cycleRunning = performSystemCycle(source, forceSync).finally(() => { cycleRunning = null; });
  }
  return cycleRunning;
}

async function performSystemCycle(source, forceSync) {
  const currentState = store.get();
  const now = Date.now();
  const automation = currentState.automation;
  const syncDue = forceSync || !automation.lastSyncCycleAt || now - new Date(automation.lastSyncCycleAt).getTime() >= automation.syncIntervalMinutes * 60000;
  const agentsDue = forceSync || !automation.lastAgentCycleAt || now - new Date(automation.lastAgentCycleAt).getTime() >= automation.agentIntervalMinutes * 60000;
  const errors = [];
  if (syncDue) {
    for (const connection of currentState.connections.filter((item) => item.enabled)) {
      try { await syncConnection(connection, source); } catch (error) { errors.push(`${connection.label}: ${error.message}`); }
    }
  }
  if (syncDue && (store.get().competitorTrackers || []).some((item) => item.enabled !== false)) {
    try { await refreshCompetitors(store.get(), store); } catch (error) { errors.push(`Конкуренты: ${error.message}`); }
  }
  if (agentsDue) {
    await store.runEnabledAgents();
    await store.addActivity({ type: "agents", status: "success", title: "Цифровая команда завершила анализ", detail: `${store.get().agents.filter((agent) => agent.enabled).length} агентов обновили заключения`, source });
  }
  await store.recordDailySnapshot(buildDailySnapshot(store.get(), analyzeState(store.get())));
  const completedAt = new Date().toISOString();
  const nextBase = Math.min(automation.syncIntervalMinutes, automation.agentIntervalMinutes);
  await store.updateAutomation({
    lastCycleAt: completedAt,
    ...(syncDue ? { lastSyncCycleAt: completedAt } : {}),
    ...(agentsDue ? { lastAgentCycleAt: completedAt } : {}),
    nextCycleAt: new Date(Date.now() + nextBase * 60000).toISOString()
  });
  wakeTelegram();
  return { errors };
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > bodyLimit) throw new Error("Файл слишком большой. Лимит — 5 МБ.");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function moneyValue(value) {
  if (value === null || value === undefined || value === "") return 0;
  const parsed = Number(String(value).replace(/\s/g, "").replace(",", ".").replace(/₽|руб\.?/gi, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function firstValue(row, keys) {
  const normalized = Object.fromEntries(Object.entries(row || {}).map(([key, value]) => [String(key).toLowerCase().replace(/[\s_()-]+/g, ""), value]));
  for (const key of keys) {
    const value = normalized[key.toLowerCase().replace(/[\s_()-]+/g, "")];
    if (value !== undefined && value !== "") return value;
  }
  return 0;
}

function reconcileWildberriesRows(rows = []) {
  const monthly = new Map();
  for (const row of rows) {
    const month = String(firstValue(row, ["month", "месяц", "period", "период"]) || "не указан").trim();
    const entry = monthly.get(month) || { month, rows: 0, incomingBalance: 0, sales: 0, payouts: 0, deductions: 0, returns: 0, reportedClosing: null };
    entry.rows += 1;
    entry.incomingBalance += moneyValue(firstValue(row, ["incomingbalance", "входящийбаланс", "openingbalance", "начальныйостаток"]));
    entry.sales += moneyValue(firstValue(row, ["sales", "salesamount", "продажи", "суммапродаж", "начисления"]));
    entry.payouts += moneyValue(firstValue(row, ["payouts", "payments", "выплаты", "оплаты", "кперечислению"]));
    entry.deductions += moneyValue(firstValue(row, ["deductions", "operations", "удержания", "операции", "комиссииилогистика"]));
    entry.returns += moneyValue(firstValue(row, ["returns", "возвраты", "возврат"]));
    const closing = firstValue(row, ["closingbalance", "конечныйбаланс", "остаток", "reportedclosing"]);
    if (closing !== 0) entry.reportedClosing = moneyValue(closing);
    monthly.set(month, entry);
  }
  const result = [...monthly.values()].map((entry) => {
    const expectedClosing = entry.incomingBalance + entry.sales - entry.deductions - entry.returns - entry.payouts;
    const difference = entry.reportedClosing === null ? null : Math.round((entry.reportedClosing - expectedClosing) * 100) / 100;
    return { ...entry, expectedClosing: Math.round(expectedClosing * 100) / 100, difference, status: difference === null ? "needs_reported_closing" : Math.abs(difference) < 1 ? "matched" : "difference" };
  });
  return { months: result, totals: result.reduce((acc, item) => { for (const key of ["incomingBalance", "sales", "payouts", "deductions", "returns"]) acc[key] += item[key]; return acc; }, { incomingBalance: 0, sales: 0, payouts: 0, deductions: 0, returns: 0 }), limitations: ["Для окончательной сверки нужны строки акта WB и отчёта о продажах/выплатах за один и тот же период.", "Если в файле нет конечного баланса, система показывает контрольную сумму, но не объявляет акт верным или неверным."] };
}

async function resolveAiAccess() {
  const currentState = store.get();
  const settings = currentState.aiSettings || {};
  const storedApi = vault.get("integration-openai");
  const apiKey = process.env.OPENAI_API_KEY || storedApi?.apiKey;
  const chatgpt = getChatGPTConnection(vault);
  const preferChatGPT = settings.provider === "chatgpt" || settings.provider === "auto" || !settings.provider;
  if (preferChatGPT && chatgpt?.sharing) {
    const access = await getChatGPTAccess(vault);
    const available = access.models || [];
    const configured = settings.model;
    const model = available.some((item) => item.slug === configured) ? configured : available[0]?.slug;
    if (!model) throw new Error("Для подключённого аккаунта ChatGPT нет доступных моделей.");
    return { provider: "chatgpt", accessToken: access.accessToken, model, availableModels: available.map((item) => item.slug) };
  }
  if (apiKey) return { provider: "api", apiKey, model: process.env.OPENAI_MODEL || settings.model || DEFAULT_AI_MODEL };
  if (chatgpt?.sharing) {
    const access = await getChatGPTAccess(vault);
    const model = access.models.some((item) => item.slug === settings.model) ? settings.model : access.models[0]?.slug;
    if (!model) throw new Error("Для подключённого аккаунта ChatGPT нет доступных моделей.");
    return { provider: "chatgpt", accessToken: access.accessToken, model, availableModels: access.models.map((item) => item.slug) };
  }
  throw new Error("Подключите подписку ChatGPT или API-ключ OpenAI в разделе «Автоматизация».");
}

async function prepareAgentAiAnalysis(agentId, dashboard, access) {
  const storedAgent = store.get().agents.find((agent) => agent.id === agentId);
  const agentView = dashboard.agents.find((agent) => agent.id === agentId);
  if (!storedAgent || !agentView) throw new Error("Агент не найден.");
  if (!storedAgent.enabled) throw new Error("Агент отключён.");
  const session = {
    id: storedAgent.aiSessionId || randomUUID(),
    run: Number(storedAgent.aiRunCount || 0) + 1,
    previousHeadline: storedAgent.aiAnalysis?.headline || null
  };
  const aiAnalysis = await analyzeAgentWithAI({ ...access, agent: agentView, dashboard, session });
  return { agentId, agentView, aiAnalysis, session };
}

async function persistAgentAiAnalysis(result) {
  await store.updateAgent(result.agentId, {
    aiAnalysis: result.aiAnalysis,
    lastAiRunAt: result.aiAnalysis.generatedAt,
    aiSessionId: result.session.id,
    aiRunCount: result.session.run
  });
  await store.addActivity({
    type: "ai", status: "success", title: `ИИ-разбор: ${result.agentView.role}`,
    detail: `${result.aiAnalysis.headline} · ${result.aiAnalysis.provider === "chatgpt" ? "подписка ChatGPT" : "OpenAI API"} · уверенность ${Math.round(result.aiAnalysis.confidence * 100)}%.`
  });
}

async function handleApi(request, response, pathname) {
  if (request.method === "GET" && pathname === "/api/health") {
    return sendJson(response, 200, { status: "ok", service: "marketplace-operations-center" });
  }
  if (request.method === "GET" && ["/api/reports/abc", "/api/reports/abc.csv"].includes(pathname)) {
    if (!requirePermission(response, "view")) return;
    const params = new URL(request.url, "http://localhost").searchParams;
    const report = buildAbcReport(store.get(), Object.fromEntries(params));
    if (pathname.endsWith(".csv")) {
      response.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store",
        "Content-Disposition": 'attachment; filename="marketops-abc.csv"' });
      return response.end(abcReportCsv(report));
    }
    return sendJson(response, 200, report);
  }
  if (request.method === "GET" && pathname === "/api/telegram/brief") {
    if (!process.env.TELEGRAM_BRIDGE_SECRET) return sendJson(response, 503, { error: "Telegram bridge не настроен на сервере." });
    if (!bridgeSecretMatches(request)) return sendJson(response, 401, { error: "Недействительный bridge secret." });
    const currentState = store.get();
    const brief = dashboardPayload().dailyBrief;
    const text = formatDailyBrief(brief, currentState.notifications);
    const fingerprint = createHash("sha256").update(text).digest("hex");
    return sendJson(response, 200, { title: brief.title, generatedAt: brief.generatedAt, fingerprint, text });
  }
  if (request.method === "POST" && ["/api/telegram/outbox/next", "/api/telegram/outbox/ack"].includes(pathname)) {
    if (!process.env.TELEGRAM_BRIDGE_SECRET) return sendJson(response, 503, { error: "Telegram bridge не настроен." });
    if (!bridgeSecretMatches(request)) return sendJson(response, 401, { error: "Недействительный bridge secret." });
    if (pathname.endsWith("/next")) {
      bridgeLastPollAt = new Date().toISOString();
      return sendJson(response, 200, { page: await withDeliveryLock(nextDelivery) });
    }
    const body = await readJson(request);
    if (typeof body.id !== "string" || !Number.isSafeInteger(body.index) || body.index < 0) {
      return sendJson(response, 400, { error: "Некорректное подтверждение доставки." });
    }
    const accepted = await withDeliveryLock(() => confirmDelivery(body.id, body.index));
    return sendJson(response, 200, { accepted });
  }
  if (request.method === "GET" && pathname === "/api/telegram/test") {
    if (!requirePermission(response, "manage_settings")) return;
    return sendJson(response, 200, { test: store.get().notifications.testRequest || null, bridgeLastPollAt, bridgeDispatchError });
  }
  if (request.method === "POST" && pathname === "/api/telegram/test") {
    if (!requirePermission(response, "manage_settings")) return;
    if (process.env.TELEGRAM_BRIDGE_SECRET) {
      const test = await withDeliveryLock(async () => {
        const previous = store.get().notifications.testRequest;
        if (previous?.status === "queued") return previous;
        const queued = { id: randomUUID(), status: "queued", requestedAt: new Date().toISOString() };
        await store.updateNotifications({ testRequest: queued });
        return queued;
      });
      wakeTelegram();
      return sendJson(response, 202, { test });
    }
    const credentials = vault.get("integration-telegram");
    if (!credentials || !store.get().notifications?.telegramEnabled) return sendJson(response, 409, { error: "Сначала подключите Telegram." });
    try {
      const test = await withDeliveryLock(async () => {
        await sendTelegramText(credentials, "MarketOps · тестовое сообщение. Telegram-уведомления работают.");
        const sent = { status: "sent", deliveredAt: new Date().toISOString() };
        await store.updateNotifications({ testRequest: sent });
        await store.addActivity({ type: "notification", status: "success", title: "Тестовое сообщение доставлено", source: "telegram" });
        return sent;
      });
      return sendJson(response, 200, { test });
    } catch (error) { return sendJson(response, 502, { error: error.message }); }
  }
  if (request.method === "GET" && pathname === "/api/dashboard") {
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/monitoring/facts") {
    if (!requirePermission(response, "manage_connections")) return;
    const { accountId, rows } = await readJson(request);
    let saved;
    try { saved = await store.updateMonitoringFacts(accountId, (account, products) => importMonitoringFacts(account, products, rows)); }
    catch (error) { return sendJson(response, 400, { error: error.message }); }
    if (!saved) return sendJson(response, 404, { error: "Кабинет не найден." });
    await store.addActivity({ type: "finance", status: "success", title: "Загружены дневные факты", detail: `Строк: ${rows.length}`, connectionId: accountId });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/assistant/chat") {
    if (!requirePermission(response, "approve")) return;
    const body = await readJson(request);
    const message = String(body.message || "").trim();
    if (!message || message.length > 6000) return sendJson(response, 400, { error: "Введите задание до 6000 символов." });
    let access;
    try { access = await resolveAiAccess(); } catch (error) { return sendJson(response, 400, { error: error.message }); }
    const dashboard = dashboardPayload();
    const agent = dashboard.agents.find((item) => item.id === String(body.agentId || "")) || null;
    try {
      const answer = await askMarketplaceAssistant({ ...access, message, dashboard, agent });
      await store.addAssistantMessage({ role: "user", content: message, agentId: agent?.id || null });
      await store.addAssistantMessage({ role: "assistant", content: answer.text, agentId: agent?.id || null, model: answer.model });
      await store.addActivity({ type: "ai", status: "success", title: `Мини-чат: ${agent?.role || "координатор"}`, detail: message.slice(0, 180) });
      return sendJson(response, 200, { ...dashboardPayload(), assistantAnswer: answer });
    } catch (error) { return sendJson(response, 502, { error: `ИИ не ответил: ${error.message}` }); }
  }
  if (request.method === "POST" && pathname === "/api/reconciliation/wb") {
    if (!requirePermission(response, "manage_connections")) return;
    const body = await readJson(request);
    const sourceName = String(body.sourceName || "Загрузка пользователя");
    let report;
    if (body.content) {
      try {
        const encoded = String(body.content).replace(/^data:.*?;base64,/, "");
        const parsed = await parseReconciliationArchive(Buffer.from(encoded, "base64"), sourceName);
        const document = parsed.documents[0];
        report = { marketplace: "wildberries", sourceName, sourceType: parsed.sourceType, period: parsed.period, documents: parsed.documents.map((item) => ({ fileName: item.fileName, pages: item.pages, rows: item.rows.length, period: item.period, openingBalance: item.openingBalance, closingBalance: item.closingBalance, turnover: item.turnover })), rows: parsed.rows, months: parsed.months, totals: { rows: parsed.rows.length, debit: parsed.rows.reduce((sum, item) => sum + item.debit, 0), credit: parsed.rows.reduce((sum, item) => sum + item.credit, 0) }, limitations: ["Суммы акта распознаны по PDF. Перед подтверждением сверяйте итоговые обороты и конечное сальдо с оригиналом.", "Сверка продаж и выплат выполняется только при выбранном подключённом WB-кабинете."] };
        const connection = (store.get().connections || []).find((item) => item.id === String(body.connectionId || "") && item.marketplace === "wildberries");
        const credentials = connection ? vault.get(connection.id) : null;
        if (connection && credentials && report.period?.from && report.period?.to) {
          const toIso = (value) => value.split(".").reverse().join("-");
          try {
            const finance = await fetchWildberriesFinanceReport(credentials, { from: toIso(report.period.from), to: toIso(report.period.to) });
            report.finance = finance;
            report.comparison = compareReconciliationMonths(report.months, finance.months);
          } catch (error) {
            report.finance = { source: "wb-finance-detailed-sales-report", error: error.message, months: [] };
            report.limitations.push(`Финансовый отчёт WB не получен: ${error.message}`);
          }
        } else {
          report.limitations.push("Выберите подключённый WB-кабинет, чтобы дополнительно получить финансовый отчёт через API.");
        }
      } catch (error) { return sendJson(response, 400, { error: `Не удалось распознать акт: ${error.message}` }); }
    } else {
      const rows = Array.isArray(body.rows) ? body.rows : [];
      if (!rows.length) return sendJson(response, 400, { error: "Загрузите PDF/ZIP или передайте табличные строки." });
      report = { marketplace: "wildberries", sourceType: "table", sourceName, period: String(body.period || "не указан"), ...reconcileWildberriesRows(rows) };
    }
    await store.addReconciliationReport(report);
    await store.addActivity({ type: "finance", status: report.comparison?.some((item) => item.status === "difference") ? "warning" : "success", title: "Акт сверки WB обработан", detail: `${report.documents?.[0]?.pages || report.months.length} страниц/месяцев · строк: ${report.rows?.length || 0}${report.comparison ? " · API-сверка выполнена" : " · без API-сверки"}` });
    return sendJson(response, 200, { ...dashboardPayload(), reconciliation: report });
  }
  if (request.method === "POST" && pathname === "/api/market/scenario") {
    const body = await readJson(request);
    const currentState = store.get();
    const candidate = (currentState.marketResearch?.candidates || []).find((item) => item.id === String(body.candidateId || ""));
    if (!candidate) return sendJson(response, 404, { error: "Рыночная гипотеза не найдена." });
    return sendJson(response, 200, { scenario: calculateOpportunityScenario(candidate, body.overrides || {}, currentState.economics || {}) });
  }
  if (request.method === "POST" && pathname === "/api/market/discover") {
    if (!requirePermission(response, "approve")) return;
    const currentState = store.get();
    const enabledConnections = (currentState.connections || []).filter((item) => item.enabled && ["api", "import"].includes(item.dataMode));
    if (!enabledConnections.length || !(currentState.products || []).length) {
      return sendJson(response, 400, { error: "Сначала подключите кабинет WB/Ozon и синхронизируйте ассортимент." });
    }
    let access;
    try { access = await resolveAiAccess(); }
    catch (error) { return sendJson(response, 400, { error: error.message }); }
    const categories = new Map();
    const products = [...(currentState.products || [])].sort((a, b) => Number(b.current?.revenue || 0) - Number(a.current?.revenue || 0));
    for (const product of products) {
      const category = String(product.content?.category || product.category || "Без категории").trim();
      const entry = categories.get(category) || { name: category, products: 0, revenue: 0, sales: 0 };
      entry.products += 1;
      entry.revenue += Number(product.current?.revenue || 0);
      entry.sales += Number(product.current?.sales || 0);
      categories.set(category, entry);
    }
    const context = {
      marketplaces: [...new Set(enabledConnections.map((item) => item.marketplace))],
      businessProfile: { ...currentState.marketProfile },
      assortment: {
        totalProducts: products.length,
        categories: [...categories.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 12),
        examples: products.slice(0, 20).map((item) => ({ marketplace: item.marketplace, name: item.name, category: item.content?.category || item.category || null, price: item.price, sales: item.current?.sales || 0 }))
      },
      economicsDefaults: currentState.economics || {}
    };
    const researchModel = access.provider === "chatgpt"
      ? (["gpt-6.2-astra", "gpt-6-astra"].find((slug) => access.availableModels?.includes(slug)) || access.model)
      : access.model;
    let discovery;
    try { discovery = await discoverMarketNichesWithAI({ ...access, model: researchModel, context, limit: 5 }); }
    catch (error) {
      await store.addActivity({ type: "market", status: "error", title: "Автопоиск ниш не выполнен", detail: error.message });
      return sendJson(response, 502, { error: `Не удалось выполнить поиск ниш: ${error.message}` });
    }
    const observedAt = discovery.generatedAt;
    const candidates = discovery.candidates.map((item) => ({
      id: `market-${randomUUID()}`, marketplace: item.marketplace, name: String(item.name).trim(), category: String(item.category || "Без категории").trim(), keyword: String(item.keyword || item.name).trim(),
      sourceMode: "ai-web-research", sourceType: "observed", priceSourceType: "observed", demandSourceType: "estimated",
      confidence: item.confidence, monthlyDemandUnits: Math.max(1, Math.round(Number(item.monthlyDemandUnits) || 1)), demandGrowthPercent: Number(item.demandGrowthPercent) || 0,
      price: Math.max(1, Math.round(Number(item.price) || 1)), unitCost: Math.max(0, Math.round(Number(item.unitCost) || 0)),
      logisticsPerUnit: Math.max(0, Number(currentState.economics?.logisticsPerSale) || 0), attainableSharePercent: 1.5, targetDrr: 18,
      commissionRate: Math.max(0, Number(currentState.economics?.commissionRate) || 18), returnRiskPercent: Math.max(0, Number(item.returnRiskPercent) || 0),
      launchBudget: Math.max(0, Math.round(Number(item.launchBudget) || 0)), sellerCount: Math.max(0, Math.round(Number(item.sellerCount) || 0)),
      medianReviews: Math.max(0, Math.round(Number(item.medianReviews) || 0)), topSellerSharePercent: Math.max(0, Number(item.topSellerSharePercent) || 0),
      adDensityPercent: Math.max(0, Number(item.adDensityPercent) || 0), seasonality: "требует повторного среза", competitors: [], history: [],
      rationale: String(item.rationale || ""), sources: item.sources, observedAt, researchModel: discovery.model, researchProvider: discovery.provider
    }));
    const result = await store.importMarketCandidates(candidates);
    await store.addActivity({ type: "market", status: "success", title: "Автоматический поиск ниш завершён", detail: `${result.total} ниш по категориям кабинета · ${discovery.provider === "chatgpt" ? "подписка ChatGPT" : "OpenAI API"} · модель ${discovery.model}. Рыночные числа помечены как оценки.` });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/market/candidates") {
    if (!requirePermission(response, "approve")) return;
    const body = await readJson(request);
    const marketplace = new Set(["wildberries", "ozon"]).has(body.marketplace) ? body.marketplace : null;
    const name = String(body.name || "").trim();
    const requiredNumbers = ["monthlyDemandUnits", "price", "unitCost"];
    if (!marketplace || name.length < 3 || requiredNumbers.some((key) => !Number.isFinite(Number(body[key])) || Number(body[key]) <= 0)) {
      return sendJson(response, 400, { error: "Укажите площадку, название, спрос, цену и себестоимость." });
    }
    const candidate = {
      id: `market-${randomUUID()}`, marketplace, name, category: String(body.category || "Без категории").trim(),
      keyword: String(body.keyword || name).trim(), sourceMode: "manual", sourceType: "observed", priceSourceType: "observed", demandSourceType: "estimated", confidence: 58,
      monthlyDemandUnits: Math.max(1, Number(body.monthlyDemandUnits)), demandGrowthPercent: Number(body.demandGrowthPercent) || 0,
      price: Math.max(1, Number(body.price)), unitCost: Math.max(0, Number(body.unitCost)), logisticsPerUnit: Math.max(0, Number(body.logisticsPerUnit) || Number(store.get().economics?.logisticsPerSale) || 0),
      attainableSharePercent: Math.max(0.1, Number(body.attainableSharePercent) || 2), targetDrr: Math.max(0, Number(body.targetDrr) || 18),
      commissionRate: Math.max(0, Number(body.commissionRate) || Number(store.get().economics?.commissionRate) || 18), returnRiskPercent: Math.max(0, Number(body.returnRiskPercent) || 8),
      launchBudget: Math.max(0, Number(body.launchBudget) || 0), sellerCount: Math.max(0, Number(body.sellerCount) || 0),
      medianReviews: Math.max(0, Number(body.medianReviews) || 0), topSellerSharePercent: Math.max(0, Number(body.topSellerSharePercent) || 0),
      adDensityPercent: Math.max(0, Number(body.adDensityPercent) || 0), seasonality: String(body.seasonality || "не проверена"), competitors: []
    };
    await store.addMarketCandidate(candidate);
    await store.addActivity({ type: "market", status: "success", title: `Добавлена ниша: ${candidate.name}`, detail: "Демонстрационный слой заменён рабочим наблюдением. Спрос и экономика остаются оценками до подтверждения источником." });
    return sendJson(response, 201, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/market/import") {
    if (!requirePermission(response, "approve")) return;
    const body = await readJson(request);
    let candidates;
    try { candidates = importMarketRows(body.rows); }
    catch (error) { return sendJson(response, 400, { error: error.message }); }
    const result = await store.importMarketCandidates(candidates);
    await store.addActivity({ type: "market", status: "success", title: "Рыночные наблюдения импортированы", detail: `Новых: ${result.created}; обновлено: ${result.updated}; демо удалено: ${result.removedDemo}; всего строк: ${result.total}.` });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "DELETE" && pathname === "/api/market/demo") {
    if (!requirePermission(response, "manage_settings")) return;
    const removed = await store.removeMarketDemoCandidates();
    await store.addActivity({ type: "market", status: "success", title: "Демонстрационные наблюдения очищены", detail: `Удалено демо-ниш: ${removed}. Рабочие и ручные наблюдения сохранены.` });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "PATCH" && pathname === "/api/market/profile") {
    if (!requirePermission(response, "manage_settings")) return;
    const body = await readJson(request);
    const patch = {};
    if (["conservative", "balanced", "aggressive"].includes(body.strategy)) patch.strategy = body.strategy;
    for (const key of ["availableBudget", "targetMarginPercent", "maxUnitCost", "maxReturnRiskPercent", "maxLaunchBudget"]) {
      if (Number.isFinite(Number(body[key]))) patch[key] = Math.max(0, Number(body[key]));
    }
    if (Array.isArray(body.marketplaces)) {
      patch.marketplaces = [...new Set(body.marketplaces.filter((item) => ["wildberries", "ozon"].includes(item)))];
      if (!patch.marketplaces.length) return sendJson(response, 400, { error: "Выберите хотя бы одну площадку." });
    }
    await store.updateMarketProfile(patch);
    await store.addActivity({ type: "market", status: "success", title: "Профиль рыночного радара обновлён", detail: "Ограничения бюджета, маржи и риска применены ко всем нишам." });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "PATCH" && pathname.startsWith("/api/market/opportunities/") && pathname.endsWith("/watch")) {
    if (!requirePermission(response, "approve")) return;
    const candidateId = decodeURIComponent(pathname.slice("/api/market/opportunities/".length, -"/watch".length));
    const currentState = store.get();
    const candidate = (currentState.marketResearch?.candidates || []).find((item) => item.id === candidateId);
    if (!candidate) return sendJson(response, 404, { error: "Рыночная гипотеза не найдена." });
    const body = await readJson(request);
    await store.setMarketWatch(candidateId, Boolean(body.watched));
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname.startsWith("/api/market/opportunities/") && pathname.endsWith("/launch")) {
    if (!requirePermission(response, "approve")) return;
    const candidateId = decodeURIComponent(pathname.slice("/api/market/opportunities/".length, -"/launch".length));
    const currentState = store.get();
    const opportunity = dashboardPayload().marketRadar.opportunities.find((item) => item.id === candidateId);
    if (!opportunity) return sendJson(response, 404, { error: "Рыночная гипотеза не найдена." });
    if ((currentState.marketHypotheses || []).some((item) => item.candidateId === candidateId && !["done", "cancelled"].includes(item.status))) {
      return sendJson(response, 409, { error: "Гипотеза уже передана продуктовому аналитику." });
    }
    const hypothesis = {
      id: randomUUID(), candidateId, name: opportunity.name, marketplace: opportunity.marketplace, status: "validation",
      ownerAgentId: "product-analyst", createdAt: new Date().toISOString(), score: opportunity.score, scenario: opportunity.scenario
    };
    await store.addMarketHypothesis(hypothesis);
    await store.addWorkItem({
      id: randomUUID(), marketHypothesisId: hypothesis.id, title: `Проверить запуск: ${opportunity.name}`, ownerAgentId: "product-analyst",
      status: "open", createdAt: new Date().toISOString(), payload: { candidateId, score: opportunity.score, scenario: opportunity.scenario },
      steps: [
        "Подтвердить источник спроса, цены и динамику минимум на двух срезах.",
        "Проверить 20 ведущих карточек, концентрацию продаж, отзывы и рекламную плотность.",
        "Получить предложения поставщиков и пересчитать три сценария экономики.",
        "Зафиксировать тестовую партию, бюджет, целевые метрики и стоп-критерии.",
        "После теста сравнить прогноз с фактом и принять решение о масштабировании."
      ]
    });
    await store.addActivity({ type: "market", status: "success", title: `Продуктовая гипотеза создана: ${opportunity.name}`, detail: `Ответственный: продуктовый аналитик · рейтинг ${opportunity.score}/100.` });
    return sendJson(response, 201, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/operations/snapshot") {
    if (!requirePermission(response, "execute")) return;
    const currentState = store.get();
    await store.recordDailySnapshot(buildDailySnapshot(currentState, analyzeState(currentState)));
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/stock/google-sheet") {
    if (!requirePermission(response, "manage_settings")) return;
    const body = await readJson(request);
    const sourceUrl = String(body.url || store.get().stockPlanning?.sourceUrl || "").trim();
    if (!sourceUrl) return sendJson(response, 400, { error: "Укажите ссылку Google Sheets." });
    try {
      const imported = await fetchStockSheet(sourceUrl);
      await store.updateStockPlanning(imported);
      await store.addActivity({ type: "sync", status: "success", title: "Таблица остатков Google Sheets обновлена", detail: `Загружено строк: ${imported.rowCount}; источник: ${sourceUrl}`, source: "google-sheets" });
      return sendJson(response, 200, dashboardPayload());
    } catch (error) {
      await store.addActivity({ type: "sync", status: "error", title: "Не удалось обновить таблицу остатков", detail: error.message, source: "google-sheets" });
      return sendJson(response, 502, { error: error.message });
    }
  }
  const operationCollections = {
    competitors: "competitorTrackers", launches: "productLaunches", suppliers: "suppliers", compliance: "complianceDocuments"
  };
  const operationMatch = pathname.match(/^\/api\/operations\/(competitors|launches|suppliers|compliance)(?:\/([^/]+))?$/);
  if (operationMatch) {
    const [, resource, encodedId] = operationMatch;
    const collection = operationCollections[resource];
    const id = encodedId ? decodeURIComponent(encodedId) : null;
    if (request.method === "GET") return sendJson(response, 200, { items: store.get()[collection] || [] });
    if (!requirePermission(response, resource === "competitors" ? "manage_settings" : "approve")) return;
    if (request.method === "POST" && !id) {
      const body = await readJson(request);
      const item = { id: randomUUID(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), enabled: true, ...body };
      item.autoCollect = body.autoCollect === undefined ? Boolean(item.url) : Boolean(body.autoCollect);
      if (resource === "competitors" && !item.name && !item.url && !item.sku) return sendJson(response, 400, { error: "Для конкурента укажите название, ссылку или артикул." });
      if (resource === "launches" && !item.name) return sendJson(response, 400, { error: "Для запуска укажите название товара." });
      await store.addOperationItem(collection, item);
      await store.addActivity({ type: "system", status: "success", title: `Добавлено: ${resource}`, detail: item.name || item.sku || item.title || item.id });
      return sendJson(response, 201, dashboardPayload());
    }
    if (request.method === "PATCH" && id) {
      const body = await readJson(request);
      const item = await store.updateOperationItem(collection, id, body);
      if (!item) return sendJson(response, 404, { error: "Запись не найдена." });
      return sendJson(response, 200, dashboardPayload());
    }
    if (request.method === "DELETE" && id) {
      const removed = await store.removeOperationItem(collection, id);
      if (!removed) return sendJson(response, 404, { error: "Запись не найдена." });
      return sendJson(response, 200, dashboardPayload());
    }
  }
  const competitorObservationMatch = pathname.match(/^\/api\/operations\/competitors\/([^/]+)\/observations$/);
  if (request.method === "POST" && competitorObservationMatch) {
    if (!requirePermission(response, "manage_settings")) return;
    const id = decodeURIComponent(competitorObservationMatch[1]);
    const competitor = (store.get().competitorTrackers || []).find((item) => String(item.id) === id);
    if (!competitor) return sendJson(response, 404, { error: "Конкурент не найден." });
    const body = await readJson(request);
    const observation = {
      capturedAt: body.capturedAt || new Date().toISOString(), price: Number.isFinite(Number(body.price)) ? Number(body.price) : null,
      rating: Number.isFinite(Number(body.rating)) ? Number(body.rating) : null, reviews: Number.isFinite(Number(body.reviews)) ? Number(body.reviews) : null,
      position: Number.isFinite(Number(body.position)) ? Number(body.position) : null, source: String(body.source || "manual")
    };
    const history = [...(competitor.observations || []), observation].slice(-180);
    await store.updateOperationItem("competitorTrackers", id, { observations: history, lastCheckedAt: observation.capturedAt, lastPrice: observation.price });
    return sendJson(response, 201, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/operations/competitors/import") {
    if (!requirePermission(response, "manage_settings")) return;
    const body = await readJson(request);
    if (!body.content) return sendJson(response, 400, { error: "Передайте Excel-файл в поле content в Base64." });
    let rows;
    try {
      const workbook = XLSX.read(Buffer.from(String(body.content), "base64"), { type: "buffer" });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      rows = XLSX.utils.sheet_to_json(firstSheet, { defval: "" });
    } catch (error) { return sendJson(response, 400, { error: `Не удалось прочитать Excel: ${error.message}` }); }
    const normalize = (value) => String(value || "").trim().toLowerCase().replace(/[\s_]+/g, " ");
    const pick = (row, names) => { const key = Object.keys(row).find((candidate) => names.includes(normalize(candidate))); return key ? row[key] : ""; };
    let imported = 0;
    for (const row of rows) {
      const url = String(pick(row, ["ссылка", "url", "ссылка на карточку", "карточка"])).trim();
      const name = String(pick(row, ["название", "конкурент", "продавец", "товар"])).trim();
      const sku = String(pick(row, ["артикул", "sku", "id"])).trim();
      if (!url && !name && !sku) continue;
      const item = { id: randomUUID(), name: name || sku || url, url: url || null, sku: sku || null, marketplace: String(pick(row, ["площадка", "marketplace"])).trim().toLowerCase() || null, lastPrice: Number(pick(row, ["цена", "price"])) || null, autoCollect: true, enabled: true, observations: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      await store.addOperationItem("competitorTrackers", item);
      imported += 1;
    }
    await store.addActivity({ type: "market", status: "success", title: "Импорт конкурентов завершён", detail: `Добавлено наблюдений: ${imported}`, source: "excel-import" });
    return sendJson(response, 201, { ...dashboardPayload(), imported });
  }
  if (request.method === "POST" && pathname === "/api/operations/ready-to-ship/import") {
    if (!requirePermission(response, "approve")) return;
    const body = await readJson(request);
    if (!body.content) return sendJson(response, 400, { error: "Передайте Excel-файл в поле content в Base64." });
    let rows;
    try {
      const workbook = XLSX.read(Buffer.from(String(body.content), "base64"), { type: "buffer" });
      rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { defval: "" });
    } catch (error) { return sendJson(response, 400, { error: `Не удалось прочитать Excel: ${error.message}` }); }
    const normalize = (value) => String(value || "").trim().toLowerCase().replace(/[\s_]+/g, " ");
    const pick = (row, names) => { const key = Object.keys(row).find((candidate) => names.includes(normalize(candidate))); return key ? row[key] : ""; };
    const errors = [];
    const items = [];
    rows.forEach((row, index) => {
      const sku = String(pick(row, ["артикул", "артикул продавца", "sku", "vendorcode"])).trim();
      const quantity = Number(String(pick(row, ["количество", "кол-во", "qty", "остаток"])).replace(/\s/g, "").replace(",", "."));
      if (!sku || !Number.isFinite(quantity) || quantity <= 0) { errors.push({ row: index + 2, error: "Нужны артикул и положительное количество." }); return; }
      const accountId = String(pick(row, ["кабинет", "accountid", "account id"])).trim() || "не указан";
      const box = String(pick(row, ["короб", "номер короба", "box"])).trim();
      items.push({ key: `${accountId}:${sku}:${box}`, accountId, marketplace: String(pick(row, ["площадка", "marketplace"])).trim().toLowerCase() || null, sku, name: String(pick(row, ["название", "товар", "наименование"])).trim(), quantity, box: box || null, warehouse: String(pick(row, ["склад", "warehouse"])).trim() || null, readyAt: String(pick(row, ["дата готовности", "готово к отгрузке", "readyat"])).trim() || new Date().toISOString().slice(0, 10), status: String(pick(row, ["статус", "status"])).trim() || "ready", importedAt: new Date().toISOString() });
    });
    await store.upsertReadyToShip(items);
    await store.addActivity({ type: "system", status: errors.length ? "warning" : "success", title: "Импорт готовых к отгрузке товаров", detail: `Загружено строк: ${items.length}; ошибок: ${errors.length}`, source: "excel-import" });
    return sendJson(response, errors.length ? 207 : 201, { ...dashboardPayload(), imported: items.length, importErrors: errors });
  }
  if (request.method === "PATCH" && pathname === "/api/operations/finance-plan") {
    if (!requirePermission(response, "approve")) return;
    const body = await readJson(request);
    const items = Array.isArray(body.items) ? body.items.map((item) => ({
      id: item.id || randomUUID(), title: String(item.title || "Платёж"), dueDate: item.dueDate || null,
      amount: Math.max(0, Number(item.amount) || 0), kind: item.kind || "expense", status: item.status || "planned", note: String(item.note || "")
    })) : store.get().financePlan?.items || [];
    await store.updateFinancePlan({ items, horizonDays: Math.min(365, Math.max(1, Number(body.horizonDays) || 90)) });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/operations/outcomes") {
    if (!requirePermission(response, "approve")) return;
    const body = await readJson(request);
    if (!body.actionId) return sendJson(response, 400, { error: "Укажите actionId рекомендации." });
    await store.addOperationItem("recommendationOutcomes", { id: randomUUID(), createdAt: new Date().toISOString(), status: "completed", ...body });
    return sendJson(response, 201, dashboardPayload());
  }
  if (request.method === "PATCH" && pathname === "/api/automation") {
    if (!requirePermission(response, "manage_settings")) return;
    const body = await readJson(request);
    const patch = {};
    if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
    if (Number.isFinite(Number(body.syncIntervalMinutes))) patch.syncIntervalMinutes = Math.min(1440, Math.max(15, Number(body.syncIntervalMinutes)));
    if (Number.isFinite(Number(body.agentIntervalMinutes))) patch.agentIntervalMinutes = Math.min(1440, Math.max(5, Number(body.agentIntervalMinutes)));
    if (typeof body.externalActionsEnabled === "boolean") patch.externalActionsEnabled = body.externalActionsEnabled;
    if (!Object.keys(patch).length) return sendJson(response, 400, { error: "Нет допустимых настроек." });
    await store.updateAutomation(patch);
    await store.addActivity({ type: "system", status: "success", title: "Настройки автоматизации обновлены", detail: `Синхронизация: ${store.get().automation.syncIntervalMinutes} мин., агенты: ${store.get().automation.agentIntervalMinutes} мин.` });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "PATCH" && pathname === "/api/settings/control-limits") {
    if (!requirePermission(response, "manage_settings")) return;
    const body = await readJson(request);
    const patch = {};
    const ranges = {
      targetDrr: [0, 100], minCtr: [0, 100], maxBasketPrice: [0, 100000], maxHomePageSharePercent: [0, 100],
      minStockUnits: [0, 1000000], excessStockDays: [1, 3650]
    };
    for (const [key, [minimum, maximum]] of Object.entries(ranges)) {
      if (Number.isFinite(Number(body[key]))) patch[key] = Math.min(maximum, Math.max(minimum, Number(body[key])));
    }
    if (typeof body.wbMainPlacements === "string") {
      const placements = [...new Set(body.wbMainPlacements.split(",").map((value) => value.trim()).filter(Boolean))].sort();
      if (placements.length > 20 || placements.some((value) => value.length > 60)) return sendJson(response, 400, { error: "Укажите до 20 обозначений размещения WB." });
      patch.wbMainPlacements = placements;
    }
    await store.updateSettings(patch);
    await store.addActivity({ type: "system", status: "success", title: "Лимиты контролёра обновлены", detail: `ДРР ≤ ${store.get().settings.targetDrr}%; цена корзины ≤ ${store.get().settings.maxBasketPrice} ₽; доля главной ≤ ${store.get().settings.maxHomePageSharePercent}%; минимальный остаток ${store.get().settings.minStockUnits} шт.` });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "PATCH" && pathname === "/api/notifications") {
    if (!requirePermission(response, "manage_settings")) return;
    const body = await readJson(request);
    const allowedSections = new Set(["summary", "kpis", "categories", "advertising", "stock", "competitors", "finance", "journal", "recommendations", "dataQuality"]);
    const requestedSections = Array.isArray(body.reportSections) ? body.reportSections.filter((item) => allowedSections.has(item)) : null;
    const patch = {};
    if (typeof body.dailyReportEnabled === "boolean") patch.dailyReportEnabled = body.dailyReportEnabled;
    if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(body.dailyReportTime || ""))) patch.dailyReportTime = String(body.dailyReportTime);
    if (new Set(["source", "today", "yesterday", "7d", "30d", "90d"]).has(body.reportPeriod)) patch.reportPeriod = body.reportPeriod;
    if (requestedSections) patch.reportSections = requestedSections.length ? requestedSections : ["summary"];
    if (Number.isFinite(Number(body.lowStockThreshold))) patch.lowStockThreshold = Math.max(0, Math.min(1000000, Number(body.lowStockThreshold)));
    for (const key of ["notifyUrgent", "notifyDrrExceeded", "notifyBasketPrice", "notifyHomeShare", "notifyLowStock", "notifyCompetitorPrices"]) {
      if (typeof body[key] === "boolean") patch[key] = body[key];
    }
    if (!Object.keys(patch).length) return sendJson(response, 400, { error: "Нет допустимых настроек уведомлений." });
    await store.updateNotifications(patch);
    await store.addActivity({ type: "notification", status: "success", title: "Настройки Telegram-отчёта обновлены", detail: `Период: ${store.get().notifications.reportPeriod}; разделов: ${store.get().notifications.reportSections.length}.` });
    wakeTelegram();
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "PATCH" && pathname === "/api/notifications/stock-threshold") {
    if (!requirePermission(response, "manage_settings")) return;
    const { accountId, sku, minimum } = await readJson(request);
    await withDeliveryLock(async () => {
      const current = store.get();
      if (!current.products.some((item) => item.accountId === accountId && item.sku === sku)) {
        return sendJson(response, 404, { error: "Артикул не найден в выбранном кабинете." });
      }
      if (minimum !== null && (!Number.isSafeInteger(minimum) || minimum < 0 || minimum > 1000000)) {
        return sendJson(response, 400, { error: "Укажите целый минимум от 0 до 1 000 000 шт." });
      }
      const stockThresholds = { ...current.notifications.stockThresholds };
      const key = JSON.stringify([accountId, sku]);
      if (minimum === null) delete stockThresholds[key];
      else stockThresholds[key] = minimum;
      await store.updateNotifications({ stockThresholds });
      return sendJson(response, 200, dashboardPayload());
    });
    return;
  }
  if (request.method === "POST" && pathname === "/api/integrations/openai") {
    if (!requirePermission(response, "manage_settings")) return;
    const body = await readJson(request);
    const suppliedApiKey = String(body.apiKey || "").trim();
    const apiKey = suppliedApiKey || process.env.OPENAI_API_KEY || vault.get("integration-openai")?.apiKey;
    const model = String(body.model || DEFAULT_AI_MODEL).trim();
    if (!apiKey) return sendJson(response, 400, { error: "Укажите секретный API-ключ OpenAI." });
    if (!model || model.length > 100) return sendJson(response, 400, { error: "Укажите корректное название модели." });
    try { await testOpenAI({ apiKey, model }); }
    catch (error) { return sendJson(response, 400, { error: `OpenAI не подключён: ${error.message}` }); }
    if (suppliedApiKey) await vault.set("integration-openai", { apiKey: suppliedApiKey });
    await store.updateAiSettings({ model, provider: "api" });
    await store.addActivity({ type: "ai", status: "success", title: "OpenAI подключён", detail: `ИИ-анализ агентов готов · модель ${model}.` });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "DELETE" && pathname === "/api/integrations/openai") {
    if (!requirePermission(response, "manage_settings")) return;
    if (process.env.OPENAI_API_KEY) return sendJson(response, 409, { error: "Ключ задан переменной OPENAI_API_KEY. Удалите её в окружении сервера и перезапустите приложение." });
    await vault.delete("integration-openai");
    await store.addActivity({ type: "ai", status: "success", title: "OpenAI отключён", detail: "Сохранённые ИИ-разборы оставлены в истории агентов." });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/integrations/chatgpt/start") {
    if (!requirePermission(response, "manage_settings")) return;
    const result = await startChatGPTSignIn({ vault, redirectUri: `http://127.0.0.1:${port}/auth/callback` });
    return sendJson(response, 200, result);
  }
  if (request.method === "DELETE" && pathname === "/api/integrations/chatgpt") {
    if (!requirePermission(response, "manage_settings")) return;
    await disconnectChatGPT(vault);
    await store.updateAiSettings({ provider: vault.get("integration-openai") || process.env.OPENAI_API_KEY ? "api" : "auto" });
    await store.addActivity({ type: "ai", status: "success", title: "ChatGPT отключён", detail: "Сохранённые разборы агентов оставлены в кабинете." });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "PATCH" && pathname === "/api/integrations/ai-settings") {
    if (!requirePermission(response, "manage_settings")) return;
    const body = await readJson(request);
    const provider = new Set(["auto", "api", "chatgpt"]).has(body.provider) ? body.provider : store.get().aiSettings?.provider || "auto";
    const model = String(body.model || store.get().aiSettings?.model || DEFAULT_AI_MODEL).trim();
    if (!model || model.length > 100) return sendJson(response, 400, { error: "Укажите корректную модель." });
    await store.updateAiSettings({ provider, model });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/system/run") {
    if (!requirePermission(response, "execute")) return;
    const result = await runSystemCycle("manual", true);
    return sendJson(response, result.errors.length ? 207 : 200, { ...dashboardPayload(), cycleErrors: result.errors });
  }
  if (request.method === "GET" && pathname === "/api/competitor-browser/extension.zip") {
    if (!requirePermission(response, "manage_settings")) return;
    const zip = new AdmZip();
    for (const file of ["manifest.json", "worker.js", "card-price.js", "settings.html", "settings.css", "settings.js"]) {
      zip.addFile(`marketops-wb-prices/${file}`, await readFile(path.join(rootDir, "browser-price-monitor", file)));
    }
    const bytes = zip.toBuffer();
    response.writeHead(200, { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="marketops-wb-prices.zip"', "Cache-Control": "no-store" });
    return response.end(bytes);
  }
  if (pathname === "/api/competitor-browser/queue" || pathname === "/api/competitor-browser/observations") {
    const secret = browserPriceSecret();
    if (!secret) return sendJson(response, 503, { error: "Браузерный сбор цен ещё не настроен на сервере." });
    if (!secretsMatch(secret, String(request.headers["x-marketops-price-secret"] || ""))) {
      return sendJson(response, 401, { error: "Проверьте ключ браузерного сборщика." });
    }
    if (request.method === "GET" && pathname.endsWith("/queue")) {
      const targets = browserCompetitorTargets(store.get()).slice(0, 6).map(({ trackerId, sku, url }) => ({ trackerId, sku, url }));
      return sendJson(response, 200, { targets });
    }
    if (request.method === "POST" && pathname.endsWith("/observations")) {
      const body = await readJson(request);
      const { trackerId, sku, priceKopecks } = body || {};
      if (typeof trackerId !== "string" || typeof sku !== "string" ||
        !(priceKopecks === null || (Number.isSafeInteger(priceKopecks) && priceKopecks > 0))) {
        return sendJson(response, 400, { error: "Не удалось принять наблюдение цены." });
      }
      const state = store.get();
      const tracker = state.competitorTrackers?.find((item) => item.id === trackerId);
      if (!tracker || tracker.enabled === false || tracker.priceSource !== "browser" || wbBrowserProduct(tracker.url)?.sku !== sku) {
        return sendJson(response, 404, { error: "Карточка не найдена в браузерном мониторинге." });
      }
      const now = Date.now();
      if (!browserCompetitorTargets({ competitorTrackers: [tracker] }, now).length) {
        return sendJson(response, 409, { error: "Эта карточка уже проверена в текущем интервале." });
      }
      const alert = await saveBrowserCompetitorPrice(store, tracker, priceKopecks, now);
      if (alert) wakeTelegram();
      return sendJson(response, 201, { recorded: true, priceAvailable: priceKopecks !== null });
    }
    return sendJson(response, 405, { error: "Этот метод не поддерживается." });
  }
  const competitorPriceSource = pathname.match(/^\/api\/competitors\/([^/]+)\/price-source$/);
  if (request.method === "PATCH" && competitorPriceSource) {
    if (!requirePermission(response, "manage_settings")) return;
    const id = decodeURIComponent(competitorPriceSource[1]);
    const body = await readJson(request);
    const source = body?.source;
    if (source !== "browser" && source !== "server") return sendJson(response, 400, { error: "Укажите источник цены." });
    const tracker = store.get().competitorTrackers?.find((item) => item.id === id);
    if (!tracker) return sendJson(response, 404, { error: "Конкурент не найден." });
    if (source === "browser" && !wbBrowserProduct(tracker.url)) return sendJson(response, 400, { error: "Для Chrome нужна прямая ссылка WB вида /catalog/артикул/detail.aspx." });
    if (source === "browser" && !browserPriceSecret()) return sendJson(response, 503, { error: "Сначала настройте ключ браузерного сборщика на сервере." });
    if ((tracker.priceSource || "server") !== source) {
      await store.updateOperationItem("competitorTrackers", id, { priceSource: source, lastError: null, status: "new" });
    }
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/competitors") {
    if (!requirePermission(response, "manage_settings")) return;
    const body = await readJson(request);
    const url = String(body.url || "").trim();
    const marketplace = competitorMarketplace(url);
    if (!marketplace) return sendJson(response, 400, { error: "Укажите публичную ссылку на товар Wildberries или Ozon." });
    const tracker = { id: randomUUID(), marketplace, url, name: String(body.name || url).trim().slice(0, 160), enabled: true, currentPrice: Number.isFinite(Number(body.currentPrice)) ? Number(body.currentPrice) : null, previousPrice: null, priceChangePercent: null, status: "new", lastCheckedAt: null, lastError: null, history: [] };
    await store.addCompetitorTracker(tracker);
    await store.addActivity({ type: "market", status: "success", title: `Конкурент добавлен: ${tracker.name}`, detail: `Площадка: ${marketplace === "ozon" ? "Ozon" : "Wildberries"}. Первая проверка будет выполнена в следующем цикле.` });
    return sendJson(response, 201, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/competitors/check") {
    if (!requirePermission(response, "execute")) return;
    const alerts = await refreshCompetitors(store.get(), store, { force: true });
    return sendJson(response, 200, { ...dashboardPayload(), competitorCheck: { changed: alerts.length } });
  }
  if (request.method === "DELETE" && pathname.startsWith("/api/competitors/")) {
    if (!requirePermission(response, "manage_settings")) return;
    const id = decodeURIComponent(pathname.slice("/api/competitors/".length));
    if (!(await store.removeCompetitorTracker(id))) return sendJson(response, 404, { error: "Конкурент не найден." });
    await store.addActivity({ type: "market", status: "success", title: "Конкурент удалён из мониторинга", detail: "История остальных наблюдений сохранена." });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "PATCH" && pathname === "/api/economics") {
    if (!requirePermission(response, "manage_settings")) return;
    const body = await readJson(request);
    const keys = ["commissionRate", "logisticsPerSale", "storagePerUnit", "taxRate", "otherCostRate"];
    const patch = Object.fromEntries(keys.filter((key) => Number.isFinite(Number(body[key]))).map((key) => [key, Math.max(0, Number(body[key]))]));
    if (!Object.keys(patch).length) return sendJson(response, 400, { error: "Нет допустимых параметров экономики." });
    await store.updateEconomics(patch);
    await store.addActivity({ type: "system", status: "success", title: "Модель экономики обновлена", detail: "Пересчитаны прибыль и маржинальность по товарам." });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "PATCH" && pathname === "/api/execution-policy") {
    if (!requirePermission(response, "manage_settings")) return;
    const body = await readJson(request);
    const patch = {};
    // Every external action still requires an explicit human approval.
    patch.requireApproval = true;
    if (Number.isFinite(Number(body.maxPriceChangePercent))) patch.maxPriceChangePercent = Math.min(50, Math.max(1, Number(body.maxPriceChangePercent)));
    if (Number.isFinite(Number(body.maxDailyAdSpend))) patch.maxDailyAdSpend = Math.max(0, Number(body.maxDailyAdSpend));
    await store.updateExecutionPolicy(patch);
    await store.addActivity({ type: "execution", status: "success", title: "Политика исполнения обновлена", detail: patch.enabled ? "Внешние операции разрешены в заданных лимитах." : "Внешние операции отключены." });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "PATCH" && pathname.startsWith("/api/products/")) {
    if (!requirePermission(response, "manage_settings")) return;
    const [accountId, sku] = pathname.slice("/api/products/".length).split("/").map(decodeURIComponent);
    const body = await readJson(request);
    const allowed = ["cost", "commissionRate", "logisticsCost", "storageCost", "taxRate", "otherCostRate", "leadTimeDays", "safetyStockDays"];
    const patch = Object.fromEntries(allowed.filter((key) => Number.isFinite(Number(body[key]))).map((key) => [key, Math.max(0, Number(body[key]))]));
    const product = await store.updateProduct(accountId, sku, patch);
    if (!product) return sendJson(response, 404, { error: "Товар не найден." });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/integrations/telegram") {
    if (!requirePermission(response, "manage_settings")) return;
    const body = await readJson(request);
    const credentials = { token: String(body.token || "").trim(), chatId: String(body.chatId || "").trim() };
    try { await testTelegram(credentials); }
    catch (error) { return sendJson(response, 400, { error: `Telegram не подключён: ${error.message}` }); }
    await vault.set("integration-telegram", credentials);
    await store.updateNotifications({ telegramEnabled: true, telegramChatHint: credentials.chatId.length > 4 ? `…${credentials.chatId.slice(-4)}` : credentials.chatId, notifyUrgent: body.notifyUrgent !== false, dailyReportEnabled: Boolean(body.dailyReportEnabled), dailyReportTime: body.dailyReportTime || "09:00" });
    await store.addActivity({ type: "notification", status: "success", title: "Telegram подключён", detail: "Тестовое сообщение доставлено." });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "DELETE" && pathname === "/api/integrations/telegram") {
    if (!requirePermission(response, "manage_settings")) return;
    await vault.delete("integration-telegram");
    await store.updateNotifications({ telegramEnabled: false, telegramChatHint: null });
    return sendJson(response, 200, dashboardPayload());
  }
  if (["GET", "POST"].includes(request.method) && pathname === "/api/reports/daily/send") {
    if (!requirePermission(response, "approve")) return;
    if (request.method === "GET") {
      return sendJson(response, 200, { report: store.get().notifications.manualReportRequest || null, bridgeLastPollAt, bridgeDispatchError });
    }
    if (!process.env.TELEGRAM_BRIDGE_SECRET && !(store.get().notifications.telegramEnabled && vault.get("integration-telegram"))) {
      return sendJson(response, 409, { error: "Сначала подключите Telegram." });
    }
    await withDeliveryLock(async () => {
      if (store.get().notifications.manualReportRequest?.status === "queued") return;
      await store.updateNotifications({ manualReportRequest: { id: randomUUID(), status: "queued", requestedAt: new Date().toISOString() } });
    });
    wakeTelegram();
    return sendJson(response, 202, { ...dashboardPayload(), telegramDelivery: "queued" });
  }
  if (request.method === "GET" && pathname === "/api/reports/daily.txt") {
    const text = formatDailyBrief(dashboardPayload().dailyBrief, store.get().notifications);
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": "attachment; filename=marketops-daily-report.txt" });
    response.end(text);
    return;
  }
  if (request.method === "GET" && pathname === "/api/reports/pnl.txt") {
    const dashboard = dashboardPayload();
    const pnl = dashboard.profitability;
    const lines = [
      "MarketOps · P&L отчёт",
      `Сформирован: ${new Date().toISOString()}`,
      "",
      `Выручка: ${Math.round(pnl.totals.revenue).toLocaleString("ru-RU")} ₽`,
      `Себестоимость и расходы: ${Math.round(pnl.totals.totalCosts).toLocaleString("ru-RU")} ₽`,
      `Прибыль: ${Math.round(pnl.totals.profit).toLocaleString("ru-RU")} ₽`,
      `Маржа: ${pnl.totals.margin ?? "нет данных"}%`,
      "",
      ...pnl.products.map((item) => `${item.sku};${item.name};выручка=${item.revenue};расходы=${item.cost + item.commission + item.logistics + item.storage + item.advertising + item.tax + item.other};прибыль=${item.profit};маржа=${item.margin ?? "нет данных"}%;качество=${item.completeness}%`)
    ];
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": "attachment; filename=marketops-pnl.txt" });
    response.end(lines.join("\n"));
    return;
  }
  if (request.method === "POST" && pathname === "/api/users") {
    if (!requirePermission(response, "manage_users")) return;
    const body = await readJson(request);
    const role = String(body.role || "viewer");
    if (!ROLE_PERMISSIONS[role]) return sendJson(response, 400, { error: "Неизвестная роль." });
    const user = await store.addUser({ id: randomUUID(), name: String(body.name || "Новый пользователь").trim(), role, active: true });
    await store.addActivity({ type: "security", status: "success", title: "Добавлен пользователь", detail: `${user.name} · ${role}` });
    return sendJson(response, 201, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/users/active") {
    const body = await readJson(request);
    const changed = await store.setActiveUser(String(body.userId || ""));
    if (!changed) return sendJson(response, 404, { error: "Активный пользователь не найден." });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "PATCH" && pathname.startsWith("/api/users/")) {
    if (!requirePermission(response, "manage_users")) return;
    const userId = decodeURIComponent(pathname.slice("/api/users/".length));
    const body = await readJson(request);
    const patch = {};
    if (body.role && ROLE_PERMISSIONS[body.role]) patch.role = body.role;
    if (typeof body.active === "boolean") patch.active = body.active;
    if (body.name) patch.name = String(body.name).trim();
    const user = await store.updateUser(userId, patch);
    if (!user) return sendJson(response, 404, { error: "Пользователь не найден." });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/import/products") {
    if (!requirePermission(response, "manage_connections")) return;
    const body = await readJson(request);
    const nextState = importProductRows(body.rows, store.get(), {
      marketplace: body.marketplace,
      accountId: body.accountId,
      label: body.label
    });
    await store.replace(nextState);
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/demo/reset") {
    if (!requirePermission(response, "manage_settings")) return;
    await store.resetDemo();
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/agents/run") {
    if (!requirePermission(response, "execute")) return;
    await store.runEnabledAgents();
    await store.addActivity({ type: "agents", status: "success", title: "Агенты запущены вручную", detail: "Все активные агенты обновили текущие заключения.", source: "manual" });
    return sendJson(response, 200, dashboardPayload());
  }
  if (request.method === "POST" && pathname === "/api/agents/ai/run") {
    if (!requirePermission(response, "execute")) return;
    let access;
    try { access = await resolveAiAccess(); }
    catch (error) { return sendJson(response, 409, { error: error.message }); }
    const snapshot = dashboardPayload();
    const agentIds = store.get().agents.filter((agent) => agent.enabled).map((agent) => agent.id);
    const failures = [];
    let completed = 0;
    for (let index = 0; index < agentIds.length; index += 3) {
      const batch = agentIds.slice(index, index + 3);
      const results = await Promise.allSettled(batch.map((agentId) => prepareAgentAiAnalysis(agentId, snapshot, access)));
      for (let offset = 0; offset < results.length; offset += 1) {
        const result = results[offset];
        const agentId = batch[offset];
        if (result.status === "fulfilled") {
          await persistAgentAiAnalysis(result.value);
          completed += 1;
        } else {
          const agentView = snapshot.agents.find((agent) => agent.id === agentId);
          failures.push({ agentId, role: agentView?.role || agentId, error: result.reason?.message || "Неизвестная ошибка" });
          await store.addActivity({ type: "ai", status: "error", title: `Ошибка ИИ-разбора: ${agentView?.role || agentId}`, detail: result.reason?.message || "Неизвестная ошибка" });
        }
      }
    }
    await store.addActivity({ type: "ai", status: failures.length ? "warning" : "success", title: "Цифровая команда завершила ИИ-анализ", detail: `Готово: ${completed} из ${agentIds.length}${failures.length ? ` · ошибок: ${failures.length}` : ""}.` });
    return sendJson(response, failures.length ? 207 : 200, { ...dashboardPayload(), aiBatch: { requested: agentIds.length, completed, failures } });
  }
  if (pathname.startsWith("/api/agents/")) {
    const remainder = pathname.slice("/api/agents/".length);
    const [encodedId, operation] = remainder.split("/");
    const agentId = decodeURIComponent(encodedId);
    const currentAgent = store.get().agents.find((agent) => agent.id === agentId);
    if (!currentAgent) return sendJson(response, 404, { error: "Агент не найден." });
    if (request.method === "POST" && operation === "ai") {
      if (!requirePermission(response, "execute")) return;
      if (!currentAgent.enabled) return sendJson(response, 409, { error: "Сначала подключите агента." });
      const dashboard = dashboardPayload();
      const agentView = dashboard.agents.find((agent) => agent.id === agentId);
      try {
        const access = await resolveAiAccess();
        const result = await prepareAgentAiAnalysis(agentId, dashboard, access);
        await persistAgentAiAnalysis(result);
        return sendJson(response, 200, dashboardPayload());
      } catch (error) {
        await store.addActivity({ type: "ai", status: "error", title: `Ошибка ИИ-разбора: ${agentView.role}`, detail: error.message });
        return sendJson(response, 502, { error: `ИИ-анализ не выполнен: ${error.message}` });
      }
    }
    if (request.method === "POST" && operation === "run") {
      if (!requirePermission(response, "execute")) return;
      await store.runEnabledAgents(agentId);
      return sendJson(response, 200, dashboardPayload());
    }
    if (request.method === "PATCH" && !operation) {
      if (!requirePermission(response, "manage_settings")) return;
      const body = await readJson(request);
      const patch = {};
      if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
      if (body.mode && new Set(["monitor", "approval"]).has(body.mode)) patch.mode = body.mode;
      if (body.mode === "auto") return sendJson(response, 409, { error: "Автономный режим отключён в этой версии. Доступны только наблюдение и подготовка рекомендаций." });
      if (!Object.keys(patch).length) return sendJson(response, 400, { error: "Нет допустимых изменений агента." });
      if (patch.enabled === true) patch.lastRunAt = new Date().toISOString();
      await store.updateAgent(agentId, patch);
      return sendJson(response, 200, dashboardPayload());
    }
  }
  if (request.method === "POST" && pathname === "/api/connections") {
    if (!requirePermission(response, "manage_connections")) return;
    const body = await readJson(request);
    const marketplace = body.marketplace;
    const credentials = marketplace === "ozon"
      ? {
          clientId: String(body.clientId || "").trim(), apiKey: String(body.apiKey || "").trim(),
          performanceClientId: String(body.performanceClientId || "").trim(),
          performanceClientSecret: String(body.performanceClientSecret || "").trim()
        }
      : { token: String(body.token || "").trim() };
    let verification;
    try { verification = await testMarketplaceConnection(marketplace, credentials); }
    catch (error) { return sendJson(response, 400, { error: `Подключение не подтверждено: ${error.message}` }); }
    const id = `${marketplace}-${randomUUID()}`;
    await vault.set(id, credentials);
    await store.upsertConnection({
      id,
      marketplace,
      label: String(body.label || "").trim() || verification.accountName || marketplaceLabel(marketplace),
      accountName: verification.accountName,
      externalId: verification.externalId,
      enabled: true,
      status: "connected",
      dataMode: "api",
      lastSyncAt: new Date().toISOString(),
      lastError: null,
      capabilities: verification.capabilities || []
    });
    try {
      const connection = store.get().connections.find((item) => item.id === id);
      await syncConnection(connection, "connection");
    } catch (error) {
      await store.updateConnection(id, { status: "partial", lastError: `Ключ проверен, но каталог пока не загружен: ${error.message}` });
    }
    return sendJson(response, 201, dashboardPayload());
  }
  if (pathname.startsWith("/api/connections/")) {
    const remainder = pathname.slice("/api/connections/".length);
    const parts = remainder.split("/");
    const connectionId = decodeURIComponent(parts[0]);
    const operation = parts[1];
    const connection = (store.get().connections || []).find((item) => item.id === connectionId);
    if (!connection) return sendJson(response, 404, { error: "Подключение не найдено." });
    if (request.method === "PATCH" && !operation) {
      if (!requirePermission(response, "manage_connections")) return;
      const body = await readJson(request);
      if (typeof body.enabled !== "boolean") return sendJson(response, 400, { error: "Укажите состояние подключения." });
      await store.updateConnection(connectionId, { enabled: body.enabled, status: body.enabled ? "connected" : "disabled" });
      return sendJson(response, 200, dashboardPayload());
    }
    if (request.method === "POST" && operation === "sync") {
      if (!requirePermission(response, "manage_connections")) return;
      if (!connection.enabled) return sendJson(response, 409, { error: "Сначала включите подключение." });
      try {
        await syncConnection(connection, "manual");
        await store.runEnabledAgents();
        return sendJson(response, 200, dashboardPayload());
      } catch (error) {
        return sendJson(response, 502, { error: `Ошибка синхронизации: ${error.message}` });
      }
    }
    if (request.method === "DELETE" && !operation) {
      if (!requirePermission(response, "manage_connections")) return;
      if (connection.dataMode === "api") await vault.delete(connectionId);
      await store.removeConnection(connectionId);
      return sendJson(response, 200, dashboardPayload());
    }
  }
  if (pathname.startsWith("/api/actions/") && request.method === "POST") {
    const [encodedActionId, operation] = pathname.slice("/api/actions/".length).split("/");
    const actionId = decodeURIComponent(encodedActionId);
    const currentState = store.get();
    const action = analyzeState(currentState).actions.find((item) => item.id === actionId);
    if (!action) return sendJson(response, 404, { error: "Действие не найдено." });
    const connection = (currentState.connections || []).find((item) => item.id === action.accountId) || null;
    if (operation === "preview") {
      return sendJson(response, 200, { preview: previewExecution(action, connection, currentState.executionPolicy) });
    }
    if (operation === "execute") {
      if (!requirePermission(response, "execute")) return;
      if (currentState.executionPolicy.requireApproval && action.status !== "approved") return sendJson(response, 409, { error: "Сначала согласуйте действие." });
      const credentials = connection?.dataMode === "api" ? vault.get(connection.id) : null;
      let result;
      try { result = await executeAction({ action, connection, credentials, policy: currentState.executionPolicy }); }
      catch (error) { return sendJson(response, 409, { error: error.message, preview: previewExecution(action, connection, currentState.executionPolicy) }); }
      const execution = {
        id: randomUUID(), actionId: action.id, title: action.title, marketplace: action.marketplace, connectionId: action.accountId,
        operation: action.operation, status: "completed", executedAt: new Date().toISOString(), executedBy: currentState.activeUserId,
        result: result.result, rollback: result.rollback, rolledBackAt: null
      };
      await store.addExecution(execution);
      if (result.result?.type === "work_item") {
        await store.addWorkItem({ id: randomUUID(), actionId: action.id, title: action.title, ownerAgentId: action.ownerAgentId, status: "open", createdAt: new Date().toISOString(), steps: action.steps, payload: action.operation?.payload || {} });
      }
      await store.updateActionStatus(action.id, "done");
      const simulated = result.result?.type === "simulated_external";
      await store.addActivity({ type: "execution", status: simulated ? "warning" : "success", title: `${simulated ? "Смоделировано" : "Выполнено"}: ${action.title}`, detail: simulated ? "Демо-подключение: внешнее действие не отправлялось на маркетплейс." : action.operation?.scope === "external" ? "Операция применена через API и записана в журнал." : "Создана внутренняя рабочая задача.", source: "manual" });
      return sendJson(response, 200, dashboardPayload());
    }
  }
  if (pathname.startsWith("/api/executions/") && request.method === "POST") {
    const [encodedExecutionId, operation] = pathname.slice("/api/executions/".length).split("/");
    if (operation !== "rollback") return sendJson(response, 404, { error: "Операция не найдена." });
    if (!requirePermission(response, "execute")) return;
    const executionId = decodeURIComponent(encodedExecutionId);
    const currentState = store.get();
    const execution = (currentState.executions || []).find((item) => item.id === executionId);
    if (!execution) return sendJson(response, 404, { error: "Запись исполнения не найдена." });
    if (execution.rolledBackAt) return sendJson(response, 409, { error: "Операция уже отменена." });
    const credentials = execution.connectionId ? vault.get(execution.connectionId) : null;
    try {
      const result = await rollbackExecution({ execution, credentials });
      await store.updateExecution(executionId, { status: "rolled_back", rolledBackAt: new Date().toISOString(), rollbackResult: result });
      await store.updateActionStatus(execution.actionId, "approved");
      await store.addActivity({ type: "execution", status: "warning", title: `Откат: ${execution.title}`, detail: "Предыдущее внешнее состояние восстановлено." });
      return sendJson(response, 200, dashboardPayload());
    } catch (error) { return sendJson(response, 409, { error: error.message }); }
  }
  if (request.method === "PATCH" && pathname.startsWith("/api/actions/")) {
    const actionId = decodeURIComponent(pathname.slice("/api/actions/".length));
    if (!requirePermission(response, "approve")) return;
    const body = await readJson(request);
    if (!new Set(["pending", "approved", "done"]).has(body.status)) {
      return sendJson(response, 400, { error: "Недопустимый статус действия." });
    }
    const current = analyzeState(store.get());
    if (!current.actions.some((action) => action.id === actionId)) {
      return sendJson(response, 404, { error: "Действие не найдено." });
    }
    await store.updateActionStatus(actionId, body.status);
    return sendJson(response, 200, dashboardPayload());
  }
  return sendJson(response, 404, { error: "API endpoint не найден." });
}

async function serveStatic(response, pathname) {
  const requested = pathname === "/" ? "index.html" : pathname.slice(1);
  const filePath = path.resolve(publicDir, requested);
  if (!filePath.startsWith(`${publicDir}${path.sep}`) && filePath !== path.join(publicDir, "index.html")) {
    return sendJson(response, 403, { error: "Доступ запрещён." });
  }
  try {
    const file = await readFile(filePath);
    response.writeHead(200, { "Content-Type": contentTypes[path.extname(filePath)] || "application/octet-stream" });
    response.end(file);
  } catch (error) {
    if (error.code === "ENOENT") return sendJson(response, 404, { error: "Файл не найден." });
    throw error;
  }
}

async function handleChatGPTCallback(response, url) {
  let ok = false;
  let message;
  try {
    const connection = await completeChatGPTSignIn({ vault, query: url.searchParams });
    const selectedModel = connection.models?.[0]?.slug || store.get().aiSettings?.model || DEFAULT_AI_MODEL;
    await store.updateAiSettings({ provider: "chatgpt", model: selectedModel });
    await store.addActivity({ type: "ai", status: "success", title: "Подписка ChatGPT подключена", detail: `${connection.email || "Аккаунт OpenAI"} · доступно моделей: ${connection.models?.length || 0}.` });
    ok = true;
    message = "ChatGPT подключён. Вернитесь в кабинет — агенты готовы к работе.";
  } catch (error) {
    message = `Не удалось подключить ChatGPT: ${error.message}`;
  }
  const payload = JSON.stringify({ type: "chatgpt-auth", ok, message }).replace(/</g, "\\u003c");
  const html = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Подключение ChatGPT</title><style>body{font-family:system-ui,sans-serif;background:#f4f6fb;color:#16213d;display:grid;place-items:center;min-height:100vh;margin:0}.card{max-width:560px;background:white;border:1px solid #dfe4ef;border-radius:18px;padding:28px;box-shadow:0 18px 60px #22315a18}h1{font-size:22px;margin:0 0 12px}p{line-height:1.55;color:#59657c}button{border:0;border-radius:10px;padding:11px 16px;background:#6c3df4;color:white;font-weight:700;cursor:pointer}</style><main class="card"><h1>${ok ? "Подключение завершено" : "Подключение не завершено"}</h1><p id="message"></p><button onclick="window.close()">Закрыть окно</button></main><script>const result=${payload};document.getElementById('message').textContent=result.message;window.opener?.postMessage(result,window.location.origin);if(result.ok)setTimeout(()=>window.close(),1800);</script></html>`;
  response.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  response.end(html);
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || `${host}:${port}`}`);
    if (url.pathname === "/auth/callback") await handleChatGPTCallback(response, url);
    else if (url.pathname.startsWith("/api/")) await handleApi(request, response, url.pathname);
    else await serveStatic(response, url.pathname);
  } catch (error) {
    const status = error instanceof SyntaxError ? 400 : 500;
    sendJson(response, status, { error: error.message || "Внутренняя ошибка сервера." });
  }
});

server.listen(port, host, () => {
  console.log(`Marketplace Operations Center: http://${host}:${port}`);
});

const agentTimer = setInterval(() => {
  const automation = store.get().automation;
  if (!automation.enabled) return;
  runSystemCycle("scheduler", false).catch((error) => console.error("Automation cycle failed:", error.message));
}, 60 * 1000);
agentTimer.unref();
setInterval(wakeTelegram, 60_000).unref();

function shutdown() {
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
