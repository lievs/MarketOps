export function createDemoState() {
  return {
    meta: {
      accountName: "Все кабинеты",
      marketplace: "all",
      periodLabel: "Последние 30 дней",
      periodDays: 30,
      previousPeriodLabel: "Предыдущие 30 дней",
      updatedAt: new Date().toISOString(),
      source: "demo"
    },
    settings: {
      targetDrr: 14,
      minCtr: 2.1,
      maxReturnRate: 16,
      maxStockDays: 90,
      salesDropThreshold: 15
    },
    automation: {
      enabled: true,
      syncIntervalMinutes: 60,
      agentIntervalMinutes: 15,
      externalActionsEnabled: false,
      lastCycleAt: null,
      lastSyncCycleAt: null,
      lastAgentCycleAt: null,
      nextCycleAt: null
    },
    activity: [
      { id: "demo-start", at: new Date().toISOString(), type: "system", status: "success", title: "Система готова", detail: "Демо-кабинеты WB и Ozon загружены, цифровая команда активна." }
    ],
    connections: [
      {
        id: "demo-wb", marketplace: "wildberries", label: "WB · Основной магазин", accountName: "Дом и порядок",
        enabled: true, status: "connected", dataMode: "demo", lastSyncAt: new Date().toISOString(),
        capabilities: ["products", "stocks", "orders", "finance", "advertising", "reviews"],
        communications: { unanswered: 2, recent: [
          { id: "wb-review-1", rating: 2, text: "Полка пришла с царапиной, упаковка была повреждена.", author: "Марина", is_processed: false, date: new Date(Date.now() - 3 * 3600000).toISOString() },
          { id: "wb-review-2", rating: 5, text: "Органайзер удобный, всё поместилось.", author: "Ольга", is_processed: false, date: new Date(Date.now() - 8 * 3600000).toISOString() }
        ] }
      },
      {
        id: "demo-ozon", marketplace: "ozon", label: "Ozon · Основной магазин", accountName: "Дом и порядок",
        enabled: true, status: "connected", dataMode: "demo", lastSyncAt: new Date().toISOString(),
        capabilities: ["products", "stocks", "orders", "finance", "reviews"],
        communications: { unanswered: 1, recent: [
          { id: "oz-review-1", rating: 3, text: "Лампа хорошая, но инструкция слишком короткая.", author: "Игорь", is_processed: false, date: new Date(Date.now() - 5 * 3600000).toISOString() }
        ] }
      }
    ],
    products: [
      {
        marketplace: "wildberries", accountId: "demo-wb",
        sku: "WB-1001", nmId: "205671001", name: "Органайзер для кухни",
        stock: 64, leadTimeDays: 12, safetyStockDays: 7, price: 1890, cost: 710,
        content: { source: "demo", category: "Хранение и порядок", brand: "Home Order", photosCount: 8, hasVideo: true, descriptionLength: 920, characteristicsCount: 15, mainImageScore: 86, seoKeywords: ["органайзер для кухни", "хранение на кухне", "кухонный органайзер", "порядок на столешнице"] },
        current: { orders: 153, sales: 138, revenue: 260820, returns: 9 },
        previous: { orders: 137, sales: 122, revenue: 225700, returns: 7 }
      },
      {
        marketplace: "wildberries", accountId: "demo-wb",
        sku: "WB-1002", nmId: "205671002", name: "Набор контейнеров",
        stock: 18, leadTimeDays: 14, safetyStockDays: 7, price: 2390, cost: 980,
        content: { source: "demo", category: "Хранение и порядок", brand: "Home Order", photosCount: 5, hasVideo: false, descriptionLength: 360, characteristicsCount: 8, mainImageScore: 71, seoKeywords: ["контейнеры для хранения", "набор контейнеров"] },
        current: { orders: 118, sales: 104, revenue: 248560, returns: 8 },
        previous: { orders: 91, sales: 82, revenue: 191880, returns: 6 }
      },
      {
        marketplace: "wildberries", accountId: "demo-wb",
        sku: "WB-1003", nmId: "205671003", name: "Полка настенная",
        stock: 286, leadTimeDays: 18, safetyStockDays: 8, price: 2990, cost: 1360,
        content: { source: "demo", category: "Хранение и порядок", brand: "Loft Room", photosCount: 3, hasVideo: false, descriptionLength: 170, characteristicsCount: 5, mainImageScore: 54, seoKeywords: ["полка настенная"] },
        current: { orders: 44, sales: 37, revenue: 110630, returns: 5 },
        previous: { orders: 61, sales: 53, revenue: 158470, returns: 4 }
      },
      {
        marketplace: "wildberries", accountId: "demo-wb",
        sku: "WB-1004", nmId: "205671004", name: "Светильник LED",
        stock: 41, leadTimeDays: 10, safetyStockDays: 5, price: 1690, cost: 680,
        content: { source: "demo", category: "Освещение", brand: "Lumi Home", photosCount: 6, hasVideo: true, descriptionLength: 540, characteristicsCount: 12, mainImageScore: 74, seoKeywords: ["светильник led", "настольный светильник", "лампа для дома"] },
        current: { orders: 97, sales: 72, revenue: 121680, returns: 21 },
        previous: { orders: 92, sales: 78, revenue: 131820, returns: 12 }
      },
      {
        marketplace: "wildberries", accountId: "demo-wb",
        sku: "WB-1005", nmId: "205671005", name: "Корзина для хранения",
        stock: 133, leadTimeDays: 15, safetyStockDays: 7, price: 1290, cost: 430,
        content: { source: "demo", category: "Хранение и порядок", brand: "Home Order", photosCount: 7, hasVideo: false, descriptionLength: 690, characteristicsCount: 13, mainImageScore: 81, seoKeywords: ["корзина для хранения", "корзина для вещей", "организация хранения"] },
        current: { orders: 86, sales: 79, revenue: 101910, returns: 4 },
        previous: { orders: 71, sales: 66, revenue: 85140, returns: 5 }
      },
      {
        marketplace: "wildberries", accountId: "demo-wb",
        sku: "WB-1006", nmId: "205671006", name: "Стеллаж складной",
        stock: 9, leadTimeDays: 21, safetyStockDays: 10, price: 5690, cost: 2810,
        content: { source: "demo", category: "Хранение и порядок", brand: "Loft Room", photosCount: 4, hasVideo: false, descriptionLength: 430, characteristicsCount: 9, mainImageScore: 68, seoKeywords: ["стеллаж складной", "стеллаж для хранения"] },
        current: { orders: 51, sales: 46, revenue: 261740, returns: 3 },
        previous: { orders: 38, sales: 35, revenue: 199150, returns: 3 }
      },
      {
        marketplace: "ozon", accountId: "demo-ozon", sku: "OZ-2001", productId: "901001", name: "Органайзер для ванной",
        stock: 72, leadTimeDays: 13, safetyStockDays: 7, price: 1790, cost: 680,
        content: { source: "demo", category: "Хранение и порядок", brand: "Bath Space", photosCount: 8, hasVideo: true, descriptionLength: 810, characteristicsCount: 16, mainImageScore: 88, seoKeywords: ["органайзер для ванной", "хранение в ванной", "полка органайзер"] },
        current: { orders: 126, sales: 116, revenue: 207640, returns: 6 },
        previous: { orders: 108, sales: 99, revenue: 177210, returns: 5 }
      },
      {
        marketplace: "ozon", accountId: "demo-ozon", sku: "OZ-2002", productId: "901002", name: "Стеллаж для кухни",
        stock: 14, leadTimeDays: 20, safetyStockDays: 8, price: 4890, cost: 2370,
        content: { source: "demo", category: "Хранение и порядок", brand: "Loft Room", photosCount: 5, hasVideo: true, descriptionLength: 610, characteristicsCount: 11, mainImageScore: 76, seoKeywords: ["стеллаж для кухни", "кухонный стеллаж", "хранение на кухне"] },
        current: { orders: 47, sales: 42, revenue: 205380, returns: 2 },
        previous: { orders: 34, sales: 31, revenue: 151590, returns: 2 }
      },
      {
        marketplace: "ozon", accountId: "demo-ozon", sku: "OZ-2003", productId: "901003", name: "Набор вакуумных пакетов",
        stock: 344, leadTimeDays: 12, safetyStockDays: 7, price: 990, cost: 310,
        content: { source: "demo", category: "Хранение и порядок", brand: "Pack More", photosCount: 3, hasVideo: false, descriptionLength: 240, characteristicsCount: 6, mainImageScore: 59, seoKeywords: ["вакуумные пакеты"] },
        current: { orders: 55, sales: 49, revenue: 48510, returns: 4 },
        previous: { orders: 79, sales: 72, revenue: 71280, returns: 3 }
      },
      {
        marketplace: "ozon", accountId: "demo-ozon", sku: "OZ-2004", productId: "901004", name: "Лампа настольная",
        stock: 83, leadTimeDays: 10, safetyStockDays: 5, price: 2190, cost: 920,
        content: { source: "demo", category: "Освещение", brand: "Lumi Home", photosCount: 7, hasVideo: true, descriptionLength: 760, characteristicsCount: 14, mainImageScore: 84, seoKeywords: ["лампа настольная", "лампа для рабочего стола", "светильник настольный"] },
        current: { orders: 93, sales: 84, revenue: 183960, returns: 7 },
        previous: { orders: 87, sales: 80, revenue: 175200, returns: 6 }
      },
      {
        marketplace: "ozon", accountId: "demo-ozon", sku: "OZ-2005", productId: "901005", name: "Короб для хранения",
        stock: 96, leadTimeDays: 15, safetyStockDays: 7, price: 1490, cost: 520,
        content: { source: "demo", category: "Хранение и порядок", brand: "Home Order", photosCount: 5, hasVideo: false, descriptionLength: 460, characteristicsCount: 10, mainImageScore: 73, seoKeywords: ["короб для хранения", "короб для вещей"] },
        current: { orders: 76, sales: 69, revenue: 102810, returns: 3 },
        previous: { orders: 63, sales: 58, revenue: 86420, returns: 4 }
      }
    ],
    marketResearch: {
      sourceMode: "demo",
      updatedAt: new Date().toISOString(),
      candidates: [
        {
          id: "market-001", marketplace: "wildberries", name: "Органайзер под раковину", category: "Хранение и порядок", keyword: "органайзер под раковину",
          sourceMode: "demo", sourceType: "observed", priceSourceType: "observed", demandSourceType: "estimated", confidence: 72,
          monthlyDemandUnits: 18600, demandGrowthPercent: 24, price: 2190, unitCost: 760, logisticsPerUnit: 145,
          attainableSharePercent: 2.4, targetDrr: 16, commissionRate: 20, returnRiskPercent: 7, launchBudget: 310000,
          sellerCount: 118, medianReviews: 214, topSellerSharePercent: 28, adDensityPercent: 54, seasonality: "стабильная",
          competitors: [
            { name: "Home Space", price: 2290, rating: 4.8, reviews: 1340, estimatedMonthlySales: 1260 },
            { name: "DOMA", price: 1990, rating: 4.7, reviews: 780, estimatedMonthlySales: 910 },
            { name: "NoBrand", price: 1790, rating: 4.5, reviews: 246, estimatedMonthlySales: 530 }
          ]
        },
        {
          id: "market-002", marketplace: "ozon", name: "Складной контейнер с фронтальной дверцей", category: "Контейнеры для хранения", keyword: "контейнер складной с дверцей",
          sourceMode: "demo", sourceType: "observed", priceSourceType: "observed", demandSourceType: "estimated", confidence: 69,
          monthlyDemandUnits: 12300, demandGrowthPercent: 31, price: 2890, unitCost: 1050, logisticsPerUnit: 210,
          attainableSharePercent: 2.1, targetDrr: 17, commissionRate: 19, returnRiskPercent: 8, launchBudget: 420000,
          sellerCount: 76, medianReviews: 168, topSellerSharePercent: 32, adDensityPercent: 61, seasonality: "рост январь–март",
          competitors: [
            { name: "StoreBox", price: 3190, rating: 4.8, reviews: 896, estimatedMonthlySales: 780 },
            { name: "Bino", price: 2790, rating: 4.7, reviews: 420, estimatedMonthlySales: 610 },
            { name: "Уютный дом", price: 2490, rating: 4.6, reviews: 205, estimatedMonthlySales: 380 }
          ]
        },
        {
          id: "market-003", marketplace: "ozon", name: "Беспроводной светильник с датчиком", category: "Освещение", keyword: "светильник с датчиком движения аккумуляторный",
          sourceMode: "demo", sourceType: "estimated", priceSourceType: "observed", demandSourceType: "estimated", confidence: 61,
          monthlyDemandUnits: 26900, demandGrowthPercent: 18, price: 1690, unitCost: 630, logisticsPerUnit: 120,
          attainableSharePercent: 1.7, targetDrr: 19, commissionRate: 21, returnRiskPercent: 15, launchBudget: 360000,
          sellerCount: 242, medianReviews: 540, topSellerSharePercent: 46, adDensityPercent: 73, seasonality: "пик сентябрь–декабрь",
          competitors: [
            { name: "LightPro", price: 1890, rating: 4.7, reviews: 3260, estimatedMonthlySales: 2140 },
            { name: "Lumi", price: 1590, rating: 4.6, reviews: 1870, estimatedMonthlySales: 1460 },
            { name: "SmartHome", price: 1490, rating: 4.4, reviews: 690, estimatedMonthlySales: 740 }
          ]
        },
        {
          id: "market-004", marketplace: "wildberries", name: "Дорожный набор вакуумных пакетов", category: "Товары для путешествий", keyword: "вакуумные пакеты для чемодана",
          sourceMode: "demo", sourceType: "estimated", priceSourceType: "observed", demandSourceType: "estimated", confidence: 58,
          monthlyDemandUnits: 9400, demandGrowthPercent: 42, price: 1290, unitCost: 390, logisticsPerUnit: 95,
          attainableSharePercent: 2.8, targetDrr: 18, commissionRate: 20, returnRiskPercent: 6, launchBudget: 190000,
          sellerCount: 64, medianReviews: 92, topSellerSharePercent: 24, adDensityPercent: 48, seasonality: "пик май–август",
          competitors: [
            { name: "Travel Pack", price: 1390, rating: 4.8, reviews: 510, estimatedMonthlySales: 680 },
            { name: "PackGo", price: 1190, rating: 4.6, reviews: 244, estimatedMonthlySales: 420 },
            { name: "EasyTrip", price: 990, rating: 4.5, reviews: 88, estimatedMonthlySales: 260 }
          ]
        },
        {
          id: "market-005", marketplace: "ozon", name: "Автопоилка для кошек", category: "Товары для животных", keyword: "автопоилка для кошек фонтан",
          sourceMode: "demo", sourceType: "observed", priceSourceType: "observed", demandSourceType: "estimated", confidence: 66,
          monthlyDemandUnits: 15400, demandGrowthPercent: 27, price: 2490, unitCost: 980, logisticsPerUnit: 165,
          attainableSharePercent: 2.2, targetDrr: 17, commissionRate: 20, returnRiskPercent: 9, launchBudget: 390000,
          sellerCount: 82, medianReviews: 190, topSellerSharePercent: 29, adDensityPercent: 56, seasonality: "стабильная",
          competitors: [
            { name: "PetFlow", price: 2690, rating: 4.8, reviews: 920, estimatedMonthlySales: 880 },
            { name: "Kitty Water", price: 2290, rating: 4.7, reviews: 410, estimatedMonthlySales: 570 }
          ]
        }
      ]
    },
    marketHypotheses: [],
    marketProfile: { strategy: "balanced", availableBudget: 450000, targetMarginPercent: 15, maxUnitCost: 1800, maxReturnRiskPercent: 15, maxLaunchBudget: 500000, marketplaces: ["wildberries", "ozon"] },
    marketWatchlist: [],
    campaigns: [
      { marketplace: "wildberries", accountId: "demo-wb", id: "ADV-701", name: "Органайзеры · поиск", sku: "WB-1001", status: "active", spend: 31840, impressions: 142800, clicks: 4355, orders: 62, revenue: 117180 },
      { marketplace: "wildberries", accountId: "demo-wb", id: "ADV-702", name: "Контейнеры · поиск", sku: "WB-1002", status: "active", spend: 29420, impressions: 118400, clicks: 2950, orders: 43, revenue: 102770 },
      { marketplace: "wildberries", accountId: "demo-wb", id: "ADV-703", name: "Полка · автореклама", sku: "WB-1003", status: "active", spend: 24760, impressions: 133700, clicks: 1740, orders: 14, revenue: 41860 },
      { marketplace: "wildberries", accountId: "demo-wb", id: "ADV-704", name: "Светильник · поиск", sku: "WB-1004", status: "active", spend: 19160, impressions: 105600, clicks: 1985, orders: 19, revenue: 32110 },
      { marketplace: "wildberries", accountId: "demo-wb", id: "ADV-705", name: "Корзины · каталог", sku: "WB-1005", status: "paused", spend: 7860, impressions: 41700, clicks: 1040, orders: 21, revenue: 27090 },
      { marketplace: "ozon", accountId: "demo-ozon", id: "OZ-ADV-801", name: "Органайзеры · продвижение", sku: "OZ-2001", status: "active", spend: 22100, impressions: 98400, clicks: 3040, orders: 47, revenue: 84130 },
      { marketplace: "ozon", accountId: "demo-ozon", id: "OZ-ADV-802", name: "Стеллажи · поиск", sku: "OZ-2002", status: "active", spend: 28500, impressions: 84600, clicks: 1870, orders: 16, revenue: 78240 },
      { marketplace: "ozon", accountId: "demo-ozon", id: "OZ-ADV-803", name: "Вакуумные пакеты", sku: "OZ-2003", status: "active", spend: 14600, impressions: 113000, clicks: 1580, orders: 18, revenue: 17820 }
    ],
    actionStatuses: {}
  };
}
