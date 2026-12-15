import { randomUUID } from "node:crypto";

const aliases = {
  marketplace: ["marketplace", "площадка", "маркетплейс"],
  name: ["name", "товар", "название", "ниша"],
  category: ["category", "категория"],
  keyword: ["keyword", "запрос", "поисковый запрос"],
  monthlyDemandUnits: ["monthlydemandunits", "спрос", "спрос в месяц", "продажи ниши"],
  demandGrowthPercent: ["demandgrowthpercent", "рост спроса", "динамика спроса"],
  price: ["price", "цена", "средняя цена"],
  unitCost: ["unitcost", "себестоимость"],
  logisticsPerUnit: ["logisticsperunit", "логистика"],
  sellerCount: ["sellercount", "продавцы", "количество продавцов"],
  medianReviews: ["medianreviews", "медиана отзывов", "отзывы"],
  topSellerSharePercent: ["topsellersharepercent", "доля лидеров", "концентрация"],
  adDensityPercent: ["addensitypercent", "рекламная плотность", "доля рекламы"],
  returnRiskPercent: ["returnriskpercent", "возвраты", "риск возврата"],
  launchBudget: ["launchbudget", "бюджет запуска"],
  attainableSharePercent: ["attainablesharepercent", "достижимая доля"],
  targetDrr: ["targetdrr", "дрр"],
  confidence: ["confidence", "уверенность"],
  observedAt: ["observedat", "дата наблюдения", "дата"]
};

const normalize = (value) => String(value || "").toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();

function valueFor(row, field) {
  const keys = new Map(Object.keys(row || {}).map((key) => [normalize(key), key]));
  const alias = aliases[field].find((item) => keys.has(normalize(item)));
  return alias ? row[keys.get(normalize(alias))] : undefined;
}

function numberValue(value, fallback = 0) {
  if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
  const parsed = Number(String(value ?? "").replace(/\s/g, "").replace(",", ".").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function marketplaceValue(value) {
  const normalized = normalize(value);
  if (normalized.includes("ozon") || normalized.includes("озон")) return "ozon";
  if (normalized.includes("wildberries") || normalized === "wb" || normalized.includes("вайлдберриз")) return "wildberries";
  return null;
}

export function importMarketRows(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new Error("Файл не содержит рыночных наблюдений.");
  if (rows.length > 5000) throw new Error("За один импорт можно загрузить не более 5000 строк.");
  const observedAt = new Date().toISOString();
  const candidates = rows.map((row, index) => {
    const marketplace = marketplaceValue(valueFor(row, "marketplace"));
    const name = String(valueFor(row, "name") || "").trim();
    const monthlyDemandUnits = numberValue(valueFor(row, "monthlyDemandUnits"));
    const price = numberValue(valueFor(row, "price"));
    if (!marketplace || !name || monthlyDemandUnits <= 0 || price <= 0) throw new Error(`Строка ${index + 2}: нужны площадка, название, спрос и цена.`);
    return {
      id: `market-${randomUUID()}`, marketplace, name, category: String(valueFor(row, "category") || "Без категории").trim(),
      keyword: String(valueFor(row, "keyword") || name).trim(), sourceMode: "external-import", sourceType: "observed",
      priceSourceType: "observed", demandSourceType: "estimated", confidence: Math.min(95, Math.max(30, numberValue(valueFor(row, "confidence"), 68))),
      monthlyDemandUnits, demandGrowthPercent: numberValue(valueFor(row, "demandGrowthPercent")), price,
      unitCost: numberValue(valueFor(row, "unitCost")), logisticsPerUnit: numberValue(valueFor(row, "logisticsPerUnit")),
      attainableSharePercent: numberValue(valueFor(row, "attainableSharePercent"), 2), targetDrr: numberValue(valueFor(row, "targetDrr"), 18),
      returnRiskPercent: numberValue(valueFor(row, "returnRiskPercent"), 8), launchBudget: numberValue(valueFor(row, "launchBudget")),
      sellerCount: numberValue(valueFor(row, "sellerCount")), medianReviews: numberValue(valueFor(row, "medianReviews")),
      topSellerSharePercent: numberValue(valueFor(row, "topSellerSharePercent")), adDensityPercent: numberValue(valueFor(row, "adDensityPercent")),
      seasonality: "требует проверки", competitors: [], history: [], observedAt: String(valueFor(row, "observedAt") || observedAt)
    };
  });
  return candidates;
}
