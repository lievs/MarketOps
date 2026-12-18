import hashlib
import io
import re
import subprocess
from datetime import date, datetime
from decimal import Decimal
from zipfile import BadZipFile, ZipFile

from sqlalchemy import select

from .db import Record
from .finance_balance import balance_statement, finance_windows, is_covered
from .finance_load import KIND, queue_months
from .store import put, records

ACT_KIND = "finance_act"
MAX_BYTES = 8 * 1024 * 1024
AMOUNT = re.compile(r"-? *\d(?:\d|[ \u00a0\u202f](?=\d))*,\d{2}")


def extract_act(data):
    if not data or len(data) > MAX_BYTES:
        raise ValueError("Выберите PDF или ZIP до 8 МБ.")
    if data.startswith(b"PK"):
        try:
            with ZipFile(io.BytesIO(data)) as archive:
                sheets = [item for item in archive.infolist() if not item.is_dir() and item.filename.lower().endswith(".pdf")]
                if len(sheets) != 1 or sheets[0].file_size > MAX_BYTES or sheets[0].flag_bits & 1:
                    raise ValueError("ZIP должен содержать один PDF без пароля до 8 МБ.")
                with archive.open(sheets[0]) as stream:
                    data = stream.read(MAX_BYTES + 1)
        except (BadZipFile, RuntimeError, NotImplementedError) as error:
            raise ValueError("Не удалось прочитать ZIP с актом.") from error
    if len(data) > MAX_BYTES or not data.startswith(b"%PDF-"):
        raise ValueError("В файле не найден PDF акта.")
    try:
        data_text = subprocess.run(["pdftotext", "-layout", "-nopgbrk", "-", "-"], input=data,
                                   capture_output=True, timeout=12, check=True).stdout.decode()
    except FileNotFoundError as error:
        raise RuntimeError("На сервере отсутствует pdftotext для чтения актов.") from error
    except (subprocess.SubprocessError, UnicodeError) as error:
        raise ValueError("Не удалось прочитать текст акта. Загрузите PDF с текстовым слоем.") from error
    text = data_text.replace("\u00a0", " ").replace("\u202f", " ").replace("−", "-")
    match = re.search(r"за\s+период\s*:?\s*с\s+(\d{2}\.\d{2}\.\d{4})\s*(?:г\.)?\s*по\s+(\d{2}\.\d{2}\.\d{4})", text, re.I)
    heading = next((line for line in text.splitlines() if "Дебет" in line and "Кредит" in line), "")
    if not match or not heading:
        raise ValueError("В PDF не найдены период и колонки акта сверки WB.")
    credit_col = heading.index("Кредит")
    right_col = heading.find("Дата", credit_col)
    if right_col < 0:
        right_col = len(heading) + 10

    def amounts(line):
        debit, credit = Decimal(0), Decimal(0)
        for amount in AMOUNT.finditer(line[:right_col]):
            value = Decimal(amount.group().replace(" ", "").replace(",", "."))
            if amount.end() <= credit_col:
                debit += value
            else:
                credit += value
        return debit, credit

    totals = {}
    keys = {"сальдо начальное": "opening", "обороты за период": "turnover", "сальдо конечное": "closing"}
    for line in text.splitlines():
        for prefix, key in keys.items():
            if line.strip().casefold().startswith(prefix) and AMOUNT.search(line[:right_col]):
                totals[key] = amounts(line)
    if set(totals) != set(keys.values()):
        raise ValueError("Не удалось определить начальное, конечное сальдо и обороты акта.")
    debit, credit = totals["turnover"]
    opening = totals["opening"][1] - totals["opening"][0]
    closing = totals["closing"][1] - totals["closing"][0]
    if opening + credit - debit != closing:
        raise ValueError("В акте не сошлось контрольное равенство сальдо и оборотов.")
    start, end = (datetime.strptime(value, "%d.%m.%Y").date() for value in match.groups())
    numbers = set(re.findall(r"Отч[её]т о розничных продажах\s*\(\s*(\d+)\s+от", text, re.I))
    return {
        "id": hashlib.sha256(data).hexdigest()[:32],
        "date_from": str(start), "date_to": str(end),
        "opening": str(opening), "closing": str(closing), "debit": str(debit), "credit": str(credit),
        "retail_report_numbers": sorted(numbers),
    }


async def save_act(db, cabinet, payload, filename):
    start, end = (date.fromisoformat(payload[key]) for key in ("date_from", "date_to"))
    jobs = await queue_months(db, cabinet, start, end)
    values = payload | {"filename": filename, "jobs": [job["id"] for job in jobs]}
    return await put(db, cabinet, ACT_KIND, payload["id"], values, day=str(start))


async def reconcile_act(db, cabinet, act):
    start, end = (date.fromisoformat(act[key]) for key in ("date_from", "date_to"))
    jobs = [row.payload for row in await records(db, cabinet, KIND) if row.key in act["jobs"]]
    windows = await finance_windows(db, cabinet)
    complete = is_covered(windows, start, end)
    ledger = await balance_statement(db, cabinet, start, end) if complete else None
    change = ledger["movements"]["change"] if ledger else None
    expected_change = Decimal(act["closing"]) - Decimal(act["opening"])
    retail = set(act["retail_report_numbers"])
    report_id = Record.payload["report_id"].as_string()
    ledger_ids = set(await db.scalars(select(report_id).where(
        Record.cabinet_id == cabinet.id, Record.kind == "wb_finance",
        Record.day.between(str(start), str(end)), report_id.in_(retail),
    ).distinct())) if retail else set()
    return act | {
        "finance_complete": complete, "months": sorted(jobs, key=lambda row: row["date_from"]),
        "act_change": str(expected_change), "api_change": change,
        "difference": str(Decimal(change) - expected_change) if change is not None else None,
        "opening_in_marketops": ledger["opening"]["value"] if ledger and ledger["opening"]["source"] == "confirmed" else None,
        "closing_in_marketops": ledger["closing"]["value"] if ledger and ledger["closing"]["source"] == "confirmed" else None,
        "missing_report_numbers": sorted(retail - ledger_ids) if complete else [],
        "matched_report_numbers": len(ledger_ids), "total_report_numbers": len(retail),
    }
