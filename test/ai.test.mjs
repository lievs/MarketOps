import test from "node:test";
import assert from "node:assert/strict";
import { analyzeAgentWithAI, discoverMarketNichesWithAI } from "../src/ai.mjs";

test("ИИ-агент отправляет ограниченный контекст и принимает структурированный результат", async () => {
  const previousFetch = globalThis.fetch;
  let requestBody;
  globalThis.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return new Response(JSON.stringify({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({
        status: "attention",
        headline: "Требуется проверить падение продаж",
        situation: "Продажи снизились по данным кабинета.",
        reasoningSummary: "Снижение видно в сопоставимых периодах, но причина ещё не подтверждена.",
        evidence: [{ metric: "Продажи", value: "8", source: "summary.sales", observedAt: "2026-11-20" }],
        actions: [{ title: "Проверить карточку", priority: "high", description: "Сопоставить изменения.", steps: ["Открыть историю"], expectedEffect: "Подтверждение причины", verification: "Сравнить CTR", requiresApproval: false }],
        limitations: ["Нет истории изменений карточки"],
        confidence: 0.76
      }) }] }]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const products = Array.from({ length: 30 }, (_, index) => ({ sku: `SKU-${index}`, name: `Товар ${index}`, current: { revenue: 30 - index }, metrics: {} }));
    const result = await analyzeAgentWithAI({
      apiKey: "sk-test",
      model: "test-model",
      agent: { id: "sales-analyst", role: "Аналитик", currentSituation: "Есть снижение", facts: [] },
      dashboard: { meta: { updatedAt: "2026-11-20" }, dataMode: "live", summary: { sales: 8 }, products, campaigns: [], marketRadar: { opportunities: [] } }
    });
    assert.equal(result.headline, "Требуется проверить падение продаж");
    assert.equal(result.confidence, 0.76);
    assert.equal(requestBody.store, false);
    assert.equal(requestBody.text.format.type, "json_schema");
    assert.equal(requestBody.text.format.strict, true);
    const sentContext = JSON.parse(requestBody.input[1].content.split("Контекст:\n")[1]);
    assert.equal(sentContext.products.length, 20);
    assert.equal(sentContext.productsTotal, 30);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("подписка ChatGPT использует потоковый Responses API и отдельную сессию агента", async () => {
  const previousFetch = globalThis.fetch;
  let requestBody;
  const analysis = {
    status: "healthy", headline: "Реклама под контролем", situation: "Критичных отклонений нет.",
    reasoningSummary: "Показатели кампаний находятся в пределах цели.",
    evidence: [{ metric: "ДРР", value: "12%", source: "campaigns[0].metrics.drr", observedAt: "2026-11-20" }],
    actions: [], limitations: [], confidence: 0.88
  };
  globalThis.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    const event = `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(analysis) }] }] } })}\n\n`;
    return new Response(event, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  try {
    const result = await analyzeAgentWithAI({
      accessToken: "oauth-token", provider: "chatgpt", model: "plan-model",
      agent: { id: "ads-operator", role: "Менеджер рекламы", currentSituation: "Стабильно", facts: [] },
      dashboard: { meta: { updatedAt: "2026-11-20" }, dataMode: "live", summary: {}, products: [{ sku: "SKU-1", current: { revenue: 10 } }], campaigns: [{ name: "Поиск", metrics: { drr: 12 } }], marketRadar: { opportunities: [] } },
      session: { id: "ads-session", run: 3, previousHeadline: "Предыдущий разбор" }
    });
    assert.equal(requestBody.stream, true);
    assert.equal(requestBody.store, false);
    assert.equal("max_output_tokens" in requestBody, false);
    const sentContext = JSON.parse(requestBody.input[1].content.split("Контекст:\n")[1]);
    assert.deepEqual(sentContext.dataScopes, ["campaigns", "products"]);
    assert.equal(sentContext.session.id, "ads-session");
    assert.equal(result.provider, "chatgpt");
    assert.equal(result.sessionRun, 3);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("автопоиск ниш требует веб-поиск и сохраняет только кандидатов с публичными источниками", async () => {
  const previousFetch = globalThis.fetch;
  const requestBodies = [];
  globalThis.fetch = async (_url, options) => {
    requestBodies.push(JSON.parse(options.body));
    const payload = {
      summary: "Найдена смежная ниша одежды", limitations: ["Продажи являются оценкой"],
      candidates: [{
        marketplace: "wildberries", name: "Базовые лонгсливы", category: "Одежда", keyword: "лонгслив женский", rationale: "Смежно с ассортиментом",
        monthlyDemandUnits: 12000, demandGrowthPercent: 8, price: 1490, unitCost: 520, sellerCount: 340, medianReviews: 65,
        topSellerSharePercent: 18, adDensityPercent: 42, returnRiskPercent: 14, launchBudget: 180000, confidence: 67,
        sources: [{ title: "Источник", url: "https://example.com/market", supports: "Сигнал спроса" }]
      }]
    };
    return new Response(JSON.stringify({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(payload) }] }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await discoverMarketNichesWithAI({ apiKey: "sk-test", model: "test-model", context: { assortment: { categories: [{ name: "Одежда" }] } } });
    assert.equal(requestBodies.length, 2);
    assert.equal(requestBodies[0].tools[0].type, "web_search");
    assert.equal("tool_choice" in requestBodies[0], false);
    assert.equal(requestBodies[1].text.format.name, "market_niche_discovery");
    assert.equal("tools" in requestBodies[1], false);
    assert.equal(result.candidates[0].sources[0].url, "https://example.com/market");
  } finally {
    globalThis.fetch = previousFetch;
  }
});
