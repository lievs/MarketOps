"""API regression tests for a temporary database, with marketplace and Telegram I/O disabled."""

import os
import tempfile
import unittest
from datetime import date, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock, patch
from io import BytesIO
from uuid import uuid4
from zipfile import ZipFile
from xml.etree import ElementTree

from fastapi.testclient import TestClient

directory = tempfile.TemporaryDirectory(prefix="marketops-test-")
os.environ["MARKETOPS_DATA"] = directory.name
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{directory.name}/test.db"
os.environ["MARKETOPS_SCHEDULER"] = "0"
os.environ["MARKETOPS_DEMO"] = "1"

from app.main import app
from app.db import Cabinet, Session, engine
from app.finance_load import run_step
from app.models import AdFact, Campaign, ImportBatch
from app.wb_data import finance_event


class MarketOpsTest(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)
        self.assertEqual(self.client.post("/api/v1/auth/demo", json={}).status_code, 201)
        self.headers = {"X-CSRF-Token": self.client.cookies["marketops_csrf"]}
        cabinet = self.client.get("/api/v1/cabinets").json()["items"][0]
        self.root = f"/api/v1/cabinets/{cabinet['id']}"

    def request(self, method, path, body=None, headers=None, expected=200):
        response = self.client.request(method, self.root + path, json=body, headers=self.headers | (headers or {}))
        self.assertEqual(response.status_code, expected, response.text)
        return response.json() if response.content else None

    def test_reports_have_data_and_missing_dates_remain_null(self):
        pulse = self.request("GET", "/reports/pulse")
        self.assertEqual(pulse["status"], "complete")
        self.assertGreater(float(pulse["totals"]["margin_rub"]["value"]), 0)
        self.assertEqual(len(pulse["categories"]), 3)
        missing = self.request("GET", "/reports/pulse?date=2001-01-01")
        self.assertIsNone(missing["totals"]["ad_spend"]["value"])
        self.assertEqual(missing["status"], "pending")
        for endpoint in ("/reports/pulse/series", "/reports/abc", "/reports/pnl", "/inventory"):
            self.assertTrue(self.request("GET", endpoint)["items"])

    def test_sheet_summary_groups_categories_and_articles_and_keeps_last_success(self):
        from app.sheet_summary import FIELDS, SheetError, parse_summary

        headings = [*FIELDS.values(), "Нужно на WB на горизонт"]
        report = [
            ["Горизонт: 30 дн."], [], headings,
            ["WB", "ART-1", "Рубашка", "101", "wb|123|M", "Хватает", "5", "3", "0", "0", "0", "5"],
            ["WB", "ART-1", "Рубашка", "102", "wb|123|L", "Не хватает товара", "2", "3", "3", "1", "0", "8"],
            ["WB", "ART-2", "Брюки", "103", "wb|124|M", "Нет продаж", "9", "0", "0", "0", "0", "0"],
        ]
        catalog = [
            ["Кабинет", "Артикул продавца", "Баркод", "Предмет", "Ключ товара"],
            ["WB", "ART-1", "101", "Рубашки", "wb|123|M"],
            ["WB", "ART-1", "102", "Рубашки", "wb|123|L"],
            ["WB", "ART-2", "103", "Брюки", "wb|124|M"],
        ]
        self.assertFalse(self.request("GET", "/sheet-summary")["configured"])
        source = "https://docs.google.com/spreadsheets/d/example-spreadsheet-id/edit?gid=477161983#gid=477161983"
        with patch("app.sheet_summary.fetch_summary", AsyncMock(return_value=parse_summary(report, catalog))):
            self.request("PUT", "/sheet-summary", {"url": source})
        groups = self.request("GET", "/sheet-summary")
        self.assertEqual(groups["total"], 3)
        self.assertEqual(groups["horizon"], "Горизонт: 30 дн.")
        self.assertEqual(groups["columns"], headings)
        shirts = next(group for group in groups["categories"] if group["label"] == "Рубашки")
        self.assertEqual(shirts["totals"]["stock"], 7)
        self.assertEqual(shirts["risks"], {"shortage": 1, "excess": 1})
        articles = self.client.get(self.root + "/sheet-summary", params={"category": "Рубашки"}).json()
        self.assertEqual((articles["items"][0]["label"], articles["items"][0]["count"]), ("ART-1", 2))
        variants = self.client.get(self.root + "/sheet-summary", params={"category": "Рубашки", "article": "ART-1"}).json()
        self.assertEqual([row["cells"][3] for row in variants["items"]], ["101", "102"])
        self.assertEqual([row["risk"] for row in variants["items"]], ["excess", "shortage"])
        filtered = self.client.get(self.root + "/sheet-summary", params=[("column_filter", "2:рубаш"),
                                  ("column_filter", "5:не хватает")]).json()
        self.assertEqual(filtered["total"], 1)
        self.assertEqual(filtered["categories"][0]["risks"], {"shortage": 1, "excess": 0})
        articles = self.request("GET", "/sheet-summary?group_by_article=true&column_filter=9:!=0")
        self.assertEqual(articles["total"], 1)
        self.assertEqual(articles["total_articles"], 1)
        self.assertNotIn("categories", articles)
        self.assertEqual(articles["articles"][0]["label"], "ART-1")
        self.assertEqual(articles["articles"][0]["totals"]["ship"], 1)
        variants = self.request("GET", "/sheet-summary?article=ART-1&column_filter=9:!=0")
        self.assertEqual([row["cells"][3] for row in variants["items"]], ["102"])
        zeros = self.request("GET", "/sheet-summary?article=ART-1&column_filter=9:=0")
        self.assertEqual([row["cells"][3] for row in zeros["items"]], ["101"])
        with patch("app.sheet_summary.fetch_summary", AsyncMock(side_effect=SheetError("Ошибка Google"))):
            self.assertEqual(self.request("POST", "/sheet-summary/sync", {})["error"], "Ошибка Google")
        self.assertEqual(self.request("GET", "/sheet-summary")["total"], 3)

    def test_advertising_report_prefers_daily_metrics_over_hourly(self):
        path = "/reports/advertising?days=3"
        initial = self.request("GET", path)
        self.assertEqual(initial["campaign_count"], 6)
        self.assertEqual(initial["campaigns_with_data"], 6)
        self.assertIsNotNone(initial["totals"]["ad_spend"])
        day = self.request("GET", "/reports/pulse")["date"]
        self.request("POST", "/imports", {"ad_facts": [
            {"campaign_id": "RK-2401", "date": day, "hour": 12, "impressions": 17, "clicks": 2,
             "orders_revenue": "300", "spend": "9.50"},
        ]})
        updated = self.request("GET", path)
        self.assertEqual(updated["totals"], initial["totals"])
        self.assertEqual(updated["campaigns"], initial["campaigns"])

    def test_wb_auto_sync_updates_reports_and_keeps_successful_streams(self):
        day = self.request("GET", "/reports/pulse")["date"]
        order = {"date": day, "sku": "123", "type": "order", "amount": "500.00",
                 "name": "Товар", "category": "Одежда"}
        sale = order | {"type": "sale"}
        finance = finance_event({"rrDate": day, "nmId": 123, "subjectName": "Одежда",
                                 "sellerOperName": "Продажа", "reportId": 778, "quantity": 1, "retailAmount": "500",
                                 "forPay": "400", "deliveryService": "25", "paidStorage": "5",
                                 "paymentProcessing": "Перевыставление эквайринга"})
        with patch("app.providers.WildberriesClient.verify", new_callable=AsyncMock):
            created = self.client.post("/api/v1/cabinets", headers=self.headers, json={
                "name": "WB auto test", "marketplace": "wildberries", "credentials": {"wb_token": "fixture"},
            })
        self.assertEqual(created.status_code, 201, created.text)
        self.root = f"/api/v1/cabinets/{created.json()['id']}"
        from app.providers import ProviderError
        from contextlib import ExitStack
        with ExitStack() as mocks:
            mocks.enter_context(patch("app.providers.WildberriesClient.seller_id", AsyncMock(return_value="fixture-seller")))
            batch = ImportBatch(campaigns=[Campaign(id="adv-1", name="Реклама", status="active")],
                                ad_facts=[AdFact(campaign_id="adv-1", date=day, impressions=10, clicks=1,
                                                 orders_revenue="500", spend="50", sku_spend={"123": "50"})])
            mocks.enter_context(patch("app.providers.WildberriesClient.fetch", AsyncMock(return_value=batch)))
            mocks.enter_context(patch("app.providers.WildberriesClient.fetch_bids", AsyncMock(return_value=[
                Campaign(id="adv-1", name="Реклама", status="active", bid_min="12", bid_max="18", bid_unit="cpm"),
            ])))
            mocks.enter_context(patch("app.wb_data.fetch_events", AsyncMock(side_effect=[{"ord-1": order}, {"sale-1": sale}])))
            mocks.enter_context(patch("app.wb_data.fetch_finance", AsyncMock(return_value={"1": finance})))
            mocks.enter_context(patch("app.wb_data.fetch_balance", AsyncMock(return_value={
                "currency": "RUB", "current": "2000", "for_withdraw": "1700",
                "observed_at": f"{day}T12:00:00+00:00",
            })))
            mocks.enter_context(patch("app.wb_data.fetch_cards", AsyncMock(return_value={"123": {"name": "Товар", "category": "Одежда"}})))
            mocks.enter_context(patch("app.wb_data.fetch_prices", AsyncMock(return_value={"123": {"price": "500"}})))
            mocks.enter_context(patch("app.wb_data.fetch_stocks", AsyncMock(return_value={
                "123": {"stock_wb": 11, "in_way_to_client": 4, "in_way_from_client": 2},
            })))
            mocks.enter_context(patch("app.wb_data.fetch_buyout", AsyncMock(return_value={"123": 50})))
            mocks.enter_context(patch("app.wb_data.fetch_funnel", AsyncMock(side_effect=ProviderError("invalid_credentials"))))
            self.request("POST", "/sync-runs", {})
        streams = self.request("GET", "/sync-status")["stream_statuses"]
        self.assertEqual(streams["sales"]["count"], 1)
        self.assertEqual(streams["funnel"]["error"], "invalid_credentials")
        report = self.request("GET", "/reports/pulse")
        self.assertEqual(report["totals"]["orders_revenue"]["value"], "500.00")
        self.assertEqual(report["totals"]["sales_units"]["value"], "1.00")
        self.assertEqual(report["categories"][0]["metrics"]["drr_orders_pct"]["value"], "10.00")
        self.assertEqual(report["totals"]["margin_rub"]["value"], "370.00")
        self.assertEqual(report["totals"]["margin_pct"]["value"], "74.00")
        self.assertEqual(report["source_issues"], {"carts": "invalid_credentials"})
        inventory = self.request("GET", "/inventory")["items"][0]
        self.assertEqual(inventory["stock"], 11)
        self.assertEqual(inventory["effective_stock"], "15.00")
        self.assertEqual(inventory["coverage_days"], "210.00")
        self.assertTrue(inventory["is_excess"])
        self.assertEqual(self.request("GET", "/campaigns")["items"][0]["bid_max"], "18")
        ledger = self.request("GET", "/reports/pnl")["items"][0]
        self.assertEqual(ledger["metrics"]["settlement"], "370.00")
        self.assertEqual(ledger["metrics"]["margin_rub"], "370.00")
        self.request("PUT", "/inventory/123/policy", {"unit_cost": "100"})
        self.assertEqual(self.request("GET", "/reports/pnl")["items"][0]["metrics"]["margin_rub"], "370.00")
        operations = self.request("GET", f"/finance-operations?date_from={day}&date_to={day}&sku=123")
        self.assertEqual(operations["total"], 1)
        self.assertEqual(operations["operations"], ["Продажа"])
        self.assertEqual(operations["items"][0]["report_id"], "778")
        self.assertEqual(operations["items"][0]["payment_processing"], "Перевыставление эквайринга")
        self.assertEqual(operations["items"][0]["settlement"], "370")
        grouped = self.request("GET", f"/finance-operations?date_from={day}&date_to={day}&grouped=true")
        self.assertEqual(grouped["items"], [])
        self.assertEqual(grouped["groups"][0]["operation"], "Продажа")
        self.assertEqual(grouped["groups"][0]["count"], 1)
        self.assertEqual(float(grouped["groups"][0]["settlement"]), 370)
        report_file = self.client.get(f"{self.root}/finance-operations/export.xlsx?date_from={day}&date_to={day}&sku=123")
        self.assertEqual(report_file.status_code, 200)
        self.assertIn(".xlsx", report_file.headers["content-disposition"])
        with ZipFile(BytesIO(report_file.content)) as workbook:
            ns = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
            details = ElementTree.fromstring(workbook.read("xl/worksheets/sheet2.xml"))
            self.assertEqual(details.findtext(".//x:c[@r='T2']/x:v", namespaces=ns), "370")
            summary = ElementTree.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
            self.assertEqual(float(summary.findtext(".//x:c[@r='C4']/x:v", namespaces=ns)), 370)
        self.assertEqual(self.request("GET", "/finance-operations?sku=124")["total"], 0)
        statement_url = f"/finance-balance?date_from={day}&date_to={day}"
        balance = self.request("GET", statement_url)
        self.assertIsNone(balance["opening"]["value"])
        self.assertIsNone(balance["closing"]["value"])
        self.assertIsNone(balance["movements"]["payouts"])
        self.assertEqual(balance["current_wb"]["current"], "2000")
        self.assertEqual(balance["movements"]["change"], "370.00")
        self.request("PUT", "/finance-balance/opening", {"date": day, "amount": "1000"})
        self.request("PUT", "/finance-balance/payout", {"date": day, "amount": "120"})
        balance = self.request("GET", statement_url)
        self.assertEqual(balance["opening"]["value"], "1000.00")
        self.assertEqual(balance["closing"]["value"], "1250.00")
        self.assertEqual(balance["closing"]["source"], "calculated")
        self.assertEqual(balance["movements"]["payouts"], "-120.00")
        next_day = str(date.fromisoformat(day) + timedelta(days=1))
        self.request("PUT", "/finance-balance/opening", {"date": next_day, "amount": "1260"})
        balance = self.request("GET", statement_url)
        self.assertEqual(balance["closing"]["source"], "confirmed")
        self.assertEqual(balance["reconciliation_difference"], "10.00")
        earlier = str(date.fromisoformat(day) - timedelta(days=1))
        balance = self.request("GET", f"/finance-balance?date_from={earlier}&date_to={day}")
        self.assertEqual(balance["opening"]["source"], "calculated")
        self.assertEqual(balance["opening"]["value"], "1000.00")
        self.assertEqual(self.request("GET", "/reports/pnl?date_from=2000-01-01&date_to=2000-01-02")["items"], [])

    def test_finance_load_reports_failure_and_resumes_the_same_period(self):
        from app.providers import ProviderError

        with patch("app.providers.WildberriesClient.verify", new_callable=AsyncMock):
            created = self.client.post("/api/v1/cabinets", headers=self.headers, json={
                "name": "WB queue test", "marketplace": "wildberries", "credentials": {"wb_token": "fixture"},
            })
        self.assertEqual(created.status_code, 201)
        cabinet_id = created.json()["id"]
        self.root = f"/api/v1/cabinets/{cabinet_id}"
        end = date.fromisoformat(self.request("GET", "/reports/pulse")["date"])
        year = end.year if end.month >= 2 else end.year - 1
        start, end = date(year, 1, 1), date(year, 1, 31)
        path = f"/finance-operations/sync?date_from={start}&date_to={end}"
        job = self.request("POST", path, {}, expected=202)["items"][0]
        self.assertEqual(job["total_days"], 31)
        self.assertEqual(self.request("POST", path, {}, expected=202)["items"][0]["id"], job["id"])
        self.assertEqual(job["status"], "queued")
        with patch("app.finance_load.MIN_INTERVAL", timedelta(0)), patch(
            "app.finance_load.fetch_finance",
            AsyncMock(side_effect=[
                ProviderError("invalid_credentials"), {},
                {"778": finance_event({"rrDate": str(end), "sellerOperName": "Хранение",
                                       "reportId": 778, "paidStorage": "1.25"})},
            ]),
        ):
            self.client.portal.call(run_step, cabinet_id, job["id"])
            failed = self.request("GET", "/finance-operations/loads")["items"][0]
            self.assertEqual((failed["status"], failed["error_code"], failed["next_date"]), ("failed", "invalid_credentials", str(start)))
            self.request("POST", f"/finance-operations/loads/{job['id']}/retry", {}, expected=202)
            self.client.portal.call(run_step, cabinet_id, job["id"])
            waiting = self.request("GET", "/finance-operations/loads")["items"][0]
            self.assertEqual((waiting["done_days"], waiting["next_date"]), (30, str(end)))
            self.client.portal.call(run_step, cabinet_id, job["id"])
            complete = self.request("GET", "/finance-operations/loads")["items"][0]
        self.assertEqual((complete["status"], complete["done_days"], complete["rows_received"]), ("complete", 31, 1))
        statement = self.request("GET", f"/finance-balance?date_from={start}&date_to={end}")
        self.assertTrue(statement["finance_complete"])
        self.assertEqual(statement["movements"]["withholdings"], "-1.25")

        act = {"id": "act-fixture", "date_from": str(start + timedelta(days=1)),
               "date_to": str(end + timedelta(days=1)), "opening": "0", "closing": "0",
               "debit": "0", "credit": "0", "retail_report_numbers": ["778"]}
        with patch("app.main.extract_act", return_value=act):
            for _ in range(2):
                uploaded = self.client.post(self.root + "/finance-acts?filename=act.pdf",
                                            headers=self.headers, content=b"%PDF-fixture")
                self.assertEqual(uploaded.status_code, 201, uploaded.text)
        self.assertEqual(len(self.request("GET", "/finance-acts")["items"]), 1)
        comparison = self.request("GET", "/finance-acts/act-fixture")
        january, february = comparison["months"]
        self.assertTrue(january["already_loaded"])
        self.assertEqual(january["done_days"], 30)
        self.assertEqual(february["status"], "queued")
        self.assertIsNone(comparison["difference"])
        with patch("app.finance_load.MIN_INTERVAL", timedelta(0)), patch(
            "app.finance_load.fetch_finance", AsyncMock(return_value={})
        ) as fetch:
            self.client.portal.call(run_step, cabinet_id, february["id"])
            day = end + timedelta(days=1)
            self.assertEqual(fetch.await_args.args[1:], (day, day))
        comparison = self.request("GET", "/finance-acts/act-fixture")
        self.assertTrue(comparison["finance_complete"])
        self.assertEqual(comparison["difference"], "-1.25")
        self.assertEqual(comparison["matched_report_numbers"], 1)

    def test_wb_summary_uses_price_with_disc_after_returns_and_financial_margin(self):
        from app.analytics import clock
        from app.store import put
        from app.wb_data import fetch_funnel, import_stream

        with patch("app.providers.WildberriesClient.verify", new_callable=AsyncMock):
            created = self.client.post("/api/v1/cabinets", headers=self.headers, json={
                "name": "WB funnel test", "marketplace": "wildberries", "credentials": {"wb_token": "fixture"},
            })
        self.assertEqual(created.status_code, 201)
        cabinet_id = created.json()["id"]
        self.root = f"/api/v1/cabinets/{cabinet_id}"
        async def seed_funnel(metrics=None):
            async with Session.begin() as db:
                cabinet = await db.get(Cabinet, cabinet_id)
                today = clock(cabinet).date()
                day = str(today - timedelta(days=1))
                await put(db, cabinet, "wb_sync", "funnel", {"error": None})
                await put(db, cabinet, "wb_sync", "orders", {"coverage_from": day, "coverage_to": day})
                await put(db, cabinet, "wb_sync", "sales", {
                    "coverage_from": str(today - timedelta(days=2)), "coverage_to": day,
                })
                await put(db, cabinet, "wb_orders", "order-fixture", {"type": "order", "amount": "500"},
                          day=day, subject="different-sku")
                for index in range(3):
                    await put(db, cabinet, "wb_sales", f"sale-fixture-{index}", {"type": "sale", "amount": "150"},
                              day=day, subject="101")
                await put(db, cabinet, "wb_sales", "return-fixture", {"type": "return", "amount": "60"},
                          day=day, subject="101")
                if metrics is None:
                    await put(db, cabinet, "wb_funnel", f"{day}:101", {"carts": 7}, day=day, subject="101")
                    await put(db, cabinet, "wb_funnel_day", day, {"count": 1}, day=day)
                else:
                    await import_stream(db, cabinet, "funnel", metrics, today)

        self.client.portal.call(seed_funnel)
        report = self.request("GET", "/reports/pulse")
        self.assertEqual(report["totals"]["carts"]["value"], "7.00")
        self.assertNotIn("carts", report["source_issues"])
        self.assertEqual(report["orders_source"], "operational")
        self.assertEqual(report["totals"]["orders_units"]["value"], "1.00")
        with patch("app.wb_data.funnel_rows", AsyncMock(return_value=[{
            "product": {"nmId": 101, "title": "Товар", "subjectName": "Одежда"},
            "statistic": {"selected": {"cartCount": 7, "orderCount": 246, "orderSum": 902559, "buyoutCount": 0}},
        }])):
            metrics = self.client.portal.call(fetch_funnel, None, date.fromisoformat(report["date"]))
        self.client.portal.call(seed_funnel, metrics)
        report = self.request("GET", "/reports/pulse")
        self.assertEqual(report["orders_source"], "funnel")
        self.assertEqual(report["totals"]["orders_units"]["value"], "246.00")
        self.assertEqual(report["totals"]["orders_revenue"]["value"], "902559.00")
        self.assertIsNone(report["totals"]["sales_units"]["value"])
        self.assertEqual(report["totals"]["sales_revenue"]["value"], "390.00")
        self.assertIn("margin_rub", report["source_issues"])
        self.assertEqual(report["totals"]["carts"]["value"], "7.00")

        day = date.fromisoformat(report["date"])
        async def seed_finance():
            async with Session.begin() as db:
                cabinet = await db.get(Cabinet, cabinet_id)
                line = {"rrDate": str(day), "nmId": 101, "subjectName": "Одежда"}
                events = {"1": finance_event(line | {"sellerOperName": "Продажа", "quantity": 3,
                                                      "retailAmount": "500", "forPay": "400"}),
                          "2": finance_event(line | {"sellerOperName": "Возврат", "quantity": 1,
                                                      "retailAmount": "75", "forPay": "60"}),
                          "3": finance_event(line | {"sellerOperName": "Логистика", "deliveryService": "15"})}
                await import_stream(db, cabinet, "finance", events, day + timedelta(days=1))
                await put(db, cabinet, "wb_finance_window", "fixture", {
                    "coverage_from": str(day - timedelta(days=1)), "coverage_to": str(day),
                })
                await put(db, cabinet, "product", "101", {"category": "Одежда", "name": "Товар"})
                await put(db, cabinet, "ad_fact", "ads-fixture", {
                    "hour": None, "spend": "50", "sku_spend": {"101": "50"},
                }, day=str(day), subject="campaign")

        self.client.portal.call(seed_finance)
        report = self.request("GET", "/reports/pulse")
        expected = {"sales_units": "2.00", "sales_revenue": "390.00", "returns": "75.00",
                    "net_revenue": "425.00", "margin_rub": "325.00", "margin_pct": "76.47", "drr_sales_pct": "12.82"}
        category = next(item for item in report["categories"] if item["category_id"] == "Одежда")
        for key, value in expected.items():
            self.assertEqual(report["totals"][key]["value"], value)
            self.assertEqual(category["metrics"][key]["value"], value)
        self.assertEqual(report["totals"]["sales_revenue"]["previous_value"], "0.00")
        chart = self.request("GET", f"/reports/pulse/series?date_from={day}&date_to={day}")["items"][0]
        self.assertEqual({key: chart["metrics"][key] for key in expected}, expected)

        earlier = day - timedelta(days=1)

        async def seed_earlier_day():
            async with Session.begin() as db:
                cabinet = await db.get(Cabinet, cabinet_id)
                await put(db, cabinet, "wb_sales", "earlier-sale", {"type": "sale", "amount": "100"},
                          day=str(earlier), subject="101")
                await put(db, cabinet, "ad_fact", "earlier-ad", {
                    "hour": None, "spend": "100", "sku_spend": {"101": "100"},
                }, day=str(earlier), subject="campaign")
                event = finance_event({"rrDate": str(earlier), "nmId": 101, "subjectName": "Одежда",
                                       "sellerOperName": "Продажа", "quantity": 1,
                                       "retailAmount": "1000", "forPay": "500"})
                await import_stream(db, cabinet, "finance", {"earlier-finance": event}, day + timedelta(days=1))

        self.client.portal.call(seed_earlier_day)
        interval = self.request("GET", f"/reports/pulse?date_from={earlier}&date_to={day}")
        self.assertEqual((interval["date_from"], interval["date_to"]), (str(earlier), str(day)))
        self.assertEqual(interval["comparison_from"], str(earlier - timedelta(days=2)))
        self.assertEqual(interval["comparison_to"], str(earlier - timedelta(days=1)))
        self.assertEqual(interval["days_with_data"], 2)
        clothing = next(item["metrics"] for item in interval["categories"] if item["category_id"] == "Одежда")
        for key, value in {"sales_units": "3.00", "sales_revenue": "490.00", "margin_rub": "825.00",
                           "margin_pct": "57.89", "drr_sales_pct": "30.61"}.items():
            self.assertEqual(interval["totals"][key]["value"], value)
            self.assertEqual(clothing[key]["value"], value)
        self.request("GET", f"/reports/pulse?date_from={day}&date_to={earlier}", expected=422)

    def test_notification_builder_controls_digest_and_alerts(self):
        body = {"digest_enabled": True, "metrics": ["orders_units"], "include_delta": True, "events": []}
        settings = self.request("PUT", "/notification-preferences", body)
        self.assertEqual(settings["settings"], body)
        self.assertIn("Заказы, шт.", settings["preview"])
        self.assertRegex(settings["preview"], r"\([+−-]?\d+(?:,\d+)?%\)")
        self.assertNotIn("к предыдущему дню", settings["preview"])
        self.assertNotIn("Расход на рекламу", settings["preview"])
        self.assertEqual(self.request("POST", "/notification-preferences/preview", body)["preview"], settings["preview"])
        self.assertEqual(self.request("GET", "/notifications")["items"], [])
        with patch("app.main.telegram_read", AsyncMock(return_value={"id": 1234})):
            self.request("PUT", "/telegram", {"bot_token": "123456789:" + "a" * 35,
                                             "chat_id": "1234", "digest_time": "00:00"})
        with patch("app.main.telegram", AsyncMock(return_value="sent")) as send:
            self.assertEqual(self.request("POST", "/telegram/test", {}), {"status": "sent"})
            self.assertEqual(send.await_args.args[2], "Тест уведомлений\n" + settings["preview"])
        draft = body | {"metrics": ["carts"], "events": ["overstock"]}
        stock = {"sku": "A101", "name": "Товар", "is_excess": True, "coverage_days": "75"}
        with patch("app.automation.inventory", AsyncMock(return_value=[stock, stock | {
            "sku": "A102", "coverage_days": None,
        }])), patch("app.main.telegram", AsyncMock(return_value="sent")) as send:
            self.assertEqual(self.request("POST", "/telegram/test", {"settings": draft}), {"status": "sent"})
            sent = [call.args[2] for call in send.await_args_list]
            self.assertEqual(len(sent), 2)
            self.assertIn("Корзины:", sent[0])
            self.assertNotIn("Заказы, шт.", sent[0])
            self.assertIn("Избыток товара:\nТовар (A101) — 75 дн.", sent[1])
            self.assertNotIn("A102", sent[1])
        self.assertEqual(self.request("GET", "/notification-preferences")["settings"], body)
        self.assertEqual(self.request("GET", "/notifications")["items"], [])
        self.request("POST", "/sync-runs", {})
        notices = self.request("GET", "/notifications")["items"]
        digests = [row for row in notices if row["event"] == "digest"]
        self.assertEqual(len(digests), 1)
        self.assertEqual(digests[0]["text"], settings["preview"])
        self.assertEqual(digests[0]["status"], "queued")
        link = self.request("POST", "/inventory/A101/competitors",
                            {"marketplace": "ozon", "external_sku": "1234567"}, expected=201)
        route = f"/competitors/{link['id']}/samples"
        self.request("POST", route, {"price": "100"}, expected=201)
        self.request("POST", route, {"price": "125"}, expected=201)
        self.assertFalse(any(row["event"] == "competitor_price" for row in self.request("GET", "/notifications")["items"]))

    def test_today_digest_is_queued_after_telegram_is_connected(self):
        cabinet_id = self.root.rsplit("/", 1)[-1]

        async def set_schedule():
            async with Session.begin() as db:
                cabinet = await db.get(Cabinet, cabinet_id)
                cabinet.digest_time = "00:00"

        self.client.portal.call(set_schedule)
        self.request("POST", "/sync-runs", {})
        original = next(row for row in self.request("GET", "/notifications")["items"] if row["event"] == "digest")
        self.assertEqual(original["status"], "unconfigured")
        with patch("app.main.telegram_read", AsyncMock(return_value={"id": 1234})):
            self.request("PUT", "/telegram", {"bot_token": "123456789:" + "a" * 35, "chat_id": "1234"})
        self.request("POST", "/sync-runs", {})
        pending = [row for row in self.request("GET", "/notifications")["items"] if row["event"] == "digest"]
        self.assertEqual([(row["id"], row["status"], row["chat_id"]) for row in pending], [(original["id"], "queued", "1234")])
        from app.main import deliver
        with patch("app.main.telegram", AsyncMock(return_value="sent")) as send:
            self.client.portal.call(deliver, cabinet_id)
            self.request("POST", "/sync-runs", {})
            self.client.portal.call(deliver, cabinet_id)
            self.assertEqual(sum(call.args[2] == pending[0]["text"] for call in send.await_args_list), 1)

    def test_telegram_relay_routes_reads_and_sends_without_direct_access(self):
        import json
        import httpx
        from app.providers import telegram, telegram_read

        requests = []

        def relay(request):
            self.assertEqual(str(request.url), "https://relay.example/telegram")
            self.assertEqual(request.headers["Authorization"], "Bearer " + "k" * 64)
            body = json.loads(request.content)
            self.assertEqual(body["bot_token"], "fixture")
            requests.append(body["method"])
            return httpx.Response(200, json={"ok": True, "result": {"id": 42}})

        client_type = httpx.AsyncClient
        with patch.dict(os.environ, {
            "MARKETOPS_TELEGRAM_RELAY_URL": "https://relay.example/telegram",
            "MARKETOPS_TELEGRAM_RELAY_SECRET": "k" * 64,
        }), patch("app.providers.httpx.AsyncClient", side_effect=lambda **kwargs: client_type(
            transport=httpx.MockTransport(relay), **kwargs,
        )):
            self.assertEqual(self.client.portal.call(telegram, "fixture", "42", "test"), "sent")
            self.assertEqual(self.client.portal.call(telegram_read, "fixture", "getChat"), {"id": 42})
        self.assertEqual(requests, ["sendMessage", "getChat"])

    def test_notification_reads_remain_available_with_a_sqlite_writer(self):
        async def hold_writer():
            connection = await engine.connect()
            await connection.exec_driver_sql("BEGIN EXCLUSIVE")
            return connection

        writer = self.client.portal.call(hold_writer)
        self.addCleanup(self.client.portal.call, writer.close)
        self.assertTrue(self.request("GET", "/notification-preferences")["preview"])
        self.assertIsInstance(self.request("GET", "/notifications")["items"], list)

    def test_daily_alerts_follow_digest_and_excess_changes_notify_once(self):
        from app.main import deliver

        self.request("PUT", "/notification-preferences", {
            "digest_enabled": True, "metrics": ["orders_units"], "events": ["overstock"],
        })
        with patch("app.main.telegram_read", AsyncMock(return_value={"id": 1234})):
            self.request("PUT", "/telegram", {"bot_token": "123456789:" + "a" * 35,
                                             "chat_id": "1234", "digest_time": "00:00"})
        stock = {"sku": "A101", "name": "Товар", "stock": 50, "status": "overstock", "policy": {},
                 "price": "100", "is_excess": True, "coverage_days": "75",
                 "sales_per_day": "1", "effective_stock": "75"}
        no_sales = {"status": "no_sales", "sales_per_day": "0", "coverage_days": None}
        items = [stock, stock | {"sku": "A103", "name": "Без продаж"} | no_sales]
        cabinet_id = self.root.rsplit("/", 1)[-1]
        with patch("app.automation.inventory", AsyncMock(return_value=items)), patch(
            "app.main.telegram", AsyncMock(return_value="sent")
        ) as send:
            self.request("POST", "/sync-runs", {})
            self.client.portal.call(deliver, cabinet_id)
            self.assertEqual(send.await_count, 2)
            self.assertIn("Рука на пульсе", send.await_args_list[0].args[2])
            self.assertIn("Избыток товара:\nТовар (A101) — 75 дн.", send.await_args_list[1].args[2])
            self.assertNotIn("A103", send.await_args_list[1].args[2])
            self.request("POST", "/sync-runs", {})
            self.client.portal.call(deliver, cabinet_id)
            self.assertEqual(send.await_count, 2)
            stock.update(status="ok", is_excess=False, coverage_days="20")
            self.request("POST", "/sync-runs", {})
            self.client.portal.call(deliver, cabinet_id)
            self.assertIn("Избыток устранён:\nТовар (A101)", send.await_args.args[2])
            stock.update(status="overstock", is_excess=True, coverage_days="70")
            items.append(stock | {"sku": "A102", "name": "Другой товар", "coverage_days": "81"})
            self.request("POST", "/sync-runs", {})
            self.client.portal.call(deliver, cabinet_id)
            self.assertEqual(send.await_count, 4)
            self.assertIn("Избыток товара:\nТовар (A101) — 70 дн.\nДругой товар (A102) — 81 дн.", send.await_args.args[2])
            stock.update(no_sales)
            self.request("POST", "/sync-runs", {})
            self.client.portal.call(deliver, cabinet_id)
            self.assertEqual(send.await_count, 4)

    def test_telegram_sends_each_daily_message_to_multiple_chats(self):
        from app.main import deliver

        self.request("PUT", "/notification-preferences", {
            "digest_enabled": True, "metrics": ["orders_units"], "events": ["overstock"],
        })
        with patch("app.main.telegram_read", AsyncMock(return_value={"id": 42})):
            result = self.request("PUT", "/telegram", {
                "bot_token": "123456789:" + "a" * 35, "chat_ids": ["42", "42", "-10042"], "digest_time": "00:00",
            })
        self.assertEqual(result["chat_ids"], ["42", "-10042"])
        self.assertEqual(self.request("GET", "/telegram")["chat_ids"], ["42", "-10042"])
        cabinet_id = self.root.rsplit("/", 1)[-1]
        with patch("app.automation.inventory", AsyncMock(return_value=[])), patch(
            "app.main.telegram", AsyncMock(return_value="sent")
        ) as send:
            self.request("POST", "/sync-runs", {})
            for _ in range(3):
                self.client.portal.call(deliver, cabinet_id)
            deliveries = [(call.args[1], " · Алерты · " in call.args[2]) for call in send.await_args_list]
            self.assertEqual(deliveries, [("42", False), ("42", True), ("-10042", False), ("-10042", True)])
        with patch("app.main.telegram", AsyncMock(side_effect=["failed", "sent", "sent"])):
            self.assertEqual(self.request("POST", "/telegram/test", {}),
                             {"status": "partial", "deliveries": {"42": "failed", "-10042": "sent"}})

    def test_telegram_discovers_and_saves_chat_without_exposing_credentials(self):
        fixture = "123456789:" + "a" * 35
        with patch("app.main.telegram_read", AsyncMock(side_effect=[
            [{"message": {"chat": {"id": 1234, "first_name": "QA"}}}], {"id": 1234},
        ])):
            result = self.request("POST", "/telegram/chats", {"bot_token": fixture})
            self.assertEqual(result, {"items": [{"id": "1234", "title": "QA"}]})
            status = self.request("PUT", "/telegram", {"bot_token": fixture, "chat_id": "1234", "digest_time": "07:00"})
        self.assertEqual(status, {"chat_id": "1234", "token_configured": True, "digest_time": "07:00"})
        self.assertEqual(self.request("GET", "/telegram"), status)
        with patch("app.main.telegram", AsyncMock(return_value="sent")) as delivery:
            self.assertEqual(self.request("POST", "/telegram/test", {}), {"status": "sent"})
            self.assertEqual(delivery.await_args.args[:2], (fixture, "1234"))

    def test_cabinet_isolation_and_csrf(self):
        with TestClient(app) as other:
            self.assertEqual(other.get(self.root).status_code, 401)
            self.assertEqual(other.post("/api/v1/auth/demo", json={}).status_code, 201)
            self.assertEqual(other.get(self.root).status_code, 404)
            headers = {"X-CSRF-Token": other.cookies["marketops_csrf"]}
            self.assertEqual(other.post(self.root + "/sync-runs", json={}, headers=headers).status_code, 404)
        self.assertEqual(self.client.post(self.root + "/sync-runs", json={}).status_code, 403)

    def test_embedded_cookie_attributes_and_logout(self):
        with patch.dict(os.environ, {"MARKETOPS_EMBEDDED_HTTPS": "1"}), TestClient(app, base_url="https://testserver") as browser:
            created = browser.post("/api/v1/auth/demo", json={})
            self.assertEqual(created.status_code, 201)
            self.assertEqual(set(created.json()), {"id", "name"})
            cookies = created.headers.get_list("set-cookie")
            self.assertEqual(len(cookies), 2)
            for cookie in cookies:
                self.assertIn("SameSite=none; Secure; Partitioned", cookie)
            self.assertIn("HttpOnly", cookies[0])
            headers = {"X-CSRF-Token": browser.cookies["marketops_csrf"]}
            self.assertEqual(browser.get("/api/v1/auth/me").status_code, 200)
            self.assertEqual(browser.post("/api/v1/auth/logout", json={}, headers=headers).status_code, 204)
            self.assertEqual(browser.get("/api/v1/auth/me").status_code, 401)

    def test_dry_run_idempotence_and_version(self):
        path = "/campaigns/RK-2401/bid-settings"
        body = {"mode": "auto", "dry_run": True}
        self.request("PATCH", path, body, expected=428)
        self.request("PATCH", path, body, {"If-Match": '"1"'})
        self.request("PATCH", path, body, {"If-Match": '"1"'}, expected=412)
        rules = self.request("GET", "/ad-rules")["items"]
        self.request("PATCH", "/ad-rules/" + rules[0]["id"],
                     {"conditions": [{"metric": "spend", "op": "gte", "value": "0"}]}, {"If-Match": '"1"'})
        self.assertEqual(self.request("POST", "/sync-runs", {})["automation"]["bid_actions"], 1)
        self.assertEqual(self.request("POST", "/sync-runs", {})["automation"]["bid_actions"], 0)
        item = self.request("GET", "/campaigns")["items"][0]
        self.assertEqual(item["bid"], "166")
        events = self.request("GET", "/audit-events?outcome=simulated")["items"]
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["snapshot_after"]["bid"], "149.40")

    def test_import_rolls_back_invalid_campaign_reference(self):
        day = str(date.today() - timedelta(days=2))
        bad = {"products": [{"sku": "NEW", "name": "Новый", "category": "Дом", "price": "20", "stock": 10}],
               "ad_facts": [{"campaign_id": "unknown", "date": day, "impressions": 1, "clicks": 1,
                             "orders_revenue": "0", "spend": "1"}]}
        self.request("POST", "/imports", bad, expected=422)
        self.assertNotIn("NEW", [row["sku"] for row in self.request("GET", "/inventory")["items"]])

    def test_standalone_competitor_metadata_and_alert(self):
        with patch("app.main.wb_public_prices", AsyncMock(return_value={"brand": "Example", "name": "Test shirt",
                                                                         "regular": Decimal("3100"),
                                                                         "discounted": Decimal("2500")})):
            link = self.request("POST", "/competitors", {"marketplace": "wildberries",
                                "external_sku": "284553009", "change_pct": "5", "change_rub": "100"}, expected=201)
        self.assertIsNone(link["sku"])
        self.assertEqual((link["brand"], link["name"]), ("Example", "Test shirt"))
        self.assertEqual({kind: price["price"] for kind, price in link["prices"].items()},
                         {"regular": "3100", "discounted": "2500"})
        self.assertIsNone(link["price_check"]["error"])
        history = self.request("GET", f"/competitors/{link['id']}/samples")["items"]
        self.assertEqual({sample["price_kind"] for sample in history}, {"regular", "discounted"})
        self.request("POST", "/competitors", {"marketplace": "wildberries", "external_sku": "284553009"}, expected=409)
        route = "/competitors/browser-samples"
        self.request("POST", route, {"sku": "284553009", "final_price": "2500", "brand": "Actual brand",
                                      "name": "Actual product"}, expected=201)
        self.request("POST", route, {"sku": "284553009", "final_price": "2400"}, expected=201)
        saved = self.request("GET", "/competitors")["items"][0]
        self.assertEqual((saved["brand"], saved["name"]), ("Actual brand", "Actual product"))
        saved_history = self.request("GET", f"/competitors/{link['id']}/samples")["items"]
        self.assertEqual(len(saved_history), 4)
        self.assertEqual(sum(sample["price_kind"] == "discounted" for sample in saved_history), 3)
        notices = self.request("GET", "/notifications")["items"]
        self.assertTrue(any("Actual brand" in item["text"] and "284553009" in item["text"]
                            and "2500 → 2400" in item["text"] for item in notices))

    def test_standalone_competitor_is_saved_when_storefront_has_no_price(self):
        with patch("app.main.wb_public_prices", AsyncMock(return_value={"brand": "Example", "name": "No price"})):
            link = self.request("POST", "/competitors", {"marketplace": "wildberries",
                                "external_sku": "284553010"}, expected=201)
        self.assertEqual(link["prices"], {})
        self.assertEqual(link["price_check"]["error"], "storefront_price_unavailable")
        self.assertIn("284553010", [item["external_sku"] for item in self.request("GET", "/competitors")["items"]])

    def test_competitor_price_change_alert_and_history(self):
        link = self.request("POST", "/inventory/A101/competitors",
                            {"marketplace": "ozon", "external_sku": "1234567", "change_pct": "10"}, expected=201)
        route = f"/competitors/{link['id']}/samples"
        self.request("POST", route, {"price": "100"}, expected=201)
        self.request("POST", route, {"price": "110"}, expected=201)
        self.assertEqual(len(self.request("GET", route)["items"]), 2)
        notices = self.request("GET", "/notifications")["items"]
        self.assertTrue(any("Цена конкурента" in item["text"] for item in notices))

    def test_competitor_refresh_keeps_prices_and_records_errors_per_card(self):
        from decimal import Decimal
        from app.providers import ProviderError

        for sku in ("1234567", "1234568"):
            self.request("POST", "/inventory/A101/competitors",
                         {"marketplace": "wildberries", "external_sku": sku}, expected=201)
        with patch("app.main.wb_public_prices", AsyncMock(side_effect=[
            {"regular": Decimal("2400"), "discounted": Decimal("1850")},
            ProviderError("storefront_blocked"),
        ])):
            self.assertEqual(self.request("POST", "/competitors/refresh", {}), {"attempted": 2, "updated": 1})
        prices, blocked = self.request("GET", "/competitors")["items"]
        self.assertEqual(prices["prices"]["discounted"]["price"], "1850")
        self.assertEqual(prices["prices"]["discounted"]["source"], "wb_storefront")
        self.assertEqual(blocked["prices"], {})
        self.assertEqual(blocked["price_check"]["error"], "storefront_blocked")

    def test_browser_price_collects_tracked_wb_cards_and_keeps_wallet_separate(self):
        link = self.request("POST", "/inventory/A101/competitors",
                            {"marketplace": "wildberries", "external_sku": "223878044"}, expected=201)
        self.assertEqual(self.request("GET", "/competitors/browser-targets")["items"], ["223878044"])
        sample = {"sku": "223878044", "final_price": "1855.50", "wallet_price": "1799"}
        self.request("POST", "/competitors/browser-samples", sample | {"sku": "823878044"}, expected=404)
        self.assertEqual(self.request("POST", "/competitors/browser-samples", sample, expected=201)["updated"], 1)
        price = self.request("GET", "/competitors")["items"][0]
        self.assertEqual(price["browser_prices"]["discounted"]["price"], "1855.50")
        self.assertEqual(price["browser_prices"]["wallet"]["price"], "1799")
        self.assertEqual(price["prices"], {})
        self.request("POST", "/competitors/browser-samples", sample, expected=201)
        self.assertEqual(len(self.request("GET", f"/competitors/{link['id']}/samples")["items"]), 2)
        self.request("POST", "/competitors/browser-samples", {"sku": sample["sku"], "final_price": "1900"}, expected=201)
        self.assertEqual(self.request("GET", "/competitors")["items"][0]["browser_prices"]["wallet"]["price"], "1799")
        wallet_sample = {"sku": sample["sku"], "wallet_price": "2278", "regular_price": "5200"}
        self.request("POST", "/competitors/browser-samples", {"sku": sample["sku"], "regular_price": "5200"}, expected=422)
        self.request("POST", "/competitors/browser-samples", wallet_sample, expected=201)
        self.request("POST", "/competitors/browser-samples", wallet_sample, expected=201)
        prices = self.request("GET", "/competitors")["items"][0]["browser_prices"]
        self.assertEqual({kind: item["price"] for kind, item in prices.items()}, {
            "discounted": "1900", "wallet": "2278", "regular": "5200",
        })
        notices = [notice["text"] for notice in self.request("GET", "/notifications")["items"]
                   if notice["event"] == "competitor_price"]
        self.assertEqual(len(notices), 1)
        self.assertIn("С WB Кошельком: 1799 → 2278 ₽", notices[0])
        self.request("POST", "/competitors/browser-samples", sample | {"final_price": "2100", "wallet_price": "2500"}, expected=201)
        notices = [notice["text"] for notice in self.request("GET", "/notifications")["items"]
                   if notice["event"] == "competitor_price"]
        self.assertEqual(len(notices), 2)
        self.assertTrue(any("Без кошелька: 1900 → 2100 ₽" in text and "С WB Кошельком: 2278 → 2500 ₽" in text
                            for text in notices))
        self.request("DELETE", f"/competitors/{link['id']}", expected=204)
        self.assertEqual(self.request("GET", "/competitors/browser-targets")["items"], [])
        self.request("POST", "/competitors/browser-samples", sample, expected=404)
        reopened = self.request("POST", "/inventory/A101/competitors",
                                {"marketplace": "wildberries", "external_sku": sample["sku"]}, expected=201)
        self.assertEqual(self.request("GET", f"/competitors/{reopened['id']}/samples")["items"], [])

    def test_chrome_extension_download(self):
        self.client.cookies.clear()
        result = self.client.get("/downloads/marketops-chrome.zip")
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.headers["content-type"], "application/zip")
        self.assertIn("marketops-chrome.zip", result.headers["content-disposition"])
        head = self.client.head("/downloads/marketops-chrome.zip")
        self.assertEqual(head.status_code, 200)
        self.assertEqual(int(head.headers["content-length"]), len(result.content))
        with ZipFile(BytesIO(result.content)) as archive:
            self.assertIn("manifest.json", archive.namelist())
            self.assertIn("background.js", archive.namelist())
            self.assertIn("marketops.js", archive.namelist())

    def test_cabinet_member_can_use_shared_features_until_access_is_revoked(self):
        name = f"member-{uuid4().hex[:8]}"
        with TestClient(app) as teammate:
            self.assertEqual(teammate.post("/api/v1/auth/register", json={
                "name": name, "password": "test-password-123",
            }).status_code, 201)
            headers = {"X-CSRF-Token": teammate.cookies["marketops_csrf"]}
            self.assertEqual(teammate.get(self.root + "/reports/pulse").status_code, 404)
            self.assertEqual(teammate.post(self.root + "/sync-runs", json={}, headers=headers).status_code, 404)
            member = self.request("POST", "/viewers", {"name": name}, expected=201)
            self.assertEqual(self.request("GET", "/viewers")["items"], [member])
            self.assertEqual(teammate.get("/api/v1/cabinets").json()["items"][0]["access_role"], "member")
            self.assertEqual(teammate.get(self.root + "/reports/pnl").status_code, 200)
            self.assertEqual(teammate.get(self.root + "/telegram").status_code, 200)
            self.assertEqual(teammate.post(self.root + "/sync-runs", json={}).status_code, 403)
            sync = teammate.post(self.root + "/sync-runs", json={}, headers=headers)
            self.assertEqual(sync.status_code, 200)
            self.assertEqual(sync.json()["cabinet"]["access_role"], "member")

            draft = {"digest_enabled": True, "metrics": ["carts"], "events": []}
            saved = teammate.put(self.root + "/notification-preferences", json=draft, headers=headers)
            self.assertEqual(saved.status_code, 200)
            self.assertEqual(self.request("GET", "/notification-preferences")["settings"]["metrics"], ["carts"])
            with patch("app.main.telegram_read", AsyncMock(return_value={"id": 1234})), patch(
                "app.main.telegram", AsyncMock(return_value="sent")
            ) as send:
                bot = teammate.put(self.root + "/telegram", headers=headers, json={
                    "bot_token": "123456789:" + "a" * 35, "chat_id": "1234",
                })
                self.assertEqual(bot.status_code, 200)
                self.assertEqual(teammate.post(self.root + "/telegram/test", json={}, headers=headers).status_code, 200)
                self.assertIn("Корзины:", send.await_args.args[2])
            self.assertEqual(teammate.get(self.root + "/viewers").status_code, 403)
            self.assertEqual(teammate.delete(self.root + f"/viewers/{member['id']}", headers=headers).status_code, 403)
            self.request("DELETE", f"/viewers/{member['id']}", expected=204)
            self.assertEqual(teammate.get(self.root + "/reports/pnl").status_code, 404)
            self.assertEqual(teammate.put(self.root + "/notification-preferences", json=draft, headers=headers).status_code, 404)

    def test_bulk_dry_run_updates_campaigns_once(self):
        body = {"mode": "auto", "dry_run": True}
        self.assertEqual(self.request("PATCH", "/campaigns/bulk-bid-settings", body), {"eligible": 6, "updated": 6})
        self.assertEqual(self.request("PATCH", "/campaigns/bulk-bid-settings", body), {"eligible": 6, "updated": 0})
        self.assertTrue(all(item["dry_run"] and item["mode"] == "auto" for item in self.request("GET", "/campaigns")["items"]))
        active = self.request("GET", "/campaigns?status=active")["items"]
        self.assertEqual(len(active), 5)
        self.assertTrue(all(item["status"] == "active" for item in active))


if __name__ == "__main__":
    unittest.main()
