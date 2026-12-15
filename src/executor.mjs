function timeoutSignal() { return AbortSignal.timeout(15000); }

async function wbCampaignState(credentials, campaignId, operation) {
  const endpoint = operation === "pause" ? "pause" : "start";
  const response = await fetch(`https://advert-api.wildberries.ru/adv/v0/${endpoint}?advertId=${encodeURIComponent(campaignId)}`, {
    method: "GET", headers: { Authorization: credentials.token, Accept: "application/json" }, signal: timeoutSignal()
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text.slice(0, 300) || `WB API вернул HTTP ${response.status}`);
  }
  return { provider: "wildberries", campaignId, state: operation === "pause" ? "paused" : "active" };
}

async function ozonPerformanceToken(credentials) {
  if (!credentials?.performanceClientId || !credentials?.performanceClientSecret) throw new Error("Реквизиты Ozon Performance API не найдены.");
  const response = await fetch("https://api-performance.ozon.ru/api/client/token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: credentials.performanceClientId, client_secret: credentials.performanceClientSecret, grant_type: "client_credentials" }),
    signal: timeoutSignal()
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) throw new Error(body.message || body.error || `Ozon Performance API вернул HTTP ${response.status}`);
  return body.access_token;
}

async function ozonCampaignState(credentials, campaignId, operation) {
  const token = await ozonPerformanceToken(credentials);
  const endpoint = operation === "pause" ? "deactivate" : "activate";
  const response = await fetch(`https://api-performance.ozon.ru/api/client/campaign/${encodeURIComponent(campaignId)}/${endpoint}`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" }, signal: timeoutSignal()
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text.slice(0, 300) || `Ozon Performance API вернул HTTP ${response.status}`);
  return { provider: "ozon", campaignId, state: operation === "pause" ? "paused" : "active" };
}

export function previewExecution(action, connection, policy) {
  const operation = action.operation || { type: "create_work_item", scope: "internal" };
  const external = operation.scope === "external";
  const supported = !external || (["wildberries", "ozon"].includes(action.marketplace) && operation.type === "pause_campaign");
  const blockers = [];
  if (external && !policy.enabled) blockers.push("Внешнее исполнение отключено политикой безопасности.");
  if (Array.isArray(policy.allowedOperations) && !policy.allowedOperations.includes(operation.type)) blockers.push("Операция не включена в белый список политики исполнения.");
  if (external && connection?.dataMode !== "api" && connection?.dataMode !== "demo") blockers.push("Для внешнего действия требуется API-подключение.");
  if (!supported) blockers.push("Для операции нет подтверждённого исполнительного адаптера.");
  return {
    operation: operation.type,
    scope: operation.scope || "internal",
    reversible: operation.reversible !== false,
    supported,
    ready: blockers.length === 0,
    blockers,
    safeguards: [
      "Действие должно быть предварительно согласовано.",
      external ? "Результат и ответ площадки сохраняются в журнале." : "Создаётся внутренняя задача без изменения кабинета.",
      operation.reversible === false ? "Откат недоступен." : "Для поддерживаемой внешней операции доступен откат."
    ]
  };
}

export async function executeAction({ action, connection, credentials, policy, dryRun = false }) {
  const preview = previewExecution(action, connection, policy);
  if (dryRun) return { preview, dryRun: true };
  if (!preview.ready && preview.scope === "external") throw new Error(preview.blockers.join(" "));
  const operation = action.operation || { type: "create_work_item", scope: "internal" };
  if (operation.scope !== "external") {
    return {
      preview, result: { type: "work_item", title: action.title, payload: operation.payload || {}, state: "created" },
      rollback: null
    };
  }
  if (connection?.dataMode === "demo") {
    return {
      preview,
      result: { type: "simulated_external", provider: action.marketplace, operation: operation.type, payload: operation.payload || {}, state: "completed" },
      rollback: { marketplace: "demo", type: "restore_simulation", payload: operation.payload || {} }
    };
  }
  if (action.marketplace === "wildberries" && operation.type === "pause_campaign") {
    if (!credentials?.token) throw new Error("API-токен Wildberries не найден.");
    const result = await wbCampaignState(credentials, operation.payload?.campaignId || action.entityId, "pause");
    return {
      preview, result,
      rollback: { marketplace: "wildberries", type: "resume_campaign", payload: { campaignId: result.campaignId } }
    };
  }
  if (action.marketplace === "ozon" && operation.type === "pause_campaign") {
    const result = await ozonCampaignState(credentials, operation.payload?.campaignId || action.entityId, "pause");
    return {
      preview, result,
      rollback: { marketplace: "ozon", type: "resume_campaign", payload: { campaignId: result.campaignId } }
    };
  }
  throw new Error("Исполнительный адаптер операции пока не поддерживается.");
}

export async function rollbackExecution({ execution, credentials }) {
  if (!execution.rollback) throw new Error("Для этой операции откат не предусмотрен.");
  if (execution.rollback.marketplace === "wildberries" && execution.rollback.type === "resume_campaign") {
    if (!credentials?.token) throw new Error("API-токен Wildberries не найден.");
    return wbCampaignState(credentials, execution.rollback.payload.campaignId, "start");
  }
  if (execution.rollback.marketplace === "ozon" && execution.rollback.type === "resume_campaign") {
    return ozonCampaignState(credentials, execution.rollback.payload.campaignId, "start");
  }
  if (execution.rollback.marketplace === "demo") return { provider: "demo", state: "restored" };
  throw new Error("Адаптер отката не поддерживается.");
}
