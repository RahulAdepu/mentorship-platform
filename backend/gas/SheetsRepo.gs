/**
 * Private Google Sheets Repository layer.
 * Abstracts storage so future migration to PostgreSQL/Supabase swaps only this layer.
 * Every mutation MUST execute inside withScriptLock().
 */
var SheetsRepo = (function () {
  var _ss = null;

  var SCHEMAS = {
    users: {
      pk: 'id',
      headers: [
        'id', 'email', 'fullName', 'role', 'emailVerified', 'status',
        'timezone', 'lastLoginAt', 'createdAt', 'updatedAt', 'version',
      ],
    },
    sessions: {
      pk: 'tokenHash',
      headers: ['tokenHash', 'userId', 'expiresAt', 'revokedAt', 'createdAt'],
    },
    auth_challenges: {
      pk: 'id',
      headers: ['id', 'email', 'codeHash', 'expiresAt', 'attempts', 'consumedAt', 'createdAt'],
    },
    candidates: {
      pk: 'userId',
      headers: [
        'userId', 'cohort', 'track', 'phone', 'profileLink',
        'adminNotes', 'status', 'createdAt', 'updatedAt', 'version',
      ],
    },
    interviewers: {
      pk: 'userId',
      headers: [
        'userId', 'specialtiesJson', 'maxDailyInterviews', 'meetingLink',
        'isActive', 'createdAt', 'updatedAt', 'version',
      ],
    },
    interview_slots: {
      pk: 'id',
      headers: [
        'id', 'dateIst', 'startUtc', 'endUtc', 'durationMin', 'bufferMin',
        'capacity', 'bookedCount', 'assignedInterviewerIdsJson', 'slotType',
        'label', 'status', 'bookingDeadlineUtc', 'createdAt', 'updatedAt', 'version',
      ],
    },
    bookings: {
      pk: 'id',
      headers: [
        'id', 'slotId', 'candidateId', 'interviewerId', 'status', 'attendance',
        'topicNote', 'cancelReason', 'calendarEventId', 'calendarSyncStatus',
        'rescheduledFromId', 'idempotencyKey', 'createdAt', 'updatedAt', 'version',
      ],
    },
    evaluations: {
      pk: 'id',
      headers: [
        'id', 'bookingId', 'interviewerId', 'criteriaScoresJson', 'overallScore',
        'outcome', 'privateNotes', 'candidateFeedback', 'isPublished',
        'publishedAt', 'publishedBy', 'createdAt', 'updatedAt', 'version',
      ],
    },
    waitlists: {
      pk: 'id',
      headers: [
        'id', 'candidateId', 'targetDateIst', 'preferredSlotId', 'status',
        'position', 'offerExpiresAt', 'createdAt', 'updatedAt', 'version',
      ],
    },
    slot_switch_requests: {
      pk: 'id',
      headers: [
        'id', 'requesterBookingId', 'requesterId', 'targetSlotId',
        'counterpartyBookingId', 'reason', 'status', 'reviewedBy',
        'reviewNote', 'createdAt', 'updatedAt', 'version',
      ],
    },
    change_requests: {
      pk: 'id',
      headers: [
        'id', 'title', 'description', 'category', 'priority', 'status',
        'requestedBy', 'assignedTo', 'devNotes', 'qaNotes',
        'createdAt', 'updatedAt', 'version',
      ],
    },
    technical_demos: {
      pk: 'id',
      headers: [
        'id', 'title', 'presenterId', 'startUtc', 'endUtc', 'meetingLink',
        'attendeeIdsJson', 'status', 'summaryNotes', 'calendarEventId',
        'calendarSyncStatus', 'createdAt', 'updatedAt', 'version',
      ],
    },
    notifications: {
      pk: 'id',
      headers: [
        'id', 'eventKey', 'channel', 'recipientEmail', 'template', 'payloadJson',
        'status', 'attempts', 'lastError', 'nextRetryAt', 'sentAt',
        'createdAt', 'updatedAt', 'version',
      ],
    },
    audit_logs: {
      pk: 'id',
      appendOnly: true,
      headers: [
        'id', 'timestampUtc', 'actorId', 'actorRole', 'action',
        'entityType', 'entityId', 'summary', 'diffSanitizedJson',
      ],
    },
    system_settings: {
      pk: 'key',
      headers: ['key', 'valueJson', 'updatedBy', 'updatedAt'],
    },
  };

  function getSpreadsheet() {
    if (!_ss) {
      _ss = SpreadsheetApp.openById(APP_CONFIG.getSpreadsheetId());
    }
    return _ss;
  }

  function getSheetAndSchema(tableName) {
    var schema = SCHEMAS[tableName];
    if (!schema) {
      throw new Error('Unknown table: ' + tableName);
    }
    var sheet = getSpreadsheet().getSheetByName(tableName);
    if (!sheet) {
      throw new Error('Sheet tab missing: ' + tableName + '. Run Setup.initializeDatabase().');
    }
    return { sheet: sheet, schema: schema };
  }

  function withScriptLock(fn) {
    var lock = LockService.getScriptLock();
    var acquired = lock.tryLock(APP_CONFIG.DEFAULTS.MAX_LOCK_WAIT_MS);
    if (!acquired) {
      var err = new Error('System busy. Please retry.');
      err.code = 'BUSY_RETRY';
      throw err;
    }
    try {
      return fn();
    } finally {
      // Commit buffered writes before anyone else can read, or they would see stale rows.
      SpreadsheetApp.flush();
      lock.releaseLock();
    }
  }

  function nextId(prefix) {
    return prefix + '_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  }

  function nowIso() {
    return new Date().toISOString();
  }

  /** Cells typed or edited by hand can still arrive as Date objects. */
  function normalizeCell(header, val) {
    if (val === undefined || val === null) return '';
    if (Object.prototype.toString.call(val) !== '[object Date]') return val;
    return /dateIst$/i.test(header)
      ? Utilities.formatDate(val, getSpreadsheet().getSpreadsheetTimeZone(), 'yyyy-MM-dd')
      : val.toISOString();
  }

  function rowToObject(headers, values) {
    var obj = {};
    for (var i = 0; i < headers.length; i++) {
      obj[headers[i]] = normalizeCell(headers[i], values[i]);
    }
    return obj;
  }

  function objectToRow(headers, obj) {
    return headers.map(function (h) {
      var v = obj[h];
      if (v === null || v === undefined) return '';
      if (typeof v === 'string') return Security.safeSheetCell(v);
      return v;
    });
  }

  function listAll(tableName) {
    var ref = getSheetAndSchema(tableName);
    var lastRow = ref.sheet.getLastRow();
    if (lastRow < 2) return [];
    var values = ref.sheet.getRange(2, 1, lastRow - 1, ref.schema.headers.length).getValues();
    return values.map(function (row) {
      return rowToObject(ref.schema.headers, row);
    });
  }

  function findByPk(tableName, pkValue) {
    var ref = getSheetAndSchema(tableName);
    var pkIdx = ref.schema.headers.indexOf(ref.schema.pk);
    var lastRow = ref.sheet.getLastRow();
    if (lastRow < 2) return null;
    var values = ref.sheet.getRange(2, 1, lastRow - 1, ref.schema.headers.length).getValues();
    for (var i = 0; i < values.length; i++) {
      if (String(values[i][pkIdx]) === String(pkValue)) {
        return { rowIndex: i + 2, record: rowToObject(ref.schema.headers, values[i]) };
      }
    }
    return null;
  }

  function insert(tableName, record) {
    var ref = getSheetAndSchema(tableName);
    var row = objectToRow(ref.schema.headers, record);
    ref.sheet.appendRow(row);
    return record;
  }

  function updateByPk(tableName, pkValue, patch, expectedVersion) {
    var ref = getSheetAndSchema(tableName);
    if (ref.schema.appendOnly) {
      throw new Error('Table is append-only: ' + tableName);
    }
    var found = findByPk(tableName, pkValue);
    if (!found) {
      var nf = new Error('Record not found in ' + tableName);
      nf.code = 'NOT_FOUND';
      throw nf;
    }
    if (expectedVersion !== undefined && Number(found.record.version) !== Number(expectedVersion)) {
      var cf = new Error('Concurrent modification detected.');
      cf.code = 'CONFLICT';
      throw cf;
    }
    var updated = Object.assign({}, found.record, patch);
    if (ref.schema.headers.indexOf('updatedAt') >= 0) {
      updated.updatedAt = nowIso();
    }
    if (ref.schema.headers.indexOf('version') >= 0) {
      updated.version = Number(found.record.version || 1) + 1;
    }
    var row = objectToRow(ref.schema.headers, updated);
    ref.sheet.getRange(found.rowIndex, 1, 1, ref.schema.headers.length).setValues([row]);
    return updated;
  }

  /** Deletes matching rows from the bottom up, so earlier row numbers stay valid. */
  function deleteWhere(tableName, predicate) {
    var ref = getSheetAndSchema(tableName);
    if (ref.schema.appendOnly) {
      throw new Error('Table is append-only: ' + tableName);
    }
    var rows = listAll(tableName);
    var deleted = 0;
    for (var i = rows.length - 1; i >= 0; i--) {
      if (predicate(rows[i])) {
        ref.sheet.deleteRow(i + 2);
        deleted += 1;
      }
    }
    return deleted;
  }

  /** Every row of a table keyed by primary key. */
  function indexByPk(tableName) {
    var pk = SCHEMAS[tableName].pk;
    var out = {};
    listAll(tableName).forEach(function (row) {
      out[String(row[pk])] = row;
    });
    return out;
  }

  function appendAudit(actor, action, entityType, entityId, summary, diffObj) {
    return insert('audit_logs', {
      id: nextId('aud'),
      timestampUtc: nowIso(),
      actorId: actor ? actor.id : 'system',
      actorRole: actor ? actor.role : 'SYSTEM',
      action: String(action),
      entityType: String(entityType),
      entityId: String(entityId || ''),
      summary: Security.sanitizeText(summary, 300),
      diffSanitizedJson: JSON.stringify(Security.redactForAudit(diffObj || {})),
    });
  }

  /** All settings in one read. A stored false or 0 is a real value, not a missing one. */
  function getSettings(defaults) {
    var rows = indexByPk('system_settings');
    var out = {};
    Object.keys(defaults).forEach(function (key) {
      out[key] = defaults[key];
      var raw = rows[key] ? rows[key].valueJson : '';
      if (raw === '') return;
      try {
        out[key] = JSON.parse(String(raw).toLowerCase() === 'false' ? 'false' : raw);
      } catch (_e) {
        console.error('Unreadable setting, using default: ' + key);
      }
    });
    return out;
  }

  return {
    SCHEMAS: SCHEMAS,
    withScriptLock: withScriptLock,
    nextId: nextId,
    nowIso: nowIso,
    listAll: listAll,
    findByPk: findByPk,
    insert: insert,
    updateByPk: updateByPk,
    appendAudit: appendAudit,
    getSettings: getSettings,
    deleteWhere: deleteWhere,
    indexByPk: indexByPk,
  };
})();
