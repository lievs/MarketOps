const state = { dashboard: null, view: "overview", actionFilter: "active", productQuery: "", contentQuery: "", contentStatus: "all", contentLimit: 30, marketFilter: "all", marketScore: 0, marketQuery: "", marketMode: "fit", marketWatchOnly: false, scenarioCandidateId: null, competitorId: null, wbAccount: "all", wbCategory: "all" };

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const money = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 0 });
const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });

const escapeHtml = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[character]));

function trend(value, suffix = "%") {
  const numeric = Number(value) || 0;
  const direction = numeric > 0 ? "up" : numeric < 0 ? "down" : "neutral";
  const sign = numeric > 0 ? "+" : "";
  return `<span class="trend ${direction}">${sign}${number.format(numeric)}${suffix} к прошлому периоду</span>`;
}

function showToast(message, type = "success") {
  const toast = $("#toast");
  toast.textContent = message;
  toast.className = `toast show ${type === "error" ? "error" : ""}`;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { toast.className = "toast"; }, 3200);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Не удалось выполнить запрос.");
  return body;
}

async function loadDashboard(showLoader = true) {
  if (showLoader) $("#loading").classList.remove("hidden");
  try {
    state.dashboard = await api("/api/dashboard");
    renderAll();
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    $("#loading").classList.add("hidden");
  }
}

function renderAll() {
  const data = state.dashboard;
  $("#account-name").textContent = data.meta?.accountName || "Кабинет";
  $("#updated-at").textContent = formatDate(data.meta?.updatedAt);
  $("#period-label").textContent = data.meta?.periodLabel || "Текущий период";
  $("#nav-action-count").textContent = data.summary.activeActions;
  $("#nav-agent-count").textContent = data.agents.filter((agent) => agent.enabled).length;
  $("#nav-market-count").textContent = data.marketRadar?.summary?.priority || 0;
  renderActiveUser();
  renderHero();
  renderOverviewReport();
  renderWbMonitoring();
  renderKpis();
  renderMarketplaceSummary();
  renderRevenueChart();
  renderFocus();
  renderStock();
  renderStockViews();
  renderWorkplaces();
  renderAgents();
  renderAssistantChat();
  renderActions();
  renderMarketRadar();
  renderProducts();
  renderContentAudit();
  renderAds();
  renderConnections();
  renderSystem();
  renderJournal();
  renderNotifications();
  renderCompetitors();
  renderFinance();
  renderSupply();
  renderCommunications();
  renderDailyReport();
  renderReconciliation();
  renderPermissionState();
}

function renderStockViews() {
  const products = state.dashboard.products || [];
  const excess = state.dashboard.dailyBrief?.excessStock || [];
  const hasWms = products.some((product) => product.stockSources?.wms !== undefined);
  const hasSelSup = products.some((product) => product.stockSources?.selsup !== undefined);
  const stockSummary = $("#stock-source-summary");
  if (stockSummary) {
    stockSummary.innerHTML = [
      ["WB", `${products.length} SKU`],
      ["WMS", hasWms ? "подключён" : "нет источника"],
      ["SelSup", hasSelSup ? "подключён" : "нет источника"],
      ["Расхождения", "—"]
    ].map(([label, value]) => `<div class="ad-mini"><span>${label}</span><strong>${value}</strong></div>`).join("");
  }
  const stockTable = $("#stock-reconciliation-table");
  if (stockTable) {
    stockTable.innerHTML = products.map((product) => {
      const wms = product.stockSources?.wms;
      const selsup = product.stockSources?.selsup;
      return `<tr><td class="product-cell"><strong>${escapeHtml(product.sku)}</strong><span>${escapeHtml(product.name)}</span></td><td>${escapeHtml(product.content?.category || product.category || "Без категории")}</td><td>${number.format(product.stock)} шт.</td><td>${wms === undefined ? "нет источника" : `${number.format(wms)} шт.`}</td><td>${selsup === undefined ? "нет источника" : `${number.format(selsup)} шт.`}</td><td><span class="metric-status ${wms === undefined || selsup === undefined ? "warn" : ""}">${wms === undefined || selsup === undefined ? "неполная сверка" : "сверено"}</span></td></tr>`;
    }).join("") || `<tr><td colspan="6">Остатки не загружены.</td></tr>`;
  }
  const excessSummary = $("#excess-stock-summary");
  if (excessSummary) {
    excessSummary.innerHTML = [["Артикулов", excess.length], ["Остаток", `${number.format(excess.reduce((sum, item) => sum + Number(item.stock || 0), 0))} шт.`], ["Порог", "> 60 дней"], ["Источник", "текущий срез"]].map(([label, value]) => `<div class="ad-mini"><span>${label}</span><strong>${value}</strong></div>`).join("");
  }
  const excessTable = $("#excess-stock-table");
  if (excessTable) {
    excessTable.innerHTML = excess.map((item) => `<tr><td class="product-cell"><strong>${escapeHtml(item.sku)}</strong><span>${escapeHtml(item.name)}</span></td><td>${escapeHtml(item.category || "Без категории")}</td><td>${escapeHtml(item.account || item.accountId || "—")}</td><td>${number.format(item.stock)} шт.</td><td><span class="metric-status warn">${number.format(item.coverageDays)} дней</span></td></tr>`).join("") || `<tr><td colspan="5">Избыточных остатков не найдено.</td></tr>`;
  }
  const planning = state.dashboard.stockPlanning || {};
  const sourceStatus = $("#stock-sheet-status");
  if (sourceStatus) sourceStatus.textContent = planning.syncedAt ? `обновлено ${formatDate(planning.syncedAt)} · ${planning.rowCount || planning.rows?.length || 0} строк` : "не загружено";
  const sourceInput = $("#stock-sheet-url");
  if (sourceInput) sourceInput.value = planning.sourceUrl || "";
  const planningTable = $("#stock-planning-table");
  if (planningTable) planningTable.innerHTML = planning.rows?.length ? planning.rows.map((row) => `<tr><td>${escapeHtml(row.account || "—")}</td><td><strong>${escapeHtml(row.sku || "—")}</strong></td><td>${escapeHtml(row.name || "—")}</td><td>${row.calculatedDailySpeed === null ? "—" : number.format(row.calculatedDailySpeed)}</td><td>${row.buyoutRate === null ? "—" : `${number.format(row.buyoutRate)}%`}</td><td>${row.wbStock === null ? "—" : number.format(row.wbStock)}</td><td>${row.inTransit === null ? "—" : number.format(row.inTransit)}</td><td>${row.needToDeliver === null ? "—" : number.format(row.needToDeliver)}</td><td>${row.shipNow === null ? "—" : number.format(row.shipNow)}</td><td>${row.needToProduce === null ? "—" : number.format(row.needToProduce)}</td><td><span class="metric-status ${row.status === "Нет продаж" ? "warn" : ""}">${escapeHtml(row.status || "—")}</span></td><td>ЦФО ${row.cfo ?? "—"}<br>УФО ${row.ufo ?? "—"}<br>СФО ${row.sfo ?? "—"}<br>ДФО ${row.dfo ?? "—"}<br>ПФО ${row.pfo ?? "—"}</td></tr>`).join("") : `<tr><td colspan="12">Таблица Google Sheets ещё не загружена.</td></tr>`;
}

function renderNotifications() {
  const list = $("#notifications-list");
  if (!list) return;
  const events = (state.dashboard.activity || []).slice(0, 30);
  list.innerHTML = events.length ? events.map((event) => `<div class="activity-item"><div><strong>${escapeHtml(event.title || event.action || "Системное событие")}</strong><span>${escapeHtml(event.detail || event.description || event.status || "Обновление данных")}</span></div><time>${formatDate(event.at || event.createdAt || event.timestamp)}</time></div>`).join("") : `<div class="empty-state">Уведомлений пока нет.</div>`;
  const notifications = state.dashboard.notifications || {};
  $("#notification-report-period").value = notifications.reportPeriod || "source";
  $("#notification-low-stock").value = notifications.lowStockThreshold ?? state.dashboard.settings?.minStockUnits ?? 10;
  $("#notification-report-time").value = notifications.dailyReportTime || "09:00";
  $("#notification-daily-enabled").checked = Boolean(notifications.dailyReportEnabled);
  $("#notification-drr-enabled").checked = notifications.notifyDrrExceeded !== false;
  $("#notification-stock-enabled").checked = notifications.notifyLowStock !== false;
  $("#notification-competitor-enabled").checked = notifications.notifyCompetitorPrices !== false;
  const selectedSections = new Set(notifications.reportSections || []);
  $$('[data-report-section]').forEach((input) => { input.checked = selectedSections.has(input.dataset.reportSection); });
  $("#notification-report-status").textContent = state.dashboard.integrations.telegram.connected ? `Telegram ${state.dashboard.integrations.telegram.chatHint || "подключён"}` : "Telegram через внешний bridge";
  const alerts = state.dashboard.dailyBrief?.alerts || {};
  $("#notification-alert-summary").innerHTML = [["ДРР выше лимита", alerts.drr?.length || 0], ["Низкий остаток", alerts.lowStock?.length || 0], ["Изменения конкурентов", alerts.competitors?.length || 0]].map(([label, value]) => `<div class="ad-mini"><span>${label}</span><strong>${value}</strong></div>`).join("");
  const alertRows = [...(alerts.drr || []).map((item) => ({ type: "ДРР", ...item })), ...(alerts.lowStock || []).map((item) => ({ type: "Остаток", ...item })), ...(alerts.competitors || []).map((item) => ({ type: "Конкурент", ...item }))];
  $("#notification-alerts").innerHTML = alertRows.length ? alertRows.slice(0, 30).map((item) => `<div class="activity-item warning"><i></i><div><strong>${escapeHtml(item.type)} · ${escapeHtml(item.name || item.sku || "событие")}</strong><p>${escapeHtml(item.detail || "Изменение зафиксировано")}</p></div><time>${formatDate(item.at)}</time></div>`).join("") : `<div class="empty-state">Активных сигналов по заданным правилам нет.</div>`;
}

function renderOverviewReport() {
  const target = $("#overview-report-sections");
  const brief = state.dashboard.dailyBrief;
  if (!target || !brief) return;
  const kpis = (brief.kpis || []).slice(0, 6).map((item) => `<div class="ad-mini"><span>${escapeHtml(item.label)}</span><strong>${item.value === null || item.value === undefined ? "нет данных" : item.unit === "%" ? `${number.format(item.value)}%` : money.format(item.value)}</strong></div>`).join("");
  const alerts = (brief.alerts?.drr?.length || 0) + (brief.alerts?.lowStock?.length || 0) + (brief.alerts?.competitors?.length || 0);
  const categories = (brief.categories || []).slice(0, 5).map((item) => `<div><strong>${escapeHtml(item.name)}</strong><span>${number.format(item.sales)} шт. · ${money.format(item.revenue)} · ДРР ${item.drrToSales ?? "—"}%</span></div>`).join("");
  $("#overview-report-period").textContent = brief.periodBasis?.current || "период источника";
  target.innerHTML = `<div class="ad-summary">${kpis}<div class="ad-mini"><span>Сигналы</span><strong>${alerts}</strong></div><div class="ad-mini"><span>P&amp;L</span><strong>${money.format(brief.pnl?.profit || 0)}</strong></div></div><div class="overview-category-list"><h3>Категории</h3>${categories || "<p>Категории не переданы источником.</p>"}</div><p class="panel-copy">${escapeHtml(brief.periodBasis?.note || "")}</p>`;
}

function renderWbMonitoring() {
  const data = state.dashboard;
  const products = (data.products || []).filter((item) => item.marketplace === "wildberries");
  const campaigns = (data.campaigns || []).filter((item) => item.marketplace === "wildberries");
  const connections = (data.connections || []).filter((item) => item.marketplace === "wildberries");
  const accountNames = new Map(connections.map((item) => [item.id, item.accountName || item.label || item.id]));
  const accountFilter = $("#wb-account-filter");
  const categoryFilter = $("#wb-category-filter");
  const categories = [...new Set(products.map((item) => item.content?.category || item.category || "Без категории"))].sort((a, b) => a.localeCompare(b, "ru"));
  const accounts = [...new Set(products.map((item) => item.accountId).filter(Boolean))];
  if (accountFilter) {
    accountFilter.innerHTML = `<option value="all">Все кабинеты</option>${accounts.map((id) => `<option value="${escapeHtml(id)}">${escapeHtml(accountNames.get(id) || id)}</option>`).join("")}`;
    accountFilter.value = accounts.includes(state.wbAccount) ? state.wbAccount : "all";
  }
  if (categoryFilter) {
    categoryFilter.innerHTML = `<option value="all">Все категории</option>${categories.map((item) => `<option value="${escapeHtml(item)}">${escapeHtml(item)}</option>`).join("")}`;
    categoryFilter.value = categories.includes(state.wbCategory) ? state.wbCategory : "all";
  }
  const filtered = products.filter((item) => (state.wbAccount === "all" || item.accountId === state.wbAccount) && (state.wbCategory === "all" || (item.content?.category || item.category || "Без категории") === state.wbCategory));
  const productKeys = new Set(filtered.map((item) => `${item.accountId}:${item.sku}`));
  const filteredCampaigns = campaigns.filter((item) => state.wbAccount === "all" || item.accountId === state.wbAccount).filter((item) => {
    if (state.wbCategory === "all") return true;
    return productKeys.has(`${item.accountId}:${item.sku}`);
  });
  const profitability = data.profitability?.products || [];
  const profitByKey = new Map(profitability.map((item) => [`${item.accountId}:${item.sku}`, item]));
  const sum = (field, previous = false) => filtered.reduce((total, item) => total + Number(item[previous ? "previous" : "current"]?.[field] || 0), 0);
  const adSpend = filteredCampaigns.reduce((total, item) => total + Number(item.spend || 0), 0);
  const revenue = sum("revenue");
  const orderRevenue = filtered.reduce((total, item) => total + Number(item.current?.orders || 0) * Number(item.price || 0), 0);
  const profit = filtered.reduce((total, item) => total + Number(profitByKey.get(`${item.accountId}:${item.sku}`)?.profit || 0), 0);
  const kpis = [["Заказы, шт.", sum("orders")], ["Продажи, шт.", sum("sales")], ["Продажи, ₽", money.format(revenue)], ["ДРР в заказы", orderRevenue ? `${number.format(adSpend / orderRevenue * 100)}%` : "н/д"], ["ДРР в продажи", revenue ? `${number.format(adSpend / revenue * 100)}%` : "н/д"], ["Реклама, ₽", money.format(adSpend)], ["Маржа, ₽", money.format(profit)], ["Маржа, %", revenue ? `${number.format(profit / revenue * 100)}%` : "н/д"]];
  $("#wb-kpis").innerHTML = kpis.map(([label, value]) => `<div class="ad-mini"><span>${label}</span><strong>${value}</strong></div>`).join("");
  $("#wb-monitoring-period").textContent = data.meta?.periodLabel || "Текущий период";
  const byCategory = new Map();
  for (const item of filtered) {
    const name = item.content?.category || item.category || "Без категории";
    const row = byCategory.get(name) || { name, orders: 0, sales: 0, revenue: 0, orderRevenue: 0, stock: 0, adSpend: 0, profit: 0 };
    row.orders += Number(item.current?.orders || 0); row.sales += Number(item.current?.sales || 0); row.revenue += Number(item.current?.revenue || 0); row.orderRevenue += Number(item.current?.orders || 0) * Number(item.price || 0); row.stock += Number(item.stock || 0); row.profit += Number(profitByKey.get(`${item.accountId}:${item.sku}`)?.profit || 0); byCategory.set(name, row);
  }
  for (const campaign of filteredCampaigns) {
    const product = filtered.find((item) => item.accountId === campaign.accountId && String(item.sku) === String(campaign.sku));
    const name = product?.content?.category || product?.category || "Без категории";
    if (byCategory.has(name)) byCategory.get(name).adSpend += Number(campaign.spend || 0);
  }
  $("#wb-categories").innerHTML = [...byCategory.values()].sort((a, b) => b.revenue - a.revenue).map((row) => `<tr><td><strong>${escapeHtml(row.name)}</strong></td><td>${number.format(row.orders)}<small>${money.format(row.orderRevenue)}</small></td><td>${number.format(row.sales)}<small>${money.format(row.revenue)}</small></td><td>${row.orderRevenue ? number.format(row.adSpend / row.orderRevenue * 100) : "н/д"}% / ${row.revenue ? number.format(row.adSpend / row.revenue * 100) : "н/д"}%</td><td>${money.format(row.adSpend)}</td><td>${money.format(row.profit)}<small>${row.revenue ? number.format(row.profit / row.revenue * 100) : "н/д"}%</small></td><td>${number.format(row.stock)} шт.</td></tr>`).join("") || `<tr><td colspan="7">Данных WB пока нет.</td></tr>`;
  const alerts = filteredCampaigns.filter((item) => item.metrics?.drr !== null && item.metrics?.drr > Number(data.settings?.targetDrr || 14));
  $("#wb-campaign-alerts").innerHTML = alerts.length ? alerts.map((item) => `<div class="wb-alert"><strong>${escapeHtml(item.name)}</strong><span>${escapeHtml(item.id)} · ДРР ${number.format(item.metrics.drr)}% · расход ${money.format(item.spend)}</span></div>`).join("") : `<p class="empty-state">Превышений по доступным данным нет.</p>`;
  const excess = (data.dailyBrief?.excessStock || []).filter((item) => (state.wbAccount === "all" || item.accountId === state.wbAccount) && (state.wbCategory === "all" || item.category === state.wbCategory));
  $("#wb-stock").innerHTML = excess.map((item) => `<tr><td>${escapeHtml(item.category)}</td><td>${escapeHtml(item.sku)}</td><td>${escapeHtml(accountNames.get(item.accountId) || item.accountId || "—")}</td><td>${number.format(item.stock)} шт.</td><td class="${item.coverageDays > 60 ? "negative" : ""}">${number.format(item.coverageDays)} дней</td></tr>`).join("") || `<tr><td colspan="5">Излишки не выявлены или источник остатков недоступен.</td></tr>`;
}

function renderAssistantChat() {
  const agents = state.dashboard.agents || [];
  $("#assistant-agent").innerHTML = `<option value="">Координатор команды</option>` + agents.map((agent) => `<option value="${escapeHtml(agent.id)}">${escapeHtml(agent.role)}${agent.enabled ? "" : " · отключён"}</option>`).join("");
  const messages = state.dashboard.assistantMessages || [];
  $("#assistant-chat-messages").innerHTML = messages.length ? messages.slice(-8).map((item) => `<div class="assistant-message ${item.role === "user" ? "user" : "assistant"}"><strong>${item.role === "user" ? "Вы" : "ИИ-сотрудник"}</strong><p>${escapeHtml(item.content).replace(/\n/g, "<br>")}</p><small>${formatDate(item.at)}</small></div>`).join("") : `<div class="empty-state">История мини-чата появится после первого задания.</div>`;
}

function renderJournal() {
  const typeLabels = { sync: "Синхронизация", agents: "Агенты", ai: "ИИ", system: "Система", market: "Рынок", execution: "Исполнение", notification: "Уведомления", security: "Безопасность", finance: "Финансы" };
  const activity = state.dashboard.activity || [];
  const target = $("#activity-list");
  if (target) target.innerHTML = activity.length ? activity.map((entry) => `<div class="activity-item ${entry.status || "success"}"><i></i><div><strong>${escapeHtml(entry.title)}</strong><p>${escapeHtml(entry.detail || "")}</p></div><div class="activity-time"><span>${typeLabels[entry.type] || escapeHtml(entry.type)}</span><time>${formatDate(entry.at)}</time></div></div>`).join("") : `<div class="empty-state">Журнал пока пуст.</div>`;
  const changes = state.dashboard.changeJournal || [];
  const analysisTarget = $("#journal-analysis");
  if (analysisTarget) {
    const fieldLabels = { price: "Цена", bid: "Ставка", status: "Статус РК", photosCount: "Фото", descriptionLength: "Описание", basketPrice: "Цена корзины" };
    const counts = changes.reduce((map, item) => { const key = fieldLabels[item.field] || item.field; map[key] = (map[key] || 0) + 1; return map; }, {});
    const tracked = Object.values(counts).reduce((sum, value) => sum + value, 0);
    analysisTarget.innerHTML = [["Изменений за период", tracked], ["Изменений цен", counts.Цена || 0], ["Изменений ставок", counts.Ставка || 0], ["Изменений карточек", (counts.Фото || 0) + (counts.Описание || 0)], ["Статус результата", tracked ? "ожидает сопоставления метрик" : "нет изменений"]].map(([label, value]) => `<div class="ad-mini"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join("");
  }
  const changesTarget = $("#journal-change-list");
  if (changesTarget) changesTarget.innerHTML = changes.length ? changes.map((entry) => `<div class="execution-row"><span class="execution-state simulated">${entry.entityType === "campaign" ? "РК" : "SKU"}</span><div><strong>${escapeHtml(entry.entityName || entry.entityId)} · ${escapeHtml(entry.field)}</strong><p>${escapeHtml(String(entry.before))} → ${escapeHtml(String(entry.after))} · ${formatDate(entry.at)}</p></div></div>`).join("") : `<div class="empty-state">Изменений пока нет.</div>`;
}

function renderCompetitors() {
  const operations = state.dashboard.operations || {};
  const competitors = operations.competitors || [];
  if (!state.competitorId || !competitors.some((item) => item.id === state.competitorId)) state.competitorId = competitors[0]?.id || null;
  const selected = competitors.find((item) => item.id === state.competitorId) || null;
  $("#competitor-page-count").textContent = competitors.length + " всего";
  $("#competitor-page-list").innerHTML = competitors.length ? competitors.map((item) => {
    const latest = item.observations?.at(-1);
    const status = item.lastError ? "ошибка" : item.stale ? "ожидает проверки" : latest ? "данные получены" : "ещё не проверялся";
    return "<button class=\"competitor-list-item " + (item.id === state.competitorId ? "active" : "") + "\" data-competitor-select=\"" + encodeURIComponent(item.id) + "\"><strong>" + escapeHtml(item.name || item.url || item.sku) + "</strong><span>" + escapeHtml(item.marketplace || "площадка не указана") + " · " + status + "</span><b>" + (latest?.price ? money.format(latest.price) : "нет цены") + "</b></button>";
  }).join("") : "<div class=\"empty-state\">Добавьте конкурента или загрузите список через Excel.</div>";
  $("#competitor-history-title").textContent = selected ? (selected.name || selected.url || "Конкурент") : "Выберите конкурента";
  $("#competitor-history-status").textContent = selected?.lastCheckedAt ? "проверен " + formatDate(selected.lastCheckedAt) : "нет данных";
  const observations = selected?.observations || [];
  const prices = observations.map((item) => Number(item.price)).filter((item) => item > 0);
  const maxPrice = Math.max(...prices, 1);
  const chart = observations.slice(-30).map((item) => "<div class=\"history-bar\" title=\"" + formatDate(item.capturedAt) + " · " + (item.price ? money.format(item.price) : "цена не найдена") + "\"><i style=\"height:" + Math.max(6, Math.round((Number(item.price) || 0) / maxPrice * 100)) + "%\"></i></div>").join("");
  const rows = observations.slice().reverse().map((item) => "<tr><td>" + formatDate(item.capturedAt) + "</td><td>" + (item.price ? money.format(item.price) : "—") + "</td><td>" + (item.rating ?? "—") + "</td><td>" + (item.reviews ?? "—") + "</td><td>" + (item.position ?? "—") + "</td><td>" + escapeHtml(item.source || "—") + "</td></tr>").join("");
  $("#competitor-history").innerHTML = selected ? (observations.length ? "<div class=\"competitor-history-chart\">" + chart + "</div><div class=\"table-scroll\"><table><thead><tr><th>Дата</th><th>Цена</th><th>Рейтинг</th><th>Отзывы</th><th>Позиция</th><th>Источник</th></tr></thead><tbody>" + rows + "</tbody></table></div>" : "<div class=\"empty-state\">Наблюдений пока нет. Запустите полный цикл или добавьте ручное наблюдение.</div>") : "<div class=\"empty-state\">Выберите конкурента слева.</div>";
  const alerts = operations.competitorAlerts || [];
  $("#competitor-alerts").innerHTML = alerts.length ? alerts.slice(0, 20).map((alert) => "<div class=\"competitor-alert\"><strong>" + escapeHtml(alert.name) + "</strong><span>" + escapeHtml((alert.reasons || []).join("; ")) + "</span><time>" + formatDate(alert.at) + "</time></div>").join("") : "<div class=\"empty-state\">Изменений пока не зафиксировано.</div>";
  $$("[data-competitor-select]").forEach((button) => button.onclick = () => { state.competitorId = decodeURIComponent(button.dataset.competitorSelect); renderCompetitors(); });
}

function hasPermission(permission) {
  return (state.dashboard.permissions || []).includes(permission);
}

function renderActiveUser() {
  const roleLabels = { owner: "Владелец", manager: "Руководитель", analyst: "Аналитик", operator: "Оператор", viewer: "Наблюдатель" };
  $("#active-user-select").innerHTML = (state.dashboard.users || []).filter((user) => user.active !== false).map((user) => `<option value="${escapeHtml(user.id)}" ${user.id === state.dashboard.activeUser?.id ? "selected" : ""}>${escapeHtml(user.name)} · ${roleLabels[user.role] || user.role}</option>`).join("");
}

function renderPermissionState() {
  const canExecute = hasPermission("execute");
  const canManageConnections = hasPermission("manage_connections");
  const canManageSettings = hasPermission("manage_settings");
  const canManageUsers = hasPermission("manage_users");
  $("#run-agents").disabled = !canExecute;
  $("#run-ai-agents").disabled = !canExecute || !state.dashboard.integrations?.openai?.connected;
  $("#run-system").disabled = !canExecute;
  $("#open-connection-form").disabled = !canManageConnections;
  $("#open-market-candidate").disabled = !hasPermission("approve");
  $("#import-market-file").disabled = !hasPermission("approve");
  const adsSettingsForm = $("#ads-settings-form");
  if (adsSettingsForm) adsSettingsForm.querySelectorAll("input, select, button").forEach((element) => { element.disabled = !canManageSettings; });
  $("#clear-market-demo").disabled = !canManageSettings;
  $("#market-profile-form").querySelectorAll("input, select, button").forEach((element) => { element.disabled = !canManageSettings; });
  $("#choose-file").disabled = !canManageConnections;
  $("#reset-demo").disabled = !canManageSettings;
  ["#automation-form", "#economics-form", "#execution-policy-form", "#telegram-form", "#ai-provider-form"].forEach((selector) => {
    $(selector).querySelectorAll("input, select, button").forEach((element) => { element.disabled = !canManageSettings; });
  });
  const summarySettingsForm = $("#summary-settings-form");
  if (summarySettingsForm) summarySettingsForm.querySelectorAll("input, select, button").forEach((element) => { element.disabled = !canManageSettings; });
  $("#user-form").querySelectorAll("input, select, button").forEach((element) => { element.disabled = !canManageUsers; });
}

function formatDate(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function renderHero() {
  const { summary } = state.dashboard;
  const message = summary.urgentActions
    ? `По подключённым кабинетам найдено ${summary.urgentActions} срочных отклонений. Проверьте рекомендации и подтвердите решения.`
    : "По подключённым кабинетам срочных отклонений не найдено. Показатели обновляются по расписанию.";
  const score = Math.max(0, Math.min(100, 100 - summary.urgentActions * 11 - (summary.activeActions - summary.urgentActions) * 3));
  const dataMode = state.dashboard.dataMode;
  const sourceMessage = dataMode === "live" ? "Рабочие данные API" : dataMode === "import" ? "Рабочие данные импорта" : dataMode === "mixed" ? "Смешаны рабочие и демонстрационные источники" : "Сейчас показан демонстрационный кабинет";
  $("#hero").innerHTML = `
    <div class="hero-content"><span class="eyebrow">Единый центр WB + Ozon</span><h2>${summary.urgentActions ? "Найдены отклонения" : "Все кабинеты работают стабильно"}</h2><p>${escapeHtml(message)}</p><span class="hero-data-mode ${escapeHtml(dataMode)}">${escapeHtml(sourceMessage)}</span></div>
    <div class="hero-score"><strong>${score}</strong><span>индекс контроля из 100</span></div>`;
}

function renderMarketplaceSummary() {
  $("#marketplace-grid").innerHTML = state.dashboard.marketplaceSummary.map((item) => {
    const isOzon = item.marketplace === "ozon";
    const connections = state.dashboard.connections.filter((connection) => connection.marketplace === item.marketplace && connection.enabled).length;
    return `<article class="marketplace-card"><div class="marketplace-logo ${isOzon ? "ozon" : ""}">${isOzon ? "OZON" : "WB"}</div><div class="marketplace-info"><h3>${isOzon ? "Ozon" : "Wildberries"}</h3><p>${connections} активных кабинетов · ${item.products} товаров</p></div><div class="marketplace-stats"><div><span>Выручка</span><strong>${money.format(item.revenue)}</strong></div><div><span>Динамика</span><strong>${item.revenueChange > 0 ? "+" : ""}${number.format(item.revenueChange)}%</strong></div><div><span>Продажи</span><strong>${number.format(item.sales)} шт.</strong></div><div><span>ДРР</span><strong>${item.drr === null ? "—" : `${number.format(item.drr)}%`}</strong></div></div></article>`;
  }).join("");
}

function renderKpis() {
  const s = state.dashboard.summary;
  const summarySettings = state.dashboard.settings || {};
  if ($("#summary-target-drr")) $("#summary-target-drr").value = summarySettings.targetDrr ?? 14;
  if ($("#summary-min-stock")) $("#summary-min-stock").value = summarySettings.minStockUnits ?? 10;
  if ($("#summary-excess-days")) $("#summary-excess-days").value = summarySettings.excessStockDays ?? 60;
  const cards = [
    ["Выручка", money.format(s.revenue), trend(s.revenueChange), "₽"],
    ["Продажи", number.format(s.sales), trend(s.salesChange), "#"],
    ["Остаток", `${number.format(s.stock)} шт.`, `<span class="trend neutral">по всем артикулам</span>`, "□"],
    ["Расход рекламы", money.format(s.adSpend), `<span class="trend neutral">за текущий период</span>`, "◎"],
    ["Общий ДРР", s.drr === null ? "—" : `${number.format(s.drr)}%`, `<span class="trend ${s.drr > state.dashboard.settings.targetDrr ? "down" : "up"}">цель ≤ ${state.dashboard.settings.targetDrr}%</span>`, "%"]
  ];
  $("#kpi-grid").innerHTML = cards.map(([label, value, detail, icon]) => `<article class="kpi-card"><div class="kpi-top"><span class="kpi-label">${label}</span><span class="kpi-icon">${icon}</span></div><div class="kpi-value">${value}</div>${detail}</article>`).join("");
}

function renderRevenueChart() {
  const products = [...state.dashboard.products].sort((a, b) => b.current.revenue - a.current.revenue).slice(0, 6);
  const maximum = Math.max(...products.map((product) => Number(product.current.revenue) || 0), 1);
  $("#revenue-chart").innerHTML = products.map((product) => `<div class="bar-row"><div class="bar-label"><strong>${escapeHtml(product.name)}</strong><span>${escapeHtml(product.sku)}</span></div><div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, product.current.revenue / maximum * 100)}%"></div></div><div class="bar-value">${money.format(product.current.revenue)}</div></div>`).join("");
}

function renderFocus() {
  const actions = state.dashboard.actions.filter((action) => action.status !== "done").slice(0, 4);
  $("#focus-list").innerHTML = actions.length ? actions.map((action) => `<div class="focus-item"><i class="priority-mark ${action.priority}"></i><div><strong>${escapeHtml(action.title)}</strong><span>${escapeHtml(action.category)} · до ${action.dueDays} дн.</span></div><button class="mini-link" data-open-actions>Открыть</button></div>`).join("") : `<div class="empty-state">Активных задач нет</div>`;
  $$('[data-open-actions]').forEach((button) => button.addEventListener("click", () => switchView("actions")));
}

function renderStock() {
  const products = [...state.dashboard.products].sort((a, b) => (a.metrics.stockDays ?? 9999) - (b.metrics.stockDays ?? 9999)).slice(0, 5);
  $("#stock-list").innerHTML = products.map((product) => {
    const days = product.metrics.stockDays;
    const risk = days !== null && days <= product.metrics.reorderPointDays;
    const excess = days !== null && days >= state.dashboard.settings.maxStockDays;
    const width = days === null ? 0 : Math.min(100, days / state.dashboard.settings.maxStockDays * 100);
    return `<div class="stock-item"><span class="priority-mark ${risk ? "urgent" : excess ? "" : "experiment"}"></span><div><strong>${escapeHtml(product.name)}</strong><span>${number.format(product.stock)} шт. в наличии</span></div><div class="stock-days"><strong>${days === null ? "—" : `${number.format(days)} дн.`}</strong><span>${risk ? "риск дефицита" : excess ? "излишек" : "стабильно"}</span></div><div class="stock-progress"><i class="${risk ? "risk" : excess ? "excess" : ""}" style="width:${width}%"></i></div></div>`;
  }).join("");
}

function renderWorkplaces() {
  const target = $("#workplaces");
  if (!target) return;
  target.innerHTML = "";
}

async function saveSummarySettings(event) {
  event.preventDefault();
  try {
    state.dashboard = await api("/api/settings/control-limits", { method: "PATCH", body: JSON.stringify({
      targetDrr: Number($("#summary-target-drr").value),
      minStockUnits: Number($("#summary-min-stock").value),
      excessStockDays: Number($("#summary-excess-days").value)
    }) });
    renderAll();
    showToast("Настройки сводки сохранены");
  } catch (error) { showToast(error.message, "error"); }
}

function renderAgents() {
  const statusLabels = { healthy: "Норма", attention: "Внимание", critical: "Критично", idle: "Нет источника", offline: "Отключён" };
  const modeLabels = { monitor: "Только наблюдение", approval: "Рекомендации с согласованием" };
  $("#agents-grid").innerHTML = state.dashboard.agents.map((agent) => {
    const tasks = (agent.tasks || []).map((task) => `<div class="agent-task"><span class="priority-mark ${task.priority}"></span><div><strong>${escapeHtml(task.title)}</strong><p>${escapeHtml(task.reason)}</p><ol>${task.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol><small>Эффект: ${escapeHtml(task.expectedEffect)} · контроль: ${escapeHtml(task.metric)} · срок ${task.dueDays} дн.</small></div></div>`).join("") || `<p class="muted-copy">Активных задач этого контура сейчас нет.</p>`;
    const proposals = (agent.proposals || []).map((item) => `<div class="agent-proposal"><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.rationale)}</p><dl><div><dt>Ожидаемый эффект</dt><dd>${escapeHtml(item.expectedEffect)}</dd></div><div><dt>Как проверим</dt><dd>${escapeHtml(item.validation)}</dd></div><div><dt>Автоматизация</dt><dd>${escapeHtml(item.automation)}</dd></div></dl></div>`).join("");
    const responsibilities = (agent.responsibilities || []).map((item) => `<li>${escapeHtml(item)}</li>`).join("");
    const ai = agent.aiAnalysis;
    const aiBlock = ai ? `<section class="agent-ai ${escapeHtml(ai.status)}"><div class="agent-ai-head"><div><span>ИИ-разбор · ${ai.provider === "chatgpt" ? "подписка ChatGPT" : "OpenAI API"} · ${escapeHtml(ai.model)}</span><h4>${escapeHtml(ai.headline)}</h4></div><strong>${Math.round(Number(ai.confidence || 0) * 100)}% уверенности</strong></div><p>${escapeHtml(ai.situation)}</p><details><summary>Доказательства, решения и ограничения</summary><div class="agent-ai-body"><section><h5>Почему такой вывод</h5><p>${escapeHtml(ai.reasoningSummary)}</p><div class="ai-evidence">${(ai.evidence || []).map((item) => `<div><strong>${escapeHtml(item.metric)}</strong><span>${escapeHtml(item.value)}</span><small>${escapeHtml(item.source)} · ${escapeHtml(item.observedAt || "дата не указана")}</small></div>`).join("") || `<p class="muted-copy">Подтверждённых фактов недостаточно.</p>`}</div></section><section><h5>Предлагаемые действия</h5><div class="ai-actions">${(ai.actions || []).map((item) => `<article class="ai-action ${escapeHtml(item.priority)}"><div><strong>${escapeHtml(item.title)}</strong><span>${item.requiresApproval ? "требует согласования" : "без внешних изменений"}</span></div><p>${escapeHtml(item.description)}</p><ol>${(item.steps || []).map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol><small>Эффект: ${escapeHtml(item.expectedEffect)} · проверка: ${escapeHtml(item.verification)}</small></article>`).join("") || `<p class="muted-copy">Действий пока нет.</p>`}</div></section>${(ai.limitations || []).length ? `<section class="ai-limitations"><h5>Ограничения данных</h5><ul>${ai.limitations.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></section>` : ""}</div></details><small>Сессия ${escapeHtml(ai.sessionId || agent.aiSessionId || "—")} · запуск ${ai.sessionRun || agent.aiRunCount || 1} · сформировано ${formatDate(ai.generatedAt)} · данные на ${formatDate(ai.sourceUpdatedAt)}</small></section>` : `<div class="agent-ai-empty">ИИ-разбор ещё не запускался. Базовый вывод выше сформирован проверяемыми правилами платформы.</div>`;
    const aiReady = Boolean(state.dashboard.integrations?.openai?.connected);
    return `<article class="agent-card ${agent.status}"><div class="agent-head"><div class="agent-avatar">${escapeHtml(agent.icon)}</div><div class="agent-title"><h3>${escapeHtml(agent.name)}</h3><span>${escapeHtml(agent.role)} · автоматизация ${agent.coverage}%</span></div><label class="switch" title="${agent.enabled ? "Отключить агента" : "Подключить агента"}"><input type="checkbox" data-agent-toggle="${encodeURIComponent(agent.id)}" ${agent.enabled ? "checked" : ""} ${hasPermission("manage_settings") ? "" : "disabled"}><span class="switch-track"></span></label></div><div class="agent-comment"><strong>${statusLabels[agent.status] || agent.status}.</strong> ${escapeHtml(agent.currentSituation)}</div><div class="agent-facts">${agent.facts.map((fact) => `<div class="agent-fact"><span>${escapeHtml(fact.label)}</span><strong>${formatAgentFact(fact)}</strong></div>`).join("") || `<div class="agent-fact"><span>Состояние</span><strong>Нет активного анализа</strong></div>`}</div>${aiBlock}<div class="agent-scope"><span>${escapeHtml(agent.dataCoverage)}</span><span>${escapeHtml(agent.permissions)}</span><span>Следующая проверка: ${formatDate(agent.nextCheckAt)}</span></div><details class="agent-details"><summary>Обязанности, задачи (${agent.tasks?.length || 0}) и предложения (${agent.proposals?.length || 0})</summary><section class="agent-responsibilities"><h4>Круг обязанностей</h4><ul>${responsibilities}</ul></section><div class="agent-details-grid"><section><h4>Рабочие задачи</h4>${tasks}</section><section><h4>Предложения агента</h4>${proposals}</section></div></details><div class="agent-run-info">Последний запуск: ${agent.lastRunAt ? formatDate(agent.lastRunAt) : "не выполнялся"}${agent.lastAutomationCount ? ` · согласовано задач: ${agent.lastAutomationCount}` : ""}${agent.lastAiRunAt ? ` · ИИ: ${formatDate(agent.lastAiRunAt)}` : ""}</div><div class="agent-footer"><label>Режим <select class="mode-select" data-agent-mode="${encodeURIComponent(agent.id)}" ${agent.enabled && hasPermission("manage_settings") ? "" : "disabled"}>${Object.entries(modeLabels).map(([value, label]) => `<option value="${value}" ${agent.mode === value ? "selected" : ""}>${label}</option>`).join("")}</select></label><div class="agent-footer-actions"><button class="small-button agent-ai-run" data-agent-ai="${encodeURIComponent(agent.id)}" ${agent.enabled && aiReady && hasPermission("execute") ? "" : "disabled"} title="${aiReady ? "Подробный ИИ-анализ" : "Подключите OpenAI в разделе Автоматизация"}">ИИ-разбор</button><button class="small-button agent-run" data-agent-run="${encodeURIComponent(agent.id)}" ${agent.enabled && hasPermission("execute") ? "" : "disabled"}>Правила</button></div></div></article>`;
  }).join("");
  $$('[data-agent-toggle]').forEach((input) => input.addEventListener("change", () => updateAgent(decodeURIComponent(input.dataset.agentToggle), { enabled: input.checked })));
  $$('[data-agent-mode]').forEach((select) => select.addEventListener("change", () => updateAgent(decodeURIComponent(select.dataset.agentMode), { mode: select.value })));
  $$('[data-agent-run]').forEach((button) => button.addEventListener("click", () => runAgent(decodeURIComponent(button.dataset.agentRun))));
  $$('[data-agent-ai]').forEach((button) => button.addEventListener("click", () => runAiAgent(decodeURIComponent(button.dataset.agentAi), button)));
}

function formatAgentFact(fact) {
  if (typeof fact.value === "number" && /выручка|расход/i.test(fact.label)) return money.format(fact.value);
  return escapeHtml(fact.value);
}

async function updateAgent(agentId, patch) {
  try {
    state.dashboard = await api(`/api/agents/${encodeURIComponent(agentId)}`, { method: "PATCH", body: JSON.stringify(patch) });
    renderAll();
    showToast(patch.enabled === false ? "Агент отключён" : patch.enabled === true ? "Агент подключён" : "Режим агента изменён");
  } catch (error) { showToast(error.message, "error"); renderAgents(); }
}

async function runAgent(agentId) {
  try {
    state.dashboard = await api(`/api/agents/${encodeURIComponent(agentId)}/run`, { method: "POST" });
    renderAll();
    showToast("Агент завершил анализ");
  } catch (error) { showToast(error.message, "error"); }
}

async function runAiAgent(agentId, button) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Анализируем…";
  try {
    state.dashboard = await api(`/api/agents/${encodeURIComponent(agentId)}/ai`, { method: "POST" });
    renderAll();
    showToast("ИИ-разбор сотрудника готов");
  } catch (error) { showToast(error.message, "error"); }
  finally { if (button.isConnected) { button.disabled = false; button.textContent = original; } }
}

function renderActions() {
  const actions = state.dashboard.actions.filter((action) => {
    if (state.actionFilter === "active") return action.status !== "done";
    if (state.actionFilter === "done") return action.status === "done";
    return true;
  });
  const labels = { urgent: "Срочно", soon: "Ближайшее", experiment: "Эксперимент" };
  $("#action-list").innerHTML = actions.length ? actions.map((action) => { const owner = state.dashboard.agents.find((agent) => agent.id === action.ownerAgentId); const encoded = encodeURIComponent(action.id); return `<article class="action-card ${action.status === "done" ? "done" : ""}"><span class="action-badge ${action.priority}">${labels[action.priority]}</span><div class="action-main"><h3>${escapeHtml(action.title)}</h3><p>${escapeHtml(action.reason)}</p><div class="action-meta"><span>Ответственный: ${escapeHtml(owner?.name || "Операционный агент")}</span><span>Эффект: ${escapeHtml(action.expectedEffect)}</span><span>Контроль: ${escapeHtml(action.metric)}</span><span>Срок: ${action.dueDays} дн.</span><span>${action.operation?.scope === "external" ? "Внешняя API-операция" : "Внутренняя задача"}</span></div><details class="action-steps"><summary>План выполнения</summary><ol>${(action.steps || []).map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol></details></div><div class="action-controls">${action.status === "pending" && hasPermission("approve") ? `<button class="small-button primary" data-action-status="approved" data-action-id="${encoded}">Согласовать</button>` : ""}${action.status === "approved" && hasPermission("execute") ? `<button class="small-button primary" data-action-execute="${encoded}">Исполнить</button>` : ""}${action.status !== "done" ? `<button class="small-button" data-action-preview="${encoded}">Проверить</button>` : `<button class="small-button" data-action-status="pending" data-action-id="${encoded}">Вернуть</button>`}</div></article>`; }).join("") : `<div class="empty-state">В этой категории действий пока нет.</div>`;
  $$('[data-action-status]').forEach((button) => button.addEventListener("click", () => updateAction(decodeURIComponent(button.dataset.actionId), button.dataset.actionStatus)));
  $$('[data-action-preview]').forEach((button) => button.addEventListener("click", () => previewAction(decodeURIComponent(button.dataset.actionPreview))));
  $$('[data-action-execute]').forEach((button) => button.addEventListener("click", () => executeActionRequest(decodeURIComponent(button.dataset.actionExecute))));
}

function sourceBadge(type, label, confidence) {
  return `<span class="source-badge ${escapeHtml(type)}" title="Уверенность ${number.format(confidence)}%">${escapeHtml(label)} · ${number.format(confidence)}%</span>`;
}

function renderScenarioOutput(scenario) {
  if (!scenario) return;
  const profitClass = scenario.monthlyProfit >= 0 ? "positive" : "negative";
  $("#scenario-output").innerHTML = `
    <div><span>Продажи</span><strong>${number.format(scenario.units)} шт./мес.</strong></div>
    <div><span>Выручка</span><strong>${money.format(scenario.revenue)}</strong></div>
    <div><span>Прибыль</span><strong class="${profitClass}">${money.format(scenario.monthlyProfit)}</strong></div>
    <div><span>Маржа</span><strong class="${profitClass}">${number.format(scenario.marginPercent)}%</strong></div>
    <div><span>Окупаемость</span><strong>${scenario.paybackMonths === null ? "не окупается" : `${number.format(scenario.paybackMonths)} мес.`}</strong></div>
    <div><span>Безубыточность</span><strong>${number.format(scenario.breakEvenUnits)} шт.</strong></div>
    <p>Модель учитывает себестоимость, логистику, комиссию, рекламу, налог и риск возвратов. Это сценарий, а не гарантия результата.</p>`;
}

function setScenarioCandidate(candidateId) {
  const opportunity = state.dashboard.marketRadar?.opportunities?.find((item) => item.id === candidateId);
  if (!opportunity) return;
  state.scenarioCandidateId = candidateId;
  $("#scenario-candidate").value = candidateId;
  $("#scenario-price").value = opportunity.scenario.price;
  $("#scenario-cost").value = opportunity.scenario.unitCost;
  $("#scenario-demand").value = opportunity.scenario.monthlyDemandUnits;
  $("#scenario-share").value = opportunity.scenario.attainableSharePercent;
  $("#scenario-drr").value = opportunity.scenario.targetDrr;
  $("#scenario-budget").value = opportunity.scenario.launchBudget;
  renderScenarioOutput(opportunity.scenario);
}

function renderMarketRadar() {
  const radar = state.dashboard.marketRadar;
  if (!radar) return;
  const { summary } = radar;
  const mode = ["fit", "adjacent", "all"].includes(state.marketMode) ? state.marketMode : "fit";
  const modeSummary = summary.modes?.[mode] || summary;
  const noticeTitle = radar.sourceMode === "demo" ? "Демонстрационный рынок" : radar.sourceMode === "mixed" ? "Смешанные источники" : radar.sourceMode === "empty" ? "Рыночные данные не загружены" : "Контроль достоверности включён";
  $("#market-notice").className = `market-notice ${["demo", "mixed"].includes(radar.sourceMode) ? "demo" : radar.sourceMode === "empty" ? "empty" : ""}`;
  $("#market-notice").innerHTML = `<strong>${noticeTitle}</strong><span>${escapeHtml(radar.notice)}</span><small>Обновлено: ${formatDate(radar.updatedAt)}</small>`;
  $("#clear-market-demo").hidden = !(summary.demoCandidates > 0);
  $("#clear-market-demo").textContent = summary.excludedDemo > 0 ? `Удалить скрытые демо-ниши (${summary.excludedDemo})` : `Удалить демо-ниши (${summary.demoCandidates || 0})`;
  $("#market-summary").innerHTML = [
    ["Ниш в выбранном режиме", modeSummary.total ?? summary.total],
    ["Приоритетных в режиме", modeSummary.priority],
    ["В наблюдении", summary.watchlisted || 0],
    ["Потенциал прибыли", money.format(modeSummary.potentialProfit)]
  ].map(([label, value]) => `<div><span>${label}</span><strong>${value}</strong></div>`).join("");
  $$("[data-market-mode]").forEach((button) => button.classList.toggle("active", button.dataset.marketMode === mode));
  const profile = radar.profile || {};
  $("#market-strategy").value = profile.strategy || "balanced";
  $("#market-budget").value = profile.availableBudget ?? 0;
  $("#market-target-margin").value = profile.targetMarginPercent ?? 0;
  $("#market-max-cost").value = profile.maxUnitCost ?? 0;
  $("#market-max-returns").value = profile.maxReturnRiskPercent ?? 0;
  $("#market-max-launch").value = profile.maxLaunchBudget ?? 0;
  $("#market-profile-wb").checked = (profile.marketplaces || []).includes("wildberries");
  $("#market-profile-ozon").checked = (profile.marketplaces || []).includes("ozon");
  const assortment = radar.assortment || { products: 0, topCategories: [], strengths: [] };
  $("#assortment-profile").innerHTML = `<div><span>Профиль ассортимента</span><strong>${number.format(assortment.products)} SKU · средняя цена ${money.format(assortment.averagePrice || 0)}</strong><p>${escapeHtml(assortment.note || "")}</p></div><div class="assortment-chips">${(assortment.strengths || []).map((item) => `<span>${escapeHtml(item)}</span>`).join("") || "<span>Категории появятся после загрузки товаров</span>"}</div>`;
  const query = state.marketQuery.trim().toLowerCase();
  const opportunities = radar.opportunities.filter((item) => {
    const marketplaceMatch = state.marketFilter === "all" || item.marketplace === state.marketFilter;
    const queryMatch = !query || `${item.name} ${item.category} ${item.keyword}`.toLowerCase().includes(query);
    return item.modeEligibility?.[mode] !== false && marketplaceMatch && queryMatch && item.modeScores[mode] >= state.marketScore && (!state.marketWatchOnly || item.watchlisted);
  }).sort((a, b) => b.modeScores[mode] - a.modeScores[mode]);
  $("#marketplace-filter").value = state.marketFilter;
  $("#market-score-filter").value = state.marketScore;
  $("#market-score-value").textContent = state.marketScore;
  $("#market-search").value = state.marketQuery;
  $("#market-watch-filter").classList.toggle("active", state.marketWatchOnly);
  $("#market-watch-filter").textContent = state.marketWatchOnly ? "★ Показаны наблюдаемые" : "☆ Только наблюдаемые";
  const stageLabels = { radar: "В радаре", validation: "Проверяет продуктовый аналитик", test: "Тестовая партия", done: "Проверено" };
  const emptyMessage = state.marketWatchOnly
    ? "В списке наблюдения нет ниш, подходящих выбранному режиму."
    : query || state.marketScore > 0 || state.marketFilter !== "all"
      ? "По заданным фильтрам возможностей не найдено."
      : mode === "adjacent"
        ? "В текущем срезе нет ниш из ядра или смежных категорий. Запустите автоматический поиск по ассортименту кабинета."
        : mode === "fit"
          ? "Ни одна ниша не проходит текущие ограничения бюджета, маржи и риска. Измените профиль бизнеса или добавьте новые наблюдения."
          : "Рыночные наблюдения ещё не собраны. Нажмите «Найти ниши автоматически».";
  $("#opportunity-grid").innerHTML = opportunities.length ? opportunities.map((item) => {
    const isOzon = item.marketplace === "ozon";
    const competitors = (item.competitors || []).map((competitor) => `<tr><td>${escapeHtml(competitor.name)}</td><td>${money.format(competitor.price)}</td><td>${number.format(competitor.rating)} · ${number.format(competitor.reviews)} отз.</td><td>${number.format(competitor.estimatedMonthlySales)} <span class="estimate-mark">оценка</span></td></tr>`).join("");
    const evidence = item.evidence.map((evidenceItem) => sourceBadge(evidenceItem.type, evidenceItem.typeLabel, evidenceItem.confidence)).join("");
    const encodedId = encodeURIComponent(item.id);
    const score = item.modeScores[mode];
    const affinityLabels = { core_extension: "Ядро ассортимента", adjacent: "Смежная категория", diversification: "Диверсификация", unknown: "Связь не определена" };
    const sourceLabels = { demo: "Демо-наблюдение", manual: "Ручное наблюдение", "external-import": "Импортированный срез", "ai-web-research": "ИИ-поиск по открытым источникам" };
    const researchSources = (item.sources || []).map((source) => `<li><a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.title || source.url)}</a><span>${escapeHtml(source.supports || "Публичный рыночный сигнал")}</span></li>`).join("");
    const blockers = item.businessFit.blockers.length ? `<ul>${item.businessFit.blockers.map((blocker) => `<li>${escapeHtml(blocker)}</li>`).join("")}</ul>` : `<p class="positive">Все ограничения профиля пройдены.</p>`;
    return `<article class="opportunity-card ${item.risk}">
      <div class="opportunity-head"><div><div class="opportunity-tags"><span class="marketplace-pill ${isOzon ? "ozon" : "wb"}">${isOzon ? "Ozon" : "Wildberries"}</span><span>${escapeHtml(item.category)}</span><span>${escapeHtml(stageLabels[item.stage] || item.stage)}</span><span>${escapeHtml(sourceLabels[item.sourceMode] || item.sourceMode)}</span></div><h3>${escapeHtml(item.name)}</h3><p>Запрос: ${escapeHtml(item.keyword)}</p></div><div class="opportunity-score"><strong>${score}</strong><span>режим · из 100</span></div></div>
      <div class="opportunity-metrics"><div><span>Спрос</span><strong>${number.format(item.monthlyDemandUnits)} шт.</strong><small>${item.demandGrowthPercent >= 0 ? "+" : ""}${number.format(item.demandGrowthPercent)}%</small></div><div><span>Цена</span><strong>${money.format(item.price)}</strong><small>${number.format(item.sellerCount)} продавцов</small></div><div><span>Прибыль сценария</span><strong class="${item.scenario.monthlyProfit >= 0 ? "positive" : "negative"}">${money.format(item.scenario.monthlyProfit)}</strong><small>маржа ${number.format(item.scenario.marginPercent)}%</small></div><div><span>Окупаемость</span><strong>${item.scenario.paybackMonths === null ? "—" : `${number.format(item.scenario.paybackMonths)} мес.`}</strong><small>бюджет ${money.format(item.launchBudget)}</small></div></div>
      <div class="evidence-row">${evidence}</div>
      <div class="opportunity-body"><section><h4>Почему в радаре</h4><ul>${item.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul><div class="fit-line"><span>${escapeHtml(affinityLabels[item.affinity.role] || item.affinity.role)}</span><strong>${item.affinity.score}/100</strong><small>${escapeHtml(item.affinity.reason)}</small></div></section><section><h4>Совместимость с бизнесом · ${item.businessFit.score}/100</h4>${blockers}<dl><div><dt>Возвраты</dt><dd>${number.format(item.returnRiskPercent)}%</dd></div><div><dt>Рекламная плотность</dt><dd>${number.format(item.adDensityPercent)}%</dd></div><div><dt>Уверенность</dt><dd>${number.format(item.confidence)}% · ${escapeHtml(item.confidenceLabel)}</dd></div><div><dt>История</dt><dd>${item.historySummary.snapshots} срез.</dd></div></dl></section></div>
      ${item.rationale || researchSources ? `<details class="research-details"><summary>Вывод ИИ и открытые источники (${item.sources?.length || 0})</summary>${item.rationale ? `<p>${escapeHtml(item.rationale)}</p>` : ""}${researchSources ? `<ul>${researchSources}</ul>` : ""}<small>Рыночный спрос, продажи и экономика являются оценками; перед закупкой подтвердите их повторным срезом.</small></details>` : ""}
      <details class="competitor-details"><summary>Конкуренты и наблюдаемые показатели (${item.competitors?.length || 0})</summary>${competitors ? `<div class="table-scroll"><table><thead><tr><th>Продавец</th><th>Цена</th><th>Рейтинг</th><th>Продажи/мес.</th></tr></thead><tbody>${competitors}</tbody></table></div>` : `<p>Добавьте снимки конкурентов, чтобы повысить уверенность модели.</p>`}</details>
      <div class="opportunity-footer"><span>Сценарий: доля ${number.format(item.scenario.attainableSharePercent)}% · ДРР ${number.format(item.scenario.targetDrr)}% · наблюдение ${formatDate(item.observedAt)}</span><div><button class="small-button ${item.watchlisted ? "active" : ""}" data-watch-market="${encodedId}" data-watched="${item.watchlisted}" ${hasPermission("approve") ? "" : "disabled"}>${item.watchlisted ? "★ Наблюдаем" : "☆ Наблюдать"}</button><button class="small-button" data-simulate-market="${encodedId}">Изменить сценарий</button><button class="small-button primary" data-launch-market="${encodedId}" ${item.stage !== "radar" || !hasPermission("approve") ? "disabled" : ""}>${item.stage === "radar" ? "Передать аналитику" : "Уже на проверке"}</button></div></div>
    </article>`;
  }).join("") : `<div class="empty-state">${escapeHtml(emptyMessage)}</div>`;
  $$('[data-simulate-market]').forEach((button) => button.addEventListener("click", () => { setScenarioCandidate(decodeURIComponent(button.dataset.simulateMarket)); $("#market-scenario-form").scrollIntoView({ behavior: "smooth", block: "start" }); }));
  $$('[data-launch-market]').forEach((button) => button.addEventListener("click", () => launchMarketOpportunity(decodeURIComponent(button.dataset.launchMarket))));
  $$('[data-watch-market]').forEach((button) => button.addEventListener("click", () => toggleMarketWatch(decodeURIComponent(button.dataset.watchMarket), button.dataset.watched !== "true")));

  $("#market-quality-score").textContent = `${number.format(radar.dataQuality.confidence)}%`;
  $("#market-source-list").innerHTML = radar.dataQuality.sources.map((source) => `<div class="data-source ${source.status}"><div><strong>${escapeHtml(source.name)}</strong>${sourceBadge(source.type, source.typeLabel, source.type === "fact" ? 95 : source.type === "observed" ? 78 : radar.dataQuality.confidence)}</div><p>${escapeHtml(source.note)}</p><span>${number.format(source.records)} записей · ${source.updatedAt ? `обновлено ${formatDate(source.updatedAt)}` : "источник не подключён"}</span></div>`).join("");

  $("#scenario-candidate").innerHTML = radar.opportunities.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} · ${item.marketplace === "ozon" ? "Ozon" : "WB"}</option>`).join("");
  const activeScenarioId = radar.opportunities.some((item) => item.id === state.scenarioCandidateId) ? state.scenarioCandidateId : radar.opportunities[0]?.id;
  ["#scenario-candidate", "#scenario-price", "#scenario-cost", "#scenario-demand", "#scenario-share", "#scenario-drr", "#scenario-budget", "#market-scenario-form button[type='submit']"].forEach((selector) => { $(selector).disabled = !activeScenarioId; });
  if (activeScenarioId) setScenarioCandidate(activeScenarioId);
  else $("#scenario-output").innerHTML = `<div class="empty-state scenario-empty">Сначала запустите автоматический поиск, импортируйте данные или добавьте нишу вручную.</div>`;
}

async function discoverMarketNiches() {
  const button = $("#discover-market");
  button.disabled = true;
  button.textContent = "Ищу и проверяю источники…";
  showToast("ИИ ищет ниши по категориям кабинета. Это может занять до двух минут.");
  try {
    state.dashboard = await api("/api/market/discover", { method: "POST", body: "{}" });
    renderAll();
    showToast(`Найдено ниш: ${state.dashboard.marketRadar?.summary?.total || 0}`);
  } catch (error) { showToast(error.message, "error"); }
  finally { button.disabled = false; button.textContent = "Найти ниши автоматически"; }
}

async function runMarketScenario(event) {
  event.preventDefault();
  const candidateId = $("#scenario-candidate").value;
  try {
    const result = await api("/api/market/scenario", { method: "POST", body: JSON.stringify({ candidateId, overrides: {
      price: Number($("#scenario-price").value), unitCost: Number($("#scenario-cost").value), monthlyDemandUnits: Number($("#scenario-demand").value),
      attainableSharePercent: Number($("#scenario-share").value), targetDrr: Number($("#scenario-drr").value), launchBudget: Number($("#scenario-budget").value)
    } }) });
    state.scenarioCandidateId = candidateId;
    renderScenarioOutput(result.scenario);
    showToast("Сценарий пересчитан");
  } catch (error) { showToast(error.message, "error"); }
}

async function launchMarketOpportunity(candidateId) {
  try {
    state.dashboard = await api(`/api/market/opportunities/${encodeURIComponent(candidateId)}/launch`, { method: "POST" });
    renderAll();
    showToast("Гипотеза передана продуктовому аналитику");
  } catch (error) { showToast(error.message, "error"); }
}

function setMarketCandidateModal(open) {
  $("#market-candidate-modal").hidden = !open;
  if (open) setTimeout(() => $("#candidate-category").focus(), 0);
  else $("#market-candidate-form").reset();
}

async function createMarketCandidate(event) {
  event.preventDefault();
  const payload = {
    marketplace: $("#candidate-marketplace").value, category: $("#candidate-category").value.trim(), name: $("#candidate-name").value.trim(), keyword: $("#candidate-keyword").value.trim(),
    monthlyDemandUnits: Number($("#candidate-demand").value), demandGrowthPercent: Number($("#candidate-growth").value), price: Number($("#candidate-price").value),
    unitCost: Number($("#candidate-cost").value), sellerCount: Number($("#candidate-sellers").value), medianReviews: Number($("#candidate-reviews").value),
    launchBudget: Number($("#candidate-budget").value), returnRiskPercent: Number($("#candidate-returns").value)
  };
  try {
    state.dashboard = await api("/api/market/candidates", { method: "POST", body: JSON.stringify(payload) });
    setMarketCandidateModal(false); renderAll(); showToast("Ниша добавлена в радар как наблюдение");
  } catch (error) { showToast(error.message, "error"); }
}

async function toggleMarketWatch(candidateId, watched) {
  try {
    state.dashboard = await api(`/api/market/opportunities/${encodeURIComponent(candidateId)}/watch`, { method: "PATCH", body: JSON.stringify({ watched }) });
    renderAll();
    showToast(watched ? "Ниша добавлена в наблюдение" : "Ниша удалена из наблюдения");
  } catch (error) { showToast(error.message, "error"); }
}

async function saveMarketProfile(event) {
  event.preventDefault();
  const marketplaces = [$("#market-profile-wb").checked ? "wildberries" : null, $("#market-profile-ozon").checked ? "ozon" : null].filter(Boolean);
  try {
    state.dashboard = await api("/api/market/profile", { method: "PATCH", body: JSON.stringify({
      strategy: $("#market-strategy").value, availableBudget: Number($("#market-budget").value), targetMarginPercent: Number($("#market-target-margin").value),
      maxUnitCost: Number($("#market-max-cost").value), maxReturnRiskPercent: Number($("#market-max-returns").value), maxLaunchBudget: Number($("#market-max-launch").value), marketplaces
    }) });
    renderAll(); showToast("Профиль бизнеса сохранён, рейтинг ниш пересчитан");
  } catch (error) { showToast(error.message, "error"); }
}

async function importMarketObservations(file) {
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) return showToast("Файл больше 5 МБ.", "error");
  try {
    const text = await file.text();
    const parsed = file.name.toLowerCase().endsWith(".json") ? JSON.parse(text) : parseCsv(text);
    const rows = Array.isArray(parsed) ? parsed : parsed.rows || parsed.candidates;
    state.dashboard = await api("/api/market/import", { method: "POST", body: JSON.stringify({ rows }) });
    renderAll(); showToast(`Рыночные наблюдения загружены: ${rows.length}`);
  } catch (error) { showToast(error.message, "error"); }
  finally { $("#market-file-input").value = ""; }
}

async function clearMarketDemo() {
  if (!window.confirm("Удалить только демонстрационные ниши радара? Рабочие наблюдения и товары кабинета будут сохранены.")) return;
  try {
    state.dashboard = await api("/api/market/demo", { method: "DELETE" });
    renderAll(); showToast("Демонстрационные ниши удалены");
  } catch (error) { showToast(error.message, "error"); }
}

function downloadMarketTemplate() {
  const content = "Площадка;Название;Категория;Поисковый запрос;Спрос в месяц;Рост спроса;Средняя цена;Себестоимость;Логистика;Продавцы;Медиана отзывов;Доля лидеров;Рекламная плотность;Риск возврата;Бюджет запуска;Достижимая доля;ДРР;Уверенность;Дата наблюдения\nWildberries;Органайзер под раковину;Хранение и порядок;органайзер под раковину;12000;8;1890;620;140;85;240;35;28;9;220000;2;18;72;2026-11-19\n";
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" }));
  link.download = "market-radar-observations.csv";
  link.click();
  URL.revokeObjectURL(link.href);
}

async function previewAction(actionId) {
  try {
    const result = await api(`/api/actions/${encodeURIComponent(actionId)}/preview`, { method: "POST" });
    const preview = result.preview;
    const text = preview.ready ? `Готово к исполнению. ${preview.safeguards.join(" ")}` : `Исполнение заблокировано: ${preview.blockers.join(" ")}`;
    showToast(text, preview.ready ? "success" : "error");
  } catch (error) { showToast(error.message, "error"); }
}

async function executeActionRequest(actionId) {
  if (!window.confirm("Исполнить согласованное действие? Результат будет записан в журнал.")) return;
  try {
    state.dashboard = await api(`/api/actions/${encodeURIComponent(actionId)}/execute`, { method: "POST" });
    renderAll();
    const latest = state.dashboard.executions?.[0];
    showToast(latest?.result?.type === "simulated_external" ? "Демо-операция смоделирована, в маркетплейс ничего не отправлено" : "Действие выполнено и записано в журнал");
  } catch (error) { showToast(error.message, "error"); }
}

async function updateAction(actionId, status) {
  try {
    state.dashboard = await api(`/api/actions/${encodeURIComponent(actionId)}`, { method: "PATCH", body: JSON.stringify({ status }) });
    renderAll();
    showToast(status === "approved" ? "Действие согласовано" : status === "done" ? "Действие отмечено выполненным" : "Действие возвращено в работу");
  } catch (error) { showToast(error.message, "error"); }
}

function renderProducts() {
  const query = state.productQuery.trim().toLowerCase();
  const products = state.dashboard.products.filter((product) => !query || `${product.name} ${product.sku} ${product.nmId}`.toLowerCase().includes(query));
  $("#products-table").innerHTML = products.map((product) => {
    const stockDays = product.metrics.stockDays;
    const stockClass = stockDays !== null && stockDays <= product.metrics.reorderPointDays ? "bad" : stockDays !== null && stockDays >= state.dashboard.settings.maxStockDays ? "warn" : "";
    const returnClass = product.metrics.returnRate >= state.dashboard.settings.maxReturnRate ? "bad" : "";
    const marketplace = product.marketplace === "ozon" ? "Ozon" : "WB";
    return `<tr><td class="product-cell"><strong>${escapeHtml(product.name)} <span class="marketplace-badge ${product.marketplace === "ozon" ? "ozon" : ""}">${marketplace}</span></strong><span>${escapeHtml(product.sku)} · ID ${escapeHtml(product.nmId || product.productId || "—")}</span></td><td>${number.format(product.current.sales)} шт.</td><td>${trendCell(product.metrics.salesChange)}</td><td>${money.format(product.current.revenue)}</td><td>${number.format(product.stock)} шт.</td><td><span class="metric-status ${stockClass}">${stockDays === null ? "нет оценки" : `${number.format(stockDays)} дн.`}</span></td><td><span class="metric-status ${returnClass}">${product.metrics.returnRate === null ? "—" : `${number.format(product.metrics.returnRate)}%`}</span></td></tr>`;
  }).join("") || `<tr><td colspan="7">Товары не найдены.</td></tr>`;
  const abc = state.dashboard.abcAnalysis || state.dashboard.dailyBrief?.abcAnalysis;
  if (abc) {
    $("#abc-method").textContent = abc.method;
    $("#abc-summary").innerHTML = abc.summary.map((item) => `<div class="ad-mini"><span>Группа ${item.group}</span><strong>${item.products} SKU · ${money.format(item.revenue)}</strong></div>`).join("");
    $("#abc-table").innerHTML = abc.rows.map((row) => `<tr><td><strong>${row.group || "нет данных"}</strong></td><td>${escapeHtml(row.sku || "—")}</td><td>${escapeHtml(row.name || "—")}</td><td>${money.format(row.revenue)}</td><td>${row.sharePercent === null ? "—" : `${number.format(row.sharePercent)}%`}</td><td>${row.cumulativePercent === null ? "—" : `${number.format(row.cumulativePercent)}%`}</td><td>${money.format(row.profit)}</td></tr>`).join("") || `<tr><td colspan="7">Для ABC-анализа нет выручки.</td></tr>`;
  }
}

function trendCell(value) {
  if (value === null) return "—";
  const className = value < 0 ? "bad" : "";
  return `<span class="metric-status ${className}">${value > 0 ? "+" : ""}${number.format(value)}%</span>`;
}

function renderAds() {
  const campaigns = state.dashboard.campaigns;
  const totalRevenue = campaigns.reduce((total, campaign) => total + Number(campaign.revenue || 0), 0);
  const totalClicks = campaigns.reduce((total, campaign) => total + Number(campaign.clicks || 0), 0);
  const totalOrders = campaigns.reduce((total, campaign) => total + Number(campaign.orders || 0), 0);
  $("#ad-summary").innerHTML = [
    ["Атрибутированная выручка", money.format(totalRevenue)],
    ["Клики", number.format(totalClicks)],
    ["Рекламные заказы", number.format(totalOrders)],
    ["Целевой ДРР", `≤ ${state.dashboard.settings.targetDrr}%`]
  ].map(([label, value]) => `<div class="ad-mini"><span>${label}</span><strong>${value}</strong></div>`).join("");
  const settings = state.dashboard.settings || {};
  const adsMaxDrr = $("#ads-max-drr");
  const adsMinCtr = $("#ads-min-ctr");
  const adsMinStock = $("#ads-min-stock");
  if (adsMaxDrr) adsMaxDrr.value = settings.targetDrr ?? 14;
  if (adsMinCtr) adsMinCtr.value = settings.minCtr ?? 2;
  if (adsMinStock) adsMinStock.value = settings.minStockUnits ?? 10;
  $("#ads-table").innerHTML = campaigns.map((campaign) => {
    const badDrr = campaign.metrics.drr !== null && campaign.metrics.drr > state.dashboard.settings.targetDrr * 1.25;
    return `<tr><td class="product-cell"><strong>${escapeHtml(campaign.name)} <span class="marketplace-badge ${campaign.marketplace === "ozon" ? "ozon" : ""}">${campaign.marketplace === "ozon" ? "Ozon" : "WB"}</span></strong><span>${escapeHtml(campaign.id)} · ${escapeHtml(campaign.sku)}</span></td><td><span class="campaign-status ${campaign.status === "active" ? "" : "paused"}">${campaign.status === "active" ? "Активна" : "Пауза"}</span></td><td>${money.format(campaign.spend)}</td><td>${campaign.metrics.ctr ?? "—"}%</td><td>${campaign.metrics.conversion ?? "—"}%</td><td>${campaign.metrics.cpo === null ? "—" : money.format(campaign.metrics.cpo)}</td><td><span class="metric-status ${badDrr ? "bad" : ""}">${campaign.metrics.drr ?? "—"}%</span></td><td>${campaign.basketPrice === null || campaign.basketPrice === undefined ? "—" : money.format(campaign.basketPrice)}</td><td>${campaign.homePageSharePercent === null || campaign.homePageSharePercent === undefined ? "—" : `${number.format(campaign.homePageSharePercent)}%`}</td><td>${campaign.metrics.roas ?? "—"}</td></tr>`;
  }).join("");
}

function renderContentAudit() {
  const data = state.dashboard.contentAudit;
  if (!data) return;
  const healthy = data.rows.filter((row) => row.score >= 80).length;
  $("#content-summary").innerHTML = [
    ["Средний индекс", `${data.averageScore}/100`],
    ["Покрытие данными", `${data.averageCoverage}%`],
    ["Критичных карточек", data.critical],
    ["Проблем / нет данных", `${data.issuesCount} / ${data.unknownCount}`]
  ].map(([label, value]) => `<div class="ad-mini"><span>${label}</span><strong>${value}</strong></div>`).join("");
  const query = state.contentQuery.trim().toLowerCase();
  const rows = data.rows.filter((row) => {
    const searchMatch = !query || `${row.name} ${row.sku}`.toLowerCase().includes(query);
    const statusMatch = state.contentStatus === "all"
      || state.contentStatus === "critical" && (row.score < 55 || row.issues.some((item) => item.severity === "urgent"))
      || state.contentStatus === "attention" && row.score >= 55 && row.score < 80
      || state.contentStatus === "healthy" && row.score >= 80
      || state.contentStatus === "unknown" && row.unknown.length > 0;
    return searchMatch && statusMatch;
  });
  const visibleRows = rows.slice(0, state.contentLimit);
  $("#content-search").value = state.contentQuery;
  $("#content-status-filter").value = state.contentStatus;
  $("#content-result-count").textContent = `Показано ${visibleRows.length} из ${rows.length}`;
  $("#content-load-more").hidden = visibleRows.length >= rows.length;
  $("#content-audit-list").innerHTML = visibleRows.map((row) => {
    const issueCards = row.issues.map((issue, index) => `<article class="content-issue-detail ${issue.severity}"><div class="content-issue-title"><span>${issue.severity === "urgent" ? "Критично" : issue.severity === "soon" ? "Исправить" : "Точка роста"}</span><strong>${escapeHtml(issue.name)}</strong></div><dl><div><dt>Что именно не так</dt><dd>${escapeHtml(issue.problem)}</dd></div><div><dt>Доказательство</dt><dd>${escapeHtml(issue.evidence)}</dd></div><div><dt>Что сделать</dt><dd>${escapeHtml(issue.recommendation)}</dd></div><div><dt>На что влияет</dt><dd>${escapeHtml(issue.impact)}</dd></div><div><dt>Как проверить</dt><dd>${escapeHtml(issue.verification)}</dd></div></dl>${index === 0 ? `<span class="primary-diagnosis">Главный приоритет карточки</span>` : ""}</article>`).join("");
    const unknownCards = row.unknown.map((issue) => `<div class="content-unknown"><strong>${escapeHtml(issue.name)} · данных нет</strong><p>${escapeHtml(issue.recommendation)}</p></div>`).join("");
    const checks = row.checks.map((check) => `<span class="check-chip ${check.status}">${check.status === "pass" ? "✓" : check.status === "fail" ? "!" : "?"} ${escapeHtml(check.name)}</span>`).join("");
    const causes = row.diagnosis.rootCauses.map((cause) => `<li>${escapeHtml(cause)}</li>`).join("") || "<li>Поведенческих подтверждений проблемы пока нет.</li>";
    return `<article class="content-audit-card ${row.score < 55 ? "critical" : row.score < 80 ? "attention" : "healthy"}">
      <div class="content-audit-head"><div><span class="marketplace-badge ${row.marketplace === "ozon" ? "ozon" : ""}">${row.marketplace === "ozon" ? "Ozon" : "WB"}</span><h3>${escapeHtml(row.name)}</h3><p>${escapeHtml(row.sku)} · покрытие данных ${row.coverage}%</p></div><div class="content-score"><strong>${row.score}</strong><span>из 100</span></div></div>
      <div class="score-track"><i style="width:${row.score}%"></i></div><div class="content-checks">${checks}</div>
      ${row.primaryIssue ? `<div class="content-primary"><span>Главный диагноз</span><strong>${escapeHtml(row.primaryIssue.name)}</strong><p>${escapeHtml(row.primaryIssue.problem)}</p></div>` : ""}
      ${row.issues.length ? `<div class="content-issue-grid">${issueCards}</div>` : `<p class="content-ok">Проверенные элементы карточки соответствуют ориентирам. Не меняйте несколько факторов одновременно.</p>`}
      ${row.unknown.length ? `<details class="content-unknowns"><summary>Каких данных не хватает (${row.unknown.length})</summary>${unknownCards}</details>` : ""}
      <details class="content-seo-plan"><summary>SEO-план и эксперимент</summary><div class="content-plan-grid"><section><h4>Гипотезы первопричины</h4><ul>${causes}</ul><h4>План проверки</h4><p>${escapeHtml(row.diagnosis.experiment)}</p></section><section><h4>Вариант названия</h4><p>${row.diagnosis.recommendedTitle ? escapeHtml(row.diagnosis.recommendedTitle) : "Нет безопасного варианта: нужны подтверждённые характеристики товара."}</p><h4>Кластеры для проработки</h4><p>${row.diagnosis.missingClusters.map(escapeHtml).join(" · ")}</p></section></div></details>
    </article>`;
  }).join("") || `<div class="empty-state">По заданным фильтрам карточки не найдены.</div>`;
}

function renderFinance() {
  const data = state.dashboard.profitability;
  if (!data) return;
  $("#profit-summary").innerHTML = [
    ["Выручка", money.format(data.totals.revenue)],
    ["Оценочная прибыль", money.format(data.totals.profit)],
    ["Маржинальность", data.totals.margin === null ? "—" : `${number.format(data.totals.margin)}%`],
    ["Реклама", money.format(data.totals.advertising)]
  ].map(([label, value]) => `<div class="ad-mini"><span>${label}</span><strong>${value}</strong></div>`).join("");
  const defaults = data.defaults;
  $("#economics-commission").value = defaults.commissionRate;
  $("#economics-logistics").value = defaults.logisticsPerSale;
  $("#economics-storage").value = defaults.storagePerUnit;
  $("#economics-tax").value = defaults.taxRate;
  $("#economics-other").value = defaults.otherCostRate;
  $("#profit-table").innerHTML = data.products.map((product) => `<tr><td class="product-cell"><strong>${escapeHtml(product.name)} <span class="marketplace-badge ${product.marketplace === "ozon" ? "ozon" : ""}">${product.marketplace === "ozon" ? "Ozon" : "WB"}</span></strong><span>${escapeHtml(product.sku)}</span></td><td>${money.format(product.revenue)}</td><td>${money.format(product.cost)}</td><td>${money.format(product.commission)}</td><td>${money.format(product.logistics)}</td><td>${money.format(product.advertising)}</td><td><strong class="${product.profit < 0 ? "negative" : "positive"}">${money.format(product.profit)}</strong></td><td>${product.margin === null ? "—" : `${number.format(product.margin)}%`}</td><td><span class="metric-status ${product.confidence === "estimate" ? "warn" : product.confidence === "medium" ? "" : ""}" title="${escapeHtml(product.assumptions.join("; "))}">${product.completeness}% · ${product.confidence === "high" ? "факт" : "оценка"}</span></td><td><button class="small-button" data-product-economics="${encodeURIComponent(product.accountId)}|${encodeURIComponent(product.sku)}">Затраты</button></td></tr>`).join("");
  $$('[data-product-economics]').forEach((button) => button.addEventListener("click", () => openProductEconomics(button.dataset.productEconomics)));
}

function renderSupply() {
  const data = state.dashboard.supplyPlan;
  if (!data) return;
  $("#supply-summary").innerHTML = [
    ["Критический дефицит", `${data.summary.critical} SKU`],
    ["Рекомендовано заказать", `${number.format(data.summary.recommendedUnits)} шт.`],
    ["Бюджет закупки", money.format(data.summary.purchaseBudget)],
    ["Прогноз продаж 30 дней", `${number.format(data.summary.forecastSales30)} шт.`]
  ].map(([label, value]) => `<div class="ad-mini"><span>${label}</span><strong>${value}</strong></div>`).join("");
  const riskLabels = { critical: "Дефицит", attention: "Нужна поставка", healthy: "Норма", excess: "Излишек" };
  $("#supply-list").innerHTML = data.rows.map((row) => `<article class="supply-card ${row.risk}"><div class="supply-head"><div><span class="marketplace-badge ${row.marketplace === "ozon" ? "ozon" : ""}">${row.marketplace === "ozon" ? "Ozon" : "WB"}</span><h3>${escapeHtml(row.name)}</h3><p>${escapeHtml(row.sku)} · ${riskLabels[row.risk]}</p></div><div class="supply-recommendation"><span>Рекомендация</span><strong>${number.format(row.recommendedOrder)} шт.</strong></div></div><div class="forecast-grid"><div><span>Остаток</span><strong>${number.format(row.stock)} шт.</strong></div><div><span>Покрытие</span><strong>${row.coverageDays === null ? "нет оценки" : `${number.format(row.coverageDays)} дн.`}</strong></div><div><span>7 дней</span><strong>${number.format(row.demand7)} шт.</strong></div><div><span>30 дней</span><strong>${number.format(row.demand30)} шт.</strong></div><div><span>60 дней</span><strong>${number.format(row.demand60)} шт.</strong></div><div><span>Out-of-stock</span><strong>${row.stockoutDate ? new Intl.DateTimeFormat("ru-RU").format(new Date(row.stockoutDate)) : "—"}</strong></div></div><details class="warehouse-details"><summary>${row.warehouseDataQuality === "actual" ? "Фактическое распределение по складам" : "Детализация по складам недоступна"}</summary>${row.warehouseDataQuality === "actual" ? `<div class="warehouse-grid">${row.warehouses.map((warehouse) => `<div><strong>${escapeHtml(warehouse.name)}</strong><span>${number.format(warehouse.stock)} шт. · доля ${number.format(warehouse.share)}%</span><small>направить ${number.format(warehouse.recommendedUnits)} шт.</small></div>`).join("")}</div>` : `<div class="content-unknown"><strong>Система не придумывает распределение</strong><p>Источник передал только общий остаток ${number.format(row.stock)} шт. Загрузите остатки в разрезе складов или обновите разрешения API, чтобы получить план размещения.</p></div>`}</details></article>`).join("");
}

function renderCommunications() {
  const data = state.dashboard.communications;
  if (!data) return;
  $("#communication-summary").innerHTML = [
    ["Обращений", data.summary.total], ["Без ответа", data.summary.unanswered], ["Негативных", data.summary.negative], ["Целевое время ответа", "< 24 ч."]
  ].map(([label, value]) => `<div class="ad-mini"><span>${label}</span><strong>${value}</strong></div>`).join("");
  $("#review-list").innerHTML = data.items.length ? data.items.map((item) => `<article class="review-card ${item.sentiment}"><div class="review-head"><div><span class="marketplace-badge ${item.marketplace === "ozon" ? "ozon" : ""}">${item.marketplace === "ozon" ? "Ozon" : "WB"}</span><strong>${escapeHtml(item.author)}</strong></div><span class="review-rating">${item.rating ? "★".repeat(Math.min(5, item.rating)) : "без оценки"}</span></div><p class="review-text">${escapeHtml(item.text)}</p><div class="reply-draft"><span>Черновик ответа</span><p>${escapeHtml(item.suggestedReply)}</p></div><div class="review-footer"><span>${formatDate(item.createdAt)} · ${escapeHtml(item.account)}</span><button class="small-button" data-copy-reply="${encodeURIComponent(item.suggestedReply)}">Скопировать ответ</button></div></article>`).join("") : `<div class="empty-state">Отзывы из подключённых источников пока не загружены.</div>`;
  $$('[data-copy-reply]').forEach((button) => button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(decodeURIComponent(button.dataset.copyReply));
    showToast("Черновик ответа скопирован");
  }));
}

function renderDailyReport() {
  const brief = state.dashboard.dailyBrief;
  if (!brief) return;
  const metricValue = (item) => item.value === null || item.value === undefined ? "—" : item.unit === "%" ? `${number.format(item.value)}%` : ["orders-units", "sales-units", "baskets"].includes(item.id) ? number.format(item.value) : money.format(item.value);
  const metricTrend = (value) => value === null || value === undefined ? "нет базы сравнения" : `${value >= 0 ? "+" : ""}${number.format(value)}% к сопоставимому периоду`;
  const kpis = (brief.kpis || []).map((item) => `<div class="report-kpi"><span>${escapeHtml(item.label)}</span><strong>${metricValue(item)}</strong><small class="${item.changePercent < 0 ? "negative" : item.changePercent > 0 ? "positive" : ""}">${metricTrend(item.changePercent)}</small>${item.note ? `<em>${escapeHtml(item.note)}</em>` : ""}</div>`).join("");
  const categories = (brief.categories || []).map((item) => `<tr><td><strong>${escapeHtml(item.name)}</strong><small>${item.products} SKU · остаток ${number.format(item.stock)} шт.</small></td><td>${number.format(item.orders)}<small>${metricTrend(item.orderChange)}</small><small>${money.format(item.ordersRevenue)} · ${metricTrend(item.ordersRevenueChange)}</small></td><td>${number.format(item.sales)} / ${money.format(item.revenue)}<small>${metricTrend(item.revenueChange)}</small></td><td>${item.drrToOrders === null ? "—" : `${number.format(item.drrToOrders)}%`} / ${item.drrToSales === null ? "—" : `${number.format(item.drrToSales)}%`}</td><td>${item.margin === null ? "—" : `${number.format(item.margin)}%`}<small>${money.format(item.marginRubles)}</small></td></tr>`).join("");
  const excess = (brief.excessStock || []).map((item) => `<li><strong>${escapeHtml(item.category)} · ${escapeHtml(item.name)}</strong><span>${escapeHtml(item.sku)} · ${item.marketplace === "ozon" ? "Ozon" : "WB"} · ${number.format(item.stock)} шт. · ${number.format(item.coverageDays)} дней</span></li>`).join("");
  $("#daily-report").innerHTML = `<div class="report-hero"><span class="eyebrow">${formatDate(brief.generatedAt)}</span><h3>${escapeHtml(brief.title)}</h3><p>${escapeHtml(brief.executiveSummary)}</p><p class="panel-copy">Период сравнения: ${escapeHtml(brief.periodBasis?.current || "текущий период")} против ${escapeHtml(brief.periodBasis?.previous || "предыдущего периода")}. ${escapeHtml(brief.periodBasis?.note || "")}</p></div><div class="report-kpi-grid">${kpis}</div><div class="report-category-block"><h4>Сводка по категориям</h4>${categories ? `<div class="table-scroll"><table><thead><tr><th>Категория</th><th>Заказы, шт./₽</th><th>Продажи, шт./₽</th><th>ДРР: заказы / продажи</th><th>Маржа, %/₽</th></tr></thead><tbody>${categories}</tbody></table></div>` : `<p>Категории не определены источником.</p>`}</div><div class="report-sections"><section><h4>Главное</h4><ul>${brief.highlights.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></section><section><h4>Рекомендации для согласования</h4>${brief.decisions.length ? `<ol>${brief.decisions.map((item) => `<li><strong>${escapeHtml(item.title)}</strong><span>Контроль: ${escapeHtml(item.metric)} · срок ${item.dueDays} дн.</span></li>`).join("")}</ol>` : `<p>Рекомендаций нет.</p>`}</section><section><h4>Сток более 60 дней</h4>${excess ? `<ul class="excess-report-list">${excess}</ul>` : `<p>Артикулов с покрытием более 60 дней нет.</p>`}</section><section><h4>Качество данных</h4><p>Полнота экономики: ${brief.dataQuality.profitabilityCoverage}%</p><p>Доступных API-модулей: ${brief.dataQuality.apiModulesAvailable}</p><p>Пустые показатели не восстанавливаются догадками.</p></section></div>`;
  $("#send-daily-report").disabled = !state.dashboard.integrations.telegram.connected || !hasPermission("approve");
}

function renderConnections() {
  const connections = state.dashboard.connections || [];
  const active = connections.filter((connection) => connection.enabled).length;
  const apiConnections = connections.filter((connection) => connection.dataMode === "api").length;
  const errors = connections.filter((connection) => connection.status === "error").length;
  $("#connections-summary").innerHTML = [
    ["Подключено кабинетов", connections.length],
    ["Активно сейчас", active],
    ["Прямых API-подключений", apiConnections]
  ].map(([label, value]) => `<div class="connection-stat"><span>${label}</span><strong>${value}</strong></div>`).join("");
  $("#connections-list").innerHTML = connections.length ? connections.map((connection) => {
    const isOzon = connection.marketplace === "ozon";
    const hasIssue = connection.status === "error" || connection.status === "partial";
    const statusText = connection.status === "error" ? `Ошибка: ${connection.lastError || "проверьте ключ"}` : connection.status === "partial" ? `Частично: ${connection.lastError || "не все данные доступны"}` : connection.enabled ? "Подключено" : "Отключено";
    const modeLabel = connection.dataMode === "api" ? "API" : connection.dataMode === "import" ? "Импорт" : "Демо";
    const capabilityLabels = { products: "Каталог", content: "Карточки", stocks: "Остатки", prices: "Цены", orders: "Продажи", finance: "Финансы", advertising: "Реклама", reviews: "Отзывы" };
    const capabilities = Object.entries(connection.capabilityStatus || {}).map(([key, item]) => `<span class="capability ${item.state}" title="${escapeHtml(item.message || "")}"><i></i>${capabilityLabels[key] || escapeHtml(key)}${item.records ? ` · ${number.format(item.records)}` : ""}</span>`).join("");
    const canManage = hasPermission("manage_connections");
    return `<article class="connection-card ${connection.enabled ? "" : "disabled"}"><div class="connection-logo ${isOzon ? "ozon" : ""}">${isOzon ? "OZON" : "WB"}</div><div class="connection-main"><h3>${escapeHtml(connection.label || connection.accountName)}</h3><p>${isOzon ? "Ozon Seller" : "Wildberries Seller"} · источник ${modeLabel}</p><div class="connection-meta"><span class="${hasIssue ? "error" : "ok"}">${escapeHtml(statusText)}</span><span>Синхронизация: ${formatDate(connection.lastSyncAt)}</span></div>${capabilities ? `<div class="capability-list">${capabilities}</div>` : ""}</div><div class="connection-actions"><label class="switch" title="${connection.enabled ? "Отключить кабинет" : "Включить кабинет"}"><input type="checkbox" data-connection-toggle="${encodeURIComponent(connection.id)}" ${connection.enabled ? "checked" : ""} ${canManage ? "" : "disabled"}><span class="switch-track"></span></label><button class="small-button" data-connection-sync="${encodeURIComponent(connection.id)}" ${connection.enabled && canManage ? "" : "disabled"}>Синхронизировать</button><button class="small-button" data-connection-delete="${encodeURIComponent(connection.id)}" ${canManage ? "" : "disabled"}>Удалить</button></div></article>`;
  }).join("") : `<div class="empty-state">Кабинеты не подключены. Добавьте Wildberries или Ozon.</div>`;
  $$('[data-connection-toggle]').forEach((input) => input.addEventListener("change", () => toggleConnection(decodeURIComponent(input.dataset.connectionToggle), input.checked)));
  $$('[data-connection-sync]').forEach((button) => button.addEventListener("click", () => syncConnection(decodeURIComponent(button.dataset.connectionSync))));
  $$('[data-connection-delete]').forEach((button) => button.addEventListener("click", () => deleteConnection(decodeURIComponent(button.dataset.connectionDelete))));
  if (errors) $("#connections-summary").lastElementChild.querySelector("strong").textContent = `${apiConnections} · ошибок ${errors}`;
}

function renderSystem() {
  const automation = state.dashboard.automation || {};
  $("#automation-enabled").checked = automation.enabled !== false;
  $("#sync-interval").value = automation.syncIntervalMinutes || 60;
  $("#agent-interval").value = automation.agentIntervalMinutes || 15;
  const controlSettings = state.dashboard.settings || {};
  $("#control-max-drr").value = controlSettings.targetDrr ?? 14;
  $("#control-max-basket").value = controlSettings.maxBasketPrice ?? 600;
  $("#control-max-home-share").value = controlSettings.maxHomePageSharePercent ?? 35;
  $("#control-min-stock").value = controlSettings.minStockUnits ?? 10;
  $("#control-excess-days").value = controlSettings.excessStockDays ?? 60;
  const policy = state.dashboard.executionPolicy || {};
  $("#execution-enabled").checked = Boolean(policy.enabled);
  $("#max-price-change").value = policy.maxPriceChangePercent || 10;
  $("#max-ad-spend").value = policy.maxDailyAdSpend || 5000;
  $("#system-status").innerHTML = `<div><span>Последний полный цикл</span><strong>${formatDate(automation.lastCycleAt)}</strong></div><div><span>Следующая проверка</span><strong>${automation.enabled === false ? "приостановлена" : formatDate(automation.nextCycleAt)}</strong></div><div><span>Внешняя запись</span><strong>${policy.enabled ? "разрешена в пределах политики" : "выключена · безопасный режим"}</strong></div>`;
  const notifications = state.dashboard.notifications || {};
  $("#telegram-status").textContent = state.dashboard.integrations.telegram.connected ? `подключён ${state.dashboard.integrations.telegram.chatHint || ""}` : "не подключён";
  $("#telegram-urgent").checked = notifications.notifyUrgent !== false;
  $("#telegram-daily").checked = Boolean(notifications.dailyReportEnabled);
  $("#telegram-time").value = notifications.dailyReportTime || "09:00";
  $("#disconnect-telegram").disabled = !state.dashboard.integrations.telegram.connected;
  const openai = state.dashboard.integrations?.openai || {};
  $("#openai-status").textContent = openai.connected ? `${openai.provider === "chatgpt" ? "подписка ChatGPT" : "OpenAI API"} · ${openai.model}` : "не подключён";
  $("#openai-model").value = openai.model || "gpt-6.2-astra";
  const knownModels = [
    ["gpt-5.6-sol", "GPT-5.6-Sol"], ["gpt-5.6-luna", "GPT-5.6-Luna"], ["gpt-5.6-terra", "GPT-5.6-Terra"],
    ["gpt-6.2-sol", "GPT-6.2-Sol"], ["gpt-6.2-astra", "GPT-6.2-Astra"], ["gpt-6.1-terra", "GPT-6.1-Terra"],
    ["gpt-6.1-sol", "GPT-6.1-Sol"], ["gpt-6-astra", "GPT-6-Astra"], ["gpt-6-sol", "GPT-6-Sol"], ["gpt-6-luna", "GPT-6-Luna"]
  ];
  const models = new Map(knownModels);
  (openai.models || []).forEach((model) => models.set(model.slug, model.name));
  $("#openai-model-options").innerHTML = [...models.entries()].map(([slug, name]) => `<option value="${escapeHtml(slug)}">${escapeHtml(name)}</option>`).join("");
  $("#ai-provider").value = openai.provider || "auto";
  $("#chatgpt-account").textContent = openai.chatgptConnected ? `${openai.account?.name || openai.account?.email || "Аккаунт OpenAI"} · разрешено использование подписки` : "Не подключена";
  $("#connect-chatgpt").textContent = openai.chatgptConnected ? "Переподключить ChatGPT" : "Продолжить с ChatGPT";
  $("#connect-chatgpt").disabled = !hasPermission("manage_settings");
  $("#disconnect-chatgpt").disabled = !openai.chatgptConnected || !hasPermission("manage_settings");
  $("#openai-api-key").placeholder = openai.apiConnected ? "ключ уже сохранён" : "sk-…";
  $("#disconnect-openai").disabled = !openai.apiConnected || openai.apiSource === "environment" || !hasPermission("manage_settings");
  $("#connect-openai").disabled = !hasPermission("manage_settings");
  const roleLabels = { owner: "Владелец", manager: "Руководитель", analyst: "Аналитик", operator: "Оператор", viewer: "Наблюдатель" };
  $("#users-list").innerHTML = (state.dashboard.users || []).map((user) => `<div class="user-row ${user.id === state.dashboard.activeUser?.id ? "current" : ""}"><div class="user-avatar">${escapeHtml(user.name.slice(0, 1).toUpperCase())}</div><div><strong>${escapeHtml(user.name)}</strong><span>${roleLabels[user.role] || user.role}${user.id === state.dashboard.activeUser?.id ? " · активен сейчас" : ""}</span></div><select data-user-role="${escapeHtml(user.id)}" ${hasPermission("manage_users") ? "" : "disabled"}>${Object.entries(roleLabels).map(([value, label]) => `<option value="${value}" ${user.role === value ? "selected" : ""}>${label}</option>`).join("")}</select><label class="switch"><input type="checkbox" data-user-active="${escapeHtml(user.id)}" ${user.active !== false ? "checked" : ""} ${user.role === "owner" || !hasPermission("manage_users") ? "disabled" : ""}><span class="switch-track"></span></label></div>`).join("");
  $$('[data-user-role]').forEach((select) => select.addEventListener("change", () => updateUser(select.dataset.userRole, { role: select.value })));
  $$('[data-user-active]').forEach((input) => input.addEventListener("change", () => updateUser(input.dataset.userActive, { active: input.checked })));
  const executions = state.dashboard.executions || [];
  $("#execution-list").innerHTML = executions.length ? executions.map((execution) => { const simulated = execution.result?.type === "simulated_external"; return `<div class="execution-row"><span class="execution-state ${execution.status} ${simulated ? "simulated" : ""}">${execution.status === "rolled_back" ? "Отменено" : simulated ? "Симуляция" : "Выполнено"}</span><div><strong>${escapeHtml(execution.title)}</strong><p>${escapeHtml(execution.operation?.type || "operation")} · ${formatDate(execution.executedAt)}${simulated ? " · на маркетплейс не отправлялось" : ""}</p></div>${execution.rollback && !execution.rolledBackAt && hasPermission("execute") ? `<button class="small-button" data-rollback="${escapeHtml(execution.id)}">Откатить</button>` : ""}</div>`; }).join("") : `<div class="empty-state">Исполненных операций пока нет.</div>`;
  $$('[data-rollback]').forEach((button) => button.addEventListener("click", () => rollbackExecutionRequest(button.dataset.rollback)));
  const trackers = state.dashboard.competitorTrackers || [];
  $("#competitor-list").innerHTML = trackers.length ? trackers.map((tracker) => `<div class="execution-row"><span class="execution-state ${tracker.status === "ok" ? "" : tracker.status === "unavailable" ? "rolled_back" : "simulated"}">${tracker.marketplace === "ozon" ? "Ozon" : "WB"}</span><div><strong>${escapeHtml(tracker.name)}</strong><p>${tracker.currentPrice ? `${money.format(tracker.currentPrice)}${tracker.priceChangePercent === null || tracker.priceChangePercent === undefined ? "" : ` · ${tracker.priceChangePercent >= 0 ? "+" : ""}${number.format(tracker.priceChangePercent)}%`}` : "Цена не получена"} · ${tracker.lastCheckedAt ? formatDate(tracker.lastCheckedAt) : "не проверялся"}${tracker.lastError ? ` · ${escapeHtml(tracker.lastError)}` : ""}</p><a href="${escapeHtml(tracker.url)}" target="_blank" rel="noopener noreferrer">Открыть карточку</a></div><button class="small-button" data-remove-competitor="${escapeHtml(tracker.id)}">Удалить</button></div>`).join("") : `<div class="empty-state">Конкуренты ещё не добавлены.</div>`;
  $$('[data-remove-competitor]').forEach((button) => button.addEventListener("click", () => removeCompetitor(button.dataset.removeCompetitor)));
}

async function addCompetitor(event) {
  event.preventDefault();
  try {
    state.dashboard = await api("/api/competitors", { method: "POST", body: JSON.stringify({ name: $("#competitor-name").value.trim(), url: $("#competitor-url").value.trim() }) });
    event.currentTarget.reset(); renderAll(); showToast("Конкурент добавлен");
  } catch (error) { showToast(error.message, "error"); }
}

async function checkCompetitors() {
  try { const result = await api("/api/system/run", { method: "POST", body: "{}" }); state.dashboard = result; renderAll(); showToast(`Проверка завершена: ${result.operations?.competitorAlerts?.length || 0} уведомлений`); }
  catch (error) { showToast(error.message, "error"); }
}

async function removeCompetitor(id) {
  if (!window.confirm("Удалить конкурента из мониторинга?")) return;
  try { state.dashboard = await api(`/api/competitors/${encodeURIComponent(id)}`, { method: "DELETE" }); renderAll(); showToast("Конкурент удалён"); }
  catch (error) { showToast(error.message, "error"); }
}

async function saveControlLimits(event) {
  event.preventDefault();
  try {
    state.dashboard = await api("/api/settings/control-limits", { method: "PATCH", body: JSON.stringify({
      targetDrr: Number($("#control-max-drr").value), maxBasketPrice: Number($("#control-max-basket").value),
      maxHomePageSharePercent: Number($("#control-max-home-share").value), minStockUnits: Number($("#control-min-stock").value),
      excessStockDays: Number($("#control-excess-days").value)
    }) });
    renderAll(); showToast("Лимиты контролёра сохранены");
  } catch (error) { showToast(error.message, "error"); }
}

async function saveAutomation(event) {
  event?.preventDefault();
  try {
    state.dashboard = await api("/api/automation", { method: "PATCH", body: JSON.stringify({
      enabled: $("#automation-enabled").checked,
      syncIntervalMinutes: Number($("#sync-interval").value),
      agentIntervalMinutes: Number($("#agent-interval").value)
    }) });
    renderAll();
    showToast("Расписание сохранено");
  } catch (error) { showToast(error.message, "error"); }
}

async function runSystem() {
  const button = $("#run-system");
  button.disabled = true;
  button.textContent = "Синхронизируем…";
  try {
    state.dashboard = await api("/api/system/run", { method: "POST" });
    renderAll();
    const errors = state.dashboard.cycleErrors || [];
    showToast(errors.length ? `Цикл завершён с ограничениями: ${errors.length}` : "Полный цикл завершён");
  } catch (error) { showToast(error.message, "error"); }
  finally { button.disabled = false; button.textContent = "Запустить полный цикл"; }
}

async function saveEconomics(event) {
  event.preventDefault();
  try {
    state.dashboard = await api("/api/economics", { method: "PATCH", body: JSON.stringify({
      commissionRate: Number($("#economics-commission").value), logisticsPerSale: Number($("#economics-logistics").value),
      storagePerUnit: Number($("#economics-storage").value), taxRate: Number($("#economics-tax").value), otherCostRate: Number($("#economics-other").value)
    }) });
    renderAll(); showToast("Экономика пересчитана");
  } catch (error) { showToast(error.message, "error"); }
}

function openProductEconomics(value) {
  const [accountId, sku] = value.split("|").map(decodeURIComponent);
  const product = state.dashboard.products.find((item) => item.accountId === accountId && item.sku === sku);
  if (!product) return;
  $("#economics-account-id").value = accountId;
  $("#economics-sku").value = sku;
  $("#economics-title").textContent = product.name;
  $("#product-cost").value = product.cost || "";
  $("#product-commission").value = product.commissionRate ?? state.dashboard.economics.commissionRate;
  $("#product-logistics").value = product.logisticsCost ?? "";
  $("#product-storage").value = product.storageCost ?? "";
  $("#economics-modal").hidden = false;
}

function closeProductEconomics() { $("#economics-modal").hidden = true; }

async function saveProductEconomics(event) {
  event.preventDefault();
  const accountId = $("#economics-account-id").value;
  const sku = $("#economics-sku").value;
  const payload = { cost: Number($("#product-cost").value), commissionRate: Number($("#product-commission").value), logisticsCost: Number($("#product-logistics").value), storageCost: Number($("#product-storage").value) };
  try {
    state.dashboard = await api(`/api/products/${encodeURIComponent(accountId)}/${encodeURIComponent(sku)}`, { method: "PATCH", body: JSON.stringify(payload) });
    closeProductEconomics(); renderAll(); showToast("Фактические затраты сохранены");
  } catch (error) { showToast(error.message, "error"); }
}

async function saveExecutionPolicy(event) {
  event?.preventDefault();
  try {
    state.dashboard = await api("/api/execution-policy", { method: "PATCH", body: JSON.stringify({ enabled: $("#execution-enabled").checked, maxPriceChangePercent: Number($("#max-price-change").value), maxDailyAdSpend: Number($("#max-ad-spend").value) }) });
    renderAll(); showToast($("#execution-enabled").checked ? "Исполнение включено с лимитами" : "Внешнее исполнение отключено");
  } catch (error) { showToast(error.message, "error"); }
}

async function connectTelegram(event) {
  event.preventDefault();
  const button = event.submitter;
  if (button) button.disabled = true;
  try {
    state.dashboard = await api("/api/integrations/telegram", { method: "POST", body: JSON.stringify({ token: $("#telegram-token").value.trim(), chatId: $("#telegram-chat-id").value.trim(), notifyUrgent: $("#telegram-urgent").checked, dailyReportEnabled: $("#telegram-daily").checked, dailyReportTime: $("#telegram-time").value }) });
    $("#telegram-token").value = ""; renderAll(); showToast("Telegram подключён, тестовое сообщение отправлено");
  } catch (error) { showToast(error.message, "error"); }
  finally { if (button) button.disabled = false; }
}

async function disconnectTelegram() {
  try { state.dashboard = await api("/api/integrations/telegram", { method: "DELETE" }); renderAll(); showToast("Telegram отключён"); }
  catch (error) { showToast(error.message, "error"); }
}

async function connectOpenAI(event) {
  event.preventDefault();
  const button = $("#connect-openai");
  const apiKey = $("#openai-api-key").value.trim();
  const model = $("#openai-model").value.trim();
  button.disabled = true;
  button.textContent = "Проверяем…";
  try {
    state.dashboard = await api("/api/integrations/openai", { method: "POST", body: JSON.stringify({ apiKey, model }) });
    $("#openai-api-key").value = "";
    renderAll();
    showToast("OpenAI подключён. ИИ-разборы агентов доступны");
  } catch (error) { showToast(error.message, "error"); }
  finally { button.disabled = !hasPermission("manage_settings"); button.textContent = "Проверить и сохранить API"; }
}

async function disconnectOpenAI() {
  try {
    state.dashboard = await api("/api/integrations/openai", { method: "DELETE" });
    renderAll();
    showToast("OpenAI отключён");
  } catch (error) { showToast(error.message, "error"); }
}

async function connectChatGPT() {
  const popup = window.open("about:blank", "chatgpt-connect", "width=760,height=820");
  try {
    const result = await api("/api/integrations/chatgpt/start", { method: "POST" });
    if (popup) popup.location.href = result.authorizationUrl;
    else window.location.href = result.authorizationUrl;
    showToast("Подтвердите подключение в открывшемся окне");
    clearInterval(state.chatgptPoll);
    let attempts = 0;
    state.chatgptPoll = setInterval(async () => {
      attempts += 1;
      try {
        const dashboard = await api("/api/dashboard");
        if (dashboard.integrations?.openai?.chatgptConnected) {
          clearInterval(state.chatgptPoll);
          state.dashboard = dashboard;
          renderAll();
          showToast("Подписка ChatGPT подключена");
        } else if (attempts >= 60) clearInterval(state.chatgptPoll);
      } catch { if (attempts >= 60) clearInterval(state.chatgptPoll); }
    }, 2000);
  } catch (error) {
    popup?.close();
    showToast(error.message, "error");
  }
}

async function disconnectChatGPT() {
  try {
    state.dashboard = await api("/api/integrations/chatgpt", { method: "DELETE" });
    renderAll();
    showToast("Подписка ChatGPT отключена");
  } catch (error) { showToast(error.message, "error"); }
}

async function saveAiSettings(event) {
  event.preventDefault();
  try {
    state.dashboard = await api("/api/integrations/ai-settings", { method: "PATCH", body: JSON.stringify({ provider: $("#ai-provider").value, model: $("#openai-model").value.trim() }) });
    renderAll();
    showToast("Источник ИИ и модель сохранены");
  } catch (error) { showToast(error.message, "error"); }
}

async function saveAdsSettings(event) {
  event.preventDefault();
  try {
    state.dashboard = await api("/api/settings/control-limits", { method: "PATCH", body: JSON.stringify({
      targetDrr: Number($("#ads-max-drr").value),
      minCtr: Number($("#ads-min-ctr").value),
      minStockUnits: Number($("#ads-min-stock").value)
    }) });
    renderAll();
    showToast("Настройки рекламного отчёта сохранены");
  } catch (error) { showToast(error.message, "error"); }
}

async function saveNotificationSettings(event) {
  event.preventDefault();
  try {
    const reportSections = $$('[data-report-section]:checked').map((input) => input.dataset.reportSection);
    state.dashboard = await api("/api/notifications", { method: "PATCH", body: JSON.stringify({
      reportPeriod: $("#notification-report-period").value,
      lowStockThreshold: Number($("#notification-low-stock").value),
      dailyReportTime: $("#notification-report-time").value,
      dailyReportEnabled: $("#notification-daily-enabled").checked,
      notifyDrrExceeded: $("#notification-drr-enabled").checked,
      notifyLowStock: $("#notification-stock-enabled").checked,
      notifyCompetitorPrices: $("#notification-competitor-enabled").checked,
      reportSections
    }) });
    renderAll();
    showToast("Настройки уведомлений сохранены");
  } catch (error) { showToast(error.message, "error"); }
}

async function syncStockSheet(event) {
  event.preventDefault();
  const button = event.submitter;
  if (button) { button.disabled = true; button.textContent = "Загружаем…"; }
  try {
    state.dashboard = await api("/api/stock/google-sheet", { method: "POST", body: JSON.stringify({ url: $("#stock-sheet-url").value.trim() }) });
    renderAll();
    showToast(`Таблица остатков обновлена: ${state.dashboard.stockPlanning.rowCount} строк`);
  } catch (error) { showToast(error.message, "error"); }
  finally { if (button) { button.disabled = false; button.textContent = "Обновить таблицу"; } }
}

async function sendAssistantTask(event) {
  event.preventDefault();
  const message = $("#assistant-message").value.trim();
  if (!message) return;
  const button = event.submitter;
  if (button) { button.disabled = true; button.textContent = "ИИ отвечает…"; }
  try {
    state.dashboard = await api("/api/assistant/chat", { method: "POST", body: JSON.stringify({ message, agentId: $("#assistant-agent").value }) });
    $("#assistant-message").value = "";
    renderAll();
    showToast("Задание передано ИИ-сотруднику");
  } catch (error) { showToast(error.message, "error"); }
  finally { if (button) { button.disabled = false; button.textContent = "Отправить"; } }
}

async function importWbReconciliation(file) {
  if (!file) return;
  try {
    const isArchive = /\.(pdf|zip)$/i.test(file.name);
    let body;
    if (isArchive) {
      const content = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(",", 2)[1]); reader.onerror = reject; reader.readAsDataURL(file); });
      body = { content, sourceName: file.name, connectionId: $("#wb-reconciliation-connection").value };
    } else {
      const text = await file.text();
      const rows = file.name.toLowerCase().endsWith(".json") ? JSON.parse(text) : parseCsv(text);
      const normalizedRows = Array.isArray(rows) ? rows : rows.rows || rows.data || [];
      body = { rows: normalizedRows, period: "январь–октябрь 2026", sourceName: file.name };
    }
    state.dashboard = await api("/api/reconciliation/wb", { method: "POST", body: JSON.stringify(body) });
    renderAll();
    switchView("import");
    showToast(`Сверено месяцев: ${state.dashboard.reconciliation?.months?.length || 0}`);
  } catch (error) { showToast(error.message, "error"); }
}

function renderReconciliation() {
  const report = state.dashboard.reconciliationReports?.[0];
  const target = $("#wb-reconciliation-result");
  if (!target) return;
  const wbConnections = (state.dashboard.connections || []).filter((item) => item.marketplace === "wildberries" && item.dataMode === "api");
  $("#wb-reconciliation-connection").innerHTML = `<option value="">Только акт, без API</option>` + wbConnections.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.label || item.accountName || item.id)}</option>`).join("");
  if (!report) { target.innerHTML = `<div class="empty-state">Отчёт появится после загрузки PDF, ZIP или CSV/JSON.</div>`; return; }
  const months = (report.months || []).map((item) => { const compare = (report.comparison || []).find((entry) => entry.month === item.month); return `<tr><td>${escapeHtml(item.month)}</td><td>${money.format(item.debit ?? item.incomingBalance ?? 0)}</td><td>${money.format(item.credit ?? 0)}</td><td>${money.format(item.sales ?? 0)}</td><td>${money.format(item.returns ?? 0)}</td><td>${compare?.api ? money.format(compare.api.payouts || 0) : "—"}</td><td>${compare ? (compare.difference === null ? "нет суммы API" : money.format(compare.difference)) : "—"}</td><td>${compare?.status === "matched" ? "совпало" : compare?.status === "difference" ? "расхождение продаж" : report.comparison ? "нет данных API" : "акт распознан"}</td></tr>`; }).join("");
  const documentInfo = report.documents?.[0] ? `PDF: ${report.documents[0].pages} стр. · строк: ${report.documents[0].rows} · конечное сальдо: ${report.documents[0].closingBalance === null ? "не найдено" : money.format(report.documents[0].closingBalance)}` : "Табличный импорт";
  target.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Месяц</th><th>Дебет акта</th><th>Кредит акта</th><th>Продажи акта</th><th>Возвраты</th><th>Выплаты API</th><th>Отклонение продаж</th><th>Статус</th></tr></thead><tbody>${months}</tbody></table></div><p class="panel-copy">Источник: ${escapeHtml(report.sourceName || "файл")} · ${documentInfo} · ${formatDate(report.createdAt)}.</p>${(report.limitations || []).map((item) => `<p class="form-hint">${escapeHtml(item)}</p>`).join("")}`;
}

async function runAllAiAgents() {
  const button = $("#run-ai-agents");
  const count = state.dashboard.agents.filter((agent) => agent.enabled).length;
  button.disabled = true;
  button.textContent = `ИИ анализирует: ${count}`;
  try {
    state.dashboard = await api("/api/agents/ai/run", { method: "POST" });
    renderAll();
    const result = state.dashboard.aiBatch;
    showToast(result?.failures?.length ? `Готово ${result.completed} из ${result.requested}; ошибок: ${result.failures.length}` : `ИИ-разбор готов у ${result?.completed || count} агентов`, result?.failures?.length ? "error" : "success");
  } catch (error) { showToast(error.message, "error"); }
  finally { if (button.isConnected) { button.disabled = false; button.textContent = "ИИ: запустить активных"; } }
}

async function addUser(event) {
  event.preventDefault();
  try { state.dashboard = await api("/api/users", { method: "POST", body: JSON.stringify({ name: $("#new-user-name").value.trim(), role: $("#new-user-role").value }) }); $("#new-user-name").value = ""; renderAll(); showToast("Пользователь добавлен"); }
  catch (error) { showToast(error.message, "error"); }
}

async function updateUser(userId, patch) {
  try { state.dashboard = await api(`/api/users/${encodeURIComponent(userId)}`, { method: "PATCH", body: JSON.stringify(patch) }); renderAll(); showToast("Права пользователя обновлены"); }
  catch (error) { showToast(error.message, "error"); }
}

async function switchUser(userId) {
  try { state.dashboard = await api("/api/users/active", { method: "POST", body: JSON.stringify({ userId }) }); renderAll(); showToast(`Активная роль: ${state.dashboard.activeUser.name}`); }
  catch (error) { showToast(error.message, "error"); }
}

async function rollbackExecutionRequest(executionId) {
  if (!window.confirm("Откатить выполненную операцию?")) return;
  try { state.dashboard = await api(`/api/executions/${encodeURIComponent(executionId)}/rollback`, { method: "POST" }); renderAll(); showToast("Операция отменена"); }
  catch (error) { showToast(error.message, "error"); }
}

async function sendDailyReport() {
  try { state.dashboard = await api("/api/reports/daily/send", { method: "POST" }); renderAll(); showToast("Отчёт отправлен в Telegram"); }
  catch (error) { showToast(error.message, "error"); }
}

async function toggleConnection(connectionId, enabled) {
  try {
    state.dashboard = await api(`/api/connections/${encodeURIComponent(connectionId)}`, { method: "PATCH", body: JSON.stringify({ enabled }) });
    renderAll();
    showToast(enabled ? "Кабинет подключён" : "Кабинет временно отключён");
  } catch (error) { showToast(error.message, "error"); renderConnections(); }
}

async function syncConnection(connectionId) {
  try {
    showToast("Синхронизация запущена");
    state.dashboard = await api(`/api/connections/${encodeURIComponent(connectionId)}/sync`, { method: "POST" });
    renderAll();
    showToast("Кабинет синхронизирован, агенты обновили заключения");
  } catch (error) { showToast(error.message, "error"); await loadDashboard(false); }
}

async function deleteConnection(connectionId) {
  const connection = state.dashboard.connections.find((item) => item.id === connectionId);
  if (!window.confirm(`Удалить подключение «${connection?.label || "кабинет"}» и его локальные данные?`)) return;
  try {
    state.dashboard = await api(`/api/connections/${encodeURIComponent(connectionId)}`, { method: "DELETE" });
    renderAll();
    showToast("Подключение и связанные данные удалены");
  } catch (error) { showToast(error.message, "error"); }
}

function setConnectionModal(open) {
  $("#connection-modal").hidden = !open;
  if (open) setTimeout(() => $("#connection-label").focus(), 0);
  else { $("#connection-form").reset(); updateCredentialFields(); }
}

function updateCredentialFields() {
  const isOzon = $("#connection-marketplace").value === "ozon";
  $("#ozon-credentials").hidden = !isOzon;
  $("#wb-credentials").hidden = isOzon;
}

async function createConnection(event) {
  event.preventDefault();
  const button = $("#save-connection");
  const marketplace = $("#connection-marketplace").value;
  const payload = {
    marketplace,
    label: $("#connection-label").value.trim(),
    token: $("#wb-token").value.trim(),
    clientId: $("#ozon-client-id").value.trim(),
    apiKey: $("#ozon-api-key").value.trim(),
    performanceClientId: $("#ozon-performance-client-id").value.trim(),
    performanceClientSecret: $("#ozon-performance-secret").value.trim()
  };
  button.disabled = true;
  button.textContent = "Проверяем…";
  try {
    state.dashboard = await api("/api/connections", { method: "POST", body: JSON.stringify(payload) });
    renderAll();
    setConnectionModal(false);
    showToast(`${marketplace === "ozon" ? "Ozon" : "Wildberries"} подключён`);
  } catch (error) { showToast(error.message, "error"); }
  finally { button.disabled = false; button.textContent = "Проверить и подключить"; }
}

function switchView(view) {
  state.view = view;
  $$(".view").forEach((section) => section.classList.toggle("active", section.id === `view-${view}`));
  $$(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  const titles = { overview: "Общая сводка", products: "Категории", stock: "Остатки", ads: "Реклама", supply: "Поставки", "excess-stock": "Избыточный сток", finance: "P&L и финансовая сверка", notifications: "Уведомления", journal: "Журнал изменений", system: "Настройки" };
  $("#page-title").textContent = titles[view];
  $("#sidebar").classList.remove("open");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function parseCsv(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  const delimiter = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";" : ",";
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === '"' && quoted && next === '"') { cell += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === delimiter && !quoted) { row.push(cell.trim()); cell = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = []; cell = "";
    } else cell += char;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  if (rows.length < 2) throw new Error("CSV должен содержать заголовок и хотя бы одну строку.");
  const headers = rows[0].map((header) => header.replace(/^\uFEFF/, ""));
  return rows.slice(1).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])));
}

async function importFile(file) {
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) return showToast("Файл больше 5 МБ.", "error");
  $("#file-name").textContent = file.name;
  try {
    const text = await file.text();
    const rows = file.name.toLowerCase().endsWith(".json") ? JSON.parse(text) : parseCsv(text);
    const normalizedRows = Array.isArray(rows) ? rows : rows.products;
    const marketplace = $("#import-marketplace").value;
    const label = $("#import-label").value.trim() || "Импортированный кабинет";
    const accountId = `import-${marketplace}`;
    state.dashboard = await api("/api/import/products", { method: "POST", body: JSON.stringify({ rows: normalizedRows, marketplace, label, accountId }) });
    renderAll();
    switchView("overview");
    showToast(`Импортировано товаров: ${state.dashboard.products.length}`);
  } catch (error) { showToast(error.message, "error"); }
}

async function importCompetitorsExcel(file) {
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) return showToast("Файл больше 5 МБ.", "error");
  try {
    const content = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    state.dashboard = await api("/api/operations/competitors/import", { method: "POST", body: JSON.stringify({ content }) });
    renderAll();
    showToast(`Импортировано конкурентов: ${state.dashboard.operations?.competitors?.length || 0}`);
  } catch (error) { showToast(error.message, "error"); }
}

async function importReadyToShipExcel(file) {
  if (!file) return;
  try {
    const content = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const result = await api("/api/operations/ready-to-ship/import", { method: "POST", body: JSON.stringify({ content }) });
    state.dashboard = result;
    renderAll();
    showToast(`Загружено готовых строк: ${result.imported}${result.importErrors?.length ? ` · ошибок: ${result.importErrors.length}` : ""}`);
  } catch (error) { showToast(error.message, "error"); }
}

function bindEvents() {
  const settingsGrid = $("#view-system .system-grid");
  if (settingsGrid) {
    const connectionIntro = $("#view-connections .section-intro");
    const connectionSummary = $("#connections-summary");
    const connectionList = $("#connections-list");
    const securityNote = $("#view-connections .security-note");
    if (connectionIntro) settingsGrid.append(connectionIntro);
    if (connectionSummary) settingsGrid.append(connectionSummary);
    if (connectionList) settingsGrid.append(connectionList);
    if (securityNote) settingsGrid.append(securityNote);
    const telegramPanel = $("#telegram-form")?.closest("article");
    const openAiPanel = $(".ai-settings-panel");
    const notificationSettings = $("#notification-settings");
    if (telegramPanel && notificationSettings) notificationSettings.append(telegramPanel);
    if (openAiPanel) settingsGrid.append(openAiPanel);
  }
  $$(".nav-item").forEach((button) => button.addEventListener("click", () => switchView(button.dataset.view)));
  $("#menu-button").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
  $("#active-user-select").addEventListener("change", (event) => switchUser(event.target.value));
  $("#refresh-button").addEventListener("click", () => loadDashboard(false).then(() => showToast("Данные обновлены")));
  $("#wb-account-filter").addEventListener("change", (event) => { state.wbAccount = event.target.value; renderWbMonitoring(); });
  $("#wb-category-filter").addEventListener("change", (event) => { state.wbCategory = event.target.value; renderWbMonitoring(); });
  $("#summary-settings-form").addEventListener("submit", saveSummarySettings);
  $("#ads-settings-toggle").addEventListener("click", () => {
    const panel = $("#ads-settings-panel");
    panel.hidden = !panel.hidden;
  });
  $("#ads-settings-form").addEventListener("submit", saveAdsSettings);
  $("#notification-report-form").addEventListener("submit", saveNotificationSettings);
  $("#stock-sheet-form").addEventListener("submit", syncStockSheet);
  $("#run-agents").addEventListener("click", async () => {
    try { state.dashboard = await api("/api/agents/run", { method: "POST" }); renderAll(); showToast("Все активные агенты завершили анализ"); }
    catch (error) { showToast(error.message, "error"); }
  });
  $("#run-ai-agents").addEventListener("click", runAllAiAgents);
  $("#assistant-chat-form").addEventListener("submit", sendAssistantTask);
  $("#choose-wb-reconciliation").addEventListener("click", () => $("#wb-reconciliation-file").click());
  $("#wb-reconciliation-file").addEventListener("change", (event) => importWbReconciliation(event.target.files[0]));
  $("#product-search").addEventListener("input", (event) => { state.productQuery = event.target.value; renderProducts(); });
  $("#content-search").addEventListener("input", (event) => { state.contentQuery = event.target.value; state.contentLimit = 30; renderContentAudit(); });
  $("#content-status-filter").addEventListener("change", (event) => { state.contentStatus = event.target.value; state.contentLimit = 30; renderContentAudit(); });
  $("#content-load-more").addEventListener("click", () => { state.contentLimit += 30; renderContentAudit(); });
  $("#marketplace-filter").addEventListener("change", (event) => { state.marketFilter = event.target.value; renderMarketRadar(); });
  $("#market-score-filter").addEventListener("input", (event) => { state.marketScore = Number(event.target.value); renderMarketRadar(); });
  $("#market-search").addEventListener("input", (event) => { state.marketQuery = event.target.value; renderMarketRadar(); });
  $$("[data-market-mode]").forEach((button) => button.addEventListener("click", () => { state.marketMode = button.dataset.marketMode; renderMarketRadar(); }));
  $("#market-watch-filter").addEventListener("click", () => { state.marketWatchOnly = !state.marketWatchOnly; renderMarketRadar(); });
  $("#market-profile-form").addEventListener("submit", saveMarketProfile);
  $("#discover-market").addEventListener("click", discoverMarketNiches);
  $("#import-market-file").addEventListener("click", () => $("#market-file-input").click());
  $("#market-file-input").addEventListener("change", (event) => importMarketObservations(event.target.files[0]));
  $("#competitor-page-import").addEventListener("click", () => $("#competitor-page-file").click());
  $("#competitor-page-file").addEventListener("change", (event) => importCompetitorsExcel(event.target.files[0]));
  $("#check-competitors-page").addEventListener("click", checkCompetitors);
  $("#competitor-page-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      state.dashboard = await api("/api/operations/competitors", { method: "POST", body: JSON.stringify({ name: $("#competitor-page-name").value.trim(), url: $("#competitor-page-url").value.trim(), searchUrl: $("#competitor-page-search-url").value.trim(), price: Number($("#competitor-page-price").value) || null }) });
      event.currentTarget.reset(); renderAll(); showToast("Конкурент добавлен");
    } catch (error) { showToast(error.message, "error"); }
  });
  $("#download-market-template").addEventListener("click", downloadMarketTemplate);
  $("#clear-market-demo").addEventListener("click", clearMarketDemo);
  $("#scenario-candidate").addEventListener("change", (event) => setScenarioCandidate(event.target.value));
  $("#market-scenario-form").addEventListener("submit", runMarketScenario);
  $("#open-market-candidate").addEventListener("click", () => setMarketCandidateModal(true));
  $("#close-market-candidate").addEventListener("click", () => setMarketCandidateModal(false));
  $("#cancel-market-candidate").addEventListener("click", () => setMarketCandidateModal(false));
  $("#market-candidate-modal").addEventListener("click", (event) => { if (event.target === $("#market-candidate-modal")) setMarketCandidateModal(false); });
  $("#market-candidate-form").addEventListener("submit", createMarketCandidate);
  $$("#action-filters button").forEach((button) => button.addEventListener("click", () => {
    state.actionFilter = button.dataset.filter;
    $$("#action-filters button").forEach((item) => item.classList.toggle("active", item === button));
    renderActions();
  }));
  $("#choose-file").addEventListener("click", () => $("#file-input").click());
  $("#file-input").addEventListener("change", (event) => importFile(event.target.files[0]));
  const dropZone = $("#drop-zone");
  ["dragenter", "dragover"].forEach((name) => dropZone.addEventListener(name, (event) => { event.preventDefault(); dropZone.classList.add("dragging"); }));
  ["dragleave", "drop"].forEach((name) => dropZone.addEventListener(name, (event) => { event.preventDefault(); dropZone.classList.remove("dragging"); }));
  dropZone.addEventListener("drop", (event) => importFile(event.dataTransfer.files[0]));
  $("#reset-demo").addEventListener("click", async () => {
    try { state.dashboard = await api("/api/demo/reset", { method: "POST" }); renderAll(); switchView("overview"); showToast("Демо-данные восстановлены"); }
    catch (error) { showToast(error.message, "error"); }
  });
  $("#download-template").addEventListener("click", () => {
    const content = "Артикул продавца;Название;Остаток;Заказы;Продажи;Выручка;Возвраты;Цена;Себестоимость;Предыдущие продажи;Предыдущая выручка;Срок поставки;Страховой запас;Категория;Бренд;Количество фото;Есть видео;Длина описания;Количество характеристик;Оценка главного фото;SEO ключи\nSKU-001;Органайзер для кухни;50;34;30;45000;2;1500;600;25;37500;14;7;Хранение и порядок;Home Brand;7;да;720;14;82;органайзер для кухни|хранение на кухне|порядок на столешнице|кухонный органайзер\n";
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" }));
    link.download = "marketops-import-template.csv";
    link.click();
    URL.revokeObjectURL(link.href);
  });
  $("#open-connection-form").addEventListener("click", () => setConnectionModal(true));
  $("#close-connection-form").addEventListener("click", () => setConnectionModal(false));
  $("#cancel-connection-form").addEventListener("click", () => setConnectionModal(false));
  $("#connection-modal").addEventListener("click", (event) => { if (event.target === $("#connection-modal")) setConnectionModal(false); });
  $("#connection-marketplace").addEventListener("change", updateCredentialFields);
  $("#connection-form").addEventListener("submit", createConnection);
  $("#automation-form").addEventListener("submit", saveAutomation);
  $("#control-limits-form").addEventListener("submit", saveControlLimits);
  $("#competitor-form").addEventListener("submit", addCompetitor);
  $("#check-competitors").addEventListener("click", checkCompetitors);
  $("#automation-enabled").addEventListener("change", saveAutomation);
  $("#run-system").addEventListener("click", runSystem);
  $("#economics-form").addEventListener("submit", saveEconomics);
  $("#product-economics-form").addEventListener("submit", saveProductEconomics);
  $("#close-economics-form").addEventListener("click", closeProductEconomics);
  $("#cancel-economics-form").addEventListener("click", closeProductEconomics);
  $("#economics-modal").addEventListener("click", (event) => { if (event.target === $("#economics-modal")) closeProductEconomics(); });
  $("#execution-policy-form").addEventListener("submit", saveExecutionPolicy);
  $("#execution-enabled").addEventListener("change", saveExecutionPolicy);
  $("#telegram-form").addEventListener("submit", connectTelegram);
  $("#disconnect-telegram").addEventListener("click", disconnectTelegram);
  $("#openai-form").addEventListener("submit", connectOpenAI);
  $("#disconnect-openai").addEventListener("click", disconnectOpenAI);
  $("#connect-chatgpt").addEventListener("click", connectChatGPT);
  $("#disconnect-chatgpt").addEventListener("click", disconnectChatGPT);
  $("#ai-provider-form").addEventListener("submit", saveAiSettings);
  $("#user-form").addEventListener("submit", addUser);
  $("#send-daily-report").addEventListener("click", sendDailyReport);
  document.addEventListener("keydown", (event) => { if (event.key !== "Escape") return; if (!$("#connection-modal").hidden) setConnectionModal(false); if (!$("#economics-modal").hidden) closeProductEconomics(); if (!$("#market-candidate-modal").hidden) setMarketCandidateModal(false); });
}

bindEvents();
window.addEventListener("message", async (event) => {
  if (event.origin !== window.location.origin || event.data?.type !== "chatgpt-auth") return;
  if (event.data.ok) {
    await loadDashboard(false);
    showToast("Подписка ChatGPT подключена");
  } else showToast(event.data.message || "Не удалось подключить ChatGPT", "error");
});
loadDashboard();
