import { randomUUID } from "node:crypto";
import { buildMonitoringReport, moscowDay } from "./monitoring.mjs";

const display = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const signed = (number) => `${number > 0 ? "+" : ""}${display.format(number)}`;

export function formatMonitoringDaily(report, alerts, settings = {}) {
  const selected = new Set(settings.reportSections || ["summary", "kpis", "categories", "stock", "finance"]);
  const metricLine = (item) => {
    if (item.value === null) return `• ${item.label} · н/д`;
    const delta = item.delta === null ? "" : `, ${signed(item.delta)} п.п.`;
    const change = item.change === null ? `без базы${delta}` : `${signed(item.change)}%${delta}`;
    return `• ${item.label} · ${display.format(item.value)}${item.unit} (${change})`;
  };
  const lines = [`MarketOps · ${report.day} МСК`, `Сравнение с ${report.previousDay}`];
  if (selected.has("summary")) lines.push(`Кабинеты: ${report.accounts.length}`);
  for (const account of report.accounts) {
    lines.push("", `◆ ${account.name}${account.mode === "demo" ? " (демо)" : ""}`);
    if (selected.has("kpis")) lines.push(...account.metrics.map(metricLine));
    else if (selected.has("finance")) lines.push(...account.metrics.filter((item) => item.key.startsWith("margin")).map(metricLine));
    if (selected.has("categories")) {
      for (const category of account.categories) lines.push("", `▪ ${category.name}`, ...category.metrics.map(metricLine));
    }
    if (selected.has("stock")) {
      const stock = alerts.excess.filter((item) => item.accountId === account.id)
        .sort((a, b) => a.category.localeCompare(b.category, "ru") || a.sku.localeCompare(b.sku));
      lines.push("", "Сток более 60 дней / запас без продаж");
      if (!stock.length) lines.push("Нет подтверждённых позиций.");
      for (const item of stock) {
        const coverage = item.coverageDays === null ? "без продаж за 30 дней" : `${display.format(item.coverageDays)} дн.`;
        lines.push(`• ${item.category} · ${item.sku} · ${display.format(item.stock)} шт. · ${coverage}`);
      }
    }
    if (selected.has("advertising")) {
      const breaches = alerts.advertising.filter((item) => item.accountId === account.id);
      if (breaches.length) lines.push("", "Превышения в РК", ...breaches.map(alertLine));
    }
  }
  if (selected.has("dataQuality")) lines.push("", "н/д — источник не передал показатель. Проценты сравниваются только при ненулевой базе.");
  return lines.join("\n");
}

function alertLine(item) {
  return `• ${[item.account, item.name, item.sku === "—" ? "" : item.sku, item.detail].filter(Boolean).join(" · ")}`;
}

export function telegramMessages(text, max = 3700) {
  const pages = [];
  for (let offset = 0; offset < text.length;) {
    let end = Math.min(text.length, offset + max);
    if (end < text.length) {
      const line = text.lastIndexOf("\n", end - 1);
      if (line >= offset + Math.floor(max / 2)) end = line + 1;
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1;
    }
    pages.push(text.slice(offset, end).trim());
    offset = end;
  }
  return pages.length > 1 ? pages.map((page, index) => `${index + 1}/${pages.length} · MarketOps\n${page}`) : pages;
}

export function dailyReportDue(notifications, now) {
  if (!notifications?.dailyReportEnabled) return false;
  const time = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  const target = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(notifications.dailyReportTime) ? notifications.dailyReportTime : "09:00";
  const sent = notifications.lastDailySentAt && Date.parse(notifications.lastDailySentAt);
  const lastDay = notifications.lastDailyScheduleDay || (sent ? moscowDay(new Date(sent)) : null);
  return lastDay !== moscowDay(now) && time >= target;
}

export function nextTelegramJob(state, alerts, now = new Date(), journal = []) {
  const settings = state.notifications || {};
  if (settings.deliveryJob) return settings.deliveryJob;
  if (settings.testRequest?.status === "queued") {
    return {
      id: settings.testRequest.id, kind: "test", index: 0,
      messages: ["MarketOps · тестовое сообщение. Telegram-уведомления работают."]
    };
  }
  if (settings.manualReportRequest?.status === "queued") {
    const connections = (state.connections || []).filter((account) => account.enabled && account.dataMode !== "demo");
    const report = buildMonitoringReport({ ...state, connections }, now);
    const text = formatMonitoringDaily(report, alerts, settings);
    return {
      id: settings.manualReportRequest.id, kind: "manual", index: 0,
      messages: telegramMessages(text)
    };
  }
  const connections = (state.connections || []).filter((account) => account.enabled && account.dataMode !== "demo");
  if (connections.length && dailyReportDue(settings, now)) {
    const report = buildMonitoringReport({ ...state, connections }, now);
    const text = formatMonitoringDaily(report, alerts, settings);
    const selected = new Set(settings.reportSections || []);
    const entries = journal.filter((item) => item.at && moscowDay(new Date(item.at)) === report.day);
    const changes = selected.has("journal") && entries.length
      ? ["Журнал изменений", ...entries.map((entry) => `• ${entry.entityName || entry.entityId} · ${entry.field}: ${entry.before} → ${entry.after}`)].join("\n") : "";
    return {
      id: randomUUID(), kind: "daily", index: 0, day: report.day, scheduledFor: moscowDay(now),
      messages: telegramMessages([text, changes].filter(Boolean).join("\n\n"))
    };
  }
  const sent = new Set(settings.deliveredAlertKeys || []);
  const candidates = [...alerts.advertising, ...alerts.lowStock, ...alerts.competitors].filter((item) => !sent.has(item.key));
  if (!candidates.length) return null;
  const labels = { drr: "Превышение ДРР", basket: "Дорогая корзина", "home-share": "Доля главной выше лимита", "low-stock": "Низкие остатки", "competitor-price": "Изменение цен конкурентов" };
  const groups = new Map();
  for (const item of candidates) {
    if (!groups.has(item.type)) groups.set(item.type, []);
    groups.get(item.type).push(alertLine(item));
  }
  const sections = [...groups].map(([type, lines]) => [labels[type], ...lines].join("\n"));
  return {
    id: randomUUID(), kind: "alerts", index: 0,
    keys: candidates.map((item) => item.key), messages: telegramMessages(`MarketOps\n\n${sections.join("\n\n")}`)
  };
}

export function acknowledgeTelegramPage(settings, id, index, now = new Date()) {
  const job = settings.deliveryJob;
  if (job?.id !== id || job.index !== index) return null;
  const last = index + 1 === job.messages.length;
  if (!last) return { deliveryJob: { ...job, index: index + 1 } };
  const at = now.toISOString();
  const patch = { deliveryJob: null, lastSentAt: at };
  if (job.kind === "daily") {
    patch.lastDailySentAt = at;
    patch.lastDailyScheduleDay = job.scheduledFor;
  }
  if (job.kind === "test") patch.testRequest = { ...settings.testRequest, status: "sent", deliveredAt: at };
  if (job.kind === "manual") patch.manualReportRequest = { ...settings.manualReportRequest, status: "sent", deliveredAt: at };
  if (job.kind === "alerts") patch.deliveredAlertKeys = [...new Set([...settings.deliveredAlertKeys || [], ...job.keys])].slice(-10000);
  return patch;
}
