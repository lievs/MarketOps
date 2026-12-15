export const AGENT_DEFINITIONS = [
  {
    id: "sales-analyst", name: "Агент аналитики продаж", role: "Аналитик маркетплейсов", icon: "Σ", coverage: 92,
    description: "Контролирует продажи, выручку, динамику ассортимента и причины отклонений.",
    duties: ["Ежедневная сводка", "Поиск падений", "ABC-анализ", "Диагностика причин"]
  },
  {
    id: "product-analyst", name: "Продуктовый аналитик", role: "Продуктовый аналитик", icon: "◇", coverage: 80,
    description: "Управляет ассортиментной матрицей, находит точки роста и кандидатов на развитие или вывод.",
    duties: ["Ассортиментная матрица", "Концентрация выручки", "Точки роста", "Продуктовые гипотезы"]
  },
  {
    id: "supply-planner", name: "Агент поставок", role: "Планировщик запасов", icon: "□", coverage: 88,
    description: "Следит за остатками, горизонтом поставки, дефицитом и излишками.",
    duties: ["Дни покрытия", "Риск out-of-stock", "Расчёт поставки", "Излишки"]
  },
  {
    id: "ads-operator", name: "Агент рекламы", role: "Менеджер рекламы", icon: "%", coverage: 82,
    description: "Контролирует расходы, ДРР, CPO, CTR и предлагает изменения кампаний.",
    duties: ["Контроль ДРР", "Ставки и бюджеты", "Поиск перерасхода", "Эксперименты"]
  },
  {
    id: "cabinet-controller", name: "Контролёр кабинетов", role: "ИИ-контролёр рекламы и операций", icon: "◎", coverage: 90,
    description: "Проверяет все кабинеты, рекламные кампании, дневные KPI, остатки и журнал изменений по заданным лимитам.",
    duties: ["Все РК и кабинеты", "ДРР, цена корзины и доля главной", "Дневная сводка по категориям", "Остатки и излишки >60 дней", "Контроль изменений и результата", "Мониторинг цен конкурентов"]
  },
  {
    id: "pricing-manager", name: "Агент цен", role: "Менеджер ценообразования", icon: "₽", coverage: 78,
    description: "Проверяет цены, себестоимость, скидки и допустимость участия в акциях.",
    duties: ["Ценовые коридоры", "Минимальная цена", "Контроль акций", "Отклонения"]
  },
  {
    id: "finance-controller", name: "Финансовый агент", role: "Финансовый аналитик", icon: "₽", coverage: 76,
    description: "Контролирует полноту экономики товара и готовность данных к расчёту прибыли.",
    duties: ["Юнит-экономика", "Проверка затрат", "Сверка показателей", "Финансовые риски"]
  },
  {
    id: "content-manager", name: "Агент карточек", role: "Контент-менеджер", icon: "Aa", coverage: 72,
    description: "Ищет неполные карточки и формирует задачи на контент и SEO.",
    duties: ["Полнота карточек", "SEO-задачи", "Контроль названий", "Ошибки каталога"]
  },
  {
    id: "reviews-manager", name: "Агент коммуникаций", role: "Менеджер отзывов", icon: "●", coverage: 68,
    description: "Контролирует отзывы и вопросы после подключения источника коммуникаций.",
    duties: ["Отзывы", "Вопросы", "Типовые ответы", "Эскалация негатива"]
  },
  {
    id: "operations-manager", name: "Операционный агент", role: "Операционный менеджер", icon: "✓", coverage: 86,
    description: "Собирает работу остальных агентов в общую очередь и контролирует выполнение.",
    duties: ["Приоритизация", "Контроль сроков", "Согласования", "Эскалации"]
  }
];

export function ensureAgents(state) {
  const existing = new Map((state.agents || []).map((agent) => [agent.id, agent]));
  state.agents = AGENT_DEFINITIONS.map((definition) => ({
    id: definition.id,
    enabled: existing.get(definition.id)?.enabled ?? ["sales-analyst", "product-analyst", "supply-planner", "ads-operator", "cabinet-controller", "operations-manager"].includes(definition.id),
    mode: existing.get(definition.id)?.mode || "approval",
    lastRunAt: existing.get(definition.id)?.lastRunAt || null,
    lastAutomationCount: existing.get(definition.id)?.lastAutomationCount || 0,
    lastAiRunAt: existing.get(definition.id)?.lastAiRunAt || null,
    aiAnalysis: existing.get(definition.id)?.aiAnalysis || null,
    aiSessionId: existing.get(definition.id)?.aiSessionId || null,
    aiRunCount: existing.get(definition.id)?.aiRunCount || 0
  }));
  return state;
}

function report(status, currentSituation, facts = []) {
  return { status, currentSituation, facts };
}

function analyzeAgent(agentId, analysis, state) {
  const { products, campaigns, actions, summary, settings } = analysis;
  const activeActions = actions.filter((action) => action.status !== "done");
  switch (agentId) {
    case "sales-analyst": {
      const falling = products.filter((product) => (product.metrics.salesChange ?? 0) <= -settings.salesDropThreshold);
      if (products.length && summary.sales === 0) return report("idle", `Каталог из ${products.length} товаров загружен, но история продаж отсутствует. Подключите аналитический отчёт или импортируйте продажи за два сопоставимых периода.`, [
        { label: "Товаров", value: products.length }, { label: "Продаж в источнике", value: 0 }
      ]);
      const status = falling.length ? "attention" : summary.salesChange < 0 ? "attention" : "healthy";
      const direction = summary.salesChange >= 0 ? `рост ${summary.salesChange}%` : `снижение ${Math.abs(summary.salesChange)}%`;
      return report(status, `Продажи: ${summary.sales} шт., ${direction} к сопоставимому периоду. ${falling.length ? `Падение выше порога у ${falling.length} товаров.` : "Критичных падений по товарам не найдено."}`, [
        { label: "Выручка", value: summary.revenue }, { label: "Товаров в падении", value: falling.length }
      ]);
    }
    case "product-analyst": {
      if (!products.length) return report("idle", "Ассортимент ещё не загружен. Подключите кабинет или импортируйте товарную матрицу.", [
        { label: "Товаров", value: 0 }, { label: "Гипотез", value: 0 }
      ]);
      const totalRevenue = products.reduce((total, product) => total + Number(product.current?.revenue || 0), 0);
      if (!totalRevenue) return report("idle", `Каталог из ${products.length} товаров загружен, но без выручки и истории продаж продуктовые выводы будут ненадёжными.`, [
        { label: "Товаров", value: products.length }, { label: "Покрытие аналитикой", value: "нет продаж" }
      ]);
      const ranked = [...products].sort((a, b) => Number(b.current?.revenue || 0) - Number(a.current?.revenue || 0));
      const topRevenue = ranked.slice(0, 3).reduce((total, product) => total + Number(product.current?.revenue || 0), 0);
      const topShare = Math.round(topRevenue / totalRevenue * 1000) / 10;
      const growth = products.filter((product) => (product.metrics.salesChange ?? 0) >= 15);
      const decline = products.filter((product) => (product.metrics.salesChange ?? 0) <= -15);
      const weakWithStock = products.filter((product) => Number(product.stock) > 0 && Number(product.current?.sales || 0) === 0);
      const status = topShare >= 70 || decline.length >= Math.max(2, Math.ceil(products.length * 0.25)) ? "attention" : "healthy";
      return report(status, `Три ведущих товара формируют ${topShare}% выручки портфеля. Точек роста — ${growth.length}, товаров с выраженным снижением — ${decline.length}${weakWithStock.length ? `, без продаж при наличии остатка — ${weakWithStock.length}` : ""}.`, [
        { label: "Доля TOP-3", value: `${topShare}%` }, { label: "Точек роста", value: growth.length }, { label: "На пересмотр", value: decline.length + weakWithStock.length }
      ]);
    }
    case "supply-planner": {
      const shortage = products.filter((product) => product.metrics.stockDays !== null && product.metrics.stockDays <= product.metrics.reorderPointDays);
      const excess = products.filter((product) => product.metrics.stockDays !== null && product.metrics.stockDays >= settings.maxStockDays);
      if (products.length && products.every((product) => product.metrics.stockDays === null)) return report("idle", "Остатки могут быть загружены, но без скорости продаж нельзя надёжно рассчитать дни покрытия и поставки.", [
        { label: "Товаров без оценки", value: products.length }, { label: "Риск дефицита", value: "не определён" }
      ]);
      return report(shortage.length ? "critical" : excess.length ? "attention" : "healthy", `${shortage.length ? `Риск дефицита у ${shortage.length} товаров.` : "Ближайших дефицитов не найдено."} ${excess.length ? `Избыточный запас у ${excess.length} товаров.` : "Критичных излишков нет."}`, [
        { label: "Риск дефицита", value: shortage.length }, { label: "Излишки", value: excess.length }
      ]);
    }
    case "ads-operator": {
      const inefficient = campaigns.filter((campaign) => campaign.status === "active" && (campaign.metrics.drr ?? 0) > settings.targetDrr * 1.25);
      return report(inefficient.length ? "critical" : campaigns.length ? "healthy" : "idle", campaigns.length ? `Под контролем ${campaigns.length} кампаний. ${inefficient.length ? `${inefficient.length} кампаний превышают допустимый ДРР.` : `Критичного перерасхода не найдено; общий ДРР ${summary.drr ?? 0}%.`}` : "Рекламные данные ещё не подключены.", [
        { label: "Расход", value: summary.adSpend }, { label: "Проблемных кампаний", value: inefficient.length }
      ]);
    }
    case "cabinet-controller": {
      const activeCampaigns = campaigns.filter((campaign) => campaign.status === "active");
      const highDrr = activeCampaigns.filter((campaign) => campaign.metrics.drr !== null && campaign.metrics.drr > settings.targetDrr);
      const highBasket = activeCampaigns.filter((campaign) => Number.isFinite(Number(campaign.basketPrice)) && Number(campaign.basketPrice) > settings.maxBasketPrice);
      const highHomeShare = activeCampaigns.filter((campaign) => Number.isFinite(Number(campaign.homePageSharePercent)) && Number(campaign.homePageSharePercent) > settings.maxHomePageSharePercent);
      const lowStock = products.filter((product) => Number(product.stock || 0) < settings.minStockUnits);
      const excess = products.filter((product) => product.metrics.stockDays !== null && product.metrics.stockDays > settings.excessStockDays);
      const adExtraCoverage = activeCampaigns.filter((campaign) => Number.isFinite(Number(campaign.basketPrice)) || Number.isFinite(Number(campaign.homePageSharePercent))).length;
      const competitorTrackers = (state.competitorTrackers || []).filter((item) => item.enabled !== false);
      const journalEntries = (state.executions || []).length + (state.activity || []).filter((item) => ["execution", "sync"].includes(item.type)).length;
      const violationCount = highDrr.length + highBasket.length + highHomeShare.length + lowStock.length;
      const coverageNote = adExtraCoverage < activeCampaigns.length ? `Цена корзины и доля главной доступны у ${adExtraCoverage} из ${activeCampaigns.length} активных РК; остальные API их не передали.` : "Расширенные рекламные показатели получены по всем активным РК.";
      return report(violationCount ? "critical" : excess.length ? "attention" : campaigns.length || products.length ? "healthy" : "idle",
        `Проверено ${activeCampaigns.length} активных РК в ${(state.connections || []).filter((item) => item.enabled).length} кабинетах. Нарушения: ДРР — ${highDrr.length}, цена корзины — ${highBasket.length}, доля главной — ${highHomeShare.length}; остаток ниже ${settings.minStockUnits} шт. у ${lowStock.length} SKU, запас свыше ${settings.excessStockDays} дней у ${excess.length}. ${coverageNote}`,
        [
          { label: "Нарушений лимитов", value: violationCount },
          { label: "Излишки >60 дней", value: excess.length },
          { label: "Конкурентов в слежении", value: competitorTrackers.length },
          { label: "Записей журнала", value: journalEntries }
        ]);
    }
    case "pricing-manager": {
      const noCost = products.filter((product) => !Number(product.cost));
      const zeroPrice = products.filter((product) => !Number(product.price));
      return report(noCost.length || zeroPrice.length ? "attention" : "healthy", `${noCost.length ? `У ${noCost.length} товаров не указана себестоимость.` : "Себестоимость заполнена по всем товарам."} ${zeroPrice.length ? `Цена отсутствует у ${zeroPrice.length} позиций.` : "Ценовые данные заполнены."}`, [
        { label: "Без себестоимости", value: noCost.length }, { label: "Без цены", value: zeroPrice.length }
      ]);
    }
    case "finance-controller": {
      const ready = products.filter((product) => Number(product.cost) > 0 && Number(product.price) > 0).length;
      const financeSources = (state.connections || []).filter((connection) => connection.enabled && connection.capabilityStatus?.finance?.state === "ok");
      const sevenDayAmount = financeSources.reduce((total, connection) => total + Number(connection.finance?.amount || 0), 0);
      const status = !financeSources.length ? "critical" : ready < products.length ? "attention" : "healthy";
      const sourceText = financeSources.length ? `Финансовые начисления доступны по ${financeSources.length} кабинетам; сумма Ozon за последние 7 дней — ${Math.round(sevenDayAmount).toLocaleString("ru-RU")} ₽.` : "Детальные начисления площадок недоступны: прибыль пока нельзя считать достоверно.";
      return report(status, `Базовые данные юнит-экономики заполнены по ${ready} из ${products.length} товаров. ${sourceText}`, [
        { label: "Готовность товаров", value: `${ready}/${products.length}` }, { label: "Фин. источников", value: financeSources.length }
      ]);
    }
    case "content-manager": {
      const incomplete = products.filter((product) => !product.name || (!product.nmId && !product.productId));
      const withContent = products.filter((product) => product.content && Object.keys(product.content).length);
      const weakPhotos = products.filter((product) => Number.isFinite(Number(product.content?.photosCount)) && Number(product.content.photosCount) < 6);
      const weakDescriptions = products.filter((product) => Number.isFinite(Number(product.content?.descriptionLength)) && Number(product.content.descriptionLength) < 500);
      const weakSeo = products.filter((product) => Array.isArray(product.content?.seoKeywords) && product.content.seoKeywords.length < 4);
      const lowCtr = campaigns.filter((campaign) => campaign.metrics?.ctr !== null && campaign.metrics?.ctr !== undefined && campaign.metrics.ctr < settings.minCtr);
      const problemCount = new Set([...incomplete, ...weakPhotos, ...weakDescriptions, ...weakSeo].map((product) => `${product.accountId}:${product.sku}`)).size;
      const status = !withContent.length ? "idle" : problemCount || lowCtr.length ? "attention" : "healthy";
      const situation = !withContent.length
        ? `Загружено ${products.length} карточек, но источник не передал изображения, описание, характеристики и поисковую семантику. Точный SEO-аудит сейчас невозможен.`
        : `Контентные поля доступны у ${withContent.length} из ${products.length} карточек. У ${problemCount} карточек найдены конкретные недочёты: мало фото — ${weakPhotos.length}, короткое описание — ${weakDescriptions.length}, узкое покрытие запросов — ${weakSeo.length}. Кампаний с CTR ниже ${settings.minCtr}% — ${lowCtr.length}.`;
      return report(status, situation, [
        { label: "Покрытие контентом", value: `${withContent.length}/${products.length}` }, { label: "Карточек с проблемами", value: problemCount }, { label: "Низкий CTR", value: lowCtr.length }
      ]);
    }
    case "reviews-manager": {
      const reviewSources = (state.connections || []).filter((connection) => connection.enabled && connection.capabilityStatus?.reviews?.state === "ok");
      const unanswered = reviewSources.reduce((total, connection) => total + Number(connection.communications?.unanswered || 0), 0);
      const status = !reviewSources.length ? "idle" : unanswered ? "attention" : "healthy";
      return report(status, reviewSources.length ? `Работают ${reviewSources.length} источника коммуникаций. Без ответа сейчас ${unanswered} отзывов.` : "Источники отзывов и вопросов пока недоступны по текущим ключам или тарифам.", [
        { label: "Источники", value: reviewSources.length }, { label: "Без ответа", value: unanswered }
      ]);
    }
    case "operations-manager": {
      const overdueRisk = activeActions.filter((action) => action.priority === "urgent").length;
      return report(overdueRisk ? "critical" : activeActions.length ? "attention" : "healthy", `${activeActions.length} действий в работе, из них срочных — ${overdueRisk}. ${overdueRisk ? "Нужно начать со срочных задач и зафиксировать результат." : "Срочных эскалаций нет."}`, [
        { label: "Активных задач", value: activeActions.length }, { label: "Срочных", value: overdueRisk }
      ]);
    }
    default:
      return report("idle", "Нет данных для анализа.");
  }
}

export function buildAgentView(state, analysis) {
  const configuration = new Map((state.agents || []).map((agent) => [agent.id, agent]));
  return AGENT_DEFINITIONS.map((definition) => {
    const config = configuration.get(definition.id) || { enabled: false, mode: "approval", lastRunAt: null };
    const liveReport = analyzeAgent(definition.id, analysis, state);
    return {
      ...definition,
      ...config,
      status: config.enabled ? liveReport.status : "offline",
      currentSituation: config.enabled ? liveReport.currentSituation : `Агент отключён. Последний запуск: ${config.lastRunAt ? new Date(config.lastRunAt).toLocaleString("ru-RU") : "не выполнялся"}.`,
      facts: config.enabled ? liveReport.facts : []
    };
  });
}
