from datetime import date
from decimal import Decimal
from io import BytesIO

from sqlalchemy import Numeric, cast, func, select
from xlsxwriter import Workbook

from .db import Record
from .wb_reports import FINANCE_COSTS

OPERATION = func.coalesce(Record.payload["operation"].as_string(), "")
MONEY_COLUMNS = (
    ("gross_revenue", "Реализация"), ("returns", "Возвраты"), ("payout", "К перечислению"),
    ("acquiring", "Эквайринг"), ("logistics", "Логистика"), ("storage", "Хранение"),
    ("acceptance", "Приёмка"), ("penalties", "Штрафы"), ("deductions", "Прочие удержания"),
    ("withholdings", "Всего удержаний"), ("adjustments", "Корректировки"), ("settlement", "Итог"),
)


def finance_scope(cabinet):
    return (Record.cabinet_id == cabinet.id, Record.kind == "wb_finance")


def operation_filters(cabinet, start, end, operation=None, sku=None):
    filters = [*finance_scope(cabinet), Record.day.between(str(start), str(end))]
    if operation is not None:
        filters.append(OPERATION == operation)
    if sku:
        filters.append(Record.subject == sku)
    return filters


def operation_row(row):
    item = row.payload
    withholdings = sum((Decimal(item.get(key) or 0) for key in FINANCE_COSTS), Decimal(0))
    total = Decimal(item.get("payout") or 0) - withholdings + Decimal(item.get("adjustments") or 0)
    return item | {"id": row.key, "withholdings": str(withholdings), "settlement": str(total)}


async def operation_groups(db, filters):
    def amount(key):
        return func.coalesce(cast(Record.payload[key].as_string(), Numeric(28, 6)), 0)

    total = amount("payout") - sum(amount(key) for key in FINANCE_COSTS) + amount("adjustments")
    rows = await db.execute(select(OPERATION, func.count(), func.sum(total)).select_from(Record)
                            .where(*filters).group_by(OPERATION).order_by(OPERATION))
    return [{"operation": key, "count": count, "settlement": str(value or 0)} for key, count, value in rows]


async def operations_xlsx(db, filters, start, end, covered):
    output = BytesIO()
    with Workbook(output, {"constant_memory": True, "strings_to_formulas": False, "strings_to_urls": False}) as workbook:
        header = workbook.add_format({"bold": True, "bg_color": "#EEEAF8"})
        money = workbook.add_format({"num_format": "#,##0.00"})
        date_format = workbook.add_format({"num_format": "dd.mm.yyyy"})
        summary = workbook.add_worksheet("По типам")
        summary.set_column(0, 0, 46)
        summary.set_column(1, 2, 18)
        summary.write_row(0, 0, ["Период", start, end], date_format)
        summary.write_row(1, 0, ["Покрытие WB", "Полное" if covered else "Период загружен не полностью"])
        summary.write_row(2, 0, ["Тип операции", "Операций", "Итог, ₽"], header)
        groups = await operation_groups(db, filters)
        for index, group in enumerate(groups, 3):
            summary.write_row(index, 0, [group["operation"] or "Операция WB", group["count"]])
            summary.write_number(index, 2, Decimal(group["settlement"]), money)
        summary.write_row(len(groups) + 3, 0, ["Всего", sum(group["count"] for group in groups)], header)
        summary.write_number(len(groups) + 3, 2, sum((Decimal(group["settlement"]) for group in groups), Decimal(0)), money)
        summary.freeze_panes(3, 0)

        labels = ["Дата", "Операция", "Артикул WB", "Артикул продавца", "Номер отчёта", "Товар", "ID операции", "Штук, нетто"]
        labels += [label for _, label in MONEY_COLUMNS]

        def details_sheet(number):
            sheet = workbook.add_worksheet("Операции" if number == 1 else f"Операции {number}")
            sheet.set_column(0, len(labels) - 1, 17)
            sheet.set_column(5, 5, 30)
            sheet.write_row(0, 0, labels, header)
            sheet.freeze_panes(1, 2)
            return sheet

        sheet = details_sheet(1)
        row_number = 1
        sheet_number = 1
        rows = await db.stream_scalars(select(Record).where(*filters).order_by(Record.day, Record.key)
                                       .execution_options(yield_per=500))
        async for record in rows:
            if row_number == 1_048_576:
                sheet.autofilter(0, 0, row_number - 1, len(labels) - 1)
                sheet_number += 1
                sheet = details_sheet(sheet_number)
                row_number = 1
            row = operation_row(record)
            sheet.write_datetime(row_number, 0, date.fromisoformat(record.day), date_format)
            columns = ("operation", "sku", "seller_sku", "report_id", "product_name", "id", "units_net")
            sheet.write_row(row_number, 1, [row.get(key) for key in columns])
            for index, (key, _) in enumerate(MONEY_COLUMNS, 8):
                sheet.write_number(row_number, index, Decimal(row.get(key) or 0), money)
            row_number += 1
        sheet.autofilter(0, 0, row_number - 1, len(labels) - 1)
    return output.getvalue()
