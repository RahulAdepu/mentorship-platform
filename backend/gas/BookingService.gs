/**
 * Server-side Saturday Interview Booking & Schedule Management service for Google Apps Script.
 * All mutations run inside SheetsRepo.withScriptLock() to prevent duplicate/concurrent bookings.
 */
var BookingService = (function () {
  var IST_OFFSET_MIN = 330;

  function isSaturdayIst(dateIst) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateIst || ''))) return false;
    var parts = dateIst.split('-').map(Number);
    var d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return (
      d.getUTCFullYear() === parts[0] &&
      d.getUTCMonth() === parts[1] - 1 &&
      d.getUTCDate() === parts[2] &&
      d.getUTCDay() === 6
    );
  }

  function istDateMinToUtcIso(dateIst, minutesFromMidnight) {
    var parts = dateIst.split('-').map(Number);
    var utcMs = Date.UTC(parts[0], parts[1] - 1, parts[2], 0, minutesFromMidnight - IST_OFFSET_MIN, 0, 0);
    return new Date(utcMs).toISOString();
  }

  function loadSettings() {
    var defaults = {
      bookingsOpen: true,
      registrationMode: 'INVITE_ONLY',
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
      defaultRubric: [],
    };
    var out = {};
    Object.keys(defaults).forEach(function (k) {
      out[k] = SheetsRepo.getSetting(k, defaults[k]);
    });
    return out;
  }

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

  function toBookingDTO(booking, slot, candidateUser, includeCandidateInfo) {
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
    if (includeCandidateInfo && candidateUser) {
      dto.candidateName = String(candidateUser.fullName);
      dto.candidateEmail = String(candidateUser.email);
    }
    return dto;
  }

  function updateSettings(actor, patch, requestId) {
    var check = Rbac.requirePermission(actor, 'settings.manage');
    if (!check.allowed) return Security.errResponse(requestId, check.code, check.message);

    var allowlist = [
      'bookingsOpen',
      'registrationMode',
      'defaultDurationMin',
      'bufferMinutes',
      'windowStartHourIst',
      'windowEndHourIst',
      'cancelCutoffHours',
      'bookingDeadlineHours',
      'maxActiveBookingsPerCandidate',
      'defaultCapacityPerSlot',
      'defaultBreaks',
    ];

    return SheetsRepo.withScriptLock(function () {
      var current = loadSettings();
      var nextStart = patch.windowStartHourIst !== undefined ? Number(patch.windowStartHourIst) : current.windowStartHourIst;
      var nextEnd = patch.windowEndHourIst !== undefined ? Number(patch.windowEndHourIst) : current.windowEndHourIst;
      if (nextStart < 0 || nextEnd > 24 || nextEnd <= nextStart) {
        return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Window end hour must be after start hour (0–24 IST).');
      }
      if (patch.defaultDurationMin !== undefined && Number(patch.defaultDurationMin) !== 45 && Number(patch.defaultDurationMin) !== 60) {
        return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Slot duration must be 45 or 60 minutes.');
      }

      var ts = SheetsRepo.nowIso();
      allowlist.forEach(function (k) {
        if (patch[k] !== undefined) {
          var valJson = JSON.stringify(patch[k]);
          if (SheetsRepo.findByPk('system_settings', k)) {
            SheetsRepo.updateByPk('system_settings', k, { valueJson: valJson, updatedBy: actor.id, updatedAt: ts });
          } else {
            SheetsRepo.insert('system_settings', { key: k, valueJson: valJson, updatedBy: actor.id, updatedAt: ts });
          }
        }
      });

      SheetsRepo.appendAudit(actor, 'settings.update', 'system_settings', 'global', 'Updated scheduling settings', patch);
      return Security.okResponse(requestId, loadSettings());
    });
  }

  function generateSaturdaySlots(actor, payload, requestId) {
    var check = Rbac.requirePermission(actor, 'slots.manage');
    if (!check.allowed) return Security.errResponse(requestId, check.code, check.message);

    var dateIst = Security.sanitizeText(payload.dateIst, 10);
    if (!isSaturdayIst(dateIst)) {
      return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Only Saturday dates are permitted for interview slots.');
    }

    return SheetsRepo.withScriptLock(function () {
      var settings = loadSettings();
      var existing = SheetsRepo.listAll('interview_slots').filter(function (s) {
        return String(s.dateIst) === dateIst;
      });
      var hasBooked = existing.some(function (s) {
        return Number(s.bookedCount || 0) > 0;
      });
      if (existing.length > 0 && hasBooked) {
        return Security.errResponse(
          requestId,
          'CONFLICT',
          'This Saturday already has booked interviews. Edit individual slots or block breaks instead of regenerating.',
        );
      }

      var startMin = Number(settings.windowStartHourIst) * 60;
      var endMin = Number(settings.windowEndHourIst) * 60;
      var dur = Number(settings.defaultDurationMin) === 45 ? 45 : 60;
      var buf = Math.max(0, Number(settings.bufferMinutes || 0));
      var cap = Math.max(1, Number(settings.defaultCapacityPerSlot || 1));
      var deadlineHrs = Math.max(0, Number(settings.bookingDeadlineHours || 0));
      var breaks = (settings.defaultBreaks || [])
        .filter(function (b) { return b.endMinuteIst > b.startMinuteIst && b.endMinuteIst > startMin && b.startMinuteIst < endMin; })
        .sort(function (a, b) { return a.startMinuteIst - b.startMinuteIst; });

      var created = [];
      var usedBreaks = {};
      var cursor = startMin;
      var idx = 1;
      var ts = SheetsRepo.nowIso();

      while (cursor < endMin) {
        var activeBreak = breaks.find(function (b) {
          return !usedBreaks[b.id] && b.startMinuteIst <= cursor && b.endMinuteIst > cursor;
        });
        if (activeBreak) {
          usedBreaks[activeBreak.id] = true;
          var bStart = istDateMinToUtcIso(dateIst, Math.max(startMin, activeBreak.startMinuteIst));
          var bEnd = istDateMinToUtcIso(dateIst, Math.min(endMin, activeBreak.endMinuteIst));
          var bRec = SheetsRepo.insert('interview_slots', {
            id: SheetsRepo.nextId('slt'),
            dateIst: dateIst,
            startUtc: bStart,
            endUtc: bEnd,
            durationMin: dur,
            bufferMin: 0,
            capacity: 0,
            bookedCount: 0,
            assignedInterviewerIdsJson: '[]',
            slotType: 'BREAK',
            label: Security.sanitizeText(activeBreak.label, 80),
            status: 'BLOCKED',
            bookingDeadlineUtc: bStart,
            createdAt: ts,
            updatedAt: ts,
            version: 1,
          });
          created.push(toSlotDTO(bRec));
          cursor = Math.min(endMin, activeBreak.endMinuteIst);
          continue;
        }

        var slotEnd = cursor + dur;
        if (slotEnd > endMin) break;
        var overlapBreak = breaks.find(function (b) {
          return !usedBreaks[b.id] && b.startMinuteIst < slotEnd && b.endMinuteIst > cursor;
        });
        if (overlapBreak) {
          cursor = overlapBreak.startMinuteIst;
          continue;
        }

        var sUtc = istDateMinToUtcIso(dateIst, cursor);
        var eUtc = istDateMinToUtcIso(dateIst, slotEnd);
        var dlUtc = new Date(new Date(sUtc).getTime() - deadlineHrs * 3600 * 1000).toISOString();
        var sRec = SheetsRepo.insert('interview_slots', {
          id: SheetsRepo.nextId('slt'),
          dateIst: dateIst,
          startUtc: sUtc,
          endUtc: eUtc,
          durationMin: dur,
          bufferMin: buf,
          capacity: cap,
          bookedCount: 0,
          assignedInterviewerIdsJson: '[]',
          slotType: 'INTERVIEW',
          label: 'Slot ' + idx,
          status: 'OPEN',
          bookingDeadlineUtc: dlUtc,
          createdAt: ts,
          updatedAt: ts,
          version: 1,
        });
        created.push(toSlotDTO(sRec));
        idx += 1;
        cursor = slotEnd + buf;
      }

      SheetsRepo.appendAudit(actor, 'slots.generateSaturday', 'interview_slots', dateIst, 'Generated ' + created.length + ' slots for ' + dateIst, {});
      return Security.okResponse(requestId, created);
    });
  }

  function updateSlot(actor, payload, requestId) {
    var check = Rbac.requirePermission(actor, 'slots.manage');
    if (!check.allowed) return Security.errResponse(requestId, check.code, check.message);

    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('interview_slots', payload.slotId);
      if (!found) return Security.errResponse(requestId, 'NOT_FOUND', 'Slot not found.');
      var slot = found.record;
      var patch = {};
      if (payload.label !== undefined) patch.label = Security.sanitizeText(payload.label, 80);
      if (payload.capacity !== undefined) {
        var nextCap = Number(payload.capacity);
        if (nextCap < Number(slot.bookedCount || 0)) {
          return Security.errResponse(requestId, 'CONFLICT', 'Capacity cannot be lower than current booked count.');
        }
        patch.capacity = nextCap;
        if (slot.slotType !== 'BREAK' && slot.status !== 'BLOCKED' && slot.status !== 'CANCELLED') {
          patch.status = Number(slot.bookedCount || 0) >= nextCap ? 'FULL' : 'OPEN';
        }
      }
      if (payload.status !== undefined) {
        if (slot.slotType === 'BREAK' && payload.status === 'OPEN') {
          return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Break blocks cannot be opened for booking.');
        }
        patch.status = payload.status === 'OPEN' && Number(slot.bookedCount || 0) >= Number(patch.capacity || slot.capacity)
          ? 'FULL'
          : payload.status;
      }

      var updated = SheetsRepo.updateByPk('interview_slots', slot.id, patch, slot.version);
      SheetsRepo.appendAudit(actor, 'slots.update', 'interview_slots', slot.id, 'Updated slot ' + slot.id, patch);
      return Security.okResponse(requestId, toSlotDTO(updated));
    });
  }

  function createBooking(actor, payload, requestId) {
    var check = Rbac.requirePermission(actor, 'bookings.book_self');
    if (!check.allowed) return Security.errResponse(requestId, check.code, check.message);

    var idemKey = Security.sanitizeText(payload.idempotencyKey, 80);
    if (!idemKey) return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Missing idempotencyKey.');

    return SheetsRepo.withScriptLock(function () {
      var settings = loadSettings();
      if (!settings.bookingsOpen && actor.role === 'CANDIDATE') {
        return Security.errResponse(requestId, 'FORBIDDEN', 'Bookings are currently closed by administrators.');
      }

      var allBookings = SheetsRepo.listAll('bookings');
      var duplicate = allBookings.find(function (b) {
        return String(b.idempotencyKey) === idemKey && String(b.candidateId) === String(actor.id);
      });
      if (duplicate) {
        var dupSlot = SheetsRepo.findByPk('interview_slots', duplicate.slotId);
        return Security.okResponse(requestId, toBookingDTO(duplicate, dupSlot ? dupSlot.record : null, actor, false));
      }

      var activeMine = allBookings.filter(function (b) {
        return String(b.candidateId) === String(actor.id) && b.status === 'CONFIRMED';
      });
      if (activeMine.length >= Number(settings.maxActiveBookingsPerCandidate || 1)) {
        return Security.errResponse(requestId, 'DUPLICATE_BOOKING', 'You already have an active booking. Reschedule or cancel it first.');
      }

      var slotFound = SheetsRepo.findByPk('interview_slots', payload.slotId);
      if (!slotFound) return Security.errResponse(requestId, 'NOT_FOUND', 'Slot not found.');
      var slot = slotFound.record;

      if (slot.slotType === 'BREAK' || slot.status !== 'OPEN') {
        return Security.errResponse(requestId, 'SLOT_FULL', 'This slot is unavailable for booking.');
      }
      if (Date.now() > new Date(slot.bookingDeadlineUtc).getTime()) {
        return Security.errResponse(requestId, 'CUTOFF_PASSED', 'The booking deadline for this slot has passed.');
      }
      if (Number(slot.bookedCount || 0) >= Number(slot.capacity || 0)) {
        return Security.errResponse(requestId, 'SLOT_FULL', 'This slot is already full.');
      }

      var newCount = Number(slot.bookedCount || 0) + 1;
      var updatedSlot = SheetsRepo.updateByPk('interview_slots', slot.id, {
        bookedCount: newCount,
        status: newCount >= Number(slot.capacity || 0) ? 'FULL' : 'OPEN',
      }, slot.version);

      var ts = SheetsRepo.nowIso();
      var booking = SheetsRepo.insert('bookings', {
        id: SheetsRepo.nextId('bkg'),
        slotId: slot.id,
        candidateId: actor.id,
        interviewerId: '',
        status: 'CONFIRMED',
        attendance: 'PENDING',
        topicNote: Security.sanitizeText(payload.topicNote || '', 300),
        cancelReason: '',
        calendarEventId: '',
        calendarSyncStatus: 'NOT_STARTED',
        rescheduledFromId: '',
        idempotencyKey: idemKey,
        createdAt: ts,
        updatedAt: ts,
        version: 1,
      });

      SheetsRepo.appendAudit(actor, 'bookings.create', 'bookings', booking.id, 'Booked slot ' + slot.dateIst + ' ' + slot.label, { slotId: slot.id });
      return Security.okResponse(requestId, toBookingDTO(booking, updatedSlot, actor, false));
    });
  }

  function cancelBooking(actor, payload, requestId) {
    var reason = Security.sanitizeText(payload.reason || '', 300);
    if (reason.length < 3) {
      return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Please provide a cancellation reason.');
    }

    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('bookings', payload.bookingId);
      if (!found) return Security.errResponse(requestId, 'NOT_FOUND', 'Booking not found.');
      var booking = found.record;
      var isAdmin = actor.role === 'FOUNDER' || actor.role === 'CO_FOUNDER';
      if (!isAdmin && String(booking.candidateId) !== String(actor.id)) {
        return Security.errResponse(requestId, 'FORBIDDEN', 'You can only cancel your own booking.');
      }
      if (booking.status !== 'CONFIRMED') {
        return Security.errResponse(requestId, 'CONFLICT', 'Only confirmed bookings can be cancelled.');
      }

      var slotFound = SheetsRepo.findByPk('interview_slots', booking.slotId);
      var slot = slotFound ? slotFound.record : null;
      var settings = loadSettings();
      if (!isAdmin && slot) {
        var cutoffMs = new Date(slot.startUtc).getTime() - Number(settings.cancelCutoffHours || 0) * 3600 * 1000;
        if (Date.now() > cutoffMs) {
          return Security.errResponse(requestId, 'CUTOFF_PASSED', 'Cancellation cutoff has passed. Contact an administrator.');
        }
      }

      var updatedBooking = SheetsRepo.updateByPk('bookings', booking.id, {
        status: 'CANCELLED',
        cancelReason: reason,
      }, booking.version);

      var updatedSlot = slot;
      if (slot) {
        var nextCount = Math.max(0, Number(slot.bookedCount || 0) - 1);
        updatedSlot = SheetsRepo.updateByPk('interview_slots', slot.id, {
          bookedCount: nextCount,
          status: slot.status === 'FULL' && nextCount < Number(slot.capacity || 0) ? 'OPEN' : slot.status,
        }, slot.version);
      }

      SheetsRepo.appendAudit(actor, 'bookings.cancel', 'bookings', booking.id, 'Cancelled booking ' + booking.id, { reason: reason });
      return Security.okResponse(requestId, toBookingDTO(updatedBooking, updatedSlot, actor, isAdmin));
    });
  }

  function rescheduleBooking(actor, payload, requestId) {
    var reason = Security.sanitizeText(payload.reason || '', 300);
    if (reason.length < 3) {
      return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Please provide a reschedule reason.');
    }
    var idemKey = Security.sanitizeText(payload.idempotencyKey || '', 80);
    if (!idemKey) {
      return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Missing idempotencyKey.');
    }

    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('bookings', payload.bookingId);
      if (!found) return Security.errResponse(requestId, 'NOT_FOUND', 'Booking not found.');
      var oldBooking = found.record;
      var isAdmin = actor.role === 'FOUNDER' || actor.role === 'CO_FOUNDER';
      if (!isAdmin && String(oldBooking.candidateId) !== String(actor.id)) {
        return Security.errResponse(requestId, 'FORBIDDEN', 'You can only reschedule your own booking.');
      }
      if (oldBooking.status !== 'CONFIRMED') {
        return Security.errResponse(requestId, 'CONFLICT', 'Only confirmed bookings can be rescheduled.');
      }

      var settings = loadSettings();
      if (!settings.bookingsOpen && !isAdmin) {
        return Security.errResponse(requestId, 'FORBIDDEN', 'Bookings are currently closed.');
      }

      var oldSlotFound = SheetsRepo.findByPk('interview_slots', oldBooking.slotId);
      var oldSlot = oldSlotFound ? oldSlotFound.record : null;
      if (!isAdmin && oldSlot) {
        var cutoffMs = new Date(oldSlot.startUtc).getTime() - Number(settings.cancelCutoffHours || 0) * 3600 * 1000;
        if (Date.now() > cutoffMs) {
          return Security.errResponse(requestId, 'CUTOFF_PASSED', 'Reschedule cutoff has passed.');
        }
      }

      var newSlotFound = SheetsRepo.findByPk('interview_slots', payload.newSlotId);
      if (!newSlotFound || String(newSlotFound.record.id) === String(oldBooking.slotId)) {
        return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Choose a different available slot.');
      }
      var newSlot = newSlotFound.record;
      if (newSlot.slotType === 'BREAK' || newSlot.status !== 'OPEN' || Number(newSlot.bookedCount || 0) >= Number(newSlot.capacity || 0)) {
        return Security.errResponse(requestId, 'SLOT_FULL', 'Target slot is unavailable.');
      }
      if (Date.now() > new Date(newSlot.bookingDeadlineUtc).getTime()) {
        return Security.errResponse(requestId, 'CUTOFF_PASSED', 'Target slot booking deadline has passed.');
      }

      SheetsRepo.updateByPk('bookings', oldBooking.id, { status: 'RESCHEDULED', cancelReason: reason }, oldBooking.version);
      if (oldSlot) {
        var oc = Math.max(0, Number(oldSlot.bookedCount || 0) - 1);
        SheetsRepo.updateByPk('interview_slots', oldSlot.id, {
          bookedCount: oc,
          status: oldSlot.status === 'FULL' && oc < Number(oldSlot.capacity || 0) ? 'OPEN' : oldSlot.status,
        }, oldSlot.version);
      }

      var nc = Number(newSlot.bookedCount || 0) + 1;
      var updatedNewSlot = SheetsRepo.updateByPk('interview_slots', newSlot.id, {
        bookedCount: nc,
        status: nc >= Number(newSlot.capacity || 0) ? 'FULL' : 'OPEN',
      }, newSlot.version);

      var ts = SheetsRepo.nowIso();
      var newBooking = SheetsRepo.insert('bookings', {
        id: SheetsRepo.nextId('bkg'),
        slotId: newSlot.id,
        candidateId: oldBooking.candidateId,
        interviewerId: '',
        status: 'CONFIRMED',
        attendance: 'PENDING',
        topicNote: oldBooking.topicNote,
        cancelReason: '',
        calendarEventId: '',
        calendarSyncStatus: 'NOT_STARTED',
        rescheduledFromId: oldBooking.id,
        idempotencyKey: idemKey,
        createdAt: ts,
        updatedAt: ts,
        version: 1,
      });

      SheetsRepo.appendAudit(actor, 'bookings.reschedule', 'bookings', newBooking.id, 'Rescheduled from ' + oldBooking.id, { newSlotId: newSlot.id });
      return Security.okResponse(requestId, toBookingDTO(newBooking, updatedNewSlot, actor, isAdmin));
    });
  }

  function listMyPublishedResults(actor, requestId) {
    var slotMap = {};
    SheetsRepo.listAll('interview_slots').forEach(function (s) { slotMap[s.id] = s; });
    var myBookingMap = {};
    SheetsRepo.listAll('bookings').forEach(function (b) {
      if (String(b.candidateId) === String(actor.id)) myBookingMap[b.id] = b;
    });

    // Strict privacy DTO: ONLY published evaluations belonging to actor; NEVER include privateNotes.
    var results = SheetsRepo.listAll('evaluations')
      .filter(function (ev) {
        return myBookingMap[ev.bookingId] && (ev.isPublished === true || ev.isPublished === 'TRUE');
      })
      .map(function (ev) {
        var b = myBookingMap[ev.bookingId];
        var s = b ? slotMap[b.slotId] : null;
        var scores = [];
        try { scores = JSON.parse(ev.criteriaScoresJson || '[]'); } catch (_e) { scores = []; }
        return {
          id: String(ev.id),
          bookingId: String(ev.bookingId),
          slotDateIst: s ? String(s.dateIst) : '',
          slotLabel: s ? String(s.label || '') : '',
          criteriaScores: scores,
          overallScore: Number(ev.overallScore || 0),
          outcome: String(ev.outcome),
          candidateFeedback: String(ev.candidateFeedback || ''),
          publishedAt: String(ev.publishedAt || ev.updatedAt),
        };
      });
    return Security.okResponse(requestId, results);
  }

  function joinWaitlist(actor, payload, requestId) {
    var check = Rbac.requirePermission(actor, 'waitlist.join_self');
    if (!check.allowed) return Security.errResponse(requestId, check.code, check.message);

    var targetDateIst = Security.sanitizeText(payload.targetDateIst, 10);
    if (!isSaturdayIst(targetDateIst)) {
      return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Waitlists are only available for Saturdays.');
    }

    return SheetsRepo.withScriptLock(function () {
      var all = SheetsRepo.listAll('waitlists');
      var dup = all.find(function (w) {
        return String(w.candidateId) === String(actor.id) && String(w.targetDateIst) === targetDateIst && (w.status === 'WAITING' || w.status === 'OFFERED');
      });
      if (dup) {
        return Security.errResponse(requestId, 'CONFLICT', 'You are already on the waiting list for this Saturday.');
      }

      var activeForDate = all.filter(function (w) {
        return String(w.targetDateIst) === targetDateIst && (w.status === 'WAITING' || w.status === 'OFFERED');
      });
      var ts = SheetsRepo.nowIso();
      var rec = SheetsRepo.insert('waitlists', {
        id: SheetsRepo.nextId('wtl'),
        candidateId: actor.id,
        targetDateIst: targetDateIst,
        preferredSlotId: payload.preferredSlotId ? Security.sanitizeText(payload.preferredSlotId, 40) : '',
        status: 'WAITING',
        position: activeForDate.length + 1,
        offerExpiresAt: '',
        createdAt: ts,
        updatedAt: ts,
        version: 1,
      });
      SheetsRepo.appendAudit(actor, 'waitlist.join', 'waitlists', rec.id, 'Joined waitlist for ' + targetDateIst, {});
      return Security.okResponse(requestId, {
        id: String(rec.id),
        candidateId: String(rec.candidateId),
        targetDateIst: String(rec.targetDateIst),
        preferredSlotId: rec.preferredSlotId ? String(rec.preferredSlotId) : null,
        preferredSlotLabel: null,
        status: String(rec.status),
        position: Number(rec.position),
        offerExpiresAt: null,
        createdAt: String(rec.createdAt),
      });
    });
  }

  return {
    loadSettings: loadSettings,
    toSlotDTO: toSlotDTO,
    toBookingDTO: toBookingDTO,
    updateSettings: updateSettings,
    generateSaturdaySlots: generateSaturdaySlots,
    updateSlot: updateSlot,
    createBooking: createBooking,
    cancelBooking: cancelBooking,
    rescheduleBooking: rescheduleBooking,
    listMyPublishedResults: listMyPublishedResults,
    joinWaitlist: joinWaitlist,
  };
})();
