import { createHash } from "node:crypto";

const wbPriceKind = "wb-without-wallet";

const numberOrNull = (value) => {
  const parsed = Number(String(value ?? "").replace(/[^0-9.,-]/g, "").replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

function firstMatch(text, patterns) {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

function wbFinalPrice(html) {
  const matches = html.matchAll(/<ins\b[^>]*\sdata-testid\s*=\s*(["'])product-price-final\1[^>]*>([\s\S]*?)<\/ins\s*>/gi);
  const prices = new Set();
  for (const match of matches) {
    const value = match[2].replace(/<[^>]*>/g, "")
      .replace(/&(?:nbsp|thinsp|#0*(?:160|8239|8201)|#x0*(?:a0|202f|2009));/gi, " ")
      .replace(/&(?:#0*8381|#x0*20bd);/gi, "₽").trim();
    if (!/^\d+(?:\s\d{3})*(?:[.,]\d{1,2})?\s*(?:₽|руб\.?)?$/i.test(value)) continue;
    const price = numberOrNull(value);
    if (price !== null) prices.add(price);
  }
  return prices.size === 1 ? prices.values().next().value : null;
}

function parseCard(html, url, priceKind) {
  const jsonLd = [];
  for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const value = JSON.parse(match[1].trim());
      jsonLd.push(...(Array.isArray(value) ? value : [value]));
    } catch { /* public pages often contain malformed JSON-LD */ }
  }
  const product = jsonLd.find((item) => item?.['@type'] === "Product" || item?.offers || item?.aggregateRating) || {};
  const offer = Array.isArray(product.offers) ? product.offers[0] : product.offers || {};
  const rating = product.aggregateRating || {};
  const title = product.name || firstMatch(html, [/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i, /<title[^>]*>([^<]+)/i]);
  const image = Array.isArray(product.image) ? product.image[0] : product.image || firstMatch(html, [/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i]);
  const price = priceKind === wbPriceKind ? wbFinalPrice(html)
    : numberOrNull(offer.price || firstMatch(html, [/<meta[^>]+property=["']product:price:amount["'][^>]+content=["']([^"']+)/i, /"price"\s*:\s*["']?([0-9.,]+)/i]));
  const ratingValue = numberOrNull(rating.ratingValue || firstMatch(html, [/"ratingValue"\s*:\s*["']?([0-9.,]+)/i]));
  const reviews = numberOrNull(rating.reviewCount || rating.ratingCount || firstMatch(html, [/"reviewCount"\s*:\s*["']?([0-9 ]+)/i]));
  const card = { title, price, rating: ratingValue, reviews, image: image || null, url };
  card.fingerprint = createHash("sha256").update(JSON.stringify(card)).digest("hex");
  return card;
}

export async function collectCompetitorObservation(tracker) {
  if (!tracker.url) throw new Error("Для автоматического сбора нужна ссылка на карточку конкурента.");
  const response = await fetch(tracker.url, {
    headers: { "User-Agent": "MarketOps competitor monitor/1.0", Accept: "text/html,application/xhtml+xml" },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Страница вернула HTTP ${response.status}.`);
  const html = await response.text();
  const isWb = /(^|\.)wildberries\.ru$/i.test(new URL(tracker.url).hostname);
  const priceKind = isWb ? wbPriceKind : undefined;
  const card = parseCard(html, tracker.url, priceKind);
  if (tracker.searchUrl) {
    try {
      const searchResponse = await fetch(tracker.searchUrl, { headers: { "User-Agent": "MarketOps competitor monitor/1.0", Accept: "text/html,application/xhtml+xml" }, signal: AbortSignal.timeout(15000) });
      if (searchResponse.ok) {
        const searchHtml = await searchResponse.text();
        const target = tracker.url.replace(/https?:\/\/[^/]+/i, "").split(/[?#]/)[0].replace(/\/$/, "");
        const links = [...searchHtml.matchAll(/href=["']([^"']+)["']/gi)].map((match) => match[1].replace(/&amp;/g, "&").replace(/\/$/, ""));
        const position = links.findIndex((link) => link.includes(target) || target.includes(link));
        card.position = position >= 0 ? position + 1 : null;
      }
    } catch { card.position = null; }
  }
  return { capturedAt: new Date().toISOString(), source: "public-page", priceKind, ...card };
}

function comparablePrice(tracker, observation) {
  const prior = tracker.observations?.findLast((item) => item.priceKind === observation.priceKind && Number.isFinite(item.price));
  return prior?.price ?? (observation.priceKind ? null : tracker.currentPrice ?? tracker.lastPrice);
}

export function compareCompetitor(tracker, observation) {
  const previous = tracker.observations?.at(-1) || null;
  const reasons = [];
  const previousPrice = comparablePrice(tracker, observation);
  if (Number.isFinite(previousPrice) && Number.isFinite(observation.price) && previousPrice !== observation.price) {
    reasons.push(`цена: ${previousPrice} → ${observation.price}`);
  }
  if (!previous) return { changed: reasons.length > 0, reasons, previous: previousPrice == null ? null : { price: previousPrice } };
  if (previous.rating !== null && observation.rating !== null && previous.rating !== observation.rating) reasons.push(`рейтинг: ${previous.rating} → ${observation.rating}`);
  if (previous.reviews !== null && observation.reviews !== null && previous.reviews !== observation.reviews) reasons.push(`отзывы: ${previous.reviews} → ${observation.reviews}`);
  if (previous.priceKind === observation.priceKind && previous.fingerprint && observation.fingerprint && previous.fingerprint !== observation.fingerprint) reasons.push("карточка изменилась");
  if (previous.position !== undefined && observation.position !== undefined && previous.position !== observation.position) reasons.push(`позиция: ${previous.position} → ${observation.position}`);
  return { changed: reasons.length > 0, reasons, previous };
}

export async function refreshCompetitors(state, store, { force = false } = {}) {
  const alerts = [];
  for (const tracker of (state.competitorTrackers || []).filter((item) => item.enabled !== false && item.autoCollect !== false)) {
    const interval = Number(tracker.checkIntervalHours);
    if (!force && interval > 0 && Date.now() - Date.parse(tracker.lastCheckedAt) < interval * 3600000) continue;
    try {
      const observation = await collectCompetitorObservation(tracker);
      const comparison = compareCompetitor(tracker, observation);
      const observations = [...(tracker.observations || []), observation].slice(-180);
      const previousPrice = observation.priceKind ? comparablePrice(tracker, observation) : tracker.currentPrice ?? tracker.lastPrice ?? null;
      const patch = { observations, lastCheckedAt: observation.capturedAt, lastCard: observation,
        status: observation.price === null ? "unavailable" : "ok", lastError: observation.price === null
          ? (observation.priceKind === wbPriceKind ? "Цена без WB Кошелька не найдена" : "Цена не найдена") : null };
      if (Number.isFinite(observation.price)) {
        Object.assign(patch, {
          lastPrice: observation.price, currentPrice: observation.price, previousPrice,
          priceChangePercent: previousPrice > 0 ? Math.round((observation.price / previousPrice - 1) * 1000) / 10 : null
        });
      }
      await store.updateOperationItem("competitorTrackers", tracker.id, patch);
      if (comparison.changed) {
        const alert = { id: `${tracker.id}:${observation.capturedAt}`, trackerId: tracker.id, name: tracker.name || observation.title || tracker.url, at: observation.capturedAt, reasons: comparison.reasons, previous: comparison.previous, current: observation };
        await store.addOperationItem("competitorAlerts", alert);
        await store.addActivity({ type: "market", status: "warning", title: `Изменение конкурента: ${alert.name}`, detail: comparison.reasons.join("; "), source: "competitor-monitor" });
        alerts.push(alert);
      }
    } catch (error) {
      await store.updateOperationItem("competitorTrackers", tracker.id, { status: "unavailable", lastCheckedAt: new Date().toISOString(), lastError: error.message });
      await store.addActivity({ type: "market", status: "warning", title: `Конкурент недоступен: ${tracker.name || tracker.url}`, detail: error.message, source: "competitor-monitor" });
    }
  }
  return alerts;
}
