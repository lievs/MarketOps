import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";

const AUTHORIZE_URL = "https://auth.openai.com/api/accounts/authorize";
const TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token";
const DISCOVERY_URL = "https://auth.openai.com/.well-known/openid-configuration";
const RESOURCE = "https://api.openai.com/v1";
const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const VAULT_KEY = "integration-chatgpt";
const pendingSignIns = new Map();

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function expired(profile, marginMs = 120_000) {
  const savedAt = new Date(profile.savedAt || 0).getTime();
  return !savedAt || savedAt + Number(profile.expiresIn || 3600) * 1000 - marginMs <= Date.now();
}

async function tokenRequest(fields) {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
    signal: AbortSignal.timeout(30_000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error_description || payload.error || `OAuth вернул HTTP ${response.status}`);
  return payload;
}

async function verifyIdentity(idToken, { clientId, nonce }) {
  const discoveryResponse = await fetch(DISCOVERY_URL, { signal: AbortSignal.timeout(15_000) });
  if (!discoveryResponse.ok) throw new Error("Не удалось получить конфигурацию входа OpenAI.");
  const discovery = await discoveryResponse.json();
  const jwks = createRemoteJWKSet(new URL(discovery.jwks_uri));
  const { payload } = await jwtVerify(idToken, jwks, {
    issuer: discovery.issuer || "https://auth.openai.com",
    audience: clientId
  });
  if (payload.nonce !== nonce) throw new Error("OpenAI вернул неверный nonce. Вход отклонён.");
  if (!payload.sub) throw new Error("OpenAI не вернул идентификатор аккаунта.");
  return payload;
}

function normalizeScopes(scope) {
  return String(scope || "").split(/\s+/).filter(Boolean);
}

async function listModels(accessToken) {
  const response = await fetch(`${RESOURCE}/models`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(30_000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || "Не удалось получить модели подписки ChatGPT.");
  const items = payload.models || payload.data || [];
  return items
    .filter((item) => !item.visibility || item.visibility === "list")
    .map((item) => ({ slug: item.slug || item.id, name: item.display_name || item.name || item.slug || item.id }))
    .filter((item) => item.slug)
    .slice(0, 50);
}

export function getChatGPTConnection(vault) {
  const profile = vault.get(VAULT_KEY);
  if (!profile) return null;
  return {
    connected: true,
    sharing: (profile.scopes || []).includes("chatgpt.tokens.use.direct"),
    email: profile.email || null,
    name: profile.name || null,
    subject: profile.subject,
    clientId: profile.clientId,
    models: profile.models || [],
    savedAt: profile.savedAt
  };
}

export async function startChatGPTSignIn({ vault, redirectUri }) {
  const existing = vault.get(VAULT_KEY);
  const hostId = existing?.hostId || `urn:uuid:${randomUUID()}`;
  const state = base64url(randomBytes(32));
  const nonce = base64url(randomBytes(32));
  const verifier = base64url(randomBytes(64));
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const clientId = existing?.clientId || "dynamic_agent_client";
  const attempt = { state, nonce, verifier, redirectUri, hostId, clientId, existingSubject: existing?.subject || null, createdAt: Date.now() };
  pendingSignIns.set(state, attempt);
  for (const [key, value] of pendingSignIns) if (Date.now() - value.createdAt > 10 * 60_000) pendingSignIns.delete(key);

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: SCOPES,
    resource: RESOURCE,
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: challenge,
    ext_agent_host_id: hostId
  });
  if (clientId === "dynamic_agent_client") params.set("agent_name_hint", "Marketplace Operations Center");
  else {
    if (existing.idToken) params.set("id_token_hint", existing.idToken);
    if (existing.email) params.set("login_hint", existing.email);
  }
  return { authorizationUrl: `${AUTHORIZE_URL}?${params}`, state };
}

export async function completeChatGPTSignIn({ vault, query }) {
  const state = String(query.get("state") || "");
  const attempt = pendingSignIns.get(state);
  pendingSignIns.delete(state);
  if (!attempt) throw new Error("Сессия входа истекла. Начните подключение ещё раз.");
  if (query.get("error")) throw new Error(query.get("error_description") || "Доступ к ChatGPT не предоставлен.");
  const code = query.get("code");
  if (!code) throw new Error("OpenAI не вернул код авторизации.");
  const callbackClientId = query.get("client_id");
  const clientId = attempt.clientId === "dynamic_agent_client" ? callbackClientId : attempt.clientId;
  if (!clientId || clientId === "dynamic_agent_client") throw new Error("Регистрация клиента OpenAI не завершена.");
  if (callbackClientId && attempt.clientId !== "dynamic_agent_client" && callbackClientId !== attempt.clientId) throw new Error("OpenAI вернул другой client_id. Вход отклонён.");

  const tokens = await tokenRequest({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: attempt.verifier,
    redirect_uri: attempt.redirectUri,
    resource: RESOURCE
  });
  const identity = await verifyIdentity(tokens.id_token, { clientId, nonce: attempt.nonce });
  if (attempt.existingSubject && identity.sub !== attempt.existingSubject) throw new Error("Выбран другой аккаунт ChatGPT. Отключите прежний аккаунт перед заменой.");
  const scopes = normalizeScopes(tokens.scope || query.get("scope"));
  if (!scopes.includes("chatgpt.tokens.use.direct")) throw new Error("Использование подписки ChatGPT не разрешено.");
  const models = await listModels(tokens.access_token);
  const profile = {
    hostId: attempt.hostId,
    clientId,
    subject: identity.sub,
    email: identity.email || null,
    name: identity.name || identity.preferred_username || null,
    idToken: tokens.id_token,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in || 3600,
    earliestRefreshAt: tokens.earliest_refresh_at || null,
    scopes,
    models,
    savedAt: new Date().toISOString()
  };
  await vault.set(VAULT_KEY, profile);
  return getChatGPTConnection(vault);
}

export async function getChatGPTAccess(vault) {
  let profile = vault.get(VAULT_KEY);
  if (!profile) throw new Error("Сначала подключите подписку ChatGPT.");
  if (!(profile.scopes || []).includes("chatgpt.tokens.use.direct")) throw new Error("Для подключения не разрешено использование подписки ChatGPT.");
  if (expired(profile)) {
    if (!profile.refreshToken) throw new Error("Сессия ChatGPT истекла. Подключите аккаунт заново.");
    const tokens = await tokenRequest({
      grant_type: "refresh_token",
      client_id: profile.clientId,
      refresh_token: profile.refreshToken,
      resource: RESOURCE
    });
    profile = {
      ...profile,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || profile.refreshToken,
      idToken: tokens.id_token || profile.idToken,
      expiresIn: tokens.expires_in || 3600,
      earliestRefreshAt: tokens.earliest_refresh_at || null,
      scopes: normalizeScopes(tokens.scope || profile.scopes.join(" ")),
      savedAt: new Date().toISOString()
    };
    await vault.set(VAULT_KEY, profile);
  }
  return { accessToken: profile.accessToken, models: profile.models || [], profile };
}

export async function disconnectChatGPT(vault) {
  await vault.delete(VAULT_KEY);
}

export function unsafeDecodeIdentityForTests(idToken) {
  return decodeJwt(idToken);
}
