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
    RATE_LIMIT_MAX_REQUESTS: 30,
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
    getBackupFolderId: function () {
      return getProp('BACKUP_FOLDER_ID', false);
    },
    getAllowedOrigins: function () {
      var raw = getProp('ALLOWED_ORIGINS', false);
      return raw ? raw.split(',').map(function (s) { return s.trim(); }).filter(Boolean) : [];
    },
  };
})();
