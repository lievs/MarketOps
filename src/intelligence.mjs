import { buildMarketRadar } from "./market-intelligence.mjs";
import { buildMonitoringAlerts } from "./monitoring.mjs";

const round = (value, digits = 1) => {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
};

const sum = (items, selector) => items.reduce((total, item) => total + (Number(selector(item)) || 0), 0);
const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

function connectionFor(state, accountId) {
  return (state.connections || []).find((connection) => connection.id === accountId);
}

function buildProfitability(state, analysis) {
  const defaults = {
    commissionRate: Number(state.economics?.commissionRate) || 18,
    logisticsPerSale: Number(state.economics?.logisticsPerSale) || 110,
    storagePerUnit: Number(state.economics?.storagePerUnit) || 4,
    taxRate: Number(state.economics?.taxRate) || 6,
    otherCostRate: Number(state.economics?.otherCostRate) || 1.5
  };
  const adSpendByProduct = new Map();
  for (const campaign of analysis.campaigns) {
    const key = `${campaign.accountId || ""}:${campaign.sku || ""}`;
    adSpendByProduct.set(key, (adSpendByProduct.get(key) || 0) + Number(campaign.spend || 0));
  }
  const products = analysis.products.map((product) => {
    const revenue = Number(product.current?.revenue || 0);
    const sales = Number(product.current?.sales || 0);
    const cost = Number(product.cost || 0) * sales;
    const commissionRate = Number(product.commissionRate ?? defaults.commissionRate);
    const commission = revenue * commissionRate / 100;
    const logistics = Number(product.logisticsCost ?? defaults.logisticsPerSale * sales);
    const storage = Number(product.storageCost ?? defaults.storagePerUnit * Number(product.stock || 0));
    const advertising = adSpendByProduct.get(`${product.accountId || ""}:${product.sku}`) || 0;
    const tax = revenue * Number(product.taxRate ?? defaults.taxRate) / 100;
    const other = revenue * Number(product.otherCostRate ?? defaults.otherCostRate) / 100;
    const profit = revenue - cost - commission - logistics - storage - advertising - tax - other;
    const margin = revenue ? profit / revenue * 100 : null;
    const confirmed = [Number(product.cost) > 0, product.commissionRate !== undefined, product.logisticsCost !== undefined, product.storageCost !== undefined];
    const completeness = Math.round(confirmed.filter(Boolean).length / confirmed.length * 100);
    return {
      accountId: product.accountId, marketplace: product.marketplace, sku: product.sku, name: product.name,
      revenue: round(revenue, 0), cost: round(cost, 0), commission: round(commission, 0), logistics: round(logistics, 0),
      storage: round(storage, 0), advertising: round(advertising, 0), tax: round(tax, 0), other: round(other, 0),
      profit: round(profit, 0), margin: margin === null ? null : round(margin), completeness,
      confidence: completeness >= 75 ? "high" : completeness >= 40 ? "medium" : "estimate",
      assumptions: [
        product.commissionRate === undefined ? `комиссия ${defaults.commissionRate}%` : null,
        product.logisticsCost === undefined ? `логистика ${defaults.logisticsPerSale} ₽/продажу` : null,
        product.storageCost === undefined ? `хранение ${defaults.storagePerUnit} ₽/ед.` : null,
        Number(product.cost) <= 0 ? "себестоимость не заполнена" : null
      ].filter(Boolean)
    };
  });
  const totals = {
    revenue: round(sum(products, (product) => product.revenue), 0),
    profit: round(sum(products, (product) => product.profit), 0),
    advertising: round(sum(products, (product) => product.advertising), 0),
    totalCosts: round(sum(products, (product) => product.cost + product.commission + product.logistics + product.storage + product.advertising + product.tax + product.other), 0)
  };
  totals.margin = totals.revenue ? round(totals.profit / totals.revenue * 100) : null;
  totals.productsWithConfirmedCost = products.filter((product) => product.completeness >= 75).length;
  return { defaults, totals, products };
}

function warehouseSplit(product) {
  if (Array.isArray(product.warehouses) && product.warehouses.length) return product.warehouses;
  return [{ id: "unallocated", name: "Без детализации по складам", stock: Number(product.stock || 0), dataState: "unknown" }];
}

function buildSupplyPlan(state, analysis) {
  const rows = analysis.products.map((product) => {
    const sales = Number(product.current?.sales || 0);
    const baseDaily = sales / Math.max(1, Number(analysis.meta?.periodDays || 30));
    const trend = clamp(Number(product.metrics?.salesChange || 0) / 100, -0.5, 0.5);
    const forecastDaily = Math.max(0, baseDaily * (1 + trend * 0.5));
    const demand7 = Math.ceil(forecastDaily * 7);
    const demand30 = Math.ceil(forecastDaily * 30);
    const demand60 = Math.ceil(forecastDaily * 60);
    const coverageDays = forecastDaily ? Number(product.stock || 0) / forecastDaily : null;
    const targetDays = Number(product.leadTimeDays || 0) + Number(product.safetyStockDays || 0) + 30;
    const recommendedOrder = Math.max(0, Math.ceil(forecastDaily * targetDays - Number(product.stock || 0)));
    const stockoutDate = coverageDays === null ? null : new Date(Date.now() + Math.max(0, coverageDays) * 86400000).toISOString();
    const warehouses = warehouseSplit(product);
    const totalWarehouseStock = Math.max(1, sum(warehouses, (warehouse) => warehouse.stock));
    const allocation = warehouses.map((warehouse) => ({
      ...warehouse,
      share: round(Number(warehouse.stock || 0) / totalWarehouseStock * 100),
      recommendedUnits: recommendedOrder ? Math.round(recommendedOrder * Math.max(0.15, Number(warehouse.stock || 0) / totalWarehouseStock)) : 0
    }));
    return {
      accountId: product.accountId, marketplace: product.marketplace, sku: product.sku, name: product.name,
      stock: Number(product.stock || 0), dailySales: round(forecastDaily, 2), demand7, demand30, demand60,
      coverageDays: coverageDays === null ? null : round(coverageDays), targetDays, recommendedOrder, stockoutDate,
      risk: coverageDays !== null && coverageDays <= Number(product.leadTimeDays || 0) + Number(product.safetyStockDays || 0) ? "critical" : recommendedOrder > 0 ? "attention" : coverageDays !== null && coverageDays > 120 ? "excess" : "healthy",
      warehouses: allocation,
      warehouseDataQuality: Array.isArray(product.warehouses) && product.warehouses.length ? "actual" : "unknown"
    };
  }).sort((a, b) => ({ critical: 0, attention: 1, healthy: 2, excess: 3 })[a.risk] - ({ critical: 0, attention: 1, healthy: 2, excess: 3 })[b.risk]);
  return {
    rows,
    summary: {
      critical: rows.filter((row) => row.risk === "critical").length,
      recommendedUnits: sum(rows, (row) => row.recommendedOrder),
      purchaseBudget: round(sum(rows, (row) => {
        const product = analysis.products.find((item) => item.accountId === row.accountId && item.sku === row.sku);
        return row.recommendedOrder * Number(product?.cost || 0);
      }), 0),
      forecastSales30: sum(rows, (row) => row.demand30)
    }
  };
}

function buildAbcAnalysis(analysis, profitability) {
  const profitByKey = new Map((profitability.products || []).map((item) => [`${item.accountId}:${item.sku}`, item]));
  const rows = analysis.products.map((product) => ({
    accountId: product.accountId,
    marketplace: product.marketplace,
    sku: product.sku,
    name: product.name,
    category: product.content?.category || product.category || "Без категории",
    revenue: Number(product.current?.revenue || 0),
    sales: Number(product.current?.sales || 0),
    stock: Number(product.stock || 0),
    profit: Number(profitByKey.get(`${product.accountId}:${product.sku}`)?.profit || 0)
  })).sort((a, b) => b.revenue - a.revenue);
  const totalRevenue = rows.reduce((total, row) => total + row.revenue, 0);
  let accumulated = 0;
  const classified = rows.map((row) => {
    const sharePercent = totalRevenue ? row.revenue / totalRevenue * 100 : null;
    accumulated += sharePercent || 0;
    const group = sharePercent === null ? null : accumulated <= 80 ? "A" : accumulated <= 95 ? "B" : "C";
    return { ...row, sharePercent: sharePercent === null ? null : round(sharePercent, 1), cumulativePercent: sharePercent === null ? null : round(accumulated, 1), group };
  });
  return {
    method: "Выручка текущего периода; границы A ≤ 80%, B ≤ 95%, C > 95%.",
    totalRevenue: round(totalRevenue, 0),
    rows: classified,
    summary: ["A", "B", "C"].map((group) => ({
      group,
      products: classified.filter((row) => row.group === group).length,
      revenue: round(sum(classified.filter((row) => row.group === group), (row) => row.revenue), 0),
      profit: round(sum(classified.filter((row) => row.group === group), (row) => row.profit), 0)
    }))
  };
}

function buildNotificationAlerts(state, analysis) {
  const notifications = state.notifications || {};
  const drrLimit = Number(state.settings?.targetDrr) || 14;
  const configuredStockLimit = Number(notifications.lowStockThreshold ?? state.settings?.minStockUnits);
  const stockLimit = Number.isFinite(configuredStockLimit) ? configuredStockLimit : 10;
  const drr = notifications.notifyDrrExceeded === false ? [] : analysis.campaigns
    .filter((campaign) => campaign.metrics?.drr !== null && campaign.metrics.drr > drrLimit)
    .map((campaign) => ({ type: "drr", sku: campaign.sku, name: campaign.name, accountId: campaign.accountId, value: campaign.metrics.drr, limit: drrLimit, detail: `ДРР ${campaign.metrics.drr}% при лимите ${drrLimit}%` }));
  const lowStock = notifications.notifyLowStock === false ? [] : analysis.products
    .filter((product) => Number(product.stock || 0) < stockLimit)
    .map((product) => ({ type: "low-stock", sku: product.sku, name: product.name, accountId: product.accountId, value: Number(product.stock || 0), limit: stockLimit, detail: `Остаток ${Number(product.stock || 0)} шт. при минимуме ${stockLimit} шт.` }));
  const competitors = notifications.notifyCompetitorPrices === false ? [] : (state.competitorAlerts || []).slice(0, 20).map((alert) => ({
    type: "competitor-price", name: alert.name, at: alert.at, detail: (alert.reasons || []).join("; "), current: alert.current, previous: alert.previous
  }));
  return { drr, lowStock, competitors, total: drr.length + lowStock.length + competitors.length };
}

const severityRank = { urgent: 0, soon: 1, opportunity: 2 };

function contentCheck({ id, name, known = true, pass, severity = "soon", weight = 1, evidence, problem, recommendation, impact, verification }) {
  return {
    id, name, status: known ? (pass ? "pass" : "fail") : "unknown", severity, weight,
    evidence: known ? evidence : "Источник не передал этот показатель.",
    problem: known ? problem : "Нельзя подтвердить качество этого элемента карточки без данных.",
    recommendation: known ? recommendation : recommendation || "Загрузить выгрузку карточек с этим полем или обновить доступ API.",
    impact, verification
  };
}

function keywordPlan(product) {
  const category = String(product.content?.category || "").toLowerCase();
  const name = String(product.name || "").toLowerCase();
  const text = `${category} ${name}`;
  if (/свет|ламп/.test(text)) return ["сценарий освещения", "тип питания", "яркость и режимы", "место использования"];
  if (/живот|кош|собак|поил/.test(text)) return ["для какого питомца", "объём и размер", "материал и уход", "сценарий использования"];
  if (/кух|контейнер|органайзер|полк|стеллаж|корзин|короб|хранен|вакуум/.test(text)) return ["организация хранения", "место использования", "размер и вместимость", "материал и конструкция"];
  return ["тип товара", "ключевое свойство", "сценарий использования", "целевая аудитория"];
}

function recommendedTitle(product) {
  const content = product.content || {};
  const current = String(product.name || "").trim();
  const source = [content.brand, content.category, content.material, content.gender, content.season, content.fit, content.usage]
    .map((value) => String(value || "").trim()).filter(Boolean);
  const currentWords = new Set(current.toLowerCase().split(/[^а-яa-z0-9]+/i).filter((word) => word.length > 2));
  const additions = source.filter((value) => value.toLowerCase().split(/[^а-яa-z0-9]+/i).some((word) => word.length > 2 && !currentWords.has(word)));
  if (!additions.length) return null;
  const title = `${current} · ${additions.slice(0, 2).join(" · ")}`;
  return title.length <= 120 ? title : title.slice(0, 117).trimEnd() + "…";
}

function buildContentAudit(state, analysis) {
  const rows = analysis.products.map((product) => {
    const content = product.content || {};
    const titleLength = String(product.name || "").trim().length;
    const keywords = Array.isArray(content.seoKeywords) ? content.seoKeywords.filter(Boolean) : null;
    const campaign = analysis.campaigns.find((item) => item.accountId === product.accountId && String(item.sku) === String(product.sku));
    const checks = [
      contentCheck({ id: "title", name: "Название", known: Boolean(product.name), pass: titleLength >= 40 && titleLength <= 120, severity: "soon", weight: 1.5,
        evidence: `${titleLength} символов; рабочий диапазон для диагностики — 40–120.`,
        problem: titleLength < 40 ? "Название слишком короткое: не раскрывает тип товара, ключевую характеристику и сценарий использования." : "Название перегружено: ключевой смысл может теряться и хуже читаться в выдаче.",
        recommendation: recommendedTitle(product) ? `Пересобрать название без переспама. Вариант только из подтверждённых полей: «${recommendedTitle(product)}».` : "Не менять название автоматически: в карточке нет подтверждённых характеристик, которые можно безопасно добавить. Сначала заполнить материал, сезон, посадку или сценарий использования.", impact: "Поисковая релевантность и CTR", verification: "Сравнить показы, CTR и позиции 14 дней до/после." }),
      contentCheck({ id: "identifier", name: "Связка идентификаторов", known: true, pass: Boolean(product.nmId || product.productId), severity: "urgent", weight: 1,
        evidence: product.nmId || product.productId ? `ID карточки: ${product.nmId || product.productId}.` : "nmID / product_id отсутствует.",
        problem: "Без ID нельзя надёжно связать карточку с рекламой, заказами и изменениями контента.", recommendation: "Обновить каталог через API или добавить ID карточки в импорт.", impact: "Достоверность аналитики", verification: "ID однозначно связывается с SKU и кабинетом." }),
      contentCheck({ id: "photos", name: "Фотогалерея", known: Number.isFinite(Number(content.photosCount)), pass: Number(content.photosCount) >= 6, severity: "soon", weight: 1.3,
        evidence: `${Number(content.photosCount)} изображений; ориентир — не меньше 6 содержательных кадров.`,
        problem: `Не хватает ${Math.max(0, 6 - Number(content.photosCount || 0))} изображений для раскрытия комплектации, размеров и сценариев использования.`, recommendation: "Добавить инфографику с размерами, комплектацией, крупным планом материала и 2–3 сценария использования.", impact: "CTR, конверсия, снижение возвратов", verification: "Проверить конверсию карточки и вопросы покупателей через 14 дней." }),
      contentCheck({ id: "main-image", name: "Главное изображение", known: Number.isFinite(Number(content.mainImageScore)), pass: Number(content.mainImageScore) >= 75, severity: "urgent", weight: 1.5,
        evidence: `Диагностический индекс ${Number(content.mainImageScore)}/100; порог — 75.`,
        problem: "Главное изображение недостаточно ясно показывает товар или его преимущество в маленькой карточке выдачи.", recommendation: "Сделать товар крупнее, убрать мелкий текст и визуальный шум, усилить контраст и одно главное преимущество. Подготовить отдельный вариант для A/B-теста.", impact: "CTR и стоимость рекламного клика", verification: "Менять только главное фото; сравнить CTR за равные периоды и сопоставимый трафик." }),
      contentCheck({ id: "video", name: "Видео", known: typeof content.hasVideo === "boolean", pass: content.hasVideo === true, severity: "opportunity", weight: .5,
        evidence: content.hasVideo ? "Видео присутствует." : "Видео отсутствует.", problem: "Нет короткой демонстрации товара в использовании.", recommendation: "Добавить ролик 15–30 секунд: проблема, использование, размер, результат.", impact: "Конверсия и качество ожиданий", verification: "Сравнить конверсию и возвраты после накопления достаточного трафика." }),
      contentCheck({ id: "description", name: "Описание", known: Number.isFinite(Number(content.descriptionLength)), pass: Number(content.descriptionLength) >= 500, severity: "soon", weight: 1,
        evidence: `${Number(content.descriptionLength)} символов; ориентир — от 500 содержательных символов.`, problem: "Описание не закрывает основные вопросы: кому подходит товар, как использовать, размеры, материал и ограничения.", recommendation: "Переписать описание по структуре: задача покупателя → преимущества → характеристики → использование и уход → комплектация.", impact: "Конверсия и возвраты", verification: "Отслеживать конверсию, вопросы и причины возвратов 14–30 дней." }),
      contentCheck({ id: "characteristics", name: "Характеристики", known: Number.isFinite(Number(content.characteristicsCount)), pass: Number(content.characteristicsCount) >= 10, severity: "urgent", weight: 1.3,
        evidence: `${Number(content.characteristicsCount)} заполненных характеристик; ориентир — не меньше 10 релевантных.`, problem: "Недостаточно фильтровых и товарных характеристик: карточка может терять показы в фильтрах и давать покупателю неполную информацию.", recommendation: "Заполнить обязательные и фильтровые атрибуты, затем размеры, материал, комплектацию и особенности применения.", impact: "Органические показы и конверсия", verification: "Проверить индексацию и показы по фильтрам после обновления." }),
      contentCheck({ id: "seo", name: "Поисковые кластеры", known: keywords !== null, pass: (keywords?.length || 0) >= 4, severity: "soon", weight: 1.2,
        evidence: `${keywords?.length || 0} подтверждённых кластеров: ${keywords?.join(", ") || "не переданы"}.`, problem: "Семантика покрывает мало покупательских сценариев и свойств товара.", recommendation: `Добавить кластеры: ${keywordPlan(product).join("; ")}. Не повторять ключи механически — распределить их между названием, характеристиками и описанием.`, impact: "Органические показы и релевантность", verification: "Сравнить поисковые запросы, позиции и органические заказы через 14–28 дней." }),
      contentCheck({ id: "classification", name: "Категория и бренд", known: content.category !== undefined || content.brand !== undefined, pass: Boolean(content.category && content.brand), severity: "urgent", weight: 1,
        evidence: `Категория: ${content.category || "не передана"}; бренд: ${content.brand || "не передан"}.`, problem: "Категория или бренд не подтверждены — это влияет на фильтры, доверие и связность каталога.", recommendation: "Проверить категорию, предмет, бренд и соответствие товару; не менять категорию без проверки требований площадки.", impact: "Индексация и доверие", verification: "Карточка попадает в корректную категорию и фильтры." }),
      contentCheck({ id: "returns", name: "Соответствие ожиданиям", known: product.metrics?.returnRate !== null && product.metrics?.returnRate !== undefined, pass: Number(product.metrics?.returnRate) < Number(analysis.settings.maxReturnRate), severity: "urgent", weight: 1.4,
        evidence: `Возвраты ${numberOrDash(product.metrics?.returnRate)}% при лимите ${analysis.settings.maxReturnRate}%.`, problem: "Высокая доля возвратов указывает на разрыв между обещанием карточки и фактическим товаром либо на проблему качества.", recommendation: "Сверить причины возврата и отзывы; явно показать размеры, материал, комплектацию и ограничения. Если причина в товаре — не маскировать её контентом, передать в качество.", impact: "Выкуп, логистика и рейтинг", verification: "Контролировать причины возвратов и долю выкупа по когортам заказов." }),
      contentCheck({ id: "ctr", name: "CTR рекламного трафика", known: campaign?.metrics?.ctr !== null && campaign?.metrics?.ctr !== undefined, pass: Number(campaign?.metrics?.ctr) >= Number(analysis.settings.minCtr), severity: "urgent", weight: 1.4,
        evidence: `CTR ${numberOrDash(campaign?.metrics?.ctr)}% при ориентире ${analysis.settings.minCtr}%.`, problem: "Карточка получает показы, но недостаточно кликов: вероятны проблемы главного фото, цены, рейтинга или соответствия запросу.", recommendation: "Сначала проверить запросы и цену, затем A/B-тестировать главное изображение и первое обещание. Не менять всё одновременно.", impact: "Трафик и рекламная эффективность", verification: "Сравнить CTR на сопоставимых запросах и позициях минимум 7 дней." })
    ];
    const knownChecks = checks.filter((check) => check.status !== "unknown");
    const knownWeight = sum(knownChecks, (check) => check.weight);
    const passedWeight = sum(knownChecks.filter((check) => check.status === "pass"), (check) => check.weight);
    const failed = checks.filter((check) => check.status === "fail").sort((a, b) => severityRank[a.severity] - severityRank[b.severity] || b.weight - a.weight);
    const unknown = checks.filter((check) => check.status === "unknown");
    const score = knownWeight ? Math.round(passedWeight / knownWeight * 100) : 0;
    const coverage = Math.round(knownChecks.length / checks.length * 100);
    const primary = failed[0] || unknown[0] || null;
    return {
      accountId: product.accountId, marketplace: product.marketplace, sku: product.sku, name: product.name,
      score, coverage, checks, issues: failed, unknown, passed: checks.filter((check) => check.status === "pass").length,
      primaryIssue: primary ? { name: primary.name, status: primary.status, problem: primary.problem, recommendation: primary.recommendation } : null,
      diagnosis: {
        currentKeywords: keywords || [], missingClusters: keywordPlan(product), recommendedTitle: recommendedTitle(product),
        rootCauses: [
          failed.some((check) => check.id === "ctr") ? "Слабый CTR: проверить соответствие запроса, цену и главное фото." : null,
          failed.some((check) => check.id === "returns") ? "Высокие возвраты: вероятен разрыв ожиданий или проблема качества товара." : null,
          failed.some((check) => ["photos", "description", "characteristics"].includes(check.id)) ? "Карточка не полностью объясняет свойства и сценарий использования." : null
        ].filter(Boolean),
        experiment: primary ? `Изменить только «${primary.name.toLowerCase()}», зафиксировать базовые CTR, конверсию и возвраты, проверить результат через ${primary.id === "ctr" || primary.id === "main-image" ? 7 : 14} дней.` : "Сохранить карточку без одновременных изменений и продолжать мониторинг."
      }
    };
  }).sort((a, b) => a.score - b.score);
  return {
    rows,
    averageScore: rows.length ? Math.round(sum(rows, (row) => row.score) / rows.length) : 0,
    averageCoverage: rows.length ? Math.round(sum(rows, (row) => row.coverage) / rows.length) : 0,
    critical: rows.filter((row) => row.score < 55 || row.issues.some((issue) => issue.severity === "urgent")).length,
    issuesCount: sum(rows, (row) => row.issues.length), unknownCount: sum(rows, (row) => row.unknown.length)
  };
}

function numberOrDash(value) {
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? "—" : round(value, 1);
}

function buildCommunications(state) {
  const items = [];
  for (const connection of state.connections || []) {
    for (const review of connection.communications?.recent || []) {
      items.push({
        id: String(review.id || review.review_id || `${connection.id}-${items.length}`), connectionId: connection.id,
        marketplace: connection.marketplace, account: connection.label, rating: Number(review.productValuation || review.rating || 0),
        text: review.text || review.comment || review.content || "Отзыв без текста", author: review.userName || review.author || "Покупатель",
        answered: Boolean(review.answer || review.comments_amount || review.is_processed), createdAt: review.createdDate || review.published_at || review.date || connection.lastSyncAt,
        sentiment: Number(review.productValuation || review.rating || 0) && Number(review.productValuation || review.rating || 0) <= 3 ? "negative" : "neutral",
        suggestedReply: Number(review.productValuation || review.rating || 0) <= 3
          ? "Спасибо за обратную связь. Нам важно разобраться в ситуации — пожалуйста, уточните детали заказа, и мы предложим решение."
          : "Спасибо за отзыв! Рады, что товар вам понравился. Будем ждать вас снова."
      });
    }
  }
  items.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return {
    items,
    summary: { total: items.length, unanswered: items.filter((item) => !item.answered).length, negative: items.filter((item) => item.sentiment === "negative").length }
  };
}

function proposal(title, rationale, expectedEffect, validation, automation = "После согласования") {
  return { title, rationale, expectedEffect, validation, automation };
}

function baseProposals(agentId, context) {
  const { analysis, profitability, supplyPlan, contentAudit, communications, marketRadar } = context;
  const worstMargin = [...profitability.products].sort((a, b) => a.margin - b.margin)[0];
  const criticalSupply = supplyPlan.rows.find((row) => row.risk === "critical");
  const falling = [...analysis.products].filter((product) => (product.metrics.salesChange ?? 0) < -15).sort((a, b) => a.metrics.salesChange - b.metrics.salesChange)[0];
  const highDrr = [...analysis.campaigns].filter((campaign) => campaign.metrics.drr !== null).sort((a, b) => b.metrics.drr - a.metrics.drr)[0];
  const weakestContent = contentAudit.rows[0];
  const topOpportunity = marketRadar?.opportunities?.find((item) => item.score >= 65 && item.scenario.monthlyProfit > 0);
  const map = {
    "sales-analyst": [
      falling ? proposal(`Диагностировать ${falling.name}`, `Продажи изменились на ${falling.metrics.salesChange}% при остатке ${falling.stock} шт.`, "Отделить влияние трафика, конверсии, цены и наличия.", "Сравнить продажи и выручку через 7 дней", "Автоматически собрать контрольный срез") : proposal("Закрепить базовую динамику", "Критичных падений выше порога не обнаружено.", "Не пропустить ранние отклонения.", "Ежедневный контроль изменения >10%"),
      proposal("Провести ABC-анализ", "Нужно контролировать концентрацию выручки и зависимость от ведущих SKU.", "Сфокусировать запас и рекламу на ключевой матрице.", "Доля A-группы и маржинальность")
    ],
    "product-analyst": [
      topOpportunity ? proposal(
        `Проверить нишу «${topOpportunity.name}»`,
        `Рейтинг ${topOpportunity.score}/100, уверенность ${topOpportunity.confidence}%; сценарная прибыль ${Math.round(topOpportunity.scenario.monthlyProfit).toLocaleString("ru-RU")} ₽/мес.`,
        "Перевести рыночный сигнал в проверяемую продуктовую гипотезу с бюджетом и стоп-критериями.",
        "Сверить поставщика, 20 карточек конкурентов и тестовый спрос до закупки",
        "Создать внутреннюю гипотезу запуска после согласования"
      ) : null,
      proposal("Сформировать продуктовый портфель", "Сопоставить рост, маржу, запас и возвраты каждого SKU.", "Разделить товары на рост, удержание, восстановление и вывод.", "Маржа и вклад SKU через 30 дней"),
      weakestContent ? proposal(`Проверить потенциал ${weakestContent.name}`, `Индекс карточки ${weakestContent.score}/100.`, "Проверить, ограничивает ли контент конверсию товара.", "Конверсия и продажи после одного изменения") : null
    ].filter(Boolean),
    "supply-planner": [
      criticalSupply ? proposal(`Поставка ${criticalSupply.name}: ${criticalSupply.recommendedOrder} шт.`, `Запаса примерно на ${criticalSupply.coverageDays} дн., целевой горизонт ${criticalSupply.targetDays} дн.`, "Снизить риск out-of-stock.", "Остаток и продажи через срок поставки", "Создать внутренний план и распределение по складам") : proposal("Сохранить текущий запас", "Критического дефицита не найдено.", "Избежать лишнего замораживания капитала.", "Дни покрытия еженедельно")
    ],
    "ads-operator": [
      highDrr ? proposal(`Ограничить кампанию ${highDrr.name}`, `ДРР ${highDrr.metrics.drr}% при цели ${analysis.settings.targetDrr}%.`, "Снизить неэффективный расход.", "ДРР и органические продажи через 3–7 дней", "Пауза WB доступна только после подтверждения") : proposal("Не менять ставки без сигнала", "Данных о критичном перерасходе нет.", "Сохранить стабильный трафик.", "ДРР и CPO ежедневно")
    ],
    "cabinet-controller": [
      proposal("Проверять все кабинеты по единым лимитам", `Кампаний: ${analysis.campaigns.length}; ДРР-лимит ${analysis.settings.targetDrr}%; минимум остатка ${analysis.settings.minStockUnits} шт.`, "Выявлять отклонения до потери маржи или наличия.", "Ежедневная сводка и журнал всех тревог", "Создавать задачи на согласование; внешние изменения отключены"),
      proposal("Вести контрольный журнал изменений", "Ставки, цены, контент и поставки должны иметь исходное значение, автора, время и контрольный срез.", "Отделять эффект изменения от обычной динамики.", "Сравнить 3–7 дней до и после одного изменения", "Автоматически записывать исполненные операции")
    ],
    "pricing-manager": [
      worstMargin ? proposal(`Проверить цену ${worstMargin.name}`, `Оценочная маржа ${worstMargin.margin ?? 0}%, полнота экономики ${worstMargin.completeness}%.`, "Не допустить продаж ниже допустимой экономики.", "Маржа после заполнения фактических затрат", "Изменение цены только в пределах лимита и с подтверждением") : null
    ].filter(Boolean),
    "finance-controller": [
      proposal("Закрыть пробелы юнит-экономики", `${profitability.totals.productsWithConfirmedCost} товаров имеют высокую полноту затрат.`, "Получить управленческую прибыль по SKU.", "Полнота данных ≥75% по ключевым товарам"),
      proposal("Сверить начисления площадок", "Операционная выручка не равна итоговому перечислению.", "Обнаружить комиссии и удержания вне модели.", "Отклонение модели от отчёта площадки <3%")
    ],
    "content-manager": [
      weakestContent ? proposal(
        `Исправить карточку ${weakestContent.name}`,
        `${weakestContent.primaryIssue?.name || "Главная проблема"}: ${weakestContent.primaryIssue?.problem || "требуется дополнительная диагностика"} Индекс ${weakestContent.score}/100, покрытие данных ${weakestContent.coverage}%.`,
        weakestContent.issues[0]?.impact || "Повысить качество трафика и конверсию.",
        weakestContent.diagnosis.experiment,
        "Создать задачу контент-менеджеру после согласования"
      ) : null
    ].filter(Boolean),
    "reviews-manager": [
      proposal("Разобрать необработанные отзывы", `Без ответа: ${communications.summary.unanswered}, негативных: ${communications.summary.negative}.`, "Снизить репутационный риск и собрать причины возвратов.", "Время ответа <24 часов", "Черновики ответов создаются автоматически")
    ],
    "operations-manager": [
      proposal("Провести ежедневный операционный цикл", `Активных действий: ${analysis.summary.activeActions}, срочных: ${analysis.summary.urgentActions}.`, "Удержать фокус команды на задачах с максимальным эффектом.", "Все срочные решения имеют владельца и статус"),
      proposal("Проверить выполнение согласований", "Автоматические действия должны оставаться в пределах лимитов.", "Избежать неконтролируемых изменений.", "100% внешних операций в журнале")
    ]
  };
  return map[agentId] || [];
}

export function enrichAgents(agents, context) {
  return agents.map((agent) => {
    const tasks = context.analysis.actions.filter((action) => action.ownerAgentId === agent.id && action.status !== "done").slice(0, 6).map((action) => ({
      id: action.id, title: action.title, priority: action.priority, status: action.status, reason: action.reason,
      expectedEffect: action.expectedEffect, metric: action.metric, dueDays: action.dueDays,
      steps: action.steps || ["Проверить исходные данные", "Выполнить изменение в согласованных границах", "Зафиксировать результат", `Проверить ${action.metric.toLowerCase()}`]
    }));
    return {
      ...agent,
      tasks,
      proposals: baseProposals(agent.id, context),
      responsibilities: agent.duties,
      permissions: agent.mode === "auto" ? "Может автоматически согласовать внутренние задачи своего контура" : agent.mode === "approval" ? "Готовит решения и ждёт согласования" : "Только наблюдает и сообщает",
      nextCheckAt: new Date(Date.now() + (agent.id === "operations-manager" ? 60 : 4 * 60) * 60000).toISOString(),
      dataCoverage: agent.status === "idle" ? "Источник данных ограничен" : `${context.analysis.products.length} товаров · ${context.analysis.campaigns.length} кампаний`
    };
  });
}

function buildDailyBrief(state, analysis, profitability, supplyPlan, communications, contentAudit) {
  const topActions = analysis.actions.filter((action) => action.status !== "done").slice(0, 5);
  const missedRevenueRisk = round(sum(supplyPlan.rows.filter((row) => row.risk === "critical"), (row) => row.dailySales * Math.max(1, row.targetDays - (row.coverageDays || 0)) * (analysis.products.find((product) => product.accountId === row.accountId && product.sku === row.sku)?.price || 0)), 0);
  const change = (current, previous) => previous ? round((current / previous - 1) * 100) : null;
  const orders = sum(analysis.products, (product) => product.current?.orders);
  const previousOrders = sum(analysis.products, (product) => product.previous?.orders);
  const estimatedOrderRevenue = sum(analysis.products, (product) => Number(product.current?.orders || 0) * Number(product.price || 0));
  const previousEstimatedOrderRevenue = sum(analysis.products, (product) => Number(product.previous?.orders || 0) * Number(product.price || 0));
  const previousSales = sum(analysis.products, (product) => product.previous?.sales);
  const previousRevenue = sum(analysis.products, (product) => product.previous?.revenue);
  const basketsKnown = analysis.products.filter((product) => Number.isFinite(Number(product.current?.baskets)));
  const baskets = basketsKnown.length ? sum(basketsKnown, (product) => product.current.baskets) : null;
  const previousBaskets = basketsKnown.length ? sum(basketsKnown, (product) => product.previous?.baskets) : null;
  const drrToOrders = estimatedOrderRevenue ? round(analysis.summary.adSpend / estimatedOrderRevenue * 100) : null;
  const drrToSales = analysis.summary.revenue ? round(analysis.summary.adSpend / analysis.summary.revenue * 100) : null;
  const profitByKey = new Map(profitability.products.map((product) => [`${product.accountId}:${product.sku}`, product]));
  const categoryMap = new Map();
  for (const product of analysis.products) {
    const category = product.content?.category || product.category || "Без категории";
    const item = categoryMap.get(category) || { name: category, orders: 0, previousOrders: 0, ordersRevenue: 0, previousOrdersRevenue: 0, sales: 0, previousSales: 0, revenue: 0, previousRevenue: 0, adSpend: 0, profit: 0, stock: 0, products: 0 };
    item.orders += Number(product.current?.orders || 0); item.previousOrders += Number(product.previous?.orders || 0);
    item.ordersRevenue += Number(product.current?.orders || 0) * Number(product.price || 0);
    item.previousOrdersRevenue += Number(product.previous?.orders || 0) * Number(product.price || 0);
    item.sales += Number(product.current?.sales || 0); item.previousSales += Number(product.previous?.sales || 0);
    item.revenue += Number(product.current?.revenue || 0); item.previousRevenue += Number(product.previous?.revenue || 0);
    item.profit += Number(profitByKey.get(`${product.accountId}:${product.sku}`)?.profit || 0);
    item.stock += Number(product.stock || 0); item.products += 1;
    categoryMap.set(category, item);
  }
  for (const campaign of analysis.campaigns) {
    const product = analysis.products.find((item) => item.accountId === campaign.accountId && String(item.sku) === String(campaign.sku));
    const category = product?.content?.category || product?.category || "Без категории";
    if (categoryMap.has(category)) categoryMap.get(category).adSpend += Number(campaign.spend || 0);
  }
  const categories = [...categoryMap.values()].map((item) => ({
    ...item, orderChange: change(item.orders, item.previousOrders), ordersRevenueChange: change(item.ordersRevenue, item.previousOrdersRevenue), salesChange: change(item.sales, item.previousSales), revenueChange: change(item.revenue, item.previousRevenue),
    drrToOrders: item.ordersRevenue ? round(item.adSpend / item.ordersRevenue * 100) : null,
    drrToSales: item.revenue ? round(item.adSpend / item.revenue * 100) : null,
    marginRubles: round(item.profit, 0), margin: item.revenue ? round(item.profit / item.revenue * 100) : null,
    marginChange: null
  })).sort((a, b) => b.revenue - a.revenue);
  const excessStock = [...buildMonitoringAlerts(state, analysis).excess.filter((row) => row.marketplace === "wildberries"), ...supplyPlan.rows.filter((row) => row.marketplace !== "wildberries" && row.coverageDays !== null && row.coverageDays > Number(analysis.settings.excessStockDays || 60))
    .map((row) => {
      const product = analysis.products.find((item) => item.accountId === row.accountId && item.sku === row.sku);
      return { accountId: row.accountId, marketplace: row.marketplace, sku: row.sku, name: row.name, category: product?.content?.category || product?.category || "Без категории", stock: row.stock, coverageDays: row.coverageDays };
    })].sort((a, b) => a.category.localeCompare(b.category, "ru") || (b.coverageDays ?? Infinity) - (a.coverageDays ?? Infinity));
  const abcAnalysis = buildAbcAnalysis(analysis, profitability);
  const alerts = buildNotificationAlerts(state, analysis);
  const advertising = analysis.campaigns.slice().sort((a, b) => (b.metrics?.drr || 0) - (a.metrics?.drr || 0)).slice(0, 20).map((campaign) => ({
    id: campaign.id, name: campaign.name, sku: campaign.sku, marketplace: campaign.marketplace,
    spend: Number(campaign.spend || 0), drr: campaign.metrics?.drr ?? null, basketPrice: campaign.basketPrice ?? null,
    status: campaign.status
  }));
  const journal = (state.changeJournal || []).slice(0, 20);
  const reportPeriod = state.notifications?.reportPeriod || "source";
  const periodLabels = { source: "период источника", today: "сегодня", yesterday: "вчера", "7d": "последние 7 дней", "30d": "последние 30 дней", "90d": "последние 90 дней" };
  const hasComparableBase = analysis.products.some((product) => product.previous?.sales !== undefined || product.previous?.revenue !== undefined);
  const hasDailyFacts = Array.isArray(state.dailyFacts) && state.dailyFacts.length > 0;
  const selectedPeriodLabel = periodLabels[reportPeriod] || periodLabels.source;
  const kpis = [
    { id: "orders-units", label: "Заказы, шт.", value: orders, changePercent: change(orders, previousOrders), source: "fact" },
    { id: "orders-rubles", label: "Заказы, ₽", value: round(estimatedOrderRevenue, 0), changePercent: change(estimatedOrderRevenue, previousEstimatedOrderRevenue), source: "estimated", note: "оценка: заказы × текущая цена" },
    { id: "sales-units", label: "Продажи, шт.", value: analysis.summary.sales, changePercent: change(analysis.summary.sales, previousSales), source: "fact" },
    { id: "sales-rubles", label: "Продажи, ₽", value: analysis.summary.revenue, changePercent: change(analysis.summary.revenue, previousRevenue), source: "fact" },
    { id: "drr-orders", label: "ДРР в заказы", value: drrToOrders, unit: "%", changePercent: null, source: "estimated", note: "расход / оценочная сумма заказов; дневная база пока не передаётся API" },
    { id: "drr-sales", label: "ДРР в продажи", value: drrToSales, unit: "%", changePercent: null, source: "calculated", note: "динамика появится после загрузки дневных срезов" },
    { id: "ad-spend", label: "РК факт", value: analysis.summary.adSpend, changePercent: null, source: "fact", note: "динамика требует дневного среза расходов" },
    { id: "margin", label: "Маржа", value: profitability.totals.margin, unit: "%", changePercent: null, source: "estimated", note: "оценка по заданной экономике" },
    { id: "profit", label: "Маржа, ₽", value: profitability.totals.profit, changePercent: null, source: "estimated", note: "изменение к вчера не рассчитывается без дневной экономики" },
    { id: "baskets", label: "Корзины", value: baskets, changePercent: baskets === null ? null : change(baskets, previousBaskets), source: baskets === null ? "unavailable" : "fact", note: baskets === null ? "источник не передал добавления в корзину" : null }
  ];
  const highlights = [
    `${analysis.summary.sales} продаж на ${Math.round(analysis.summary.revenue).toLocaleString("ru-RU")} ₽; динамика ${analysis.summary.salesChange >= 0 ? "+" : ""}${analysis.summary.salesChange}%.`,
    `Оценочная прибыль ${Math.round(profitability.totals.profit).toLocaleString("ru-RU")} ₽, маржа ${profitability.totals.margin ?? "—"}%.`,
    `Риск дефицита у ${supplyPlan.summary.critical} товаров; рекомендовано к заказу ${supplyPlan.summary.recommendedUnits} шт.`,
    `Без ответа ${communications.summary.unanswered} отзывов, негативных — ${communications.summary.negative}.`,
    `Средний индекс карточек ${contentAudit.averageScore}/100.`
  ];
  return {
    generatedAt: new Date().toISOString(),
    title: analysis.summary.urgentActions ? `Нужно принять ${analysis.summary.urgentActions} срочных решений` : "Критичных отклонений не обнаружено",
    executiveSummary: `MarketOps проверил ${(state.connections || []).filter((connection) => connection.enabled).length} активных кабинета, ${analysis.products.length} товаров и ${analysis.campaigns.length} рекламных кампаний.`,
    highlights, kpis, categories, excessStock, abcAnalysis, alerts, advertising, journal,
    pnl: { ...profitability.totals },
    decisions: topActions.map((action) => ({ id: action.id, title: action.title, ownerAgentId: action.ownerAgentId, dueDays: action.dueDays, metric: action.metric })),
    riskEstimate: { missedRevenue: missedRevenueRisk, note: "Сценарная оценка по текущей скорости продаж и цене, не гарантированный убыток." },
    periodBasis: {
      current: reportPeriod === "source" || hasDailyFacts ? selectedPeriodLabel : `период источника (выбран: ${selectedPeriodLabel})`,
      previous: hasComparableBase ? `предыдущие ${analysis.meta?.periodDays || 30} дней` : "нет периода для сравнения",
      comparisonAvailable: hasComparableBase,
      note: !hasDailyFacts && reportPeriod !== "source"
        ? `Выбран ${selectedPeriodLabel}, но источник не передал дневные факты; показан период источника без пересчёта. Для точного периода нужны дневные данные WB/Ozon.`
        : hasComparableBase ? "Сопоставимая база взята из предыдущего периода, переданного источником." : "Без сопоставимой базы: источник не передал предыдущий период или дневные срезы. Значение не заменяется оценкой."
    },
    dataQuality: {
      profitabilityCoverage: profitability.products.length ? Math.round(sum(profitability.products, (product) => product.completeness) / profitability.products.length) : 0,
      apiModulesAvailable: sum(state.connections || [], (connection) => Object.values(connection.capabilityStatus || {}).filter((item) => item.state === "ok").length)
    }
  };
}

export function buildIntelligence(state, analysis) {
  const profitability = buildProfitability(state, analysis);
  const supplyPlan = buildSupplyPlan(state, analysis);
  const communications = buildCommunications(state);
  const contentAudit = buildContentAudit(state, analysis);
  const marketRadar = buildMarketRadar(state);
  const dailyBrief = buildDailyBrief(state, analysis, profitability, supplyPlan, communications, contentAudit);
  return { profitability, supplyPlan, communications, contentAudit, marketRadar, abcAnalysis: dailyBrief.abcAnalysis, dailyBrief };
}

export const ROLE_PERMISSIONS = {
  owner: ["view", "approve", "execute", "manage_connections", "manage_users", "manage_settings"],
  manager: ["view", "approve", "execute", "manage_connections"],
  analyst: ["view", "approve"],
  operator: ["view", "execute"],
  viewer: ["view"]
};

export function userCan(state, permission) {
  const user = (state.users || []).find((item) => item.id === state.activeUserId) || state.users?.[0];
  return Boolean(user && (ROLE_PERMISSIONS[user.role] || []).includes(permission));
}
