const crypto = require('crypto');
const path = require('path');

let runtimeDisabled = false;
function disableNotificationsRuntime() { runtimeDisabled = true; }
function readNotificationConfig(env = process.env) {
  const requested = env.NOTIFICATIONS_ENABLED === 'true';
  const controller = String(env.NOTIFICATIONS_PRIVACY_CONTROLLER || '').trim().slice(0, 300);
  const contact = String(env.NOTIFICATIONS_PRIVACY_CONTACT || '').trim().slice(0, 300);
  const provider = String(env.NOTIFICATIONS_PRIVACY_PROVIDER || '').trim().slice(0, 300);
  const additionalInfo = String(env.NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO || '').trim().slice(0, 1000);
  const workerToken = String(env.NOTIFICATIONS_WORKER_TOKEN || '');
  const key = Buffer.from(String(env.NOTIFICATIONS_SECRET || ''), 'base64');
  let baseURL;
  try {
    const parsed = new URL(env.NOTIFICATIONS_PUBLIC_BASE_URL || '');
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && parsed.pathname === '/' && !parsed.search && !parsed.hash) baseURL = parsed.origin;
  } catch (_) { /* Invalid configuration stays disabled. */ }
  const port = Number(env.NOTIFICATIONS_INTERNAL_PORT || 5051);
  const enabled = !runtimeDisabled && requested && Boolean(controller && contact && provider && additionalInfo && baseURL && key.length === 32 && workerToken.length >= 32 && Number.isInteger(port) && port > 1024 && port < 65536 && port !== Number(env.PORT || 5050));
  const appName = String(env.APP_NAME || env.VITE_APP_NAME || 'Basura Cero').trim().slice(0,100);
  const colorValue = String(env.APP_PRIMARY_COLOR || '#4b3481').trim();
  const primaryColor = /^#[0-9a-f]{6}$/i.test(colorValue) ? colorValue : '#4b3481';
  const uploadsDir = env.UPLOADS_DIR ? path.resolve(env.UPLOADS_DIR) : path.join(__dirname,'..','..','..','uploads');
  const includePublicPhoto = env.NOTIFICATIONS_INCLUDE_PUBLIC_PHOTO !== 'false';
  return { enabled, requested, controller, contact, provider, additionalInfo, workerToken, key, baseURL, port, appName, primaryColor, uploadsDir, includePublicPhoto, policyVersion: 'v4-7d-incidence-lifetime-3-public-context' };
}
function publicNotificationSettings(config = readNotificationConfig()) {
  return {
    NOTIFICATIONS_ENABLED: config.enabled ? 'true' : 'false',
    NOTIFICATIONS_PRIVACY_CONTROLLER: config.enabled ? config.controller : '',
    NOTIFICATIONS_PRIVACY_CONTACT: config.enabled ? config.contact : '',
    NOTIFICATIONS_PRIVACY_PROVIDER: config.enabled ? config.provider : '',
    NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO: config.enabled ? config.additionalInfo : ''
  };
}
function secureEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
module.exports = { readNotificationConfig, publicNotificationSettings, secureEqual, disableNotificationsRuntime };
