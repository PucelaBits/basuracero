let runtimeConfig = null

function buildDefaults() {
  return {
    NOTIFICATIONS_ENABLED: false,
    NOTIFICATIONS_MANUAL_ENABLED: false,
    NOTIFICATIONS_MANUAL_CONSENT_VERSION: '',
    NOTIFICATIONS_MANUAL_COOLDOWN_DAYS: '',
    NOTIFICATIONS_MUNICIPAL_REMINDER_ENABLED: false,
    NOTIFICATIONS_MUNICIPAL_CONSENT_VERSION: '',
    NOTIFICATIONS_PRIVACY_CONTROLLER: '',
    NOTIFICATIONS_PRIVACY_CONTACT: '',
    NOTIFICATIONS_PRIVACY_PROVIDER: '',
    NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO: '',
    APP_NAME: import.meta.env.VITE_APP_NAME || 'Basura Cero',
    APP_SUBTITLE: import.meta.env.VITE_APP_SUBTITLE || 'Pucela',
    APP_DESCRIPTION: import.meta.env.VITE_APP_DESCRIPTION || 'Sistema colaborativo de incidencias urbanas',
    APP_LOGO_PATH: import.meta.env.VITE_APP_LOGO_PATH || '/img/default/logo.png',
    APP_FAVICON_PATH: import.meta.env.VITE_APP_FAVICON_PATH || '/img/default/favicon.png',
    APP_PRIMARY_COLOR: import.meta.env.VITE_APP_PRIMARY_COLOR || '#4b3481',
    APP_SECONDARY_COLOR: import.meta.env.VITE_APP_SECONDARY_COLOR || '#7361a0',
    APP_BACKGROUND_COLOR: import.meta.env.VITE_APP_BACKGROUND_COLOR || '#ffffff',
    APP_SUCCESS_COLOR: import.meta.env.VITE_APP_SUCCESS_COLOR || '#4caf50',
    APP_ERROR_COLOR: import.meta.env.VITE_APP_ERROR_COLOR || '#f44336',
    APP_WARNING_COLOR: import.meta.env.VITE_APP_WARNING_COLOR || '#ffc107',
    APP_INFO_COLOR: import.meta.env.VITE_APP_INFO_COLOR || '#2196f3',
    APP_SOCIAL_LINKS: import.meta.env.VITE_APP_SOCIAL_LINKS || '[]',
    VITE_INSTRUCCIONES_REGISTRO: import.meta.env.VITE_INSTRUCCIONES_REGISTRO || '',
    TEXTO_BOTON_RESOLVER: import.meta.env.VITE_TEXTO_BOTON_RESOLVER || 'Resolver',
    TEXTO_ESTADO_SOLUCIONADO: import.meta.env.VITE_TEXTO_ESTADO_SOLUCIONADO || 'Solucionada',
    WHATSAPP_SHARE_ENABLED: import.meta.env.VITE_WHATSAPP_SHARE_ENABLED || 'false',
    WHATSAPP_SHARE_RECIPIENT_NAME: import.meta.env.VITE_WHATSAPP_SHARE_RECIPIENT_NAME || 'Ayuntamiento',
    WHATSAPP_SHARE_PHONE: import.meta.env.VITE_WHATSAPP_SHARE_PHONE || '',
    WHATSAPP_REQUIRE_ACTIVATION: import.meta.env.VITE_WHATSAPP_REQUIRE_ACTIVATION || 'true',
    WHATSAPP_SHARE_BUTTON_TEXT: import.meta.env.VITE_WHATSAPP_SHARE_BUTTON_TEXT || 'Compartir por WhatsApp',
    WHATSAPP_SHARE_REPORT_COUNT_TEXT_SINGULAR: import.meta.env.VITE_WHATSAPP_SHARE_REPORT_COUNT_TEXT_SINGULAR || '1 persona informó al ayuntamiento',
    WHATSAPP_SHARE_REPORT_COUNT_TEXT_PLURAL: import.meta.env.VITE_WHATSAPP_SHARE_REPORT_COUNT_TEXT_PLURAL || '{count} personas informaron al ayuntamiento',
    WHATSAPP_SHARE_DIALOG_TITLE: import.meta.env.VITE_WHATSAPP_SHARE_DIALOG_TITLE || 'Compartir por WhatsApp',
    WHATSAPP_SHARE_DIALOG_TEXT: import.meta.env.VITE_WHATSAPP_SHARE_DIALOG_TEXT || 'Se abrirá el WhatsApp del organismo responsable.',
    WHATSAPP_SHARE_DIALOG_NOTE: import.meta.env.VITE_WHATSAPP_SHARE_DIALOG_NOTE || 'Después, pega la información de la incidencia.',
    WHATSAPP_SHARE_DIALOG_FINAL_STEP: import.meta.env.VITE_WHATSAPP_SHARE_DIALOG_FINAL_STEP || '',
    FRIENDLYCAPTCHA_ENABLED: import.meta.env.VITE_FRIENDLYCAPTCHA_ENABLED || (import.meta.env.PROD ? 'true' : 'false'),
    FRIENDLYCAPTCHA_SITEKEY: import.meta.env.VITE_FRIENDLYCAPTCHA_SITEKEY || '',
    ANALYTICS_PROVIDER: import.meta.env.VITE_ANALYTICS_PROVIDER || 'none',
    MATOMO_URL: import.meta.env.VITE_MATOMO_URL || '',
    MATOMO_SITE_ID: import.meta.env.VITE_MATOMO_SITE_ID || '',
    GA_ID: import.meta.env.VITE_GA_ID || '',
    CIUDAD_LAT_MIN: import.meta.env.VITE_CIUDAD_LAT_MIN || '41.5410',
    CIUDAD_LAT_MAX: import.meta.env.VITE_CIUDAD_LAT_MAX || '41.7195078',
    CIUDAD_LON_MIN: import.meta.env.VITE_CIUDAD_LON_MIN || '-4.8835282',
    CIUDAD_LON_MAX: import.meta.env.VITE_CIUDAD_LON_MAX || '-4.6481',
    MAPA_CENTRO_LAT: import.meta.env.VITE_MAPA_CENTRO_LAT || '41.652251',
    MAPA_CENTRO_LON: import.meta.env.VITE_MAPA_CENTRO_LON || '-4.724532',
    MAPA_ZOOM_INICIAL: import.meta.env.VITE_MAPA_ZOOM_INICIAL || '13',
    CARTO_API_KEY: import.meta.env.VITE_CARTO_API_KEY || '',
    SEARCH_REGION_LIMIT_ENABLED: import.meta.env.VITE_SEARCH_REGION_LIMIT_ENABLED || 'true',
    SEARCH_REGION_QUERY: import.meta.env.VITE_SEARCH_REGION_QUERY || '',
    DISTANCIA_MAXIMA_CERCANAS: import.meta.env.VITE_DISTANCIA_MAXIMA_CERCANAS || '1000'
  }
}

export async function loadRuntimeConfig() {
  const defaults = buildDefaults()
  try {
    const response = await fetch('/api/config', { cache: 'no-store' })
    runtimeConfig = response.ok ? { ...defaults, ...(await response.json()) } : defaults
  } catch (_error) {
    runtimeConfig = defaults
  }
  return runtimeConfig
}

export function getRuntimeConfig() {
  if (!runtimeConfig) runtimeConfig = buildDefaults()
  return runtimeConfig
}

// Freeze the exact consent terms used by the current form/dialog. A stale
// client submits its displayed marker, never a newly refreshed shorter period.
export function manualConsentSnapshot(config) {
  if (![true, 'true'].includes(config?.NOTIFICATIONS_ENABLED) ||
      ![true, 'true'].includes(config?.NOTIFICATIONS_MANUAL_ENABLED)) return null
  const version = config.NOTIFICATIONS_MANUAL_CONSENT_VERSION
  if (version === 'v5-manual-extra') return Object.freeze({ version, days: 30 })
  const match = typeof version === 'string' && /^v7-manual-extra:([1-9][0-9]{0,2})$/.exec(version)
  if (!match) return null
  const days = Number(match[1])
  if (!Number.isSafeInteger(days) || days < 8 || days > 365 ||
      config.NOTIFICATIONS_MANUAL_COOLDOWN_DAYS !== match[1]) return null
  return Object.freeze({ version, days })
}
