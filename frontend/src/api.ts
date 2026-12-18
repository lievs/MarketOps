export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export async function api<T>(path: string, method = 'GET', body?: unknown, version?: number): Promise<T> {
  const headers: Record<string, string> = {}
  if (method !== 'GET') {
    headers['Content-Type'] = body instanceof Blob ? 'application/octet-stream' : 'application/json'
    const csrf = document.cookie.split('; ').find(cookie => cookie.startsWith('marketops_csrf='))?.split('=')[1]
    if (csrf) headers['X-CSRF-Token'] = decodeURIComponent(csrf)
  }
  if (version !== undefined) headers['If-Match'] = `"${version}"`
  const response = await fetch(`/api/v1${path}`, {
    method, headers, body: body instanceof Blob ? body : body === undefined ? undefined : JSON.stringify(body),
  })
  if (response.status === 204) return undefined as T
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    if (response.status === 401 && !['/auth/me', '/auth/login', '/auth/register', '/auth/demo'].includes(path)) {
      window.dispatchEvent(new Event('marketops:session-lost'))
    }
    const detail = typeof data?.detail === 'string' ? data.detail : data?.detail?.[0]?.message
    throw new ApiError(response.status, detail || 'Не удалось выполнить запрос')
  }
  return data as T
}
