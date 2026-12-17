const siteUrl = String(process.env.MARKETOPS_URL || "").replace(/\/$/, "");
const bridgeSecret = String(process.env.MARKETOPS_BRIDGE_SECRET || "");
const botToken = String(process.env.TELEGRAM_BOT_TOKEN || "");
const chatId = String(process.env.TELEGRAM_CHAT_ID || "");
const pollIntervalMs = Math.max(60_000, Number(process.env.POLL_INTERVAL_MS) || 300_000);

if (!siteUrl || !bridgeSecret || !botToken || !chatId) {
  throw new Error("Нужны MARKETOPS_URL, MARKETOPS_BRIDGE_SECRET, TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID.");
}

async function marketops(operation, payload = {}) {
  const response = await fetch(`${siteUrl}/api/telegram/outbox/${operation}`, {
    method: "POST",
    headers: { "x-marketops-bridge-secret": bridgeSecret, "Content-Type": "application/json" },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(20_000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `MarketOps вернул HTTP ${response.status}`);
  return body;
}

async function sendTelegram(text) {
  const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(20_000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.ok) throw new Error(body.description || `Telegram вернул HTTP ${response.status}`);
}

async function drain() {
  for (let cycle = 0; cycle < 32; cycle += 1) {
    const { page } = await marketops("next");
    if (!page) return;
    await sendTelegram(page.text);
    const { accepted } = await marketops("ack", { id: page.id, index: page.index });
    if (!accepted) throw new Error("MarketOps не подтвердил доставку. Проверьте, работает ли только один bridge.");
    console.log(`Telegram delivery: ${page.kind}, page ${page.index + 1}`);
  }
}

if (process.argv.includes("--once")) {
  await drain();
} else {
  console.log(`Telegram bridge started; polling every ${Math.round(pollIntervalMs / 1000)}s`);
  async function tick() {
    try { await drain(); }
    catch (error) { console.error(`Telegram bridge failed: ${error.message}`); }
    setTimeout(tick, pollIntervalMs);
  }
  await tick();
}
