const aliases = {
  sku: ["sku", "артикул продавца", "артикул", "vendorcode"],
  nmId: ["nmid", "nm id", "артикул wb"],
  name: ["name", "название", "товар"],
  stock: ["stock", "остаток", "остатки"],
  price: ["price", "цена"],
  cost: ["cost", "себестоимость"],
  orders: ["orders", "заказы", "заказано"],
  ordersRevenue: ["ordersrevenue", "orders revenue", "заказы, ₽", "сумма заказов"],
  sales: ["sales", "продажи", "продано"],
  revenue: ["revenue", "выручка", "сумма продаж"],
  returns: ["returns", "возвраты"],
  previousSales: ["previoussales", "предыдущие продажи", "продажи прошлый период"],
  previousRevenue: ["previousrevenue", "предыдущая выручка", "выручка прошлый период"],
  leadTimeDays: ["leadtimedays", "срок поставки", "срок поставки дней"],
  safetyStockDays: ["safetystockdays", "страховой запас", "страховой запас дней"],
  category: ["category", "категория", "предмет"],
  brand: ["brand", "бренд"],
  photosCount: ["photoscount", "фото", "количество фото"],
  hasVideo: ["hasvideo", "видео", "есть видео"],
  descriptionLength: ["descriptionlength", "длина описания", "символов в описании"],
  characteristicsCount: ["characteristicscount", "характеристики", "количество характеристик"],
  mainImageScore: ["mainimagescore", "оценка главного фото", "индекс главного фото"],
  seoKeywords: ["seokeywords", "seo ключи", "поисковые запросы", "ключевые слова"]
};

const normalizeKey = (value) => String(value ?? "").trim().toLowerCase().replace(/[_-]/g, " ").replace(/\s+/g, " ");

function findValue(row, field) {
  const normalized = new Map(Object.entries(row).map(([key, value]) => [normalizeKey(key), value]));
  for (const alias of aliases[field]) {
    if (normalized.has(normalizeKey(alias))) return normalized.get(normalizeKey(alias));
  }
  return undefined;
}

function numberValue(value, fallback = 0) {
  if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
  const normalized = String(value ?? "").replace(/\s/g, "").replace(",", ".").replace(/[^0-9.-]/g, "");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function optionalNumber(value) {
  if (value === undefined || value === null || String(value).trim() === "") return undefined;
  return numberValue(value);
}

function reportedNumber(value) {
  const normalized = String(value ?? "").trim().replace(/[\s₽]/g, "").replace(",", ".");
  return normalized !== "" && Number.isFinite(Number(normalized)) ? Number(normalized) : null;
}

function booleanValue(value) {
  if (value === undefined || value === null || String(value).trim() === "") return undefined;
  return /^(1|true|yes|да|есть)$/i.test(String(value).trim());
}

export function importProductRows(rows, existingState, options = {}) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error("Файл не содержит строк данных.");
  const marketplace = options.marketplace === "ozon" ? "ozon" : "wildberries";
  const accountId = options.accountId || `import-${marketplace}`;
  const products = rows.map((row, index) => {
    const sku = String(findValue(row, "sku") ?? "").trim();
    if (!sku) throw new Error(`В строке ${index + 2} отсутствует артикул продавца (sku).`);
    const overviewFacts = Object.fromEntries(["orders", "ordersRevenue", "revenue", "previousRevenue"].map((field) => [
      field, reportedNumber(findValue(row, field))
    ]));
    const content = {
      source: "import",
      category: String(findValue(row, "category") ?? "").trim() || undefined,
      brand: String(findValue(row, "brand") ?? "").trim() || undefined,
      photosCount: optionalNumber(findValue(row, "photosCount")),
      hasVideo: booleanValue(findValue(row, "hasVideo")),
      descriptionLength: optionalNumber(findValue(row, "descriptionLength")),
      characteristicsCount: optionalNumber(findValue(row, "characteristicsCount")),
      mainImageScore: optionalNumber(findValue(row, "mainImageScore")),
      seoKeywords: findValue(row, "seoKeywords") === undefined ? undefined : String(findValue(row, "seoKeywords")).split(/[|,;]/).map((item) => item.trim()).filter(Boolean)
    };
    return {
      marketplace,
      accountId,
      overviewFacts,
      sku,
      nmId: String(findValue(row, "nmId") ?? "").trim(),
      name: String(findValue(row, "name") ?? sku).trim(),
      stock: numberValue(findValue(row, "stock")),
      leadTimeDays: numberValue(findValue(row, "leadTimeDays"), 14),
      safetyStockDays: numberValue(findValue(row, "safetyStockDays"), 7),
      price: numberValue(findValue(row, "price")),
      cost: numberValue(findValue(row, "cost")),
      current: {
        orders: numberValue(findValue(row, "orders")),
        sales: numberValue(findValue(row, "sales")),
        revenue: numberValue(findValue(row, "revenue")),
        returns: numberValue(findValue(row, "returns"))
      },
      previous: {
        orders: 0,
        sales: numberValue(findValue(row, "previousSales")),
        revenue: numberValue(findValue(row, "previousRevenue")),
        returns: 0
      },
      content
    };
  });

  return {
    ...existingState,
    meta: { ...existingState.meta, source: "import", accountName: "Все кабинеты" },
    products: [...(existingState.products || []).filter((product) => product.accountId !== accountId), ...products],
    campaigns: existingState.campaigns || [],
    connections: [
      ...(existingState.connections || []).filter((connection) => connection.id !== accountId),
      {
        id: accountId,
        marketplace,
        label: options.label || `Импорт · ${marketplace === "ozon" ? "Ozon" : "Wildberries"}`,
        accountName: options.label || "Импортированный кабинет",
        enabled: true,
        status: "connected",
        dataMode: "import",
        lastSyncAt: new Date().toISOString(),
        capabilities: ["products", "stocks", "orders", "finance"]
      }
    ],
    actionStatuses: {}
  };
}
