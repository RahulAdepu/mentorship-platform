/**
 * Saturday scheduling, bookings and the candidate portal.
 * Handlers take (actor, payload), return data, and throw Security.fail(code, message) on refusal.
 * All mutations run inside SheetsRepo.withScriptLock(), and validate everything before the first
 * write because Sheets has no transactions to roll back.
 */
var BookingService = (function () {
  var IST_OFFSET_MIN = 330;

  function isValidDateIst(dateIst) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateIst || ''))) return false;
    var p = String(dateIst).split('-').map(Number);
    return new Date(Date.UTC(p[0], p[1] - 1, p[2])).toISOString().slice(0, 10) === String(dateIst);
  }

  function isSaturdayIst(dateIst) {
    return isValidDateIst(dateIst) && new Date(dateIst + 'T00:00:00Z').getUTCDay() === 6;
  }

  function istDateMinToUtcIso(dateIst, minutesFromMidnight) {
    var parts = dateIst.split('-').map(Number);
    var utcMs = Date.UTC(parts[0], parts[1] - 1, parts[2], 0, minutesFromMidnight - IST_OFFSET_MIN, 0, 0);
    return new Date(utcMs).toISOString();
  }

  // ---------- Settings ----------

  function defaultSettings() {
    return {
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
  }

  function loadSettings() {
    return SheetsRepo.getSettings(defaultSettings());
  }

  function numberSetting(value, min, max, message) {
    var n = Number(value);
    if (value === null || value === '' || !isFinite(n) || n < min || n > max) {
      Security.fail('VALIDATION_ERROR', message);
    }
    return Math.round(n);
  }

  function validateRubric(rubric) {
    if (!Array.isArray(rubric) || rubric.length < 1 || rubric.length > 12) {
      Security.fail('VALIDATION_ERROR', 'A rubric needs between 1 and 12 criteria.');
    }
    var seen = {};
    return rubric.map(function (r) {
      if (!r || !/^[a-z0-9_]{2,40}$/.test(String(r.id)) || seen[r.id]) {
        Security.fail('VALIDATION_ERROR', 'Each criterion needs its own identifier.');
      }
      seen[r.id] = true;
      var label = Security.sanitizeText(r.label, 100);
      if (label.length < 2) Security.fail('VALIDATION_ERROR', 'Each criterion needs a label.');
      if (Number(r.maxScore) !== Math.floor(Number(r.maxScore)) || r.maxScore < 2 || r.maxScore > 10) {
        Security.fail('VALIDATION_ERROR', 'The maximum score must be a whole number from 2 to 10.');
      }
      return { id: String(r.id), label: label, maxScore: Number(r.maxScore) };
    });
  }

  /** Returns only recognised, validated settings. */
  function cleanSettingsPatch(patch, current) {
    var out = {};
    var numeric = {
      bufferMinutes: [0, 60, 'Buffer time must be between 0 and 60 minutes.'],
      windowStartHourIst: [0, 23, 'End hour must be greater than start hour (0–24 IST).'],
      windowEndHourIst: [1, 24, 'End hour must be greater than start hour (0–24 IST).'],
      cancelCutoffHours: [0, 720, 'The cancellation cutoff must be between 0 and 720 hours.'],
      bookingDeadlineHours: [0, 720, 'The booking deadline must be between 0 and 720 hours.'],
      maxActiveBookingsPerCandidate: [1, 20, 'Active bookings per candidate must be between 1 and 20.'],
      defaultCapacityPerSlot: [1, 100, 'Capacity per slot must be at least 1.'],
    };
    Object.keys(numeric).forEach(function (k) {
      if (patch[k] !== undefined) out[k] = numberSetting(patch[k], numeric[k][0], numeric[k][1], numeric[k][2]);
    });
    var start = out.windowStartHourIst !== undefined ? out.windowStartHourIst : current.windowStartHourIst;
    var end = out.windowEndHourIst !== undefined ? out.windowEndHourIst : current.windowEndHourIst;
    if (end <= start) Security.fail('VALIDATION_ERROR', numeric.windowEndHourIst[2]);

    if (patch.defaultDurationMin !== undefined) {
      if (patch.defaultDurationMin !== 45 && patch.defaultDurationMin !== 60) {
        Security.fail('VALIDATION_ERROR', 'Slot duration must be 45 or 60 minutes.');
      }
      out.defaultDurationMin = patch.defaultDurationMin;
    }
    if (patch.bookingsOpen !== undefined) out.bookingsOpen = patch.bookingsOpen === true;
    if (patch.registrationMode !== undefined) {
      if (['INVITE_ONLY', 'OPEN_SELF_SIGNUP'].indexOf(patch.registrationMode) < 0) {
        Security.fail('VALIDATION_ERROR', 'Choose a valid registration mode.');
      }
      out.registrationMode = patch.registrationMode;
    }
    if (patch.defaultBreaks !== undefined) {
      if (!Array.isArray(patch.defaultBreaks) || patch.defaultBreaks.length > 20) {
        Security.fail('VALIDATION_ERROR', 'Provide a list of up to 20 breaks.');
      }
      out.defaultBreaks = patch.defaultBreaks
        .filter(function (b) {
          return b && Number(b.endMinuteIst) > Number(b.startMinuteIst) && Security.sanitizeText(b.label, 100);
        })
        .map(function (b) {
          return {
            id: Security.sanitizeText(b.id, 40) || SheetsRepo.nextId('brk'),
            label: Security.sanitizeText(b.label, 100),
            startMinuteIst: Math.round(Number(b.startMinuteIst)),
            endMinuteIst: Math.round(Number(b.endMinuteIst)),
          };
        });
    }
    if (patch.defaultRubric !== undefined) out.defaultRubric = validateRubric(patch.defaultRubric);
    return out;
  }

  function updateSettings(actor, patch) {
    Rbac.authorize(actor, 'settings.manage');
    return SheetsRepo.withScriptLock(function () {
      var clean = cleanSettingsPatch(patch, loadSettings());
      var existing = SheetsRepo.indexByPk('system_settings');
      var ts = SheetsRepo.nowIso();
      Object.keys(clean).forEach(function (k) {
        var row = { valueJson: JSON.stringify(clean[k]), updatedBy: actor.id, updatedAt: ts };
        if (existing[k]) SheetsRepo.updateByPk('system_settings', k, row);
        else SheetsRepo.insert('system_settings', Object.assign({ key: k }, row));
      });
      SheetsRepo.appendAudit(actor, 'settings.update', 'system_settings', 'global', 'Updated scheduling settings', clean);
      return loadSettings();
    });
  }

  // ---------- DTOs ----------

  function toSlotDTO(row) {
    var cap = Number(row.capacity || 0);
    var booked = Number(row.bookedCount || 0);
    return {
      id: String(row.id),
      dateIst: String(row.dateIst),
      startUtc: String(row.startUtc),
      endUtc: String(row.endUtc),
      durationMin: Number(row.durationMin) === 45 ? 45 : 60,
      bufferMin: Number(row.bufferMin || 0),
      capacity: cap,
      bookedCount: booked,
      availableSeats: Math.max(0, cap - booked),
      slotType: row.slotType === 'BREAK' ? 'BREAK' : 'INTERVIEW',
      label: String(row.label || ''),
      status: String(row.status),
      bookingDeadlineUtc: String(row.bookingDeadlineUtc),
    };
  }

  /** Pass usersById only for staff: it adds candidate and interviewer identity. */
  function toBookingDTO(booking, slot, usersById) {
    var dto = {
      id: String(booking.id),
      slotId: String(booking.slotId),
      slotDateIst: slot ? String(slot.dateIst) : '',
      slotStartUtc: slot ? String(slot.startUtc) : '',
      slotEndUtc: slot ? String(slot.endUtc) : '',
      slotDurationMin: slot && Number(slot.durationMin) === 45 ? 45 : 60,
      slotLabel: slot ? String(slot.label || '') : '',
      candidateId: String(booking.candidateId),
      status: String(booking.status),
      attendance: String(booking.attendance || 'PENDING'),
      topicNote: String(booking.topicNote || ''),
      cancelReason: String(booking.cancelReason || ''),
      calendarSyncStatus: String(booking.calendarSyncStatus || 'NOT_STARTED'),
      rescheduledFromId: booking.rescheduledFromId ? String(booking.rescheduledFromId) : null,
      createdAt: String(booking.createdAt),
      updatedAt: String(booking.updatedAt),
    };
    var candidate = usersById && usersById[booking.candidateId];
    if (candidate) {
      var interviewer = usersById[booking.interviewerId];
      dto.candidateName = String(candidate.fullName);
      dto.candidateEmail = String(candidate.email);
      dto.interviewerId = booking.interviewerId ? String(booking.interviewerId) : null;
      dto.interviewerName = interviewer ? String(interviewer.fullName) : null;
    }
    return dto;
  }

  function newestFirst(a, b) {
    return String(b.createdAt).localeCompare(String(a.createdAt));
  }

  // ---------- Slots ----------

  function listSlots(_actor, payload) {
    var date = payload.dateIst ? String(payload.dateIst) : '';
    return SheetsRepo.listAll('interview_slots')
      .filter(function (s) { return s.status !== 'CANCELLED' && (!date || String(s.dateIst) === date); })
      .sort(function (a, b) { return String(a.startUtc).localeCompare(String(b.startUtc)); })
      .map(toSlotDTO);
  }

  /** Pure schedule template, kept in step with src/lib/scheduling.ts. */
  function buildTemplate(dateIst, settings) {
    var startMin = Number(settings.windowStartHourIst) * 60;
    var endMin = Number(settings.windowEndHourIst) * 60;
    var dur = Number(settings.defaultDurationMin) === 45 ? 45 : 60;
    var buf = Number(settings.bufferMinutes);
    var breaks = settings.defaultBreaks
      .filter(function (b) {
        return b.endMinuteIst > b.startMinuteIst && b.endMinuteIst > startMin && b.startMinuteIst < endMin;
      })
      .map(function (b) {
        return {
          id: b.id,
          label: b.label,
          start: Math.max(startMin, b.startMinuteIst),
          end: Math.min(endMin, b.endMinuteIst),
        };
      })
      .sort(function (a, b) { return a.start - b.start; });

    var out = [];
    var used = {};
    var cursor = startMin;
    var idx = 1;
    while (cursor < endMin) {
      var active = breaks.find(function (b) { return !used[b.id] && b.start <= cursor && b.end > cursor; });
      if (active) {
        used[active.id] = true;
        out.push({
          startUtc: istDateMinToUtcIso(dateIst, active.start),
          endUtc: istDateMinToUtcIso(dateIst, active.end),
          durationMin: dur,
          bufferMin: 0,
          capacity: 0,
          slotType: 'BREAK',
          label: active.label,
          status: 'BLOCKED',
          bookingDeadlineUtc: istDateMinToUtcIso(dateIst, active.start),
        });
        cursor = active.end;
        continue;
      }
      var slotEnd = cursor + dur;
      if (slotEnd > endMin) break;
      var overlapping = breaks.find(function (b) { return !used[b.id] && b.start < slotEnd && b.end > cursor; });
      if (overlapping) {
        cursor = overlapping.start;
        continue;
      }
      out.push({
        startUtc: istDateMinToUtcIso(dateIst, cursor),
        endUtc: istDateMinToUtcIso(dateIst, slotEnd),
        durationMin: dur,
        bufferMin: buf,
        capacity: Number(settings.defaultCapacityPerSlot),
        slotType: 'INTERVIEW',
        label: 'Slot ' + idx,
        status: 'OPEN',
        bookingDeadlineUtc: istDateMinToUtcIso(dateIst, cursor - Number(settings.bookingDeadlineHours) * 60),
      });
      idx += 1;
      cursor = slotEnd + buf;
    }
    return out;
  }

  function generateSaturdaySlots(actor, payload) {
    Rbac.authorize(actor, 'slots.manage');
    var dateIst = String(payload.dateIst || '');
    if (!isSaturdayIst(dateIst)) {
      Security.fail('VALIDATION_ERROR', 'Only Saturday dates are permitted for interview slots.');
    }

    return SheetsRepo.withScriptLock(function () {
      var existing = SheetsRepo.listAll('interview_slots').filter(function (s) {
        return String(s.dateIst) === dateIst && s.status !== 'CANCELLED';
      });
      if (existing.some(function (s) { return Number(s.bookedCount || 0) > 0; })) {
        Security.fail('CONFLICT', 'This Saturday already has booked interviews. Edit slots or block breaks individually.');
      }
      if (existing.length > 0 && payload.replaceOpenUnbooked !== true) {
        Security.fail('CONFLICT', 'Slots already exist for this Saturday. Choose replace to regenerate from template.');
      }

      // Slots that past bookings point at are retired rather than deleted, so history keeps its dates.
      var referenced = {};
      SheetsRepo.listAll('bookings').forEach(function (b) { referenced[b.slotId] = true; });
      var removable = {};
      existing.forEach(function (s) {
        if (referenced[s.id]) SheetsRepo.updateByPk('interview_slots', s.id, { status: 'CANCELLED' });
        else removable[s.id] = true;
      });
      SheetsRepo.deleteWhere('interview_slots', function (s) { return removable[s.id]; });

      var ts = SheetsRepo.nowIso();
      var created = buildTemplate(dateIst, loadSettings()).map(function (slot) {
        return toSlotDTO(SheetsRepo.insert('interview_slots', Object.assign({
          id: SheetsRepo.nextId('slt'),
          dateIst: dateIst,
          bookedCount: 0,
          assignedInterviewerIdsJson: '[]',
          createdAt: ts,
          updatedAt: ts,
          version: 1,
        }, slot)));
      });
      SheetsRepo.appendAudit(actor, 'slots.generateSaturday', 'interview_slots', dateIst, 'Generated ' + created.length + ' slots for ' + dateIst, {});
      return created;
    });
  }

  function updateSlot(actor, payload) {
    Rbac.authorize(actor, 'slots.manage');
    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('interview_slots', payload.slotId);
      if (!found) Security.fail('NOT_FOUND', 'Slot not found.');
      var slot = found.record;
      var isBreak = slot.slotType === 'BREAK';
      var booked = Number(slot.bookedCount || 0);
      var capacity = Number(slot.capacity || 0);

      if (payload.status !== undefined && ['OPEN', 'BLOCKED', 'CANCELLED'].indexOf(payload.status) < 0) {
        Security.fail('VALIDATION_ERROR', 'Choose a valid slot status.');
      }
      if (isBreak && payload.status === 'OPEN') {
        Security.fail('VALIDATION_ERROR', 'Panel breaks cannot be opened for booking.');
      }
      if (payload.status === 'CANCELLED' && booked > 0) {
        Security.fail('CONFLICT', 'Cancel or move the bookings in this slot first.');
      }
      if (payload.capacity !== undefined && !isBreak) {
        capacity = numberSetting(payload.capacity, 1, 100, 'Capacity per slot must be at least 1.');
        if (capacity < booked) Security.fail('CONFLICT', 'Capacity cannot be lower than current booked count.');
      }
      var status = payload.status !== undefined ? payload.status : String(slot.status);
      if (status === 'OPEN' || status === 'FULL') status = booked >= capacity ? 'FULL' : 'OPEN';

      var patch = { capacity: capacity, status: status };
      if (payload.label !== undefined) patch.label = Security.sanitizeText(payload.label, 100);
      var updated = SheetsRepo.updateByPk('interview_slots', slot.id, patch, slot.version);
      SheetsRepo.appendAudit(actor, 'slots.update', 'interview_slots', slot.id, 'Updated ' + updated.label + ' (' + updated.status + ')', patch);
      return toSlotDTO(updated);
    });
  }

  // ---------- Booking building blocks (call inside the script lock) ----------

  function requireBooking(bookingId) {
    var found = SheetsRepo.findByPk('bookings', bookingId);
    if (!found) Security.fail('NOT_FOUND', 'Booking not found.');
    var slot = SheetsRepo.findByPk('interview_slots', found.record.slotId);
    if (!slot) Security.fail('NOT_FOUND', 'The slot for this booking no longer exists.');
    return { booking: found.record, slot: slot.record };
  }

  /** An interview slot with a free seat that has not started. */
  function requireBookableSlot(slotId) {
    var found = SheetsRepo.findByPk('interview_slots', slotId);
    if (!found) Security.fail('NOT_FOUND', 'Slot not found.');
    var slot = found.record;
    if (slot.slotType === 'BREAK' || slot.status !== 'OPEN' || Number(slot.bookedCount || 0) >= Number(slot.capacity || 0)) {
      Security.fail('SLOT_FULL', 'This slot is unavailable for booking.');
    }
    if (new Date(slot.startUtc).getTime() <= Date.now()) {
      Security.fail('CUTOFF_PASSED', 'This slot has already started.');
    }
    return slot;
  }

  function requireBeforeDeadline(slot) {
    if (Date.now() > new Date(slot.bookingDeadlineUtc).getTime()) {
      Security.fail('CUTOFF_PASSED', 'The booking deadline for this slot has passed.');
    }
  }

  function requireBeforeCutoff(slot, settings, message) {
    var cutoffMs = new Date(slot.startUtc).getTime() - Number(settings.cancelCutoffHours || 0) * 3600 * 1000;
    if (Date.now() > cutoffMs) Security.fail('CUTOFF_PASSED', message);
  }

  /** Confirmed interviews still ahead. A finished one awaiting paperwork must not block the next. */
  function activeBookingCount(candidateId) {
    var slots = SheetsRepo.indexByPk('interview_slots');
    var now = SheetsRepo.nowIso();
    return SheetsRepo.listAll('bookings').filter(function (b) {
      var slot = slots[b.slotId];
      return String(b.candidateId) === String(candidateId) && b.status === 'CONFIRMED' && slot && String(slot.endUtc) > now;
    }).length;
  }

  function notificationsFor(booking, template) {
    var user = SheetsRepo.findByPk('users', booking.candidateId);
    if (!user) return [];
    return [
      { channel: 'EMAIL', template: template, entityId: booking.id, email: user.record.email },
      {
        channel: 'CALENDAR',
        template: booking.status === 'CONFIRMED' ? 'calendar.upsert' : 'calendar.delete',
        entityId: booking.id,
        revision: booking.version,
        email: user.record.email,
      },
    ];
  }

  function insertConfirmedBooking(candidateId, slot, opts) {
    var count = Number(slot.bookedCount || 0) + 1;
    var updatedSlot = SheetsRepo.updateByPk('interview_slots', slot.id, {
      bookedCount: count,
      status: count >= Number(slot.capacity || 0) ? 'FULL' : 'OPEN',
    }, slot.version);
    var ts = SheetsRepo.nowIso();
    var booking = SheetsRepo.insert('bookings', {
      id: SheetsRepo.nextId('bkg'),
      slotId: slot.id,
      candidateId: candidateId,
      interviewerId: '',
      status: 'CONFIRMED',
      attendance: 'PENDING',
      topicNote: opts.topicNote || '',
      cancelReason: '',
      calendarEventId: '',
      calendarSyncStatus: 'PENDING',
      rescheduledFromId: opts.rescheduledFromId || '',
      idempotencyKey: opts.idempotencyKey,
      createdAt: ts,
      updatedAt: ts,
      version: 1,
    });
    SheetsRepo.listAll('waitlists').forEach(function (w) {
      if (String(w.candidateId) === String(candidateId) && String(w.targetDateIst) === String(slot.dateIst) && isWaitlistActive(w)) {
        SheetsRepo.updateByPk('waitlists', w.id, { status: 'CONVERTED' });
      }
    });
    return { booking: booking, slot: updatedSlot };
  }

  /** Ends a confirmed booking, frees its seat and closes switch requests that depended on it. */
  function closeBooking(booking, slot, status, reason) {
    var closed = SheetsRepo.updateByPk('bookings', booking.id, { status: status, cancelReason: reason }, booking.version);
    var count = Math.max(0, Number(slot.bookedCount || 0) - 1);
    var updatedSlot = SheetsRepo.updateByPk('interview_slots', slot.id, {
      bookedCount: count,
      status: slot.status === 'FULL' && count < Number(slot.capacity || 0) ? 'OPEN' : slot.status,
    }, slot.version);
    SheetsRepo.listAll('slot_switch_requests').forEach(function (r) {
      if (String(r.requesterBookingId) === String(booking.id) && isSwitchOpen(r)) {
        SheetsRepo.updateByPk('slot_switch_requests', r.id, { status: 'CANCELLED' });
      }
    });
    return { booking: closed, slot: updatedSlot };
  }

  function moveBooking(booking, oldSlot, newSlot, reason, idempotencyKey) {
    var closed = closeBooking(booking, oldSlot, 'RESCHEDULED', reason).booking;
    var moved = insertConfirmedBooking(booking.candidateId, newSlot, {
      topicNote: String(booking.topicNote || ''),
      idempotencyKey: idempotencyKey,
      rescheduledFromId: booking.id,
    });
    NotificationService.enqueue(
      notificationsFor(closed, '').slice(1).concat(notificationsFor(moved.booking, 'booking.rescheduled')),
    );
    return moved;
  }

  // ---------- Booking actions ----------

  function createBooking(actor, payload) {
    Rbac.authorize(actor, 'bookings.book_self');
    var idemKey = Security.sanitizeText(payload.idempotencyKey, 80);
    if (!idemKey) Security.fail('VALIDATION_ERROR', 'Missing idempotency key.');

    return SheetsRepo.withScriptLock(function () {
      var settings = loadSettings();
      if (!settings.bookingsOpen && actor.role === 'CANDIDATE') {
        Security.fail('FORBIDDEN', 'Bookings are currently closed by administrators.');
      }
      var duplicate = SheetsRepo.listAll('bookings').find(function (b) {
        return String(b.idempotencyKey) === idemKey && String(b.candidateId) === String(actor.id);
      });
      if (duplicate) {
        var dupSlot = SheetsRepo.findByPk('interview_slots', duplicate.slotId);
        return toBookingDTO(duplicate, dupSlot ? dupSlot.record : null, null);
      }
      if (activeBookingCount(actor.id) >= Number(settings.maxActiveBookingsPerCandidate)) {
        Security.fail('DUPLICATE_BOOKING', 'You already have an active booking. Cancel or reschedule it first.');
      }
      var slot = requireBookableSlot(payload.slotId);
      requireBeforeDeadline(slot);

      var made = insertConfirmedBooking(actor.id, slot, {
        topicNote: Security.sanitizeText(payload.topicNote, 300),
        idempotencyKey: idemKey,
      });
      NotificationService.enqueue(notificationsFor(made.booking, 'booking.confirmed'));
      SheetsRepo.appendAudit(actor, 'bookings.create', 'bookings', made.booking.id, 'Booked ' + slot.dateIst + ' ' + slot.label, { slotId: slot.id });
      return toBookingDTO(made.booking, made.slot, null);
    });
  }

  function cancelBooking(actor, payload) {
    var reason = Security.sanitizeText(payload.reason, 300);
    if (reason.length < 3) {
      Security.fail('VALIDATION_ERROR', 'Please provide a cancellation reason (at least 3 characters).');
    }
    return SheetsRepo.withScriptLock(function () {
      var ref = requireBooking(payload.bookingId);
      var admin = Rbac.isAdmin(actor);
      if (!admin && String(ref.booking.candidateId) !== String(actor.id)) {
        Security.fail('FORBIDDEN', 'You can only cancel your own booking.');
      }
      if (ref.booking.status !== 'CONFIRMED') Security.fail('CONFLICT', 'Only confirmed bookings can be cancelled.');
      if (!admin) {
        requireBeforeCutoff(ref.slot, loadSettings(), 'Cancellation cutoff has passed. Contact an administrator.');
      }
      var closed = closeBooking(ref.booking, ref.slot, 'CANCELLED', reason);
      NotificationService.enqueue(notificationsFor(closed.booking, 'booking.cancelled'));
      SheetsRepo.appendAudit(actor, 'bookings.cancel', 'bookings', closed.booking.id, 'Cancelled booking: ' + reason, {});
      return toBookingDTO(closed.booking, closed.slot, admin ? SheetsRepo.indexByPk('users') : null);
    });
  }

  function rescheduleBooking(actor, payload) {
    var reason = Security.sanitizeText(payload.reason, 300);
    if (reason.length < 3) Security.fail('VALIDATION_ERROR', 'Please provide a reschedule reason.');
    var idemKey = Security.sanitizeText(payload.idempotencyKey, 80);
    if (!idemKey) Security.fail('VALIDATION_ERROR', 'Missing idempotency key.');

    return SheetsRepo.withScriptLock(function () {
      var ref = requireBooking(payload.bookingId);
      var admin = Rbac.isAdmin(actor);
      var users = admin ? SheetsRepo.indexByPk('users') : null;
      if (!admin && String(ref.booking.candidateId) !== String(actor.id)) {
        Security.fail('FORBIDDEN', 'You can only reschedule your own booking.');
      }
      var repeated = SheetsRepo.listAll('bookings').find(function (b) {
        return String(b.rescheduledFromId) === String(ref.booking.id) && String(b.idempotencyKey) === idemKey;
      });
      if (repeated) return toBookingDTO(repeated, requireBooking(repeated.id).slot, users);
      if (ref.booking.status !== 'CONFIRMED') Security.fail('CONFLICT', 'Only confirmed bookings can be rescheduled.');

      var settings = loadSettings();
      if (!settings.bookingsOpen && !admin) Security.fail('FORBIDDEN', 'Bookings are currently closed.');
      if (!admin) requireBeforeCutoff(ref.slot, settings, 'Reschedule cutoff has passed.');
      if (String(payload.newSlotId) === String(ref.slot.id)) {
        Security.fail('VALIDATION_ERROR', 'Choose a different available slot.');
      }
      var newSlot = requireBookableSlot(payload.newSlotId);
      requireBeforeDeadline(newSlot);

      var moved = moveBooking(ref.booking, ref.slot, newSlot, reason, idemKey);
      SheetsRepo.appendAudit(actor, 'bookings.reschedule', 'bookings', moved.booking.id, 'Rescheduled from ' + ref.booking.id + ' to ' + newSlot.label, { newSlotId: newSlot.id });
      return toBookingDTO(moved.booking, moved.slot, users);
    });
  }

  function listMyBookings(actor) {
    var slots = SheetsRepo.indexByPk('interview_slots');
    return SheetsRepo.listAll('bookings')
      .filter(function (b) { return String(b.candidateId) === String(actor.id); })
      .sort(newestFirst)
      .map(function (b) { return toBookingDTO(b, slots[b.slotId], null); });
  }

  function listAllBookings(actor, payload) {
    Rbac.authorize(actor, 'bookings.manage_all');
    var date = payload.dateIst ? String(payload.dateIst) : '';
    var slots = SheetsRepo.indexByPk('interview_slots');
    var users = SheetsRepo.indexByPk('users');
    return SheetsRepo.listAll('bookings')
      .filter(function (b) { return !date || (slots[b.slotId] && String(slots[b.slotId].dateIst) === date); })
      .sort(newestFirst)
      .map(function (b) { return toBookingDTO(b, slots[b.slotId], users); });
  }

  // ---------- Candidate results ----------

  /** Privacy boundary: own, published evaluations only, and never privateNotes. */
  function listMyPublishedResults(actor) {
    var slots = SheetsRepo.indexByPk('interview_slots');
    var mine = {};
    SheetsRepo.listAll('bookings').forEach(function (b) {
      if (String(b.candidateId) === String(actor.id)) mine[b.id] = b;
    });
    return SheetsRepo.listAll('evaluations')
      .filter(function (ev) { return mine[ev.bookingId] && ev.isPublished === true; })
      .map(function (ev) {
        var slot = slots[mine[ev.bookingId].slotId];
        return {
          id: String(ev.id),
          bookingId: String(ev.bookingId),
          slotDateIst: slot ? String(slot.dateIst) : '',
          slotLabel: slot ? String(slot.label || '') : '',
          criteriaScores: JSON.parse(ev.criteriaScoresJson || '[]'),
          overallScore: Number(ev.overallScore || 0),
          outcome: String(ev.outcome),
          candidateFeedback: String(ev.candidateFeedback || ''),
          publishedAt: String(ev.publishedAt || ev.updatedAt),
        };
      });
  }

  // ---------- Waitlist ----------

  /** An unanswered offer stops counting as active once it expires. */
  function waitlistStatus(w) {
    var expired = w.status === 'OFFERED' && w.offerExpiresAt && new Date(w.offerExpiresAt).getTime() < Date.now();
    return expired ? 'EXPIRED' : String(w.status);
  }

  function isWaitlistActive(w) {
    var status = waitlistStatus(w);
    return status === 'WAITING' || status === 'OFFERED';
  }

  /** ctx = { all, slots, users? }. Position is the live place in the queue. */
  function toWaitlistDTO(w, ctx) {
    var slot = ctx.slots[w.preferredSlotId];
    var user = ctx.users && ctx.users[w.candidateId];
    var position = Number(w.position);
    if (isWaitlistActive(w)) {
      position = ctx.all.filter(function (o) {
        return String(o.targetDateIst) === String(w.targetDateIst) && isWaitlistActive(o) && Number(o.position) <= Number(w.position);
      }).length;
    }
    var dto = {
      id: String(w.id),
      candidateId: String(w.candidateId),
      targetDateIst: String(w.targetDateIst),
      preferredSlotId: w.preferredSlotId ? String(w.preferredSlotId) : null,
      preferredSlotLabel: slot ? slot.dateIst + ' · ' + slot.label : null,
      status: waitlistStatus(w),
      position: position,
      offerExpiresAt: w.offerExpiresAt ? String(w.offerExpiresAt) : null,
      createdAt: String(w.createdAt),
    };
    if (user) dto.candidateName = String(user.fullName);
    return dto;
  }

  function waitlistContext(withUsers) {
    return {
      all: SheetsRepo.listAll('waitlists'),
      slots: SheetsRepo.indexByPk('interview_slots'),
      users: withUsers ? SheetsRepo.indexByPk('users') : null,
    };
  }

  function listMyWaitlists(actor) {
    var ctx = waitlistContext(false);
    return ctx.all
      .filter(function (w) { return String(w.candidateId) === String(actor.id); })
      .sort(newestFirst)
      .map(function (w) { return toWaitlistDTO(w, ctx); });
  }

  function joinWaitlist(actor, payload) {
    Rbac.authorize(actor, 'waitlist.join_self');
    var date = String(payload.targetDateIst || '');
    if (!isSaturdayIst(date)) Security.fail('VALIDATION_ERROR', 'Waiting lists are only available for Saturdays.');

    return SheetsRepo.withScriptLock(function () {
      var active = SheetsRepo.listAll('waitlists').filter(function (w) {
        return String(w.targetDateIst) === date && isWaitlistActive(w);
      });
      if (active.some(function (w) { return String(w.candidateId) === String(actor.id); })) {
        Security.fail('CONFLICT', 'You are already on the waiting list for this Saturday.');
      }
      var ts = SheetsRepo.nowIso();
      var rec = SheetsRepo.insert('waitlists', {
        id: SheetsRepo.nextId('wtl'),
        candidateId: actor.id,
        targetDateIst: date,
        preferredSlotId: Security.sanitizeText(payload.preferredSlotId, 40),
        status: 'WAITING',
        position: active.reduce(function (max, w) { return Math.max(max, Number(w.position)); }, 0) + 1,
        offerExpiresAt: '',
        createdAt: ts,
        updatedAt: ts,
        version: 1,
      });
      SheetsRepo.appendAudit(actor, 'waitlist.join', 'waitlists', rec.id, 'Joined waitlist for ' + date, {});
      return toWaitlistDTO(rec, waitlistContext(false));
    });
  }

  function leaveWaitlist(actor, payload) {
    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('waitlists', payload.waitlistId);
      if (!found) Security.fail('NOT_FOUND', 'Waitlist entry not found.');
      if (!Rbac.isAdmin(actor) && String(found.record.candidateId) !== String(actor.id)) {
        Security.fail('FORBIDDEN', 'You can only leave your own waitlist entry.');
      }
      if (!isWaitlistActive(found.record)) Security.fail('CONFLICT', 'This waitlist entry is already closed.');
      var updated = SheetsRepo.updateByPk('waitlists', found.record.id, { status: 'CANCELLED' }, found.record.version);
      SheetsRepo.appendAudit(actor, 'waitlist.leave', 'waitlists', updated.id, 'Left waitlist for ' + updated.targetDateIst, {});
      return toWaitlistDTO(updated, waitlistContext(false));
    });
  }

  // ---------- Slot-switch requests ----------

  function isSwitchOpen(r) {
    return r.status === 'PENDING' || r.status === 'COUNTERPARTY_ACCEPTED';
  }

  /** ctx = { bookings, slots, users? } keyed by id. */
  function toSwitchRequestDTO(r, ctx) {
    var booking = ctx.bookings[r.requesterBookingId];
    var current = booking && ctx.slots[booking.slotId];
    var target = ctx.slots[r.targetSlotId];
    var user = ctx.users && ctx.users[r.requesterId];
    var dto = {
      id: String(r.id),
      requesterBookingId: String(r.requesterBookingId),
      requesterId: String(r.requesterId),
      currentSlotLabel: current ? current.dateIst + ' · ' + current.label : String(r.requesterBookingId),
      targetSlotId: r.targetSlotId ? String(r.targetSlotId) : null,
      targetSlotLabel: target ? target.dateIst + ' · ' + target.label : null,
      reason: String(r.reason || ''),
      status: String(r.status),
      reviewNote: String(r.reviewNote || ''),
      createdAt: String(r.createdAt),
    };
    if (user) dto.requesterName = String(user.fullName);
    return dto;
  }

  function switchContext(withUsers) {
    return {
      bookings: SheetsRepo.indexByPk('bookings'),
      slots: SheetsRepo.indexByPk('interview_slots'),
      users: withUsers ? SheetsRepo.indexByPk('users') : null,
    };
  }

  function listMySwitchRequests(actor) {
    var ctx = switchContext(false);
    return SheetsRepo.listAll('slot_switch_requests')
      .filter(function (r) { return String(r.requesterId) === String(actor.id); })
      .sort(newestFirst)
      .map(function (r) { return toSwitchRequestDTO(r, ctx); });
  }

  function createSwitchRequest(actor, payload) {
    Rbac.authorize(actor, 'switch_requests.create');
    var reason = Security.sanitizeText(payload.reason, 300);
    if (reason.length < 3) Security.fail('VALIDATION_ERROR', 'Provide a brief reason for the switch request.');

    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('bookings', payload.requesterBookingId);
      if (!found || String(found.record.candidateId) !== String(actor.id)) {
        Security.fail('FORBIDDEN', 'You can only request a switch for your own confirmed booking.');
      }
      var booking = found.record;
      if (booking.status !== 'CONFIRMED') {
        Security.fail('CONFLICT', 'Only confirmed bookings are eligible for slot switching.');
      }
      var target = SheetsRepo.findByPk('interview_slots', payload.targetSlotId);
      if (!target || target.record.slotType === 'BREAK' || String(target.record.id) === String(booking.slotId)) {
        Security.fail('VALIDATION_ERROR', 'Select a valid different interview slot.');
      }
      var pending = SheetsRepo.listAll('slot_switch_requests').some(function (r) {
        return String(r.requesterBookingId) === String(booking.id) && isSwitchOpen(r);
      });
      if (pending) Security.fail('CONFLICT', 'You already have a pending switch request for this booking.');

      var ts = SheetsRepo.nowIso();
      var rec = SheetsRepo.insert('slot_switch_requests', {
        id: SheetsRepo.nextId('swr'),
        requesterBookingId: booking.id,
        requesterId: actor.id,
        targetSlotId: target.record.id,
        counterpartyBookingId: '',
        reason: reason,
        status: 'PENDING',
        reviewedBy: '',
        reviewNote: '',
        createdAt: ts,
        updatedAt: ts,
        version: 1,
      });
      SheetsRepo.appendAudit(actor, 'switchRequests.create', 'slot_switch_requests', rec.id, 'Requested switch to ' + target.record.label, {});
      return toSwitchRequestDTO(rec, switchContext(false));
    });
  }

  function cancelSwitchRequest(actor, payload) {
    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('slot_switch_requests', payload.requestId);
      if (!found) Security.fail('NOT_FOUND', 'Switch request not found.');
      if (!Rbac.isAdmin(actor) && String(found.record.requesterId) !== String(actor.id)) {
        Security.fail('FORBIDDEN', 'You can only cancel your own switch request.');
      }
      if (!isSwitchOpen(found.record)) Security.fail('CONFLICT', 'This switch request is already resolved.');
      var updated = SheetsRepo.updateByPk('slot_switch_requests', found.record.id, { status: 'CANCELLED' }, found.record.version);
      SheetsRepo.appendAudit(actor, 'switchRequests.cancel', 'slot_switch_requests', updated.id, 'Cancelled switch request', {});
      return toSwitchRequestDTO(updated, switchContext(false));
    });
  }

  return {
    isValidDateIst: isValidDateIst,
    defaultSettings: defaultSettings,
    loadSettings: loadSettings,
    updateSettings: updateSettings,
    toBookingDTO: toBookingDTO,
    newestFirst: newestFirst,
    listSlots: listSlots,
    generateSaturdaySlots: generateSaturdaySlots,
    updateSlot: updateSlot,
    requireBooking: requireBooking,
    requireBookableSlot: requireBookableSlot,
    activeBookingCount: activeBookingCount,
    notificationsFor: notificationsFor,
    insertConfirmedBooking: insertConfirmedBooking,
    moveBooking: moveBooking,
    createBooking: createBooking,
    cancelBooking: cancelBooking,
    rescheduleBooking: rescheduleBooking,
    listMyBookings: listMyBookings,
    listAllBookings: listAllBookings,
    listMyPublishedResults: listMyPublishedResults,
    waitlistStatus: waitlistStatus,
    toWaitlistDTO: toWaitlistDTO,
    waitlistContext: waitlistContext,
    listMyWaitlists: listMyWaitlists,
    joinWaitlist: joinWaitlist,
    leaveWaitlist: leaveWaitlist,
    isSwitchOpen: isSwitchOpen,
    toSwitchRequestDTO: toSwitchRequestDTO,
    switchContext: switchContext,
    listMySwitchRequests: listMySwitchRequests,
    createSwitchRequest: createSwitchRequest,
    cancelSwitchRequest: cancelSwitchRequest,
  };
})();
