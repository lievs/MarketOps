const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";

export const DEFAULT_AI_MODEL = "gpt-6.2-astra";

const analysisSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    status: { type: "string", enum: ["healthy", "attention", "critical", "insufficient_data"] },
    headline: { type: "string" },
    situation: { type: "string" },
    reasoningSummary: { type: "string" },
    evidence: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          metric: { type: "string" },
          value: { type: "string" },
          source: { type: "string" },
          observedAt: { type: "string" }
        },
        required: ["metric", "value", "source", "observedAt"]
      }
    },
    actions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          title: { type: "string" },
          priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
          description: { type: "string" },
          steps: { type: "array", items: { type: "string" } },
          expectedEffect: { type: "string" },
          verification: { type: "string" },
          requiresApproval: { type: "boolean" }
        },
        required: ["title", "priority", "description", "steps", "expectedEffect", "verification", "requiresApproval"]
      }
    },
    limitations: { type: "array", items: { type: "string" } },
    confidence: { type: "number" }
  },
  required: ["status", "headline", "situation", "reasoningSummary", "evidence", "actions", "limitations", "confidence"]
};

function outputText(response) {
  if (typeof response.output_text === "string" && response.output_text.trim()) return response.output_text;
  for (const item of response.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" && content.text) return content.text;
      if (content.type === "refusal" && content.refusal) throw new Error(`Модель отказалась от анализа: ${content.refusal}`);
    }
  }
  throw new Error(response.status === "incomplete" ? "ИИ не завершил ответ. Повторите запуск." : "OpenAI вернул пустой ответ.");
}

function parseStructuredJson(text) {
  const raw = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try { return JSON.parse(raw); } catch (firstError) {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try { return JSON.parse(raw.slice(start, end + 1)); } catch { /* preserve the useful original parse error */ }
    }
    throw firstError;
  }
}

async function readEventStream(response) {
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = null;
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || "";
    for (const block of blocks) {
      const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim()).join("\n");
      if (!data || data === "[DONE]") continue;
      const event = JSON.parse(data);
      if (event.type === "error") throw new Error(event.error?.message || event.message || "OpenAI прервал поток.");
      if (event.type === "response.failed") throw new Error(event.response?.error?.message || "OpenAI не выполнил запрос.");
      if (event.type === "response.completed") completed = event.response;
    }
  }
  if (!completed) throw new Error("OpenAI завершил поток без итогового ответа.");
  return completed;
}

async function createResponse({ apiKey, accessToken, provider = "api", model, input, structured = false, schema = analysisSchema, schemaName = "marketplace_agent_analysis", tools, toolChoice, maxOutputTokens = 2500, timeoutMs = 90_000 }) {
  const usesChatGPTPlan = provider === "chatgpt";
  const body = {
    model,
    store: false,
    input
  };
  if (usesChatGPTPlan) body.stream = true;
  else body.max_output_tokens = maxOutputTokens;
  if (tools?.length) body.tools = tools;
  if (toolChoice) body.tool_choice = toolChoice;
  if (structured) {
    body.text = {
      format: {
        type: "json_schema",
        name: schemaName,
        strict: true,
        schema
      }
    };
  }
  const response = await fetch(OPENAI_RESPONSES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken || apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const message = payload.error?.message || `OpenAI API вернул HTTP ${response.status}`;
    throw new Error(message);
  }
  return usesChatGPTPlan ? readEventStream(response) : response.json();
}

const marketDiscoverySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    summary: { type: "string" },
    limitations: { type: "array", items: { type: "string" } },
    candidates: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          marketplace: { type: "string", enum: ["wildberries", "ozon"] },
          name: { type: "string" },
          category: { type: "string" },
          keyword: { type: "string" },
          rationale: { type: "string" },
          monthlyDemandUnits: { type: "number" },
          demandGrowthPercent: { type: "number" },
          price: { type: "number" },
          unitCost: { type: "number" },
          sellerCount: { type: "number" },
          medianReviews: { type: "number" },
          topSellerSharePercent: { type: "number" },
          adDensityPercent: { type: "number" },
          returnRiskPercent: { type: "number" },
          launchBudget: { type: "number" },
          confidence: { type: "number" },
          sources: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: { title: { type: "string" }, url: { type: "string" }, supports: { type: "string" } },
              required: ["title", "url", "supports"]
            }
          }
        },
        required: ["marketplace", "name", "category", "keyword", "rationale", "monthlyDemandUnits", "demandGrowthPercent", "price", "unitCost", "sellerCount", "medianReviews", "topSellerSharePercent", "adDensityPercent", "returnRiskPercent", "launchBudget", "confidence", "sources"]
      }
    }
  },
  required: ["summary", "limitations", "candidates"]
};

function validHttpUrl(value) {
  try { return ["http:", "https:"].includes(new URL(value).protocol); }
  catch { return false; }
}

export async function discoverMarketNichesWithAI({ apiKey, accessToken, provider = "api", model = DEFAULT_AI_MODEL, context, limit = 8 }) {
  const webInstructions = [
    "Вы — продуктовый аналитик маркетплейсов Wildberries и Ozon.",
    "Обязательно используйте веб-поиск и найдите продуктовые ниши по открытым актуальным источникам без загрузки файла пользователем.",
    "Отталкивайтесь от категорий и товарных примеров кабинета, но предлагайте как продолжение ассортимента, так и смежные ниши.",
    "Не выдавайте оценки продаж конкурентов за факты. Числовые рыночные показатели — консервативные модельные оценки по найденным сигналам.",
    "Для каждой ниши укажите минимум один публичный URL, реально использованный при оценке. Не придумывайте URL.",
    "confidence задавайте от 1 до 99. Все денежные значения — рубли. Ответьте на русском по JSON-схеме."
  ].join("\n");
  let researchMode = "web-research";
  let researchMemo = "";
  if (provider === "api") {
    const researchResponse = await createResponse({
      apiKey, accessToken, provider, model,
      tools: [{ type: "web_search", search_context_size: "low" }], maxOutputTokens: 5000, timeoutMs: 180_000,
      input: [
        { role: "developer", content: `${webInstructions}\nНа этом шаге подготовьте подробную исследовательскую записку обычным текстом. Для каждого вывода вставьте полный URL источника.` },
        { role: "user", content: `Исследуйте до ${Math.max(3, Math.min(12, limit))} ниш. Контекст бизнеса:\n${JSON.stringify(context)}` }
      ]
    });
    researchMemo = outputText(researchResponse);
  } else {
    researchMode = "assortment-hypothesis";
    researchMemo = "Веб-поиск недоступен через текущий вход ChatGPT. Сформируйте предварительные гипотезы только из категорий, примеров товаров, продаж и ограничений бизнеса в контексте. Не заявляйте знание общего рынка. Оставьте sources пустым массивом, а confidence не выше 45.";
  }
  const response = await createResponse({
    apiKey, accessToken, provider, model, structured: true, schema: marketDiscoverySchema, schemaName: "market_niche_discovery",
    maxOutputTokens: 5000, timeoutMs: 120_000,
    input: [
      { role: "developer", content: `${webInstructions}\n${researchMode === "web-research" ? "Используйте только факты, оценки и URL из исследовательской записки. Не добавляйте новые источники." : "Веб-источников нет. Создайте предварительные нишевые гипотезы из ассортимента. Все рыночные числа — грубые оценки, sources оставьте пустым массивом, confidence не выше 45."}` },
      { role: "user", content: `Преобразуйте записку в карточки радара. Контекст:\n${JSON.stringify(context)}\n\nИсследовательская записка:\n${researchMemo}` }
    ]
  });
  let result;
  try { result = JSON.parse(outputText(response)); }
  catch (error) { throw new Error(`Не удалось разобрать результат поиска ниш: ${error.message}`); }
  result.candidates = (result.candidates || []).slice(0, limit).map((candidate) => {
    const marketplace = candidate.marketplace === "ozon" ? "ozon" : "wildberries";
    const keyword = String(candidate.keyword || candidate.name || "").trim();
    const validationUrl = marketplace === "ozon"
      ? `https://www.ozon.ru/search/?text=${encodeURIComponent(keyword)}`
      : `https://www.wildberries.ru/catalog/0/search.aspx?search=${encodeURIComponent(keyword)}`;
    const webSources = (candidate.sources || []).filter((source) => validHttpUrl(source.url)).slice(0, 5);
    return {
      ...candidate, marketplace,
      confidence: researchMode === "web-research" ? Math.max(1, Math.min(99, Number(candidate.confidence) || 1)) : Math.max(1, Math.min(45, Number(candidate.confidence) || 35)),
      sources: researchMode === "web-research" ? webSources : [{ title: `Проверить выдачу ${marketplace === "ozon" ? "Ozon" : "Wildberries"}`, url: validationUrl, supports: "Ссылка для ручной проверки выдачи; не подтверждает расчётные показатели" }]
    };
  }).filter((candidate) => candidate.name && candidate.sources.length);
  if (!result.candidates.length) throw new Error("Модель не сформировала нишевые гипотезы по ассортименту кабинета.");
  const limitations = [...(result.limitations || [])];
  if (researchMode === "assortment-hypothesis") limitations.unshift("Веб-поиск недоступен через вход ChatGPT: карточки являются гипотезами по ассортименту и требуют проверки выдачи.");
  return { ...result, limitations, researchMode, model, provider, generatedAt: new Date().toISOString() };
}

export async function testOpenAI({ apiKey, model = DEFAULT_AI_MODEL }) {
  if (!apiKey || !apiKey.startsWith("sk-")) throw new Error("Укажите действующий секретный API-ключ OpenAI.");
  const response = await createResponse({
    apiKey,
    model,
    input: "Ответьте одним словом: готово.",
    maxOutputTokens: 128
  });
  outputText(response);
  return { ok: true, model };
}

export async function askMarketplaceAssistant({ apiKey, accessToken, provider = "api", model = DEFAULT_AI_MODEL, message, dashboard, agent }) {
  const context = {
    dataMode: dashboard?.dataMode,
    summary: dashboard?.summary,
    dailyBrief: dashboard?.dailyBrief,
    products: (dashboard?.products || []).slice(0, 40).map((item) => ({ sku: item.sku, name: item.name, category: item.category, current: item.current, stock: item.stock, marketplace: item.marketplace })),
    agents: (dashboard?.agents || []).map((item) => ({ id: item.id, role: item.role, enabled: item.enabled, situation: item.currentSituation })),
    selectedAgent: agent ? { id: agent.id, role: agent.role, responsibilities: agent.responsibilities, situation: agent.currentSituation } : null
  };
  const response = await createResponse({
    apiKey, accessToken, provider, model, maxOutputTokens: 2200,
    input: [
      { role: "developer", content: "Вы — координатор цифровых сотрудников MarketOps для Wildberries и Ozon. Отвечайте по-русски. Разбирайте запрос на проверяемые шаги, указывайте какие файлы/API-данные нужны, не выдавайте оценки за факты. Если нужно назначить работу, начните ответ с одной строки вида «Назначение: <роль>». Для актов сверки объясняйте помесячное сопоставление входящего баланса, продаж, удержаний, выплат, возвратов и конечного баланса; расхождение показывайте формулой и суммой. Никаких внешних изменений без согласования пользователя." },
      { role: "user", content: `Запрос пользователя:\n${String(message || "").trim()}\n\nКонтекст кабинета:\n${JSON.stringify(context)}` }
    ]
  });
  return { text: outputText(response), provider, model, generatedAt: new Date().toISOString() };
}

function compactProduct(product) {
  return {
    marketplace: product.marketplace,
    sku: product.sku,
    name: product.name,
    category: product.category || null,
    stock: product.stock,
    price: product.price,
    cost: product.cost || null,
    current: product.current || {},
    metrics: product.metrics || {},
    dataQuality: product.dataQuality || null
  };
}

function buildContext(agent, dashboard, session = null) {
  const scopes = {
    "sales-analyst": ["products"],
    "product-analyst": ["products", "market"],
    "supply-planner": ["products"],
    "ads-operator": ["campaigns", "products"],
    "cabinet-controller": ["campaigns", "products", "portfolio"],
    "pricing-manager": ["products"],
    "finance-controller": ["products"],
    "content-manager": ["products"],
    "reviews-manager": ["communications"],
    "operations-manager": ["portfolio"]
  }[agent.id] || ["portfolio"];
  const productLimit = agent.id === "operations-manager" ? 8 : agent.id === "content-manager" ? 8 : 20;
  const products = scopes.includes("products") ? [...(dashboard.products || [])]
    .sort((a, b) => Number(b.current?.revenue || 0) - Number(a.current?.revenue || 0))
    .slice(0, productLimit)
    .map(compactProduct) : [];
  const campaigns = scopes.includes("campaigns") ? (dashboard.campaigns || []).slice(0, 15).map((campaign) => ({
    marketplace: campaign.marketplace,
    name: campaign.name,
    sku: campaign.sku,
    status: campaign.status,
    metrics: campaign.metrics || {}
  })) : [];
  const market = scopes.includes("market") ? (dashboard.marketRadar?.opportunities || []).slice(0, 10).map((item) => ({
    name: item.name,
    category: item.category,
    marketplace: item.marketplace,
    score: item.score,
    confidence: item.confidence,
    sourceMode: item.sourceMode,
    scenario: item.scenario
  })) : [];
  return {
    generatedAt: new Date().toISOString(),
    dataMode: dashboard.dataMode,
    period: dashboard.meta?.periodLabel || null,
    sourceUpdatedAt: dashboard.meta?.updatedAt || null,
    agent: {
      id: agent.id,
      role: agent.role,
      responsibilities: agent.responsibilities || agent.duties || [],
      deterministicSituation: agent.currentSituation,
      facts: agent.facts || [],
      tasks: agent.tasks || [],
      proposals: agent.proposals || []
    },
    session: session ? { id: session.id, run: session.run, previousHeadline: session.previousHeadline || null } : null,
    dataScopes: scopes,
    summary: dashboard.summary || {},
    settings: dashboard.settings || {},
    economics: dashboard.economics || {},
    productsTotal: dashboard.products?.length || 0,
    products,
    campaignsTotal: dashboard.campaigns?.length || 0,
    campaigns,
    marketSource: dashboard.marketRadar?.sourceMode || "empty",
    market
  };
}

export async function analyzeAgentWithAI({ apiKey, accessToken, provider = "api", model = DEFAULT_AI_MODEL, agent, dashboard, session = null }) {
  const context = buildContext(agent, dashboard, session);
  const instructions = [
    `Вы — цифровой сотрудник маркетплейсов в роли «${agent.role}».`,
    "Анализируйте только переданный JSON-контекст по Wildberries и Ozon.",
    "Не придумывайте отсутствующие продажи, рынок, причины, даты или показатели.",
    "Каждый существенный вывод подкрепляйте evidence с точным источником из контекста.",
    "Если данных недостаточно, используйте status=insufficient_data, перечислите ограничения и предложите сбор данных.",
    "Не выдавайте корреляцию за доказанную причину. Формулируйте проверяемые гипотезы.",
    "Действия, меняющие цены, рекламу, карточки, поставки или внешние системы, помечайте requiresApproval=true.",
    agent.id === "content-manager" ? "Для контент-анализа используйте максимум 5 evidence и 5 actions, формулируйте каждое поле кратко." : "",
    "Уверенность confidence задавайте от 0 до 1. Ответьте по заданной JSON-схеме на русском языке."
  ].join("\n");
  const response = await createResponse({
    apiKey,
    accessToken,
    provider,
    model,
    structured: true,
    maxOutputTokens: 10000,
    input: [
      { role: "developer", content: instructions },
      { role: "user", content: `Проведите подробный рабочий анализ. Контекст:\n${JSON.stringify(context)}` }
    ]
  });
  let result;
  try { result = parseStructuredJson(outputText(response)); }
  catch (error) { throw new Error(`Не удалось разобрать структурированный ответ ИИ: ${error.message}`); }
  result.confidence = Math.max(0, Math.min(1, Number(result.confidence) || 0));
  return {
    ...result,
    model,
    provider,
    sessionId: session?.id || null,
    sessionRun: session?.run || 1,
    generatedAt: new Date().toISOString(),
    sourceUpdatedAt: context.sourceUpdatedAt,
    dataMode: context.dataMode
  };
}
