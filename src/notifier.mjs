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

export function formatDailyBrief(brief, options = {}) {
  const selected = new Set(options.reportSections || ["summary", "kpis", "categories", "advertising", "stock", "competitors", "finance", "journal", "recommendations", "dataQuality"]);
  const include = (name) => selected.has(name);
  const decisions = brief.decisions.slice(0, 5).map((item, index) => `${index + 1}. ${item.title} — контроль: ${item.metric}`).join("\n");
  const value = (item) => item.value === null || item.value === undefined ? "нет данных" : `${Math.round(item.value).toLocaleString("ru-RU")}${item.unit || (["orders-units", "sales-units", "baskets"].includes(item.id) ? " шт." : " ₽")}`;
  const trend = (item) => item.changePercent === null || item.changePercent === undefined ? "без сопоставимой базы" : `${item.changePercent >= 0 ? "+" : ""}${item.changePercent}%`;
  const kpis = (brief.kpis || []).map((item) => `• ${item.label}: ${value(item)} (${trend(item)})`).join("\n");
  const categories = (brief.categories || []).slice(0, 10).map((item) => `• ${item.name}: заказы ${item.orders} шт.; продажи ${item.sales} шт. / ${Math.round(item.revenue).toLocaleString("ru-RU")} ₽; ДРР ${item.drrToSales ?? "—"}%; маржа ${item.margin ?? "—"}%`).join("\n");
  const excess = (brief.excessStock || []).slice(0, 20).map((item) => `• ${item.category} · ${item.sku} · ${item.name}: ${item.stock} шт., ${item.coverageDays === null ? "без продаж" : `${Math.round(item.coverageDays)} дн.`}${item.stockBasis === "forecast" ? `, прогноз ${Math.round(item.projectedStock)} шт.` : item.stockBasis === "minimum" ? ", минимум (неполные данные)" : ""}`).join("\n");
  const alerts = brief.alerts || {};
  const drrAlerts = (alerts.drr || []).slice(0, 20).map((item) => `• ${item.sku || "без SKU"} · ${item.name}: ${item.detail}`).join("\n");
  const lowStockAlerts = (alerts.lowStock || []).slice(0, 20).map((item) => `• ${item.sku || "без SKU"} · ${item.name}: ${item.detail}`).join("\n");
  const competitorAlerts = (alerts.competitors || []).slice(0, 20).map((item) => `• ${item.name}: ${item.detail}`).join("\n");
  const advertising = (brief.advertising || []).filter((item) => item.drr !== null || item.basketPrice !== null).slice(0, 10).map((item) => `• ${item.name} · ${item.sku || "без SKU"}: ДРР ${item.drr === null ? "нет данных" : `${item.drr}%`}; цена корзины ${item.basketPrice === null ? "нет данных" : `${Math.round(item.basketPrice).toLocaleString("ru-RU")} ₽`}`).join("\n");
  const abc = (brief.abcAnalysis?.summary || []).map((item) => `• ${item.group}: ${item.products} SKU · ${Math.round(item.revenue).toLocaleString("ru-RU")} ₽`).join("\n");
  const journal = (brief.journal || []).slice(0, 10).map((item) => `• ${item.entityName || item.entityId}: ${item.field} ${item.before} → ${item.after}`).join("\n");
  const report = [
    `MarketOps · ${brief.title}`,
    include("summary") ? brief.executiveSummary : "",
    "",
    include("summary") ? brief.highlights.map((item) => `• ${item}`).join("\n") : "",
    include("kpis") && kpis ? `\nKPI за период:\n${kpis}` : "",
    include("categories") && categories ? `\nПо категориям:\n${categories}` : "",
    include("advertising") && advertising ? `\nРеклама:\n${advertising}` : "",
    include("stock") ? `\nСток более 60 дней:\n${excess || "нет"}${lowStockAlerts ? `\n\nНизкий остаток:\n${lowStockAlerts}` : ""}` : "",
    include("competitors") && competitorAlerts ? `\nИзменения цен конкурентов:\n${competitorAlerts}` : "",
    include("finance") ? `\nP&L:\n• Выручка: ${Math.round(brief.pnl?.revenue || 0).toLocaleString("ru-RU")} ₽\n• Прибыль: ${Math.round(brief.pnl?.profit || 0).toLocaleString("ru-RU")} ₽\n• Маржа: ${brief.pnl?.margin ?? "нет данных"}%\nABC:\n${abc || "нет данных"}` : "",
    include("journal") && journal ? `\nЖурнал изменений:\n${journal}` : "",
    include("recommendations") && decisions ? `\nРешения:\n${decisions}` : "",
    include("dataQuality") ? `\nКачество данных:\n${brief.periodBasis?.note || "нет описания базы сравнения"}\nРиск недополученной выручки: ${Math.round(brief.riskEstimate.missedRevenue).toLocaleString("ru-RU")} ₽.` : ""
  ].filter(Boolean).join("\n");
  return report.length > 3900 ? `${report.slice(0, 3880).trimEnd()}\n… отчёт сокращён до лимита Telegram` : report;
}

export async function testTelegram(credentials) {
  if (!credentials?.token || !credentials?.chatId) throw new Error("Укажите токен бота и Chat ID.");
  return telegramRequest(credentials.token, "sendMessage", {
    chat_id: credentials.chatId,
    text: "MarketOps подключён. Уведомления о кабинетах WB и Ozon готовы к работе.",
    disable_web_page_preview: true
  });
}

export async function sendTelegramBrief(credentials, brief, options = {}) {
  return telegramRequest(credentials.token, "sendMessage", {
    chat_id: credentials.chatId,
    text: formatDailyBrief(brief, options),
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

export async function sendTelegramText(credentials, text) {
  return telegramRequest(credentials.token, "sendMessage", {
    chat_id: credentials.chatId, text, disable_web_page_preview: true
  });
}
