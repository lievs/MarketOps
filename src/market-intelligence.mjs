const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, Number(value) || 0));
const round = (value, digits = 0) => {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
};
const sum = (items, selector) => items.reduce((total, item) => total + (Number(selector(item)) || 0), 0);

const sourceLabels = { fact: "Факт из API", observed: "Наблюдение витрины", estimated: "Расчётная оценка" };

const categoryRules = [
  { name: "Хранение и порядок", words: ["органайзер", "контейнер", "корзин", "короб", "полк", "стеллаж", "хранен", "вакуумн"] },
  { name: "Освещение", words: ["светильник", "ламп", "led", "освещен"] },
  { name: "Кухня", words: ["кухн", "посуд", "готовк", "столов", "сервиров"] },
  { name: "Товары для путешествий", words: ["дорожн", "чемодан", "путешеств", "багаж"] },
  { name: "Товары для животных", words: ["кош", "собак", "питом", "мис", "поил", "корм"] },
  { name: "Красота и уход", words: ["космет", "уход", "макияж", "волос", "кож"] },
  { name: "Автотовары", words: ["авто", "машин", "салон", "багажник"] }
];

const categoryFamilyRules = [
  { name: "Одежда", words: ["одежд", "свитер", "шапк", "юбк", "кардиган", "плать", "брюк", "джинс", "футбол", "рубаш", "куртк", "пальто", "худи", "толстов", "жакет", "костюм", "шорт", "белье"] },
  { name: "Обувь", words: ["обув", "ботин", "кроссов", "туфл", "сапог", "сандал"] },
  { name: "Аксессуары", words: ["сумк", "ремень", "шарф", "перчат", "кошелек", "аксессуар"] },
  { name: "Дом и хранение", words: ["хранен", "органайзер", "контейнер", "корзин", "короб", "полк", "стеллаж"] },
  { name: "Освещение", words: ["свет", "ламп", "освещ"] },
  { name: "Животные", words: ["живот", "кош", "собак", "питом"] },
  { name: "Красота", words: ["красот", "космет", "макияж", "уход"] }
];

const adjacentCategories = {
  "Хранение и порядок": ["Кухня", "Товары для путешествий", "Товары для животных", "Красота и уход"],
  "Кухня": ["Хранение и порядок"],
  "Освещение": ["Хранение и порядок"],
  "Товары для путешествий": ["Хранение и порядок", "Автотовары"],
  "Товары для животных": ["Хранение и порядок"],
  "Красота и уход": ["Хранение и порядок"],
  "Автотовары": ["Товары для путешествий"]
};

export const defaultMarketProfile = {
  strategy: "balanced", availableBudget: 450000, targetMarginPercent: 15, maxUnitCost: 1800,
  maxReturnRiskPercent: 15, maxLaunchBudget: 500000, marketplaces: ["wildberries", "ozon"]
};

const normalizeText = (value) => String(value || "").toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();

function inferCategory(name, explicitCategory = "") {
  const explicit = normalizeText(explicitCategory);
  const known = categoryRules.find((rule) => normalizeText(rule.name) === explicit);
  if (known) return known.name;
  const text = normalizeText(`${explicitCategory} ${name}`);
  return categoryRules.find((rule) => rule.words.some((word) => text.includes(word)))?.name || explicitCategory || "Прочие категории";
}

function categoryFamily(name, explicitCategory = "") {
  const text = normalizeText(`${explicitCategory} ${name}`);
  return categoryFamilyRules.find((rule) => rule.words.some((word) => text.includes(word)))?.name || inferCategory(name, explicitCategory);
}

function opportunityScore(candidate, scenario) {
  const demandScore = clamp(30 + Math.log10(Math.max(10, candidate.monthlyDemandUnits || 0)) * 17 + clamp(candidate.demandGrowthPercent, -30, 60) * 0.45, 0, 100);
  const marginScore = clamp(scenario.marginPercent * 4.2, 0, 100);
  const sellerPressure = clamp((Number(candidate.sellerCount) - 20) / 3, 0, 35);
  const reviewBarrier = clamp(Number(candidate.medianReviews) / 50, 0, 25);
  const concentration = clamp(Number(candidate.topSellerSharePercent) * 0.35, 0, 25);
  const competitionScore = clamp(100 - sellerPressure - reviewBarrier - concentration, 0, 100);
  const riskScore = clamp(100 - Number(candidate.returnRiskPercent || 0) * 3 - Number(candidate.adDensityPercent || 0) * 0.35, 0, 100);
  return Math.round(demandScore * 0.3 + marginScore * 0.3 + competitionScore * 0.25 + riskScore * 0.15);
}

export function calculateOpportunityScenario(candidate, overrides = {}, economics = {}) {
  const price = Math.max(0, Number(overrides.price ?? candidate.price ?? 0));
  const unitCost = Math.max(0, Number(overrides.unitCost ?? candidate.unitCost ?? 0));
  const logisticsPerUnit = Math.max(0, Number(overrides.logisticsPerUnit ?? candidate.logisticsPerUnit ?? economics.logisticsPerSale ?? 0));
  const monthlyDemandUnits = Math.max(0, Number(overrides.monthlyDemandUnits ?? candidate.monthlyDemandUnits ?? 0));
  const attainableSharePercent = clamp(overrides.attainableSharePercent ?? candidate.attainableSharePercent ?? 2.5, 0.1, 25);
  const targetDrr = clamp(overrides.targetDrr ?? candidate.targetDrr ?? 15, 0, 100);
  const commissionRate = clamp(overrides.commissionRate ?? candidate.commissionRate ?? economics.commissionRate ?? 18, 0, 100);
  const taxRate = clamp(overrides.taxRate ?? candidate.taxRate ?? economics.taxRate ?? 6, 0, 100);
  const returnRiskPercent = clamp(overrides.returnRiskPercent ?? candidate.returnRiskPercent ?? 8, 0, 80);
  const launchBudget = Math.max(0, Number(overrides.launchBudget ?? candidate.launchBudget ?? 0));
  const monthlyFixedCost = Math.max(0, Number(overrides.monthlyFixedCost ?? candidate.monthlyFixedCost ?? 0));
  const units = Math.max(1, Math.round(monthlyDemandUnits * attainableSharePercent / 100));
  const revenue = units * price;
  const productCost = units * unitCost;
  const logistics = units * logisticsPerUnit;
  const commission = revenue * commissionRate / 100;
  const advertising = revenue * targetDrr / 100;
  const tax = revenue * taxRate / 100;
  const returnLoss = units * returnRiskPercent / 100 * (unitCost + logisticsPerUnit);
  const monthlyProfit = revenue - productCost - logistics - commission - advertising - tax - returnLoss - monthlyFixedCost;
  const marginPercent = revenue ? monthlyProfit / revenue * 100 : 0;
  const contributionPerUnit = price - unitCost - logisticsPerUnit - price * (commissionRate + targetDrr + taxRate) / 100 - returnRiskPercent / 100 * (unitCost + logisticsPerUnit);
  const breakEvenUnits = contributionPerUnit > 0 ? Math.ceil((launchBudget + monthlyFixedCost) / contributionPerUnit) : 0;
  return {
    price: round(price), unitCost: round(unitCost), logisticsPerUnit: round(logisticsPerUnit), monthlyDemandUnits: round(monthlyDemandUnits),
    attainableSharePercent: round(attainableSharePercent, 1), targetDrr: round(targetDrr, 1), commissionRate: round(commissionRate, 1),
    taxRate: round(taxRate, 1), returnRiskPercent: round(returnRiskPercent, 1), launchBudget: round(launchBudget), units,
    revenue: round(revenue), productCost: round(productCost), logistics: round(logistics), commission: round(commission),
    advertising: round(advertising), tax: round(tax), returnLoss: round(returnLoss), monthlyProfit: round(monthlyProfit),
    marginPercent: round(marginPercent, 1), breakEvenUnits, paybackMonths: monthlyProfit > 0 ? round(launchBudget / monthlyProfit, 1) : null
  };
}

function buildAssortmentProfile(state) {
  const products = state.products || [];
  const categoryMap = new Map();
  const marketplaceRevenue = { wildberries: 0, ozon: 0 };
  for (const product of products) {
    const category = inferCategory(product.name, product.content?.category || product.category);
    const entry = categoryMap.get(category) || { name: category, family: categoryFamily(product.name, product.content?.category || product.category), products: 0, revenue: 0, sales: 0, returns: 0 };
    entry.products += 1;
    entry.revenue += Number(product.current?.revenue || 0);
    entry.sales += Number(product.current?.sales || 0);
    entry.returns += Number(product.current?.returns || 0);
    categoryMap.set(category, entry);
    marketplaceRevenue[product.marketplace] = (marketplaceRevenue[product.marketplace] || 0) + Number(product.current?.revenue || 0);
  }
  const totalRevenue = sum([...categoryMap.values()], (item) => item.revenue);
  const categories = [...categoryMap.values()].map((item) => ({
    ...item, revenue: round(item.revenue), sharePercent: totalRevenue ? round(item.revenue / totalRevenue * 100, 1) : 0,
    returnRate: item.sales ? round(item.returns / item.sales * 100, 1) : 0
  })).sort((a, b) => b.revenue - a.revenue);
  return {
    products: products.length, totalRevenue: round(totalRevenue), categories, topCategories: categories.slice(0, 4), marketplaceRevenue,
    averagePrice: products.length ? round(sum(products, (item) => item.price) / products.length) : 0,
    averageUnitCost: products.length ? round(sum(products, (item) => item.cost) / products.length) : 0,
    strengths: categories.slice(0, 3).map((item) => `${item.name}: ${item.products} SKU, ${item.sharePercent}% выручки`),
    note: products.length ? "Профиль построен по фактическому ассортименту подключённых и импортированных кабинетов." : "Товары кабинета отсутствуют — связь с ассортиментом пока оценить нельзя."
  };
}

function portfolioAffinity(candidate, assortment) {
  if (!assortment.products) return { score: 35, role: "unknown", reason: "Нет ассортимента для сравнения" };
  const category = inferCategory(candidate.name, candidate.category);
  const family = categoryFamily(candidate.name, candidate.category);
  const exact = assortment.categories.find((item) => normalizeText(item.name) === normalizeText(category));
  if (exact) return { score: clamp(78 + exact.sharePercent * 0.35, 78, 98), role: "core_extension", reason: `Продолжает категорию «${category}», которая даёт ${exact.sharePercent}% выручки` };
  const familyMatch = assortment.topCategories.find((item) => item.family === family);
  if (familyMatch) return { score: 72, role: "adjacent", reason: `Новая категория «${category}» внутри действующего направления «${family}»` };
  const adjacent = assortment.topCategories.find((item) => (adjacentCategories[item.name] || []).includes(category));
  if (adjacent) return { score: 66, role: "adjacent", reason: `Смежная ниша к основной категории «${adjacent.name}»` };
  return { score: 22, role: "diversification", reason: "Новая для кабинета категория: потребуется отдельная экспертиза" };
}

function businessCompatibility(candidate, scenario, marketProfile) {
  const profile = { ...defaultMarketProfile, ...(marketProfile || {}) };
  const marketplaces = Array.isArray(profile.marketplaces) && profile.marketplaces.length ? profile.marketplaces : defaultMarketProfile.marketplaces;
  const checks = [
    { id: "marketplace", label: "Площадка", ok: marketplaces.includes(candidate.marketplace), score: marketplaces.includes(candidate.marketplace) ? 100 : 0, detail: marketplaces.includes(candidate.marketplace) ? "разрешена профилем" : "исключена профилем" },
    { id: "budget", label: "Бюджет", ok: scenario.launchBudget <= Number(profile.availableBudget), score: clamp(Number(profile.availableBudget) / Math.max(1, scenario.launchBudget) * 80, 0, 100), detail: `${round(scenario.launchBudget).toLocaleString("ru-RU")} из ${round(profile.availableBudget).toLocaleString("ru-RU")} ₽` },
    { id: "launch", label: "Лимит запуска", ok: scenario.launchBudget <= Number(profile.maxLaunchBudget), score: clamp(Number(profile.maxLaunchBudget) / Math.max(1, scenario.launchBudget) * 85, 0, 100), detail: `лимит ${round(profile.maxLaunchBudget).toLocaleString("ru-RU")} ₽` },
    { id: "margin", label: "Маржа", ok: scenario.marginPercent >= Number(profile.targetMarginPercent), score: clamp(scenario.marginPercent / Math.max(1, Number(profile.targetMarginPercent)) * 75, 0, 100), detail: `${scenario.marginPercent}% при цели ${profile.targetMarginPercent}%` },
    { id: "cost", label: "Себестоимость", ok: scenario.unitCost <= Number(profile.maxUnitCost), score: clamp(Number(profile.maxUnitCost) / Math.max(1, scenario.unitCost) * 80, 0, 100), detail: `${round(scenario.unitCost).toLocaleString("ru-RU")} ₽ при лимите ${round(profile.maxUnitCost).toLocaleString("ru-RU")} ₽` },
    { id: "returns", label: "Возвраты", ok: scenario.returnRiskPercent <= Number(profile.maxReturnRiskPercent), score: clamp(100 - Math.max(0, scenario.returnRiskPercent - Number(profile.maxReturnRiskPercent)) * 8, 0, 100), detail: `${scenario.returnRiskPercent}% при лимите ${profile.maxReturnRiskPercent}%` }
  ];
  const failedMultiplier = profile.strategy === "conservative" ? 0.5 : profile.strategy === "aggressive" ? 0.82 : 0.68;
  const score = Math.round(sum(checks, (check) => check.ok ? check.score : check.score * failedMultiplier) / checks.length);
  const blockers = checks.filter((check) => !check.ok).map((check) => `${check.label}: ${check.detail}`);
  return { score, eligible: blockers.length === 0, checks, blockers };
}

function normalizeCandidate(candidate, state, assortment, profile) {
  const scenario = calculateOpportunityScenario(candidate, {}, state.economics || {});
  const score = opportunityScore(candidate, scenario);
  const affinity = portfolioAffinity(candidate, assortment);
  const businessFit = businessCompatibility(candidate, scenario, profile);
  const confidenceBase = candidate.confidence ?? (candidate.sourceType === "fact" ? 90 : candidate.sourceType === "observed" ? 74 : 58);
  const confidence = clamp(confidenceBase + Math.min(10, (candidate.history || []).length * 2), 1, 99);
  const stage = (state.marketHypotheses || []).find((item) => item.candidateId === candidate.id && item.status !== "cancelled")?.status || "radar";
  const modeScores = { all: score, adjacent: Math.round(score * 0.45 + affinity.score * 0.55), fit: Math.round(score * 0.35 + affinity.score * 0.25 + businessFit.score * 0.4) };
  const modeEligibility = {
    all: true,
    adjacent: ["core_extension", "adjacent"].includes(affinity.role),
    fit: businessFit.eligible
  };
  const risk = scenario.monthlyProfit <= 0 || scenario.marginPercent < 8 ? "high" : modeScores.fit >= 72 ? "low" : "medium";
  const evidence = [
    { type: candidate.priceSourceType || "observed", label: "Цена и продавцы", confidence: clamp(confidence + 8, 1, 99) },
    { type: candidate.demandSourceType || "estimated", label: "Спрос и продажи", confidence: clamp(confidence - 5, 1, 99) },
    { type: "fact", label: "Совместимость с ЛК", confidence: assortment.products ? 92 : 30 },
    { type: "estimated", label: "Экономика запуска", confidence: clamp(Math.min(confidence, Number(candidate.economicsConfidence || 64)), 1, 99) }
  ].map((item) => ({ ...item, typeLabel: sourceLabels[item.type] }));
  const previous = (candidate.history || []).at(-1) || null;
  const historySummary = previous ? {
    snapshots: candidate.history.length + 1,
    priceChangePercent: Number(previous.price) ? round((Number(candidate.price) - Number(previous.price)) / Number(previous.price) * 100, 1) : null,
    demandChangePercent: Number(previous.monthlyDemandUnits) ? round((Number(candidate.monthlyDemandUnits) - Number(previous.monthlyDemandUnits)) / Number(previous.monthlyDemandUnits) * 100, 1) : null
  } : { snapshots: 1, priceChangePercent: null, demandChangePercent: null };
  return {
    ...candidate, category: inferCategory(candidate.name, candidate.category), score, modeScores, modeEligibility, affinity, businessFit, confidence,
    confidenceLabel: confidence >= 80 ? "высокая" : confidence >= 65 ? "средняя" : "предварительная", risk, stage,
    watchlisted: (state.marketWatchlist || []).includes(candidate.id), sourceLabel: sourceLabels[candidate.sourceType || "estimated"], scenario, evidence,
    reasons: [
      Number(candidate.demandGrowthPercent) > 10 ? `Спрос растёт на ${round(candidate.demandGrowthPercent, 1)}%` : `Динамика спроса ${round(candidate.demandGrowthPercent, 1)}%`,
      `Сценарная маржа ${scenario.marginPercent}% при доле ${scenario.attainableSharePercent}%`, affinity.reason,
      businessFit.eligible ? "Соответствует заданным ограничениям бизнеса" : `Ограничений не пройдено: ${businessFit.blockers.length}`
    ],
    historySummary, observedAt: candidate.observedAt || state.marketResearch?.updatedAt || null
  };
}

function sourceQuality(state, research, opportunities) {
  const apiConnections = (state.connections || []).filter((item) => item.enabled && item.dataMode === "api");
  const lastApiSync = apiConnections.map((item) => item.lastSyncAt).filter(Boolean).sort().at(-1) || null;
  const observedCount = opportunities.filter((item) => item.sourceType === "observed" || item.priceSourceType === "observed").length;
  const manualCount = opportunities.filter((item) => item.sourceMode === "manual").length;
  const importedCount = opportunities.filter((item) => item.sourceMode === "external-import").length;
  const discoveredCount = opportunities.filter((item) => item.sourceMode === "ai-web-research").length;
  const snapshots = sum(opportunities, (item) => item.historySummary.snapshots);
  const sources = [
    { id: "seller-api", name: "Собственные кабинеты WB и Ozon", type: "fact", typeLabel: sourceLabels.fact, status: apiConnections.length ? "ready" : "limited", records: apiConnections.length, updatedAt: lastApiSync, note: apiConnections.length ? "Фактические данные ассортимента используются для оценки совместимости." : "Подключите API кабинета для проверки совместимости с бизнесом." },
    { id: "storefront", name: "Рыночные наблюдения", type: "observed", typeLabel: sourceLabels.observed, status: observedCount ? "ready" : "limited", records: observedCount, updatedAt: research.updatedAt || null, note: discoveredCount ? `Автоматический поиск собрал ${discoveredCount} ниш по открытым источникам; ссылки доступны в карточках.` : research.sourceMode === "demo" ? "Есть демонстрационные записи. Запустите автоматический поиск или импортируйте рабочий срез." : "Цены, продавцы, отзывы и позиции из ручных или импортированных наблюдений." },
    { id: "model", name: "Модель спроса и экономики", type: "estimated", typeLabel: sourceLabels.estimated, status: opportunities.length ? "ready" : "limited", records: opportunities.length, updatedAt: research.updatedAt || null, note: "Продажи конкурентов, доля рынка и прибыль остаются расчётными оценками." }
  ];
  const confidence = opportunities.length ? round(sum(opportunities, (item) => item.confidence) / opportunities.length) : 0;
  return { confidence, observedCount, manualCount, importedCount, discoveredCount, snapshots, sources };
}

function modeSummary(opportunities, mode) {
  const eligible = opportunities.filter((item) => item.modeEligibility[mode]);
  const priority = eligible.filter((item) => item.modeScores[mode] >= 72 && item.scenario.monthlyProfit > 0);
  return { total: eligible.length, priority: priority.length, potentialProfit: round(sum(priority, (item) => Math.max(0, item.scenario.monthlyProfit))), topScore: Math.max(0, ...eligible.map((item) => item.modeScores[mode])) };
}

export function buildMarketRadar(state) {
  const rawResearch = state.marketResearch || { sourceMode: "empty", candidates: [], updatedAt: null };
  const hasWorkingConnection = (state.connections || []).some((connection) => connection.enabled && ["api", "import"].includes(connection.dataMode));
  const demoCandidates = (rawResearch.candidates || []).filter((candidate) => candidate.sourceMode === "demo");
  const candidates = hasWorkingConnection ? (rawResearch.candidates || []).filter((candidate) => candidate.sourceMode !== "demo") : (rawResearch.candidates || []);
  const sourceModes = new Set(candidates.map((candidate) => candidate.sourceMode || "manual"));
  const effectiveSourceMode = !candidates.length ? "empty" : sourceModes.size > 1 ? "mixed" : [...sourceModes][0];
  const research = { ...rawResearch, sourceMode: effectiveSourceMode, candidates };
  const profile = { ...defaultMarketProfile, ...(state.marketProfile || {}) };
  const assortment = buildAssortmentProfile(state);
  const opportunities = (research.candidates || []).map((candidate) => normalizeCandidate(candidate, state, assortment, profile)).sort((a, b) => b.modeScores.fit - a.modeScores.fit || b.score - a.score);
  const dataQuality = sourceQuality(state, research, opportunities);
  const modes = { all: modeSummary(opportunities, "all"), adjacent: modeSummary(opportunities, "adjacent"), fit: modeSummary(opportunities, "fit") };
  const hypotheses = state.marketHypotheses || [];
  return {
    sourceMode: research.sourceMode || "empty", updatedAt: opportunities.length ? research.updatedAt || null : null,
    notice: research.sourceMode === "demo"
      ? "Радар использует ассортимент кабинета, но рыночный слой пока содержит демонстрационные наблюдения. Импортируйте рабочую выгрузку перед закупкой."
      : research.sourceMode === "mixed"
        ? "Радар объединяет ручные и импортированные рабочие наблюдения. Источник указан в каждой карточке; для решения о закупке используйте повторные срезы и подтверждённую экономику."
        : research.sourceMode === "empty" && hasWorkingConnection
          ? "Ассортимент кабинета загружен. Seller API не передаёт общий спрос и продажи конкурентов, поэтому нажмите «Найти ниши автоматически»: ИИ возьмёт категории кабинета, проверит открытые источники и сформирует гипотезы без импорта файла."
          : research.sourceMode === "empty"
            ? "Подключите кабинет и загрузите рыночные наблюдения. Без них система не формирует рекомендации по закупке."
            : research.sourceMode === "ai-web-research"
              ? "Ниши найдены автоматически по ассортименту кабинета и открытым веб-источникам. Ссылки показаны в карточках; спрос, продажи конкурентов и экономика остаются оценками до повторной проверки."
            : "Радар объединяет рыночные наблюдения, факты кабинета и сценарную модель. Каждый показатель сохраняет тип источника.",
    summary: { total: opportunities.length, priority: modes.fit.priority, inValidation: hypotheses.filter((item) => !["cancelled", "done"].includes(item.status)).length, watchlisted: opportunities.filter((item) => item.watchlisted).length, potentialProfit: modes.fit.potentialProfit, averageConfidence: dataQuality.confidence, modes, demoCandidates: demoCandidates.length, excludedDemo: hasWorkingConnection ? demoCandidates.length : 0 },
    profile, assortment, opportunities, hypotheses, dataQuality
  };
}
