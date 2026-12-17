const fields = ["orders", "ordersRevenue", "revenue", "adSpend", "previousOrders", "previousRevenue"];

function completeSum(values) {
  return values.length && values.every(Number.isFinite)
    ? values.reduce((total, value) => total + value, 0)
    : null;
}

function groupByAccount(items) {
  const groups = new Map();
  for (const item of items || []) {
    if (!groups.has(item.accountId)) groups.set(item.accountId, []);
    groups.get(item.accountId).push(item);
  }
  return groups;
}

function finishMetrics(metrics) {
  return {
    ...metrics,
    drr: metrics.revenue > 0 && metrics.adSpend !== null ? metrics.adSpend / metrics.revenue * 100 : null
  };
}

export function buildOverview(state) {
  const productsByAccount = groupByAccount(state.products);
  const campaignsByAccount = groupByAccount(state.campaigns);
  const active = (state.connections || []).filter((connection) => connection.enabled);
  const hasWork = active.some((connection) => connection.dataMode !== "demo");
  const accounts = active.map((connection) => {
    const { id, marketplace, accountName, label, lastSyncAt, capabilityStatus = {} } = connection;
    const mode = connection.dataMode || "api";
    const products = productsByAccount.get(id) || [];
    const campaigns = campaignsByAccount.get(id) || [];
    const apiReady = mode === "api" && lastSyncAt && connection.status !== "error";
    const read = (module) => apiReady && capabilityStatus[module]?.state === "ok";
    const salesReady = mode !== "api" || (read("orders") && read("products") &&
      (marketplace !== "ozon" || (capabilityStatus.orders.overviewComplete ?? capabilityStatus.orders.records < 1000)));
    const advertisingReady = mode === "demo" ||
      (read("advertising") && capabilityStatus.advertising.overviewComplete === true);
    function productTotal(period, field) {
      if (!salesReady) return null;
      return completeSum(products.map((product) => {
        const value = product[period]?.[field];
        if (mode !== "import") return value;
        if (!product.overviewFacts) return period === "current" && value !== 0 ? value : null;
        const key = period === "current" ? field : field === "revenue" ? "previousRevenue" : "previousOrders";
        return product.overviewFacts[key];
      }));
    }
    const metrics = finishMetrics({
      orders: productTotal("current", "orders"),
      ordersRevenue: productTotal("current", "ordersRevenue"),
      revenue: productTotal("current", "revenue"),
      adSpend: advertisingReady ? (campaigns.length ? completeSum(campaigns.map((campaign) => campaign.spend)) : 0) : null,
      previousOrders: productTotal("previous", "orders"),
      previousRevenue: productTotal("previous", "revenue")
    });
    return {
      id, marketplace, name: label || accountName || id, accountName, mode, lastSyncAt,
      status: connection.status, included: hasWork ? mode !== "demo" : mode === "demo",
      periodKey: mode === "api" && capabilityStatus.orders?.updatedAt
        ? capabilityStatus.orders.updatedAt.slice(0, 10) : null,
      metrics
    };
  });

  const included = accounts.filter((account) => account.included);
  // Imports have no common date window with API snapshots or other imports.
  const groups = new Set(included.map((account) => account.periodKey));
  const comparable = included.length < 2 || included.every((account) => account.mode === "demo") ||
    (groups.size === 1 && !groups.has(null) && !groups.has(""));
  const sameRevenueSource = included.every((account) => account.mode === "demo") ||
    new Set(included.map((account) => account.marketplace)).size <= 1;
  const revenueFields = new Set(["revenue", "previousRevenue"]);
  const totals = Object.fromEntries(fields.map((key) => [
    key, comparable && (sameRevenueSource || !revenueFields.has(key))
      ? completeSum(included.map((account) => account.metrics[key])) : null
  ]));
  return { accounts, totals: finishMetrics(totals), comparable, sameRevenueSource };
}
