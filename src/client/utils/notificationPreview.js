// Email-action data is deliberately read without putting the secret in the URL.
export const validEmailActionToken = token => typeof token === 'string' && /^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(token)
export const validIncidentId = id => Number.isSafeInteger(id) && id > 0
export const validPreviewText = value => typeof value === 'string' && value.length <= 512

export function safePreviewPhoto(photo) {
  return typeof photo === 'string' && !photo.includes('..') &&
    /^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]{0,179}\.(?:jpe?g|png|webp)$/i.test(photo)
    ? photo : null
}

export async function notificationPost(endpoint, body) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal,
      body: JSON.stringify(body),
    })
    let data = null
    // A malformed successful body is not a network failure: the caller must
    // reject it instead of treating it as an unavailable optional preview.
    if (response.ok) {
      try { data = await response.json() } catch (error) {
        if (controller.signal.aborted) throw error
        // Invalid JSON without a transport timeout.
      }
    }
    return { status: response.status, data }
  } finally { clearTimeout(timer) }
}

export function validPreview(data) {
  return data?.ok === true && validIncidentId(data.incidenciaId) &&
    validPreviewText(data.street) && validPreviewText(data.type)
}
