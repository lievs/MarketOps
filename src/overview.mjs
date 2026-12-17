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

function finishMetrics(metrics, aligned = true) {
  return {
    ...metrics,
    drr: aligned && metrics.revenue > 0 && metrics.adSpend !== null ? metrics.adSpend / metrics.revenue * 100 : null
  };
}

function comparableWindows(accounts, field) {
  if (accounts.length < 2 || accounts.every((account) => account.mode === "demo")) return true;
  const windows = new Set(accounts.map((account) => account[field]));
  return windows.size === 1 && !windows.has(null) && !windows.has("");
}

function basketMetrics(adSpend, advertisingCarts) {
  return {
    advertisingCarts,
    basketPrice: Number.isFinite(adSpend) && adSpend >= 0 && advertisingCarts > 0
      ? adSpend / advertisingCarts : null
  };
}

function homeMetrics(campaigns) {
  const impressions = completeSum(campaigns.map((campaign) => campaign.impressions));
  const main = completeSum(campaigns.map((campaign) => campaign.mainPageImpressions ??
    (campaign.impressions === 0 ? 0 : Number.isFinite(campaign.homePageSharePercent) && Number.isFinite(campaign.impressions)
      ? campaign.impressions * campaign.homePageSharePercent / 100 : null)));
  return { impressions, mainPageImpressions: main,
    homePageSharePercent: impressions > 0 && main !== null && main <= impressions ? main / impressions * 100 : null };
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
    const campaigns = (campaignsByAccount.get(id) || []).filter((campaign) =>
      marketplace !== "wildberries" || campaign.wbStatus !== 4);
    const apiReady = mode === "api" && lastSyncAt && (marketplace === "wildberries" || connection.status !== "error");
    const read = (module) => apiReady && capabilityStatus[module]?.state === "ok";
    const salesReady = mode !== "api" || (read("orders") && read("products") &&
      (marketplace !== "ozon" || (capabilityStatus.orders.overviewComplete ?? capabilityStatus.orders.records < 1000)));
    const advertisingReady = mode === "demo" ||
      (read("advertising") && capabilityStatus.advertising.overviewComplete === true);
    const ordersSnapshot = !salesReady ? connection.overviewSnapshots?.orders : null;
    const adsSnapshot = !advertisingReady ? connection.overviewSnapshots?.ads : null;
    const adSpend = advertisingReady ? (campaigns.length ? completeSum(campaigns.map((campaign) => campaign.spend)) : 0) : adsSnapshot?.adSpend ?? null;
    let advertisingCarts = null;
    if (marketplace === "wildberries" && advertisingReady) {
      advertisingCarts = campaigns.length ? completeSum(campaigns.map((campaign) =>
        Number.isSafeInteger(campaign.carts) && campaign.carts >= 0 ? campaign.carts : null)) : 0;
    }
    if (adsSnapshot) advertisingCarts = adsSnapshot.advertisingCarts;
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
    const savedOrders = ordersSnapshot
      ? Object.fromEntries(["orders", "ordersRevenue", "revenue", "previousOrders", "previousRevenue"].map((key) => [key, ordersSnapshot[key]]))
      : {};
    const funnelData = capabilityStatus.overviewOrders?.overviewOrders;
    const funnel = apiReady && (read("overviewOrders") ||
      funnelData?.end === lastSyncAt.slice(0, 10)) ? funnelData : null;
    const funnelOrders = funnel && Number.isFinite(funnel.ordersRevenue) ? {
      orders: funnel.orders, ordersRevenue: funnel.ordersRevenue, previousOrders: funnel.previousOrders
    } : {};
    const home = homeMetrics(marketplace === "wildberries" && advertisingReady ? campaigns : adsSnapshot ? [adsSnapshot] : []);
    const metrics = finishMetrics({
      orders: productTotal("current", "orders"),
      ordersRevenue: productTotal("current", "ordersRevenue"),
      revenue: productTotal("current", "revenue"),
      adSpend,
      ...basketMetrics(adSpend, advertisingCarts),
      previousOrders: productTotal("previous", "orders"),
      previousRevenue: productTotal("previous", "revenue"),
      ...savedOrders, ...funnelOrders, ...home
    }, !ordersSnapshot && !adsSnapshot && (!connection.advertisingScan?.end ||
      connection.advertisingScan.end === capabilityStatus.orders?.updatedAt?.slice(0, 10)));
    const scan = connection.advertisingScan;
    const verified = Object.values(scan?.entries || {}).filter((entry) => Number.isFinite(entry?.spend));
    const verifiedSpend = completeSum(verified.map((entry) => entry.spend));
    const basketWindow = mode === "api"
      ? (scan?.start && scan?.end ? `${scan.start}/${scan.end}`
        : (capabilityStatus.advertising?.updatedAt || lastSyncAt)?.slice(0, 10) || null)
      : null;
    return {
      id, marketplace, name: label || accountName || id, accountName, mode, lastSyncAt,
      status: connection.status, included: hasWork ? mode !== "demo" : mode === "demo",
      periodKey: ordersSnapshot?.periodKey ?? (mode === "api" && capabilityStatus.orders?.updatedAt
        ? capabilityStatus.orders.updatedAt.slice(0, 10) : null),
      basketWindow: adsSnapshot?.window ?? basketWindow, metrics,
      ordersSnapshotAt: ordersSnapshot?.at || null,
      adsSnapshotAt: adsSnapshot?.at || null,
      advertisingProgress: !advertisingReady && marketplace === "wildberries" && scan
        ? { message: capabilityStatus.advertising?.message, spend: verifiedSpend, start: scan.start, end: scan.end,
          ...basketMetrics(verifiedSpend, completeSum(verified.map((item) => item.carts))), ...homeMetrics(verified) }
        : null
    };
  });

  const included = accounts.filter((account) => account.included);
  // Imports have no common date window with API snapshots or other imports.
  const comparable = comparableWindows(included, "periodKey");
  const sameRevenueSource = included.every((account) => account.mode === "demo") ||
    new Set(included.map((account) => account.marketplace)).size <= 1;
  const revenueFields = new Set(["revenue", "previousRevenue"]);
  const totals = Object.fromEntries(fields.map((key) => [
    key, comparable && (sameRevenueSource || !revenueFields.has(key))
      ? completeSum(included.map((account) => account.metrics[key])) : null
  ]));
  const wbAccounts = included.filter((account) => account.marketplace === "wildberries");
  const wbComparable = comparableWindows(wbAccounts, "basketWindow");
  const wbSpend = wbComparable ? completeSum(wbAccounts.map((account) => account.metrics.adSpend)) : null;
  const wbCarts = wbComparable ? completeSum(wbAccounts.map((account) => account.metrics.advertisingCarts)) : null;
  const home = homeMetrics(wbComparable ? wbAccounts.map((account) => account.metrics) : []);
  return { accounts, totals: finishMetrics({ ...totals, ...basketMetrics(wbSpend, wbCarts), ...home },
    included.every((account) => account.metrics.drr !== null)), comparable, sameRevenueSource };
}
