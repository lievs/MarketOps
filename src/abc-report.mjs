const groups = ["A", "B", "C"];

export function classifyAbc(items) {
  const amount = (row) => Number.isFinite(row.revenue) ? row.revenue : null;
  const rows = [...items].sort((a, b) => (amount(b) ?? -Infinity) - (amount(a) ?? -Infinity) ||
    String(a.sku).localeCompare(String(b.sku), "ru") || String(a.name).localeCompare(String(b.name), "ru"));
  const totalRevenue = rows.reduce((sum, row) => sum + Math.max(0, amount(row) ?? 0), 0);
  let accumulated = 0;
  const classified = rows.map((row) => {
    const revenue = amount(row);
    if (!totalRevenue || revenue === null || revenue < 0) {
      return { ...row, group: null, sharePercent: null, cumulativePercent: null };
    }
    // The item crossing a threshold belongs to the group it helps complete.
    const group = revenue === 0 ? "C" : accumulated < totalRevenue * 0.8 ? "A" : accumulated < totalRevenue * 0.95 ? "B" : "C";
    accumulated += revenue;
    return { ...row, group, sharePercent: revenue / totalRevenue * 100, cumulativePercent: accumulated / totalRevenue * 100 };
  });
  const summary = groups.map((group) => {
    const members = classified.filter((row) => row.group === group);
    const revenue = members.reduce((sum, row) => sum + row.revenue, 0);
    return { group, products: members.length, revenue, sharePercent: totalRevenue ? revenue / totalRevenue * 100 : null,
      profit: members.reduce((sum, row) => sum + (row.profit ?? 0), 0) };
  });
  return { totalRevenue, rows: classified, summary };
}

export function buildAbcReport(state, filters = {}) {
  const enabled = (state.connections || []).filter((account) => account.enabled);
  const live = enabled.filter((account) => account.dataMode !== "demo");
  const accounts = (live.length ? live : enabled).map((account) => ({
    id: account.id, name: account.label || account.accountName || account.id, mode: account.dataMode,
    marketplace: account.marketplace, orders: account.capabilityStatus?.orders, catalog: account.capabilityStatus?.products,
    lastSyncAt: account.lastSyncAt
  }));
  const account = accounts.find((item) => item.id === filters.accountId) || accounts[0];
  const products = account ? (state.products || []).filter((item) => item.accountId === account.id) : [];
  const categoryOf = (item) => item.content?.category || item.category || "Без категории";
  const categories = [...new Set(products.map(categoryOf))].sort((a, b) => a.localeCompare(b, "ru"));
  const category = categories.includes(filters.category) ? filters.category : "";
  const group = [...groups, "unknown"].includes(filters.group) ? filters.group : "";
  const ready = account && (account.mode === "import" || account.mode === "demo" ||
    (account.lastSyncAt && account.orders?.state === "ok" && account.catalog?.state === "ok" &&
      (account.marketplace !== "ozon" || (account.orders.overviewComplete ?? account.orders.records < 1000))));
  const items = products.filter((item) => !category || categoryOf(item) === category).map((item) => {
    const revenue = ready ? (account.mode === "import" ? item.overviewFacts?.revenue : item.current?.revenue) : null;
    return { sku: String(item.sku ?? ""), name: item.name, category: categoryOf(item),
      revenue: Number.isFinite(revenue) ? revenue : null };
  });
  const report = classifyAbc(items);
  const query = String(filters.query || "").trim().toLowerCase();
  const period = account?.mode === "import" ? "Период из файла" : state.meta?.periodLabel || "Период источника";
  return {
    accounts: accounts.map(({ id, name, marketplace }) => ({ id, name, marketplace })),
    accountId: account?.id || "", accountName: account?.name || "", categories, category, group, query,
    period, updatedAt: ready ? account.orders?.updatedAt || account.lastSyncAt || null : null,
    mode: account?.mode, ready: Boolean(ready),
    totalRevenue: report.totalRevenue, summary: report.summary,
    unclassified: report.rows.filter((row) => !row.group).length,
    rows: report.rows.filter((row) =>
      (!group || (row.group || "unknown") === group) &&
      (!query || `${row.sku} ${row.name ?? ""}`.toLowerCase().includes(query)))
  };
}

export function abcReportCsv(report) {
  const cell = (value) => {
    if (value == null) return "";
    if (typeof value === "number") return String(value).replace(".", ",");
    const text = String(value);
    const safe = /^[\s\uFEFF]*[=+\-@]/u.test(text) || /^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const percent = (value) => value == null ? null : Number(value.toFixed(2));
  const rows = [
    ["Кабинет", "Период", "Дата среза", "Категория", "Группа", "Артикул", "Товар", "Выручка, ₽", "Доля, %", "Накопленная доля, %"],
    ...report.rows.map((row) => [report.accountName, report.period, report.updatedAt, row.category,
      row.group || "Без класса", row.sku, row.name, row.revenue, percent(row.sharePercent), percent(row.cumulativePercent)])
  ];
  return "\uFEFF" + rows.map((row) => row.map(cell).join(";")).join("\r\n") + "\r\n";
}
