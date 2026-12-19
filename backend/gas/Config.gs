/**
 * Configuration loader backed strictly by Google Apps Script PropertiesService.
 * NEVER hardcode Spreadsheet IDs, Founder emails, peppers, or API secrets here.
 */
var APP_CONFIG = (function () {
  var DEFAULTS = {
    OTP_TTL_SECONDS: 600,
    OTP_MAX_ATTEMPTS: 5,
    OTP_REQUEST_COOLDOWN_SECONDS: 30,
    SESSION_TTL_ADMIN_HOURS: 24,
    SESSION_TTL_USER_HOURS: 168,
    MAX_LOCK_WAIT_MS: 10000,
    RATE_LIMIT_WINDOW_SECONDS: 60,
    RATE_LIMIT_MAX_REQUESTS: 120,
    SELF_SIGNUPS_PER_HOUR: 20,
    NOTIFICATION_MAX_ATTEMPTS: 5,
    NOTIFICATION_BATCH_SIZE: 20,
    EMAIL_QUOTA_RESERVE: 15, // kept back so sign-in codes still go out on a busy day
    DEFAULT_REGISTRATION_MODE: 'INVITE_ONLY',
    CANONICAL_TIMEZONE: 'Asia/Kolkata',
  };

  function getProp(key, required) {
    var val = PropertiesService.getScriptProperties().getProperty(key);
    if (required && (!val || !String(val).trim())) {
      throw new Error('Missing required Script Property: ' + key);
    }
    return val ? String(val).trim() : '';
  }

  return {
    DEFAULTS: DEFAULTS,
    getSpreadsheetId: function () {
      return getProp('SPREADSHEET_ID', true);
    },
    getOtpPepper: function () {
      return getProp('OTP_PEPPER', true);
    },
    getFounderEmail: function () {
      return getProp('FOUNDER_EMAIL', true).toLowerCase();
    },
    getAppEnv: function () {
      return getProp('APP_ENV', false) || 'production';
    },
    getAppUrl: function () {
      return getProp('APP_URL', false);
    },
    getCalendarId: function () {
      return getProp('CALENDAR_ID', false);
    },
  };
})();
