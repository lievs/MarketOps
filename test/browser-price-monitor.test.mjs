import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { readDisplayedWbPrice } from "../browser-price-monitor/card-price.js";
import { browserCompetitorTargets, browserCheckIntervalMs, refreshCompetitors, saveBrowserCompetitorPrice } from "../src/competitor-monitor.mjs";

const sku = "223878041";
const url = `https://www.wildberries.ru/catalog/${sku}/detail.aspx`;

test("Chrome reads the visible price without Wallet for the requested SKU", () => {
  const evaluate = (href, prices) => runInNewContext(`(${readDisplayedWbPrice.toString()})(sku)`, {
    sku, location: new URL(href), document: {
      querySelectorAll(selector) {
        assert.equal(selector, '[data-testid="product-price-final"]');
        return prices.map(([innerText, visible]) => ({ innerText, getClientRects: () => visible ? [{}] : [] }));
      }
    }
  });
  assert.equal(evaluate(url, [["1\u00a0842\u00a0₽", true], ["2 100 ₽", false]]), 184200);
  assert.equal(evaluate(url, [["1 842,50 ₽", true]]), 184250);
  assert.equal(evaluate(url, [["1 842 ₽", true], ["1 999 ₽", true]]), null);
  assert.equal(evaluate(url, []), null);
  assert.equal(evaluate(url.replace(sku, "987"), [["1 842 ₽", true]]), null);
});

test("browser observations keep the previous price and notify only about comparable changes", async () => {
  const tracker = { id: "wb-1", url, priceSource: "browser", currentPrice: 1786, observations: [{ price: 1786 }] };
  const state = { competitorTrackers: [tracker] };
  const alerts = [];
  const store = {
    get: () => state,
    async updateOperationItem(_collection, _id, patch) { return Object.assign(tracker, patch); },
    async addOperationItem(_collection, item) { alerts.push(item); },
    async addActivity() {}
  };
  const now = Date.now();
  assert.deepEqual(browserCompetitorTargets(state, now).map(({ sku }) => sku), ["223878041"]);
  assert.deepEqual(await refreshCompetitors(state, store, { force: true }), []);

  await saveBrowserCompetitorPrice(store, tracker, 184200, now);
  assert.equal(tracker.currentPrice, 1842);
  assert.equal(tracker.previousPrice, null);
  assert.equal(browserCompetitorTargets(state, now + browserCheckIntervalMs - 1).length, 0);
  assert.equal(browserCompetitorTargets(state, now + browserCheckIntervalMs).length, 1);

  await saveBrowserCompetitorPrice(store, tracker, null, now + browserCheckIntervalMs);
  assert.equal(tracker.status, "unavailable");
  assert.equal(tracker.currentPrice, 1842);
  assert.equal(alerts.length, 0);

  await saveBrowserCompetitorPrice(store, tracker, 190000, now + 2 * browserCheckIntervalMs);
  assert.equal(tracker.previousPrice, 1842);
  assert.equal(alerts.length, 1);
  assert.deepEqual(alerts[0].reasons, ["цена: 1842 → 1900"]);
});
