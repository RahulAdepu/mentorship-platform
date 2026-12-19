/**
 * Core security primitives for Google Apps Script (V8 runtime).
 * Covers hashing, constant-time compare, formula-injection neutralization,
 * input validation, rate limiting, and safe DTO sanitization.
 */
var Security = (function () {
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  var OTP_RE = /^\d{6}$/;

  function sha256Hex(input) {
    var bytes = Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      String(input),
      Utilities.Charset.UTF_8,
    );
    return bytes
      .map(function (b) {
        var unsigned = b < 0 ? b + 256 : b;
        return ('0' + unsigned.toString(16)).slice(-2);
      })
      .join('');
  }

  function hashWithPepper(value, contextLabel) {
    return sha256Hex(APP_CONFIG.getOtpPepper() + '|' + contextLabel + '|' + String(value));
  }

  function timingSafeEqual(a, b) {
    var sa = String(a);
    var sb = String(b);
    if (sa.length !== sb.length) return false;
    var diff = 0;
    for (var i = 0; i < sa.length; i++) {
      diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
    }
    return diff === 0;
  }

  function generateOpaqueToken() {
    // Combines two UUIDv4 values + SHA-256 for 256-bit opaque session tokens.
    return sha256Hex(Utilities.getUuid() + '|' + Utilities.getUuid() + '|' + Date.now());
  }

  function generateSixDigitOtp() {
    var hash = sha256Hex(Utilities.getUuid() + '|' + Math.random() + '|' + Date.now());
    var num = parseInt(hash.slice(0, 8), 16) % 1000000;
    return ('000000' + String(num)).slice(-6);
  }

  function normalizeEmail(email) {
    return String(email || '').trim().toLowerCase();
  }

  function isValidEmail(email) {
    var norm = normalizeEmail(email);
    return norm.length >= 5 && norm.length <= 254 && EMAIL_RE.test(norm);
  }

  function isValidOtp(code) {
    return OTP_RE.test(String(code || '').trim());
  }

  function sanitizeText(value, maxLen) {
    var limit = maxLen || 500;
    var str = String(value || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
    return str.length > limit ? str.slice(0, limit) : str;
  }

  /**
   * Forces every string to be stored as plain text. Sheets drops the leading apostrophe on read.
   * This blocks formula injection, and also stops Sheets turning "2026-12-26", "3-4" or "false"
   * into dates and booleans.
   */
  function safeSheetCell(value) {
    return typeof value === 'string' && value !== '' ? "'" + value : value;
  }

  function isSafeHttpUrl(raw) {
    if (!raw) return false;
    return /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(String(raw).trim());
  }

  /**
   * Fixed-window rate limiter. The window number is part of the key, so steady use never
   * extends an old window into a lockout.
   */
  function checkRateLimit(bucketKey, maxRequests, windowSeconds) {
    var cache = CacheService.getScriptCache();
    var windowId = Math.floor(Date.now() / (windowSeconds * 1000));
    var key = 'rl_' + sha256Hex(bucketKey + '|' + windowId).slice(0, 32);
    var current = Number(cache.get(key) || '0');
    if (current >= maxRequests) {
      return false;
    }
    cache.put(key, String(current + 1), windowSeconds);
    return true;
  }

  function toUserDTO(row) {
    return {
      id: String(row.id),
      email: String(row.email),
      fullName: String(row.fullName),
      role: String(row.role),
      emailVerified: row.emailVerified === true || row.emailVerified === 'TRUE',
      status: String(row.status),
      timezone: String(row.timezone || APP_CONFIG.DEFAULTS.CANONICAL_TIMEZONE),
      lastLoginAt: row.lastLoginAt ? String(row.lastLoginAt) : null,
    };
  }

  function redactForAudit(obj) {
    var forbidden = ['token', 'tokenHash', 'code', 'codeHash', 'otp', 'pepper', 'secret', 'password'];
    var out = {};
    Object.keys(obj || {}).forEach(function (k) {
      out[k] = forbidden.indexOf(k) >= 0 ? '[REDACTED]' : obj[k];
    });
    return out;
  }

  /** Throws an error whose code and message are safe to show to the caller. */
  function fail(code, message) {
    var err = new Error(message);
    err.code = code;
    err.safe = true;
    throw err;
  }

  function okResponse(requestId, data) {
    return { ok: true, requestId: requestId, data: data };
  }

  function errResponse(requestId, code, message) {
    return { ok: false, requestId: requestId, error: { code: code, message: message } };
  }

  return {
    sha256Hex: sha256Hex,
    hashWithPepper: hashWithPepper,
    timingSafeEqual: timingSafeEqual,
    generateOpaqueToken: generateOpaqueToken,
    generateSixDigitOtp: generateSixDigitOtp,
    normalizeEmail: normalizeEmail,
    isValidEmail: isValidEmail,
    isValidOtp: isValidOtp,
    sanitizeText: sanitizeText,
    safeSheetCell: safeSheetCell,
    isSafeHttpUrl: isSafeHttpUrl,
    checkRateLimit: checkRateLimit,
    toUserDTO: toUserDTO,
    redactForAudit: redactForAudit,
    fail: fail,
    okResponse: okResponse,
    errResponse: errResponse,
  };
})();
