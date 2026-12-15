const number = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;

function change(current, previous) {
  return number(previous) ? Math.round((number(current) / number(previous) - 1) * 1000) / 10 : null;
}

function categoryOf(product) {
  return product?.content?.category || product?.category || "Без категории";
}

export function buildDailySnapshot(state, analysis, now = new Date()) {
  const categories = new Map();
  for (const product of analysis.products || []) {
    const name = categoryOf(product);
    const item = categories.get(name) || { name, orders: 0, sales: 0, revenue: 0, adSpend: 0, stock: 0 };
    item.orders += number(product.current?.orders);
    item.sales += number(product.current?.sales);
    item.revenue += number(product.current?.revenue);
    item.stock += number(product.stock);
    categories.set(name, item);
  }
  for (const campaign of analysis.campaigns || []) {
    const product = analysis.products.find((item) => item.accountId === campaign.accountId && String(item.sku) === String(campaign.sku));
    if (product) categories.get(categoryOf(product)).adSpend += number(campaign.spend);
  }
  const date = now.toISOString().slice(0, 10);
  return {
    id: date,
    date,
    capturedAt: now.toISOString(),
    basis: "current-period",
    periodDays: number(state.meta?.periodDays) || 30,
    summary: {
      orders: analysis.products.reduce((sum, item) => sum + number(item.current?.orders), 0),
      sales: analysis.summary.sales,
      revenue: analysis.summary.revenue,
      adSpend: analysis.summary.adSpend,
      stock: analysis.summary.stock
    },
    categories: [...categories.values()].map((item) => ({ ...item, drr: item.revenue ? Math.round(item.adSpend / item.revenue * 1000) / 10 : null })),
    source: state.meta?.source || "mixed"
  };
}

export function buildOperationsView(state, analysis) {
  const snapshots = [...(state.dailySnapshots || [])].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const competitors = (state.competitorTrackers || []).map((item) => ({
    ...item,
    stale: item.enabled !== false && (!item.lastCheckedAt || Date.now() - new Date(item.lastCheckedAt).getTime() > number(item.checkIntervalHours || 24) * 3600000)
  }));
  const launches = state.productLaunches || [];
  const suppliers = state.suppliers || [];
  const compliance = (state.complianceDocuments || []).map((item) => ({
    ...item,
    expired: item.expiresAt ? new Date(item.expiresAt).getTime() < Date.now() : false,
    expiringSoon: item.expiresAt ? new Date(item.expiresAt).getTime() < Date.now() + 30 * 86400000 : false
  }));
  const actionStatuses = state.actionStatuses || {};
  const recommendations = (analysis.actions || []).map((action) => ({ ...action, status: actionStatuses[action.id] || action.status || "pending" }));
  const outcomes = state.recommendationOutcomes || [];
  const completedOutcomes = outcomes.filter((item) => item.status === "completed");
  const expected = completedOutcomes.reduce((sum, item) => sum + number(item.expectedValue), 0);
  const actual = completedOutcomes.reduce((sum, item) => sum + number(item.actualValue), 0);
  return {
    dailySnapshots: snapshots.slice(0, 90),
    readyToShip: state.readyToShip || [],
    competitors,
    competitorAlerts: (state.competitorAlerts || []).slice(0, 50),
    launches,
    suppliers,
    complianceDocuments: compliance,
    financePlan: state.financePlan || { items: [], horizonDays: 90, updatedAt: null },
    outcomes,
    recommendationStats: {
      total: recommendations.length,
      pending: recommendations.filter((item) => item.status === "pending").length,
      approved: recommendations.filter((item) => item.status === "approved").length,
      completed: recommendations.filter((item) => item.status === "done").length,
      tracked: completedOutcomes.length,
      expectedValue: expected,
      actualValue: actual,
      accuracy: expected ? Math.round(actual / expected * 1000) / 10 : null
    },
    alerts: {
      staleCompetitors: competitors.filter((item) => item.stale).length,
      launchesAtRisk: launches.filter((item) => ["stalled", "at-risk"].includes(item.status)).length,
      expiringDocuments: compliance.filter((item) => item.expiringSoon || item.expired).length,
      suppliersWithoutRating: suppliers.filter((item) => item.rating === undefined || item.rating === null).length
    },
    comparison: snapshots.length > 1 ? {
      current: snapshots[0], previous: snapshots[1],
      revenueChange: change(snapshots[0].summary?.revenue, snapshots[1].summary?.revenue),
      salesChange: change(snapshots[0].summary?.sales, snapshots[1].summary?.sales),
      adSpendChange: change(snapshots[0].summary?.adSpend, snapshots[1].summary?.adSpend)
    } : null
  };
}
