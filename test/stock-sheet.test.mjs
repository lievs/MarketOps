import test from "node:test";
import assert from "node:assert/strict";
import { googleSheetCsvUrl, normalizeStockRows, parseCsv } from "../src/stock-sheet.mjs";

test("разбирает таблицу поставок Google Sheets с русскими колонками", () => {
  const rows = parseCsv('Кабинет,Артикул продавца,Наименование,"Скорость заказов в расчёте, шт./д.","% выкупа (WB)","Остаток на WB РФ, всего",Статус\nДубовикова,100101,Поло,"1,2",60%,4,Нет продаж\n');
  const normalized = normalizeStockRows(rows);
  assert.equal(normalized[0].sku, "100101");
  assert.equal(normalized[0].calculatedDailySpeed, 1.2);
  assert.equal(normalized[0].buyoutRate, 60);
  assert.equal(normalized[0].wbStock, 4);
  assert.equal(normalized[0].status, "Нет продаж");
});

test("формирует CSV export URL из ссылки листа", () => {
  assert.equal(
    googleSheetCsvUrl("https://docs.google.com/spreadsheets/d/abc123/edit?gid=477161983#gid=477161983"),
    "https://docs.google.com/spreadsheets/d/abc123/export?format=csv&gid=477161983"
  );
});
