import { readFile, writeFile } from "node:fs/promises";

const siteUrl = String(process.env.MARKETOPS_URL || "").replace(/\/$/, "");
const bridgeSecret = String(process.env.MARKETOPS_BRIDGE_SECRET || "");
const botToken = String(process.env.TELEGRAM_BOT_TOKEN || "");
const chatId = String(process.env.TELEGRAM_CHAT_ID || "");
const statePath = process.env.BRIDGE_STATE_FILE || new URL("./state.json", import.meta.url).pathname;
const pollIntervalMs = Math.max(60_000, Number(process.env.POLL_INTERVAL_MS || 300_000));

if (!siteUrl || !bridgeSecret || !botToken || !chatId) {
  throw new Error("Нужны MARKETOPS_URL, MARKETOPS_BRIDGE_SECRET, TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID.");
}

async function readState() {
  try { return JSON.parse(await readFile(statePath, "utf8")); }
  catch { return { fingerprint: null }; }
}

async function writeState(state) {
  await writeFile(statePath, `${JSON.stringify(state)}\n`, { mode: 0o600 });
}

async function fetchBrief() {
  const response = await fetch(`${siteUrl}/api/telegram/brief`, {
    headers: { "x-marketops-bridge-secret": bridgeSecret },
    signal: AbortSignal.timeout(20_000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `MarketOps вернул HTTP ${response.status}`);
  if (!body.fingerprint || !body.text) throw new Error("MarketOps вернул неполный Telegram-отчёт.");
  return body;
}

async function sendTelegram(text) {
  const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(20_000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.ok) throw new Error(body.description || `Telegram вернул HTTP ${response.status}`);
}

async function runOnce() {
  const report = await fetchBrief();
  const state = await readState();
  if (state.fingerprint === report.fingerprint) return false;
  await sendTelegram(report.text);
  await writeState({ fingerprint: report.fingerprint, sentAt: new Date().toISOString(), title: report.title });
  console.log(`Telegram report sent: ${report.title}`);
  return true;
}

async function tick() {
  try { await runOnce(); }
  catch (error) { console.error(`Telegram bridge failed: ${error.message}`); }
}

console.log(`Telegram bridge started; polling every ${Math.round(pollIntervalMs / 1000)}s`);
await tick();
setInterval(tick, pollIntervalMs).unref();
