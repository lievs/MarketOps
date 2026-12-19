const methods = new Set(['getChat', 'getUpdates', 'sendMessage'])
const tokenPattern = /^\d{5,16}:[A-Za-z0-9_-]{25,100}$/

function reject(status, reason) {
  return Response.json({ error: reason }, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-MarketOps-Relay-Error': reason },
  })
}

async function authorized(received, secret) {
  const encode = new TextEncoder()
  const hashes = await Promise.all([received, `Bearer ${secret}`].map(value =>
    crypto.subtle.digest('SHA-256', encode.encode(value))))
  const [actual, expected] = hashes.map(hash => new Uint8Array(hash))
  let difference = 0
  for (let i = 0; i < actual.length; i += 1) difference |= actual[i] ^ expected[i]
  return difference === 0
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/telegram' || request.method !== 'POST') {
      return reject(404, 'route_not_found')
    }
    const secret = env.MARKETOPS_TELEGRAM_RELAY_SECRET
    if (!secret || secret.length < 32) return reject(503, 'relay_not_configured')
    if (!await authorized(request.headers.get('Authorization') ?? '', secret)) {
      return reject(401, 'relay_authentication_failed')
    }

    const body = await request.json().catch(() => null)
    if (typeof body?.bot_token !== 'string' || !tokenPattern.test(body.bot_token)
        || !methods.has(body.method) || !body.params || typeof body.params !== 'object' || Array.isArray(body.params)) {
      return reject(400, 'invalid_relay_request')
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    try {
      const upstream = await fetch(`https://api.telegram.org/bot${body.bot_token}/${body.method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body.params),
        redirect: 'manual',
        signal: controller.signal,
      })
      if (upstream.status >= 300 && upstream.status < 400) return reject(502, 'telegram_unexpected_redirect')
      const headers = {
        'Cache-Control': 'no-store',
        'Content-Type': upstream.headers.get('Content-Type') ?? 'application/json',
      }
      return new Response(upstream.body, { status: upstream.status, headers })
    } catch {
      return reject(502, controller.signal.aborted ? 'telegram_connection_timeout' : 'telegram_connection_lost')
    } finally {
      clearTimeout(timer)
    }
  },
}
