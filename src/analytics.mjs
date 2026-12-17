const round = (value, digits = 1) => {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
};

const sum = (items, selector) => items.reduce((total, item) => total + (Number(selector(item)) || 0), 0);

const ratio = (numerator, denominator, multiplier = 1) =>
  numerator != null && denominator > 0 && Number.isFinite(Number(numerator)) ? (numerator / denominator) * multiplier : null;

const changePercent = (current, previous) => previous ? ((current / previous) - 1) * 100 : null;

function stableId(type, entityId) {
  return `${type}:${String(entityId).replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function makeAction({ id, priority, category, entityType, entityId, title, reason, expectedEffect, metric, dueDays = 3, marketplace = null, accountId = null, operation = null, steps = null, ownerAgentId = null }) {
  const ownerByCategory = { "Продажи": "sales-analyst", "Остатки": "supply-planner", "Реклама": "ads-operator", "Качество": "content-manager" };
  const defaultOperation = category === "Остатки" ? "create_supply_plan" : category === "Качество" ? "create_content_task" : category === "Продажи" ? "create_diagnostic" : "create_work_item";
  const defaultSteps = {
    "Продажи": ["Проверить наличие и дни без остатка", "Сравнить трафик, конверсию, цену и рекламу", "Зафиксировать подтверждённую причину", `Повторно проверить показатель «${metric}»`],
    "Остатки": ["Подтвердить скорость продаж и срок поставки", "Согласовать количество", "Распределить товар по складам", `Проверить показатель «${metric}» после поставки`],
    "Реклама": ["Проверить атрибуцию и наличие товара", "Оценить влияние изменения на продажи", "Применить ограниченное обратимое изменение", `Проверить показатель «${metric}» через 3–7 дней`],
    "Качество": ["Собрать причины возвратов и отзывы", "Определить проблему товара или карточки", "Изменить один существенный фактор", `Проверить показатель «${metric}» через 14 дней`]
  };
  return {
    id, priority, category, entityType, entityId, title, reason, expectedEffect, metric, dueDays,
    marketplace, accountId,
    operation: operation || { type: defaultOperation, scope: "internal", reversible: true },
    steps: steps || defaultSteps[category] || ["Проверить данные", "Выполнить действие", "Зафиксировать результат"],
    ownerAgentId: ownerAgentId || ownerByCategory[category] || "operations-manager", status: "pending"
  };
}

export function analyzeState(state) {
  const products = Array.isArray(state.products) ? state.products : [];
  const campaigns = Array.isArray(state.campaigns) ? state.campaigns : [];
  const periodDays = Math.max(1, Number(state.meta?.periodDays) || 30);
  const settings = {
    targetDrr: Number(state.settings?.targetDrr ?? 14),
    minCtr: Number(state.settings?.minCtr) || 2,
    maxReturnRate: Number(state.settings?.maxReturnRate) || 16,
    maxStockDays: Number(state.settings?.maxStockDays) || 90,
    salesDropThreshold: Number(state.settings?.salesDropThreshold) || 15,
    maxBasketPrice: Number(state.settings?.maxBasketPrice ?? 600),
    maxHomePageSharePercent: Number(state.settings?.maxHomePageSharePercent ?? 35),
    wbMainPlacements: Array.isArray(state.settings?.wbMainPlacements) ? state.settings.wbMainPlacements : [],
    minStockUnits: Number(state.settings?.minStockUnits ?? 10),
    excessStockDays: Number(state.settings?.excessStockDays) || 60
  };

  const productMetrics = products.map((product) => {
    const current = product.current || {};
    const previous = product.previous || {};
    const sales = Number(current.sales) || 0;
    const dailySales = sales / periodDays;
    const stockDays = dailySales > 0 ? Number(product.stock || 0) / dailySales : null;
    const returnRate = ratio(current.returns, current.orders, 100);
    const salesChange = changePercent(sales, previous.sales);
    const revenueChange = changePercent(current.revenue, previous.revenue);
    const reorderPointDays = (Number(product.leadTimeDays) || 0) + (Number(product.safetyStockDays) || 0);
    return {
      ...product,
      metrics: {
        dailySales: round(dailySales, 2),
        stockDays: stockDays === null ? null : round(stockDays),
        returnRate: returnRate === null ? null : round(returnRate),
        salesChange: salesChange === null ? null : round(salesChange),
        revenueChange: revenueChange === null ? null : round(revenueChange),
        reorderPointDays
      }
    };
  });

  const campaignMetrics = campaigns.map((campaign) => {
    const ctr = ratio(campaign.clicks, campaign.impressions, 100);
    const cpc = ratio(campaign.spend, campaign.clicks);
    const conversion = ratio(campaign.orders, campaign.clicks, 100);
    const cpo = ratio(campaign.spend, campaign.orders);
    const drr = ratio(campaign.spend, campaign.revenue, 100);
    const roas = ratio(campaign.revenue, campaign.spend);
    return {
      ...campaign,
      metrics: {
        ctr: ctr === null ? null : round(ctr, 2),
        cpc: cpc === null ? null : round(cpc),
        conversion: conversion === null ? null : round(conversion, 2),
        cpo: cpo === null ? null : round(cpo),
        drr: drr === null ? null : round(drr),
        roas: roas === null ? null : round(roas, 2)
      }
    };
  });

  const actions = [];
  for (const product of productMetrics) {
    const { metrics } = product;
    const productKey = `${product.marketplace || "wildberries"}-${product.sku}`;
    if (metrics.stockDays !== null && metrics.stockDays <= metrics.reorderPointDays) {
      const recommendedUnits = Math.max(0, Math.ceil(metrics.dailySales * (metrics.reorderPointDays + 14) - Number(product.stock || 0)));
      actions.push(makeAction({
        id: stableId("stockout", productKey), priority: "urgent", category: "Остатки",
        entityType: "product", entityId: product.sku,
        title: `Подготовить поставку: ${product.name}`,
        reason: `Запаса на ${metrics.stockDays} дн., горизонт поставки и безопасности — ${metrics.reorderPointDays} дн.`,
        expectedEffect: `Снизить риск потери продаж; ориентир поставки — ${recommendedUnits} шт.`,
        metric: "Дни покрытия", dueDays: 1, marketplace: product.marketplace, accountId: product.accountId,
        operation: { type: "create_supply_plan", scope: "internal", reversible: true, payload: { sku: product.sku, recommendedUnits } }
      }));
    } else if (metrics.stockDays !== null && metrics.stockDays >= settings.maxStockDays) {
      actions.push(makeAction({
        id: stableId("overstock", productKey), priority: "soon", category: "Остатки",
        entityType: "product", entityId: product.sku,
        title: `Сократить избыточный запас: ${product.name}`,
        reason: `Текущего остатка хватит примерно на ${metrics.stockDays} дн. при лимите ${settings.maxStockDays} дн.`,
        expectedEffect: "Высвободить оборотный капитал без резкого снижения цены.",
        metric: "Дни покрытия", dueDays: 7, marketplace: product.marketplace, accountId: product.accountId
      }));
    }
    if (Number(product.stock || 0) < settings.minStockUnits && !(metrics.stockDays !== null && metrics.stockDays <= metrics.reorderPointDays)) {
      actions.push(makeAction({
        id: stableId("low-stock-qty", productKey), priority: "urgent", category: "Остатки", entityType: "product", entityId: product.sku,
        title: `Остаток ниже лимита: ${product.name}`, reason: `${Number(product.stock || 0)} шт. при минимуме ${settings.minStockUnits} шт.`,
        expectedEffect: "Проверить поставку или безопасное ограничение спроса; повышение цены — только после согласования.", metric: "Остаток, шт.", dueDays: 1,
        marketplace: product.marketplace, accountId: product.accountId, ownerAgentId: "cabinet-controller",
        operation: { type: "create_supply_plan", scope: "internal", reversible: true, payload: { sku: product.sku } }
      }));
    }

    if (metrics.salesChange !== null && metrics.salesChange <= -settings.salesDropThreshold && Number(product.stock) > 0) {
      actions.push(makeAction({
        id: stableId("sales-drop", productKey), priority: "soon", category: "Продажи",
        entityType: "product", entityId: product.sku,
        title: `Разобрать падение продаж: ${product.name}`,
        reason: `Продажи снизились на ${Math.abs(metrics.salesChange)}% к сопоставимому периоду при наличии остатка.`,
        expectedEffect: "Найти провал в трафике, конверсии, цене или рекламе и вернуть динамику.",
        metric: "Продажи, шт.", dueDays: 3, marketplace: product.marketplace, accountId: product.accountId
      }));
    }

    if (metrics.returnRate !== null && metrics.returnRate >= settings.maxReturnRate) {
      actions.push(makeAction({
        id: stableId("returns", productKey), priority: "urgent", category: "Качество",
        entityType: "product", entityId: product.sku,
        title: `Проверить причины возвратов: ${product.name}`,
        reason: `Возвраты составляют ${metrics.returnRate}% заказов при допустимом уровне ${settings.maxReturnRate}%.`,
        expectedEffect: "Снизить потери на логистике и повысить долю выкупа.",
        metric: "Доля возвратов", dueDays: 2, marketplace: product.marketplace, accountId: product.accountId
      }));
    }
  }

  for (const campaign of campaignMetrics) {
    const campaignKey = `${campaign.marketplace || "wildberries"}-${campaign.id}`;
    if (campaign.status === "active" && campaign.metrics.drr !== null && campaign.metrics.drr > settings.targetDrr * 1.25) {
      actions.push(makeAction({
        id: stableId("high-drr", campaignKey), priority: "urgent", category: "Реклама",
        entityType: "campaign", entityId: campaign.id,
        title: `Ограничить расход: ${campaign.name}`,
        reason: `ДРР ${campaign.metrics.drr}% против цели ${settings.targetDrr}%.`,
        expectedEffect: "Снизить неэффективные рекламные расходы; изменение требует подтверждения.",
        metric: "ДРР", dueDays: 1, marketplace: campaign.marketplace, accountId: campaign.accountId,
        operation: { type: "pause_campaign", scope: "external", reversible: true, payload: { campaignId: campaign.id } }
      }));
    } else if (campaign.status === "active" && campaign.metrics.ctr !== null && campaign.metrics.ctr < settings.minCtr) {
      actions.push(makeAction({
        id: stableId("low-ctr", campaignKey), priority: "experiment", category: "Реклама",
        entityType: "campaign", entityId: campaign.id,
        title: `Проверить CTR: ${campaign.name}`,
        reason: `CTR ${campaign.metrics.ctr}% ниже ориентира ${settings.minCtr}%.`,
        expectedEffect: "Проверить релевантность запросов, главное изображение и позиционирование.",
        metric: "CTR", dueDays: 7, marketplace: campaign.marketplace, accountId: campaign.accountId
      }));
    }
    if (campaign.status === "active" && Number.isFinite(Number(campaign.basketPrice)) && Number(campaign.basketPrice) > settings.maxBasketPrice) {
      actions.push(makeAction({
        id: stableId("basket-price", campaignKey), priority: "urgent", category: "Реклама", entityType: "campaign", entityId: campaign.id,
        title: `Цена корзины выше лимита: ${campaign.name}`, reason: `${round(campaign.basketPrice, 0)} ₽ при лимите ${settings.maxBasketPrice} ₽.`,
        expectedEffect: "Проверить ставку и поисковые кластеры до изменения кампании.", metric: "Цена корзины", dueDays: 1,
        marketplace: campaign.marketplace, accountId: campaign.accountId, ownerAgentId: "cabinet-controller"
      }));
    }
    if (campaign.status === "active" && Number.isFinite(Number(campaign.homePageSharePercent)) && Number(campaign.homePageSharePercent) > settings.maxHomePageSharePercent) {
      actions.push(makeAction({
        id: stableId("home-share", campaignKey), priority: "soon", category: "Реклама", entityType: "campaign", entityId: campaign.id,
        title: `Высокая доля главной страницы: ${campaign.name}`, reason: `${round(campaign.homePageSharePercent)}% при лимите ${settings.maxHomePageSharePercent}%.`,
        expectedEffect: "Проверить, окупается ли дорогой инвентарь, и подготовить корректировку ставки.", metric: "Доля главной страницы", dueDays: 2,
        marketplace: campaign.marketplace, accountId: campaign.accountId, ownerAgentId: "cabinet-controller"
      }));
    }
  }

  const statuses = state.actionStatuses || {};
  const priorityOrder = { urgent: 0, soon: 1, experiment: 2 };
  const enrichedActions = actions
    .map((action) => ({ ...action, status: statuses[action.id] || "pending" }))
    .sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]);

  const revenue = sum(products, (p) => p.current?.revenue);
  const previousRevenue = sum(products, (p) => p.previous?.revenue);
  const sales = sum(products, (p) => p.current?.sales);
  const previousSales = sum(products, (p) => p.previous?.sales);
  const stock = sum(products, (p) => p.stock);
  const adSpend = sum(campaigns, (c) => c.spend);
  const adRevenue = sum(campaigns, (c) => c.revenue);
  const overallDrr = ratio(adSpend, adRevenue, 100);
  const marketplaceSummary = ["wildberries", "ozon"].map((marketplace) => {
    const marketplaceProducts = products.filter((product) => (product.marketplace || "wildberries") === marketplace);
    const marketplaceCampaigns = campaigns.filter((campaign) => (campaign.marketplace || "wildberries") === marketplace);
    const marketplaceRevenue = sum(marketplaceProducts, (product) => product.current?.revenue);
    const marketplacePreviousRevenue = sum(marketplaceProducts, (product) => product.previous?.revenue);
    const marketplaceSpend = sum(marketplaceCampaigns, (campaign) => campaign.spend);
    const marketplaceAdRevenue = sum(marketplaceCampaigns, (campaign) => campaign.revenue);
    return {
      marketplace,
      revenue: round(marketplaceRevenue, 0),
      revenueChange: round(changePercent(marketplaceRevenue, marketplacePreviousRevenue) || 0),
      sales: sum(marketplaceProducts, (product) => product.current?.sales),
      stock: sum(marketplaceProducts, (product) => product.stock),
      adSpend: round(marketplaceSpend, 0),
      drr: marketplaceAdRevenue ? round(ratio(marketplaceSpend, marketplaceAdRevenue, 100)) : null,
      products: marketplaceProducts.length
    };
  });

  return {
    meta: state.meta,
    settings,
    summary: {
      revenue: round(revenue, 0),
      revenueChange: round(changePercent(revenue, previousRevenue) || 0),
      sales,
      salesChange: round(changePercent(sales, previousSales) || 0),
      stock,
      adSpend: round(adSpend, 0),
      drr: overallDrr === null ? null : round(overallDrr),
      activeActions: enrichedActions.filter((a) => a.status !== "done").length,
      urgentActions: enrichedActions.filter((a) => a.priority === "urgent" && a.status !== "done").length
    },
    products: productMetrics,
    campaigns: campaignMetrics,
    marketplaceSummary,
    actions: enrichedActions,
    limitations: [
      "Финансовая прибыль не рассчитывается без комиссий, логистики, хранения и прочих удержаний.",
      "Рекомендации по рекламе основаны на атрибутированной выручке из предоставленного источника.",
      state.automation?.externalActionsEnabled
        ? "Внешние действия разрешены настройкой, но исполняются только для поддерживаемых операций после согласования."
        : "Изменения в кабинетах выполняются безопасно: система анализирует и согласует, внешняя запись отключена."
    ]
  };
}
