/**
 * Founder / Co-Founder controls: manual bookings, interviewer assignment,
 * waitlist offers and slot-switch approvals.
 */
var AdminService = (function () {
  var OFFER_TTL_MS = 24 * 3600 * 1000;

  var WAITLIST_TRANSITIONS = {
    WAITING: ['OFFERED', 'EXPIRED', 'CANCELLED'],
    OFFERED: ['CONVERTED', 'EXPIRED', 'CANCELLED'],
  };

  /** An active, non-candidate account. */
  function requireStaff(userId, message) {
    var found = SheetsRepo.findByPk('users', userId);
    if (!found || found.record.status !== 'ACTIVE' || found.record.role === 'CANDIDATE') {
      Security.fail('VALIDATION_ERROR', message);
    }
    return found.record;
  }

  function createManualBooking(actor, payload) {
    Rbac.authorize(actor, 'bookings.manage_all');
    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('users', payload.candidateId);
      if (!found || found.record.role !== 'CANDIDATE' || found.record.status === 'SUSPENDED') {
        Security.fail('VALIDATION_ERROR', 'Choose a candidate account that is not suspended.');
      }
      var candidate = found.record;
      var slot = BookingService.requireBookableSlot(payload.slotId);
      var limit = Number(BookingService.loadSettings().maxActiveBookingsPerCandidate);
      if (BookingService.activeBookingCount(candidate.id) >= limit) {
        Security.fail('DUPLICATE_BOOKING', 'This candidate already has an active booking.');
      }
      var made = BookingService.insertConfirmedBooking(candidate.id, slot, {
        topicNote: Security.sanitizeText(payload.topicNote, 300),
        idempotencyKey: SheetsRepo.nextId('manual'),
      });
      NotificationService.enqueue(BookingService.notificationsFor(made.booking, 'booking.confirmed'));
      SheetsRepo.appendAudit(actor, 'bookings.manualCreate', 'bookings', made.booking.id, 'Booked ' + candidate.email + ' into ' + slot.dateIst + ' ' + slot.label, {});
      return BookingService.toBookingDTO(made.booking, made.slot, SheetsRepo.indexByPk('users'));
    });
  }

  function assignInterviewer(actor, payload) {
    Rbac.authorize(actor, 'bookings.manage_all');
    return SheetsRepo.withScriptLock(function () {
      var ref = BookingService.requireBooking(payload.bookingId);
      var users = SheetsRepo.indexByPk('users');
      if (ref.booking.status !== 'CONFIRMED') Security.fail('CONFLICT', 'Only confirmed bookings can be assigned.');
      var interviewerId = payload.interviewerId ? String(payload.interviewerId) : '';
      if (interviewerId === String(ref.booking.interviewerId || '')) {
        return BookingService.toBookingDTO(ref.booking, ref.slot, users);
      }
      var interviewer = interviewerId ? requireStaff(interviewerId, 'Choose an active interviewer.') : null;
      if (interviewer) {
        var slots = SheetsRepo.indexByPk('interview_slots');
        var clash = SheetsRepo.listAll('bookings').some(function (b) {
          var s = slots[b.slotId];
          return (
            String(b.id) !== String(ref.booking.id) &&
            String(b.interviewerId) === interviewerId &&
            b.status === 'CONFIRMED' &&
            s &&
            String(s.startUtc) < String(ref.slot.endUtc) &&
            String(s.endUtc) > String(ref.slot.startUtc)
          );
        });
        if (clash) Security.fail('CONFLICT', interviewer.fullName + ' already has an interview at this time.');
      }
      var updated = SheetsRepo.updateByPk('bookings', ref.booking.id, { interviewerId: interviewerId }, ref.booking.version);
      var queue = BookingService.notificationsFor(updated, '').slice(1);
      if (interviewer) {
        queue.push({
          channel: 'EMAIL',
          template: 'interviewer.assigned',
          entityId: updated.id,
          revision: updated.version,
          email: interviewer.email,
        });
      }
      NotificationService.enqueue(queue);
      SheetsRepo.appendAudit(actor, 'bookings.assignInterviewer', 'bookings', updated.id, interviewer ? 'Assigned ' + interviewer.fullName : 'Removed the interviewer', { interviewerId: interviewerId });
      return BookingService.toBookingDTO(updated, ref.slot, users);
    });
  }

  function listAllWaitlists(actor) {
    Rbac.authorize(actor, 'waitlist.manage_all');
    var ctx = BookingService.waitlistContext(true);
    return ctx.all
      .slice()
      .sort(function (a, b) {
        return String(b.targetDateIst).localeCompare(String(a.targetDateIst)) || Number(a.position) - Number(b.position);
      })
      .map(function (w) { return BookingService.toWaitlistDTO(w, ctx); });
  }

  function updateWaitlistStatus(actor, payload) {
    Rbac.authorize(actor, 'waitlist.manage_all');
    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('waitlists', payload.waitlistId);
      if (!found) Security.fail('NOT_FOUND', 'Waitlist entry not found.');
      var rec = found.record;
      var current = BookingService.waitlistStatus(rec);
      var next = String(payload.status);
      if ((WAITLIST_TRANSITIONS[current] || []).indexOf(next) < 0) {
        Security.fail('CONFLICT', 'This waitlist entry cannot go from ' + current + ' to ' + next + '.');
      }
      if (next === 'CONVERTED') {
        var slots = SheetsRepo.indexByPk('interview_slots');
        var booked = SheetsRepo.listAll('bookings').some(function (b) {
          var s = slots[b.slotId];
          return String(b.candidateId) === String(rec.candidateId) && b.status === 'CONFIRMED' && s && String(s.dateIst) === String(rec.targetDateIst);
        });
        if (!booked) Security.fail('CONFLICT', 'Book the candidate on this date before marking the entry converted.');
      }
      var patch = { status: next };
      if (next === 'OFFERED') patch.offerExpiresAt = new Date(Date.now() + OFFER_TTL_MS).toISOString();
      var updated = SheetsRepo.updateByPk('waitlists', rec.id, patch, rec.version);
      var ctx = BookingService.waitlistContext(true);
      var candidate = ctx.users[rec.candidateId];
      if (next === 'OFFERED' && candidate) {
        NotificationService.enqueue([
          { channel: 'EMAIL', template: 'waitlist.offered', entityId: rec.id, email: candidate.email },
        ]);
      }
      SheetsRepo.appendAudit(actor, 'waitlist.updateStatus', 'waitlists', rec.id, current + ' → ' + next, {});
      return BookingService.toWaitlistDTO(updated, ctx);
    });
  }

  function listAllSwitchRequests(actor) {
    Rbac.authorize(actor, 'switch_requests.approve');
    var ctx = BookingService.switchContext(true);
    return SheetsRepo.listAll('slot_switch_requests')
      .sort(BookingService.newestFirst)
      .map(function (r) { return BookingService.toSwitchRequestDTO(r, ctx); });
  }

  function reviewSwitchRequest(actor, payload) {
    Rbac.authorize(actor, 'switch_requests.approve');
    var approve = payload.decision === 'APPROVE';
    if (!approve && payload.decision !== 'REJECT') Security.fail('VALIDATION_ERROR', 'Choose approve or reject.');
    var note = Security.sanitizeText(payload.reviewNote, 300);
    if (!approve && note.length < 3) {
      Security.fail('VALIDATION_ERROR', 'Add a short note explaining the rejection.');
    }
    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('slot_switch_requests', payload.switchRequestId);
      if (!found) Security.fail('NOT_FOUND', 'Switch request not found.');
      var rec = found.record;
      if (!BookingService.isSwitchOpen(rec)) Security.fail('CONFLICT', 'This switch request is already resolved.');

      var ref = BookingService.requireBooking(rec.requesterBookingId);
      if (approve && ref.booking.status !== 'CONFIRMED') {
        Security.fail('CONFLICT', 'The original booking is no longer confirmed.');
      }
      var target = approve ? BookingService.requireBookableSlot(rec.targetSlotId) : null;

      // Resolve the request first so moving the booking does not auto-cancel it.
      var updated = SheetsRepo.updateByPk('slot_switch_requests', rec.id, {
        status: approve ? 'APPROVED' : 'REJECTED',
        reviewedBy: actor.id,
        reviewNote: note,
      }, rec.version);
      if (approve) {
        BookingService.moveBooking(ref.booking, ref.slot, target, 'Slot switch approved', 'switch_' + rec.id);
      } else {
        var requester = SheetsRepo.findByPk('users', rec.requesterId);
        if (requester) {
          NotificationService.enqueue([
            { channel: 'EMAIL', template: 'switch.rejected', entityId: rec.id, email: requester.record.email },
          ]);
        }
      }
      SheetsRepo.appendAudit(actor, 'switchRequests.review', 'slot_switch_requests', rec.id, updated.status + (note ? ': ' + note : ''), {});
      return BookingService.toSwitchRequestDTO(updated, BookingService.switchContext(true));
    });
  }

  return {
    requireStaff: requireStaff,
    createManualBooking: createManualBooking,
    assignInterviewer: assignInterviewer,
    listAllWaitlists: listAllWaitlists,
    updateWaitlistStatus: updateWaitlistStatus,
    listAllSwitchRequests: listAllSwitchRequests,
    reviewSwitchRequest: reviewSwitchRequest,
  };
})();
