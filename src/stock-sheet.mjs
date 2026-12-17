const cleanHeader = (value) => String(value ?? "").replace(/^\uFEFF/, "").trim();

export function parseCsv(text) {
  const firstLine = String(text).split(/\r?\n/, 1)[0] || "";
  const delimiter = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";" : ",";
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < String(text).length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === '"' && quoted && next === '"') { cell += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === delimiter && !quoted) { row.push(cell.trim()); cell = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = []; cell = "";
    } else cell += char;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  if (rows.length < 2) throw new Error("Google Sheets не вернул строки таблицы.");
  const headers = rows[0].map(cleanHeader);
  return rows.slice(1).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])));
}

const numberValue = (value) => {
  const normalized = String(value ?? "").replace(/\s/g, "").replace("%", "").replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
};

function find(row, ...names) {
  const wanted = names.map((name) => name.toLowerCase());
  const key = Object.keys(row).find((candidate) => wanted.includes(candidate.toLowerCase()));
  return key ? row[key] : "";
}

export function normalizeStockRows(rows) {
  return rows.map((row, index) => ({
    rowNumber: index + 2,
    account: String(find(row, "Кабинет") || "").trim() || null,
    sku: String(find(row, "Артикул продавца") || "").trim() || null,
    name: String(find(row, "Наименование") || "").trim() || null,
    barcode: String(find(row, "Баркод") || "").trim() || null,
    key: String(find(row, "Ключ") || "").trim() || null,
    ordersLastWeek: numberValue(find(row, "Заказов за прош. неделю")),
    ordersPreviousWeek: numberValue(find(row, "Заказов за позапрош. неделю")),
    dailySpeedLastWeek: numberValue(find(row, "Скор. шт./д. за прош. неделю")),
    calculatedDailySpeed: numberValue(find(row, "Скорость заказов в расчёте, шт./д.")),
    buyoutRate: numberValue(find(row, "% выкупа (WB)")),
    inProduction: numberValue(find(row, "В производстве")),
    readyToShip: numberValue(find(row, "Готов к отгрузке")),
    monthlyPlan: numberValue(find(row, "План продаж на месяц")),
    requiredOnWb: numberValue(find(row, "Нужно на WB на горизонт")),
    wbStock: numberValue(find(row, "Остаток на WB РФ, всего")),
    inTransit: numberValue(find(row, "В пути на WB, всего")),
    needToDeliver: numberValue(find(row, "Нужно довезти на WB")),
    shipNow: numberValue(find(row, "К отгрузке сейчас")),
    needToProduce: numberValue(find(row, "Нужно произвести")),
    status: String(find(row, "Статус") || "").trim() || null,
    cfo: numberValue(find(row, "ЦФО")),
    ufo: numberValue(find(row, "УФО")),
    sfo: numberValue(find(row, "СФО")),
    dfo: numberValue(find(row, "ДФО")),
    pfo: numberValue(find(row, "ПФО"))
  })).filter((row) => row.sku || row.name || row.barcode);
}

export function googleSheetCsvUrl(input) {
  const url = new URL(String(input));
  const match = url.pathname.match(/\/spreadsheets\/d\/([^/]+)/);
  if (!match) throw new Error("Укажите ссылку Google Sheets вида docs.google.com/spreadsheets/d/…");
  const gid = url.searchParams.get("gid") || url.hash.match(/gid=(\d+)/)?.[1] || "0";
  return `https://docs.google.com/spreadsheets/d/${match[1]}/export?format=csv&gid=${encodeURIComponent(gid)}`;
}

export async function fetchStockSheet(input) {
  const csvUrl = googleSheetCsvUrl(input);
  const response = await fetch(csvUrl, { signal: AbortSignal.timeout(30_000), headers: { Accept: "text/csv" } });
  if (!response.ok) throw new Error(`Google Sheets вернул HTTP ${response.status}. Проверьте доступ по ссылке.`);
  const rows = normalizeStockRows(parseCsv(await response.text()));
  if (!rows.length) throw new Error("В выбранном листе нет строк с артикулами.");
  return { sourceUrl: input, csvUrl, syncedAt: new Date().toISOString(), rows, rowCount: rows.length };
}
