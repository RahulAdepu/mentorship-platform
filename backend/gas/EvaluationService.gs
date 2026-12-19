/**
 * Interviewer portal: assigned interviews, attendance and scorecards.
 * privateNotes leave the server only through toEvaluationDTO, which is staff-only.
 */
var EvaluationService = (function () {
  var EARLY_START_MS = 15 * 60 * 1000;
  var ATTENDANCE = ['PRESENT', 'LATE', 'NO_SHOW', 'EXCUSED'];
  var OUTCOMES = ['STRONG_YES', 'YES', 'MAYBE', 'NO', 'NEEDS_FOLLOWUP'];

  function listAssignedBookings(actor) {
    Rbac.authorize(actor, 'bookings.view_assigned');
    var admin = Rbac.isAdmin(actor);
    var slots = SheetsRepo.indexByPk('interview_slots');
    var users = SheetsRepo.indexByPk('users');
    return SheetsRepo.listAll('bookings')
      .filter(function (b) {
        return (
          b.status !== 'CANCELLED' &&
          b.status !== 'RESCHEDULED' &&
          (admin || String(b.interviewerId) === String(actor.id))
        );
      })
      .map(function (b) { return BookingService.toBookingDTO(b, slots[b.slotId], users); })
      .sort(function (a, b) { return a.slotStartUtc.localeCompare(b.slotStartUtc); });
  }

  /** The booking and slot, if this person may run the interview and it has started. */
  function requireConductable(actor, bookingId) {
    var ref = BookingService.requireBooking(bookingId);
    if (!Rbac.isAdmin(actor) && String(ref.booking.interviewerId) !== String(actor.id)) {
      Security.fail('FORBIDDEN', 'This interview is not assigned to you.');
    }
    if (ref.booking.status === 'CANCELLED' || ref.booking.status === 'RESCHEDULED') {
      Security.fail('CONFLICT', 'This booking is no longer active.');
    }
    if (new Date(ref.slot.startUtc).getTime() - EARLY_START_MS > Date.now()) {
      Security.fail('CONFLICT', 'This interview has not started yet.');
    }
    return ref;
  }

  function markAttendance(actor, payload) {
    Rbac.authorize(actor, 'evaluations.submit');
    if (ATTENDANCE.indexOf(payload.attendance) < 0) {
      Security.fail('VALIDATION_ERROR', 'Choose an attendance value.');
    }
    return SheetsRepo.withScriptLock(function () {
      var ref = requireConductable(actor, payload.bookingId);
      var attended = payload.attendance === 'PRESENT' || payload.attendance === 'LATE';
      var scored = SheetsRepo.listAll('evaluations').some(function (e) {
        return String(e.bookingId) === String(ref.booking.id);
      });
      if (!attended && scored) {
        Security.fail('CONFLICT', 'This interview already has a scorecard, so it cannot be marked as missed.');
      }
      var updated = SheetsRepo.updateByPk('bookings', ref.booking.id, {
        attendance: payload.attendance,
        status: attended ? 'COMPLETED' : 'NO_SHOW',
      }, ref.booking.version);
      SheetsRepo.appendAudit(actor, 'bookings.markAttendance', 'bookings', updated.id, 'Marked ' + payload.attendance, {});
      return BookingService.toBookingDTO(updated, ref.slot, SheetsRepo.indexByPk('users'));
    });
  }

  function loadContext() {
    return {
      bookings: SheetsRepo.indexByPk('bookings'),
      slots: SheetsRepo.indexByPk('interview_slots'),
      users: SheetsRepo.indexByPk('users'),
    };
  }

  function nameOf(users, userId) {
    return users[userId] ? String(users[userId].fullName) : 'Unknown user';
  }

  function toEvaluationDTO(e, ctx) {
    var booking = ctx.bookings[e.bookingId] || {};
    var slot = ctx.slots[booking.slotId] || {};
    return {
      id: String(e.id),
      bookingId: String(e.bookingId),
      candidateName: nameOf(ctx.users, booking.candidateId),
      slotDateIst: String(slot.dateIst || ''),
      slotLabel: String(slot.label || ''),
      interviewerId: String(e.interviewerId),
      interviewerName: nameOf(ctx.users, e.interviewerId),
      criteriaScores: JSON.parse(e.criteriaScoresJson || '[]'),
      overallScore: Number(e.overallScore || 0),
      outcome: String(e.outcome),
      privateNotes: String(e.privateNotes || ''),
      candidateFeedback: String(e.candidateFeedback || ''),
      isPublished: e.isPublished === true,
      publishedAt: e.publishedAt ? String(e.publishedAt) : null,
      updatedAt: String(e.updatedAt),
    };
  }

  function listEvaluations(actor) {
    Rbac.authorize(actor, 'evaluations.view_private');
    var admin = Rbac.isAdmin(actor);
    var ctx = loadContext();
    return SheetsRepo.listAll('evaluations')
      .filter(function (e) { return admin || String(e.interviewerId) === String(actor.id); })
      .sort(BookingService.newestFirst)
      .map(function (e) { return toEvaluationDTO(e, ctx); });
  }

  /** One validated score per rubric criterion. Labels and maximums come from settings, not the client. */
  function readScores(rubric, submitted) {
    var byId = {};
    (Array.isArray(submitted) ? submitted : []).forEach(function (s) {
      if (s) byId[s.criterionId] = s.score;
    });
    return rubric.map(function (c) {
      var score = byId[c.id];
      if (typeof score !== 'number' || score !== Math.floor(score) || score < 1 || score > c.maxScore) {
        Security.fail('VALIDATION_ERROR', 'Score "' + c.label + '" from 1 to ' + c.maxScore + '.');
      }
      return { criterionId: c.id, label: c.label, score: score, maxScore: c.maxScore };
    });
  }

  /** Common 0–5 scale with one decimal, as in src/lib/evaluations.ts. */
  function overallScore(scores) {
    var total = scores.reduce(function (sum, s) { return sum + s.score; }, 0);
    var max = scores.reduce(function (sum, s) { return sum + s.maxScore; }, 0);
    return Math.round((total / max) * 50) / 10;
  }

  function saveEvaluation(actor, payload) {
    Rbac.authorize(actor, 'evaluations.submit');
    if (OUTCOMES.indexOf(payload.outcome) < 0) Security.fail('VALIDATION_ERROR', 'Choose an outcome.');
    return SheetsRepo.withScriptLock(function () {
      var ref = requireConductable(actor, payload.bookingId);
      if (ref.booking.status === 'NO_SHOW') {
        Security.fail('CONFLICT', 'The candidate did not attend, so there is nothing to score.');
      }
      var scores = readScores(BookingService.loadSettings().defaultRubric, payload.scores);
      var existing = SheetsRepo.listAll('evaluations').find(function (e) {
        return String(e.bookingId) === String(ref.booking.id) && String(e.interviewerId) === String(actor.id);
      });
      if (existing && existing.isPublished === true) {
        Security.fail('CONFLICT', 'This scorecard is published. Unpublish it before editing.');
      }
      var fields = {
        criteriaScoresJson: JSON.stringify(scores),
        overallScore: overallScore(scores),
        outcome: payload.outcome,
        privateNotes: Security.sanitizeText(payload.privateNotes, 4000),
        candidateFeedback: Security.sanitizeText(payload.candidateFeedback, 4000),
      };
      var ts = SheetsRepo.nowIso();
      var saved = existing
        ? SheetsRepo.updateByPk('evaluations', existing.id, fields, existing.version)
        : SheetsRepo.insert('evaluations', Object.assign({
            id: SheetsRepo.nextId('evl'),
            bookingId: ref.booking.id,
            interviewerId: actor.id,
            isPublished: false,
            publishedAt: '',
            publishedBy: '',
            createdAt: ts,
            updatedAt: ts,
            version: 1,
          }, fields));
      if (ref.booking.status !== 'COMPLETED') {
        SheetsRepo.updateByPk('bookings', ref.booking.id, {
          status: 'COMPLETED',
          attendance: ref.booking.attendance === 'PENDING' ? 'PRESENT' : ref.booking.attendance,
        }, ref.booking.version);
      }
      SheetsRepo.appendAudit(actor, 'evaluations.save', 'evaluations', saved.id, 'Saved scorecard for ' + ref.booking.id, {});
      return toEvaluationDTO(saved, loadContext());
    });
  }

  function publishEvaluation(actor, payload) {
    Rbac.authorize(actor, 'evaluations.publish');
    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('evaluations', payload.evaluationId);
      if (!found) Security.fail('NOT_FOUND', 'Scorecard not found.');
      var rec = found.record;
      var ctx = loadContext();
      var publish = payload.publish === true;
      if (publish === (rec.isPublished === true)) return toEvaluationDTO(rec, ctx);
      if (publish && String(rec.candidateFeedback || '').length < 10) {
        Security.fail('VALIDATION_ERROR', 'Add candidate feedback (at least 10 characters) before publishing.');
      }
      var updated = SheetsRepo.updateByPk('evaluations', rec.id, {
        isPublished: publish,
        publishedAt: publish ? SheetsRepo.nowIso() : '',
        publishedBy: publish ? actor.id : '',
      }, rec.version);
      var booking = ctx.bookings[rec.bookingId];
      var candidate = booking && ctx.users[booking.candidateId];
      if (publish && candidate) {
        NotificationService.enqueue([
          { channel: 'EMAIL', template: 'evaluation.published', entityId: rec.id, email: candidate.email },
        ]);
      }
      SheetsRepo.appendAudit(actor, publish ? 'evaluations.publish' : 'evaluations.unpublish', 'evaluations', rec.id, publish ? 'Published results to the candidate' : 'Withdrew published results', {});
      return toEvaluationDTO(updated, ctx);
    });
  }

  return {
    listAssignedBookings: listAssignedBookings,
    markAttendance: markAttendance,
    loadContext: loadContext,
    nameOf: nameOf,
    toEvaluationDTO: toEvaluationDTO,
    listEvaluations: listEvaluations,
    saveEvaluation: saveEvaluation,
    publishEvaluation: publishEvaluation,
  };
})();
