async function telegramRequest(token, method, payload) {
  let response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000)
    });
  } catch (error) {
    const cause = error.cause?.code || error.cause?.message || error.code || error.message || "неизвестная ошибка сети";
    throw new Error(`Не удалось подключиться к Telegram API: ${cause}`);
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.ok) throw new Error(body.description || `Telegram вернул HTTP ${response.status}`);
  return body.result;
}

export function formatDailyBrief(brief) {
  const decisions = brief.decisions.slice(0, 5).map((item, index) => `${index + 1}. ${item.title} — контроль: ${item.metric}`).join("\n");
  const value = (item) => item.value === null || item.value === undefined ? "нет данных" : `${Math.round(item.value).toLocaleString("ru-RU")}${item.unit || (["orders-units", "sales-units", "baskets"].includes(item.id) ? " шт." : " ₽")}`;
  const trend = (item) => item.changePercent === null || item.changePercent === undefined ? "без сопоставимой базы" : `${item.changePercent >= 0 ? "+" : ""}${item.changePercent}%`;
  const kpis = (brief.kpis || []).map((item) => `• ${item.label}: ${value(item)} (${trend(item)})`).join("\n");
  const categories = (brief.categories || []).slice(0, 10).map((item) => `• ${item.name}: заказы ${item.orders} шт.; продажи ${item.sales} шт. / ${Math.round(item.revenue).toLocaleString("ru-RU")} ₽; ДРР ${item.drrToSales ?? "—"}%; маржа ${item.margin ?? "—"}%`).join("\n");
  const excess = (brief.excessStock || []).slice(0, 20).map((item) => `• ${item.category} · ${item.sku} · ${item.name}: ${item.stock} шт., ${item.coverageDays} дн.`).join("\n");
  return [
    `MarketOps · ${brief.title}`,
    brief.executiveSummary,
    "",
    ...brief.highlights.map((item) => `• ${item}`),
    kpis ? `\nKPI за день:\n${kpis}` : "",
    categories ? `\nПо категориям:\n${categories}` : "",
    `\nСток более 60 дней:\n${excess || "нет"}`,
    decisions ? `\nРешения:\n${decisions}` : "",
    `\nРиск недополученной выручки: ${Math.round(brief.riskEstimate.missedRevenue).toLocaleString("ru-RU")} ₽.`,
    brief.riskEstimate.note
  ].filter(Boolean).join("\n");
}

export async function testTelegram(credentials) {
  if (!credentials?.token || !credentials?.chatId) throw new Error("Укажите токен бота и Chat ID.");
  return telegramRequest(credentials.token, "sendMessage", {
    chat_id: credentials.chatId,
    text: "MarketOps подключён. Уведомления о кабинетах WB и Ozon готовы к работе.",
    disable_web_page_preview: true
  });
}

export async function sendTelegramBrief(credentials, brief) {
  return telegramRequest(credentials.token, "sendMessage", {
    chat_id: credentials.chatId,
    text: formatDailyBrief(brief),
    disable_web_page_preview: true
  });
}

export async function sendTelegramAlert(credentials, text) {
  return telegramRequest(credentials.token, "sendMessage", {
    chat_id: credentials.chatId,
    text: `MarketOps\n${text}`,
    disable_web_page_preview: true
  });
}
