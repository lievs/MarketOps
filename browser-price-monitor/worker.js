import { readDisplayedWbPrice } from "./card-price.js";

const alarm = "marketops-browser-price";
let running;

async function ensureSchedule() {
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  if (!(await chrome.alarms.get(alarm))) await chrome.alarms.create(alarm, { periodInMinutes: 5 });
}

async function api(config, path, observation) {
  const response = await fetch(`${config.origin}/api/competitor-browser/${path}`, {
    method: observation ? "POST" : "GET",
    headers: { "X-MarketOps-Price-Secret": config.secret, ...(observation ? { "Content-Type": "application/json" } : {}) },
    body: observation ? JSON.stringify(observation) : undefined,
    signal: AbortSignal.timeout(12_000), redirect: "error"
  });
  const body = await response.json().catch(() => ({}));
  if (response.status === 409 && observation) return { recorded: false };
  if (!response.ok) throw new Error(body.error || `MarketOps вернул HTTP ${response.status}.`);
  if (!observation && !Array.isArray(body.targets)) throw new Error("По указанному адресу не найдена очередь MarketOps.");
  return body;
}

async function checkCard(target) {
  if (!/^[1-9]\d{0,15}$/.test(target.sku)) throw new Error("Некорректный артикул WB в очереди.");
  const tab = await chrome.tabs.create({ url: `https://www.wildberries.ru/catalog/${target.sku}/detail.aspx`, active: false });
  try {
    const deadline = Date.now() + 23_000;
    while (Date.now() < deadline) {
      const current = await chrome.tabs.get(tab.id).catch(() => null);
      if (!current) return null;
      if (current.status === "complete") {
        if (!/^https:\/\/(?:www\.)?wildberries\.ru\//.test(current.url || "")) return null;
        const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readDisplayedWbPrice, args: [target.sku] }).catch(() => []);
        if (result?.result > 0) return result.result;
      }
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
    return null;
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

async function checkDueCards() {
  const { config } = await chrome.storage.local.get("config");
  if (!config?.origin || !config.secret) return "Укажите адрес MarketOps и ключ сборщика.";
  const { targets } = await api(config, "queue");
  let saved = 0;
  let unavailable = 0;
  for (const target of targets) {
    const priceKopecks = await checkCard(target);
    const result = await api(config, "observations", { trackerId: target.trackerId, sku: target.sku, priceKopecks });
    if (result.recorded) {
      if (result.priceAvailable) saved += 1;
      else unavailable += 1;
    }
  }
  return targets.length ? `Цены сохранены: ${saved}. Цена недоступна: ${unavailable}.` : "Карточек, ожидающих проверки, сейчас нет.";
}

function run() {
  running ||= (async () => {
    let message;
    try { message = await checkDueCards(); }
    catch (error) { message = error.message; }
    await chrome.storage.local.set({ lastCheck: { at: new Date().toISOString(), message } });
    return message;
  })().finally(() => { running = null; });
  return running;
}

chrome.runtime.onInstalled.addListener(ensureSchedule);
chrome.runtime.onStartup.addListener(ensureSchedule);
chrome.alarms.onAlarm.addListener((event) => { if (event.name === alarm) run(); });
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message !== "check-prices" || sender.url !== chrome.runtime.getURL("settings.html")) return false;
  ensureSchedule().then(run).then(reply, (error) => reply(error.message));
  return true;
});
