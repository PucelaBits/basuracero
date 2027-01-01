const crypto = require('crypto');
const path = require('path');

// Only these non-secret, operational/product settings may be persisted or edited.
// Transport credentials, encryption, server address/port and network configuration stay in env.
const NOTIFICATION_SETTING_SPECS = Object.freeze({
  NOTIFICATIONS_ENABLED: { defaultValue: 'false', type: 'boolean' },
  NOTIFICATIONS_REOPEN_EMAIL_ENABLED: { defaultValue: 'false', type: 'boolean' },
  NOTIFICATIONS_INCLUDE_PUBLIC_PHOTO: { defaultValue: 'true', type: 'boolean' },
  NOTIFICATIONS_PRIVACY_CONTROLLER: { defaultValue: '', maxLength: 300 },
  NOTIFICATIONS_PRIVACY_CONTACT: { defaultValue: '', maxLength: 254, type: 'optionalEmail' },
  NOTIFICATIONS_PRIVACY_PROVIDER: { defaultValue: '', maxLength: 300 },
  NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO: { defaultValue: '', maxLength: 1000 },
  NOTIFICATIONS_MUNICIPAL_REMINDER_ENABLED: { defaultValue: 'false', type: 'boolean' },
  NOTIFICATIONS_MANUAL_ENABLED: { defaultValue: 'false', type: 'boolean' },
  NOTIFICATIONS_MANUAL_COOLDOWN_DAYS: { defaultValue: '30', type: 'integer', min: 8, max: 365 },
  NOTIFICATIONS_MANUAL_DAILY_LIMIT: { defaultValue: '10', type: 'integer', min: 1, max: 10 },
  NOTIFICATIONS_MANUAL_BATCH_LIMIT: { defaultValue: '250', type: 'integer', min: 1, max: 250 },
  NOTIFICATIONS_MANUAL_QUEUE_LIMIT: { defaultValue: '250', type: 'integer', min: 1, max: 250 }
});
const NOTIFICATION_SETTING_KEYS = Object.freeze(Object.keys(NOTIFICATION_SETTING_SPECS));
const LEGACY_MANUAL_POLICY_VERSION = 'v5-manual-extra';
const MANUAL_POLICY_VERSION = 'v7-manual-extra';
function parseManualConsentMarker(marker) {
  if(marker===LEGACY_MANUAL_POLICY_VERSION)return {version:LEGACY_MANUAL_POLICY_VERSION,days:30};
  if(typeof marker!=='string')return null;
  const match=/^v7-manual-extra:([1-9][0-9]{0,2})$/.exec(marker);
  const days=match&&match[0]===marker?Number(match[1]):0;
  return days>=8&&days<=365?{version:MANUAL_POLICY_VERSION,days}:null;
}
const MUNICIPAL_POLICY_VERSION = 'v6-municipal-24h';
const POLICY_VERSION = 'v4-7d-incidence-lifetime-3-public-context';
const SETTINGS_SEED_MARKER = '_NOTIFICATIONS_SETTINGS_SEEDED_V1';
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);

function isValidNotificationSetting(key, value) {
  const spec = NOTIFICATION_SETTING_SPECS[key];
  if (!spec || typeof value !== 'string') return false;
  if (spec.maxLength && value.length > spec.maxLength) return false;
  if (spec.type === 'boolean') return value === 'true' || value === 'false';
  if (spec.type === 'optionalEmail') return !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && !/[\p{Cc}\p{Cf}]/u.test(value);
  if (spec.type === 'integer') return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) >= spec.min && Number(value) <= spec.max;
  return true;
}
function notificationSettingValue(key, env = process.env) {
  const spec = NOTIFICATION_SETTING_SPECS[key];
  if (!spec) return undefined;
  const value = own(env, key) ? String(env[key] ?? '').trim() : spec.defaultValue;
  if (isValidNotificationSetting(key, value)) {
    if(key==='NOTIFICATIONS_MANUAL_ENABLED' && value==='true' && !readNotificationConfig(env).manualSettingsValid)return 'false';
    return value;
  }
  // Invalid enable flags fail closed, and an invalid photo flag must not unexpectedly expose a photo.
  return spec.type === 'boolean' ? 'false' : spec.defaultValue;
}
function notificationRawValue(key, env, settings) {
  const spec = NOTIFICATION_SETTING_SPECS[key];
  // A stored false or empty value is an intentional override, not a reason to fall back to env.
  return own(settings, key) ? String(settings[key] ?? '').trim() : own(env, key) ? String(env[key] ?? '').trim() : spec.defaultValue;
}

// Pure computation: a listener failure is runtime state managed in routes.js, not configuration.
function readNotificationConfig(env = process.env, settings = {}) {
  const raw = key => notificationRawValue(key, env, settings);
  const valid = key => isValidNotificationSetting(key, raw(key));
  const safe = key => valid(key) ? raw(key) : NOTIFICATION_SETTING_SPECS[key].defaultValue;
  const requested = raw('NOTIFICATIONS_ENABLED') === 'true';
  const controller = safe('NOTIFICATIONS_PRIVACY_CONTROLLER');
  const contact = safe('NOTIFICATIONS_PRIVACY_CONTACT');
  const provider = safe('NOTIFICATIONS_PRIVACY_PROVIDER');
  const additionalInfo = safe('NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO');
  const privacyReady = Boolean(controller && contact && provider && additionalInfo);
  const workerToken = String(env.NOTIFICATIONS_WORKER_TOKEN || '');
  const key = Buffer.from(String(env.NOTIFICATIONS_SECRET || ''), 'base64');
  let baseURL;
  try {
    const parsed = new URL(env.NOTIFICATIONS_PUBLIC_BASE_URL || '');
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && parsed.pathname === '/' && !parsed.search && !parsed.hash) baseURL = parsed.origin;
  } catch (_) { /* Invalid configuration stays disabled. */ }
  const port = Number(env.NOTIFICATIONS_INTERNAL_PORT || 5051);
  const infraReady = Boolean(baseURL && key.length === 32 && workerToken.length >= 32 && Number.isInteger(port) && port > 1024 && port < 65536 && port !== Number(env.PORT || 5050));
  const enabled = requested && privacyReady && infraReady;
  const reopenEmailEnabled = enabled && raw('NOTIFICATIONS_REOPEN_EMAIL_ENABLED') === 'true';
  const appName = String(own(settings,'APP_NAME') ? settings.APP_NAME || 'Basura Cero' : env.APP_NAME || env.VITE_APP_NAME || 'Basura Cero').trim().slice(0,100) || 'Basura Cero';
  const colorValue = String(own(settings,'APP_PRIMARY_COLOR') ? settings.APP_PRIMARY_COLOR || '#4b3481' : env.APP_PRIMARY_COLOR || '#4b3481').trim();
  const primaryColor = /^#[0-9a-f]{6}$/i.test(colorValue) ? colorValue : '#4b3481';
  const uploadsDir = env.UPLOADS_DIR ? path.resolve(env.UPLOADS_DIR) : path.join(__dirname,'..','..','..','uploads');
  const includePublicPhoto = raw('NOTIFICATIONS_INCLUDE_PUBLIC_PHOTO') === 'true';
  const manualRequested = raw('NOTIFICATIONS_MANUAL_ENABLED') === 'true';
  const manualCooldownDays = Number(safe('NOTIFICATIONS_MANUAL_COOLDOWN_DAYS'));
  const manualDailyLimit = Number(safe('NOTIFICATIONS_MANUAL_DAILY_LIMIT'));
  const manualBatchLimit = Number(safe('NOTIFICATIONS_MANUAL_BATCH_LIMIT'));
  const manualQueueLimit = Number(safe('NOTIFICATIONS_MANUAL_QUEUE_LIMIT'));
  const manualSettingsValid = ['NOTIFICATIONS_MANUAL_COOLDOWN_DAYS','NOTIFICATIONS_MANUAL_DAILY_LIMIT','NOTIFICATIONS_MANUAL_BATCH_LIMIT','NOTIFICATIONS_MANUAL_QUEUE_LIMIT'].every(valid) && manualBatchLimit <= manualQueueLimit;
  const manualEnabled = enabled && manualRequested && manualSettingsValid;
  const whatsappSetting=(key,fallback='')=>String(own(settings,key)?settings[key]:env['VITE_'+key]??fallback).trim();
  const municipalChannelEnabled=whatsappSetting('WHATSAPP_SHARE_ENABLED','false')==='true'&&/^[1-9][0-9]{6,14}$/.test(whatsappSetting('WHATSAPP_SHARE_PHONE').replace(/^\+/, ''));
  const recipientName=whatsappSetting('WHATSAPP_SHARE_RECIPIENT_NAME','Ayuntamiento').replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,100)||'Ayuntamiento';
  const municipalRequested=raw('NOTIFICATIONS_MUNICIPAL_REMINDER_ENABLED')==='true';
  const municipalEnabled=enabled&&municipalRequested&&municipalChannelEnabled;
  return { enabled, reopenEmailEnabled, requested, infraReady, privacyReady, controller, contact, provider, additionalInfo, workerToken, key, baseURL, port, appName, primaryColor, uploadsDir, includePublicPhoto,
    manualRequested, manualEnabled, manualSettingsValid, manualCooldownDays, manualDailyLimit, manualBatchLimit, manualQueueLimit,
    policyVersion: POLICY_VERSION, manualPolicyVersion: MANUAL_POLICY_VERSION, municipalEnabled,municipalRequested,municipalChannelEnabled,recipientName };
}

// `all` must be the caller's connection (inside the notification transaction for claims/subscribe).
// Never query, persist or use technical credentials from app_settings.
async function readNotificationPolicyFromDb(all, env = process.env) {
  const keys = [...NOTIFICATION_SETTING_KEYS, 'APP_NAME', 'APP_PRIMARY_COLOR','WHATSAPP_SHARE_ENABLED','WHATSAPP_SHARE_PHONE','WHATSAPP_SHARE_RECIPIENT_NAME'];
  const rows = await all(`SELECT key,value FROM app_settings WHERE key IN (${keys.map(()=>'?').join(',')})`, keys);
  const settings = Object.fromEntries(rows.filter(row => keys.includes(row.key)).map(row => [row.key,row.value]));
  return readNotificationConfig(env, settings);
}
function publicNotificationSettings(config = readNotificationConfig()) {
  return {
    NOTIFICATIONS_ENABLED: config.enabled ? 'true' : 'false',
    NOTIFICATIONS_PRIVACY_CONTROLLER: config.enabled ? config.controller : '',
    NOTIFICATIONS_PRIVACY_CONTACT: config.enabled ? config.contact : '',
    NOTIFICATIONS_PRIVACY_PROVIDER: config.enabled ? config.provider : '',
    NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO: config.enabled ? config.additionalInfo : '',
    NOTIFICATIONS_MANUAL_ENABLED: config.enabled && config.manualEnabled ? 'true' : 'false',
    NOTIFICATIONS_MANUAL_CONSENT_VERSION: config.enabled && config.manualEnabled ? `${MANUAL_POLICY_VERSION}:${config.manualCooldownDays}` : '',
    NOTIFICATIONS_MANUAL_COOLDOWN_DAYS: config.enabled && config.manualEnabled ? String(config.manualCooldownDays) : '',
    NOTIFICATIONS_MUNICIPAL_REMINDER_ENABLED: config.enabled&&config.municipalEnabled?'true':'false',
    NOTIFICATIONS_MUNICIPAL_CONSENT_VERSION: config.enabled&&config.municipalEnabled?MUNICIPAL_POLICY_VERSION:''
  };
}
function secureEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
module.exports = { readNotificationConfig, readNotificationPolicyFromDb, publicNotificationSettings, secureEqual, notificationSettingValue,
  isValidNotificationSetting, NOTIFICATION_SETTING_KEYS, NOTIFICATION_SETTING_SPECS, SETTINGS_SEED_MARKER, MANUAL_POLICY_VERSION, LEGACY_MANUAL_POLICY_VERSION, parseManualConsentMarker, MUNICIPAL_POLICY_VERSION };
