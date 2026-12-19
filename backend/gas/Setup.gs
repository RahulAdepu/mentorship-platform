/**
 * One-time idempotent database initializer.
 * Run initializeDatabase() manually from the Apps Script editor after setting Script Properties:
 *   SPREADSHEET_ID, OTP_PEPPER, FOUNDER_EMAIL
 */
function initializeDatabase() {
  var ss = SpreadsheetApp.openById(APP_CONFIG.getSpreadsheetId());
  var tableNames = Object.keys(SheetsRepo.SCHEMAS);

  tableNames.forEach(function (name) {
    var headers = SheetsRepo.SCHEMAS[name].headers;
    var sheet = ss.getSheetByName(name);

    if (!sheet) {
      sheet = ss.insertSheet(name);
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
      sheet.setFrozenRows(1);

      var protection = sheet.protect().setDescription('Platform managed table: ' + name);
      protection.setWarningOnly(true);
    } else if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
      sheet.setFrozenRows(1);
    } else {
      // Validate existing header row matches canonical schema without overwriting data.
      var existing = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
      var matches = headers.every(function (h, idx) {
        return String(existing[idx] || '') === h;
      });
      if (!matches) {
        throw new Error('Schema header mismatch on tab: ' + name + '. Resolve manually before proceeding.');
      }
    }
  });

  // Bootstrap default system_settings safely (insert only if absent).
  var defaultSettings = BookingService.defaultSettings();

  Object.keys(defaultSettings).forEach(function (key) {
    if (!SheetsRepo.findByPk('system_settings', key)) {
      SheetsRepo.insert('system_settings', {
        key: key,
        valueJson: JSON.stringify(defaultSettings[key]),
        updatedBy: 'setup',
        updatedAt: SheetsRepo.nowIso(),
      });
    }
  });

  // Bootstrap primary Founder account if no users exist yet.
  var founderEmail = APP_CONFIG.getFounderEmail();
  var users = SheetsRepo.listAll('users');
  var hasFounder = users.some(function (u) {
    return String(u.email).toLowerCase() === founderEmail;
  });

  if (!hasFounder) {
    var ts = SheetsRepo.nowIso();
    var founder = {
      id: SheetsRepo.nextId('usr'),
      email: founderEmail,
      fullName: 'Platform Founder',
      role: 'FOUNDER',
      emailVerified: true,
      status: 'ACTIVE',
      timezone: APP_CONFIG.DEFAULTS.CANONICAL_TIMEZONE,
      lastLoginAt: '',
      createdAt: ts,
      updatedAt: ts,
      version: 1,
    };
    SheetsRepo.insert('users', founder);
    SheetsRepo.appendAudit(null, 'setup.bootstrapFounder', 'user', founder.id, 'Bootstrapped primary Founder account', {
      email: founderEmail,
      role: 'FOUNDER',
    });
  }

  installTriggers();
  return { ok: true, tables: tableNames.length };
}

/** Schedules the notification queue and the daily cleanup. Safe to run more than once. */
function installTriggers() {
  var wanted = ['processNotificationQueue', 'dailyMaintenance'];
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (wanted.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('processNotificationQueue').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('dailyMaintenance').timeBased().everyDays(1).atHour(3).create();
}

/** Trigger entry point: delivers queued email and calendar events. */
function processNotificationQueue() {
  return NotificationService.processQueue();
}

/** Trigger entry point: removes sign-in codes and sessions that can no longer be used. */
function dailyMaintenance() {
  var now = Date.now();
  return SheetsRepo.withScriptLock(function () {
    return {
      challenges: SheetsRepo.deleteWhere('auth_challenges', function (c) {
        return new Date(c.expiresAt).getTime() < now;
      }),
      sessions: SheetsRepo.deleteWhere('sessions', function (s) {
        return Boolean(s.revokedAt) || new Date(s.expiresAt).getTime() < now;
      }),
    };
  });
}
