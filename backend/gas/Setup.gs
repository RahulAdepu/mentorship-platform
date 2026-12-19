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
  var defaultSettings = {
    bookingsOpen: true,
    registrationMode: APP_CONFIG.DEFAULTS.DEFAULT_REGISTRATION_MODE,
    defaultDurationMin: 60,
    bufferMinutes: 15,
    windowStartHourIst: 9,
    windowEndHourIst: 20,
    cancelCutoffHours: 12,
    bookingDeadlineHours: 24,
    maxActiveBookingsPerCandidate: 1,
    defaultCapacityPerSlot: 2,
    defaultBreaks: [
      { id: 'brk_morning', label: 'Morning Tea Break', startMinuteIst: 660, endMinuteIst: 675 },
      { id: 'brk_lunch', label: 'Lunch Break', startMinuteIst: 780, endMinuteIst: 840 },
      { id: 'brk_evening', label: 'Evening Break', startMinuteIst: 1020, endMinuteIst: 1035 },
    ],
    defaultRubric: [
      { id: 'problem_solving', label: 'Problem Solving & Approach', maxScore: 5 },
      { id: 'fundamentals', label: 'Core Fundamentals', maxScore: 5 },
      { id: 'communication', label: 'Communication & Clarity', maxScore: 5 },
      { id: 'ownership', label: 'Mindset & Ownership', maxScore: 5 },
    ],
  };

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

  return { ok: true, tables: tableNames.length };
}
