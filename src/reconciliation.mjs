import AdmZip from "adm-zip";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const datePattern = /\b(\d{2})\.(\d{2})\.(\d{4})\b/;
const amountPattern = /-?\s?\d[\d\s]*,\d{2}/g;

function amount(value) {
  const normalized = String(value || "").replace(/\s/g, "").replace(",", ".").replace(/[^\d.-]/g, "");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isoMonth(date) { return `${date.slice(6, 10)}-${date.slice(3, 5)}`; }

function classify(description) {
  const value = String(description || "").toLowerCase();
  if (/возврат/.test(value)) return "return";
  if (/реализац|отчет комитенту|отчет о розничных продажах/.test(value)) return "sale";
  if (/поступлен/.test(value)) return "receipt";
  if (/списание с расчетного счета|перечислен/.test(value)) return "payout";
  if (/операция/.test(value)) return "operation";
  return "other";
}

function rowsFromTextItems(items) {
  const rows = [];
  let current = null;
  const finish = () => {
    if (!current?.date) return;
    const numbers = current.amounts.sort((a, b) => a.index - b.index);
    const debit = numbers.filter((item) => item.x < 250).reduce((sum, item) => sum + item.value, 0);
    const credit = numbers.filter((item) => item.x >= 250 && item.x < 298).reduce((sum, item) => sum + item.value, 0);
    rows.push({ date: current.date, month: isoMonth(current.date), description: current.description.trim(), type: classify(current.description), debit: Math.round(debit * 100) / 100, credit: Math.round(credit * 100) / 100 });
  };
  items.forEach((item, index) => {
    const text = String(item.str || "").trim();
    if (!text) return;
    const x = Number(item.transform?.[4] || 0);
    if (/^(Обороты за период|Сальдо конечное|По данным|От Общество|От Бакаев|Генеральный директор)/i.test(text)) {
      finish();
      current = null;
      return;
    }
    const date = text.match(datePattern);
    const startsTransaction = date && x < 30 && text.startsWith(date[0]);
    if (startsTransaction) {
      finish();
      current = { date: `${date[1]}.${date[2]}.${date[3]}`, description: text.slice(date[0].length).trim(), amounts: [] };
      return;
    }
    if (!current) return;
    const matches = text.match(amountPattern) || [];
    matches.forEach((match) => current.amounts.push({ value: amount(match), x, index }));
    if (!matches.length && !/^сальдо|^обороты за период|^конечное сальдо/i.test(text)) current.description += ` ${text}`;
  });
  finish();
  return rows.filter((row) => row.debit || row.credit);
}

function aggregateRows(rows) {
  const byMonth = new Map();
  const add = (month, key, value) => { const item = byMonth.get(month) || { month, debit: 0, credit: 0, sales: 0, returns: 0, receipts: 0, payouts: 0, operations: 0, other: 0, rows: 0 }; item[key] += value; byMonth.set(month, item); };
  for (const row of rows) {
    const item = byMonth.get(row.month) || { month: row.month, debit: 0, credit: 0, sales: 0, returns: 0, receipts: 0, payouts: 0, operations: 0, other: 0, rows: 0 };
    item.debit += row.debit; item.credit += row.credit; item.rows += 1;
    const value = row.debit + row.credit;
    add(row.month, `${row.type}s`, value);
  }
  return [...byMonth.values()].map((item) => Object.fromEntries(Object.entries(item).map(([key, value]) => [key, typeof value === "number" ? Math.round(value * 100) / 100 : value]))).sort((a, b) => a.month.localeCompare(b.month));
}

async function extractPdf(buffer, name) {
  const document = await pdfjs.getDocument({ data: new Uint8Array(buffer), disableWorker: true }).promise;
  const rows = [];
  let rawText = "";
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    rawText += `${content.items.map((item) => item.str).join(" ")}\n`;
    rows.push(...rowsFromTextItems(content.items));
  }
  const period = rawText.match(/с\s+(\d{2}\.\d{2}\.\d{4})г?\.\s+по\s+(\d{2}\.\d{2}\.\d{4})г?\.?/i);
  const openingMatch = rawText.match(/Сальдо начальное[\s\S]{0,100}?(-?\s?[\d\s]+[,.]\d{2})/i);
  const closingMatch = rawText.match(/Сальдо конечное[\s\S]{0,100}?(-?\s?[\d\s]+[,.]\d{2})/i);
  const turnoverMatch = rawText.match(/Обороты за период[\s\S]{0,100}?([\d\s]+[,.]\d{2})[\s\S]{0,30}?([\d\s]+[,.]\d{2})/i);
  return {
    fileName: name, pages: document.numPages, rows, months: aggregateRows(rows),
    period: period ? { from: period[1], to: period[2] } : null,
    openingBalance: openingMatch ? amount(openingMatch[1]) : null,
    closingBalance: closingMatch ? amount(closingMatch[1]) : null,
    turnover: turnoverMatch ? { debit: amount(turnoverMatch[1]), credit: amount(turnoverMatch[2]) } : null,
    sourceType: "pdf"
  };
}

export async function parseReconciliationArchive(buffer, fileName = "акт") {
  const lower = fileName.toLowerCase();
  const documents = [];
  if (lower.endsWith(".zip")) {
    const archive = new AdmZip(buffer);
    for (const entry of archive.getEntries()) {
      if (!entry.isDirectory && entry.entryName.toLowerCase().endsWith(".pdf")) documents.push(await extractPdf(entry.getData(), entry.entryName));
    }
  } else if (lower.endsWith(".pdf")) documents.push(await extractPdf(buffer, fileName));
  else throw new Error("Поддерживаются только PDF и ZIP с PDF-актами.");
  if (!documents.length) throw new Error("В архиве не найден PDF-файл акта.");
  return { documents, sourceType: lower.endsWith(".zip") ? "zip" : "pdf", rows: documents.flatMap((item) => item.rows), months: documents.flatMap((item) => item.months), period: documents.find((item) => item.period)?.period || null };
}

export function compareReconciliationMonths(actMonths = [], financeMonths = []) {
  const finance = new Map(financeMonths.map((item) => [item.month, item]));
  return actMonths.map((act) => {
    const api = finance.get(act.month);
    if (!api) return { month: act.month, act, api: null, status: "api_missing", difference: null };
    const difference = Math.round((Number(act.sales || 0) - Number(api.sales || 0)) * 100) / 100;
    return { month: act.month, act, api, difference, comparedMetric: "sales", status: Math.abs(difference) < 1 ? "matched" : "difference", note: "Сравнены строки реализации акта с продажами reportDetailByPeriod; выплаты и удержания показываются отдельными полями." };
  });
}
