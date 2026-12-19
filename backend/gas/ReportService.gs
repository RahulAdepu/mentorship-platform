/**
 * Date-range reports and exports. Exports never include private interviewer notes.
 */
var ReportService = (function () {
  function average(values) {
    if (!values.length) return null;
    var total = values.reduce(function (a, b) { return a + b; }, 0);
    return Math.round((total / values.length) * 10) / 10;
  }

  function zeros(keys) {
    var out = {};
    keys.forEach(function (k) { out[k] = 0; });
    return out;
  }

  function loadRange(payload) {
    var from = String(payload.fromDateIst || '');
    var to = String(payload.toDateIst || '');
    if (!BookingService.isValidDateIst(from) || !BookingService.isValidDateIst(to) || from > to) {
      Security.fail('VALIDATION_ERROR', 'Choose a valid date range.');
    }
    var ctx = EvaluationService.loadContext();
    function inRange(slotId) {
      var slot = ctx.slots[slotId];
      return Boolean(slot) && String(slot.dateIst) >= from && String(slot.dateIst) <= to;
    }
    var valuesOf = function (map) { return Object.keys(map).map(function (k) { return map[k]; }); };
    return {
      from: from,
      to: to,
      ctx: ctx,
      bookings: valuesOf(ctx.bookings).filter(function (b) { return inRange(b.slotId); }),
      evaluations: SheetsRepo.listAll('evaluations').filter(function (e) {
        return ctx.bookings[e.bookingId] && inRange(ctx.bookings[e.bookingId].slotId);
      }),
      slots: valuesOf(ctx.slots).filter(function (s) {
        return inRange(s.id) && s.slotType === 'INTERVIEW' && s.status !== 'CANCELLED';
      }),
    };
  }

  function interviewerActivity(data, held) {
    var ids = {};
    held.forEach(function (b) { if (b.interviewerId) ids[b.interviewerId] = true; });
    data.evaluations.forEach(function (e) { ids[e.interviewerId] = true; });
    return Object.keys(ids)
      .map(function (id) {
        var assigned = held.filter(function (b) { return String(b.interviewerId) === id; });
        var scored = data.evaluations.filter(function (e) { return String(e.interviewerId) === id; });
        var bookingIds = {};
        scored.forEach(function (e) { bookingIds[e.bookingId] = true; });
        return {
          interviewerId: id,
          name: EvaluationService.nameOf(data.ctx.users, id),
          assigned: assigned.length,
          completed: assigned.filter(function (b) { return b.status === 'COMPLETED'; }).length,
          evaluated: Object.keys(bookingIds).length,
          averageScore: average(scored.map(function (e) { return Number(e.overallScore); })),
        };
      })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
  }

  function buildReport(data) {
    var byStatus = zeros(['CONFIRMED', 'CANCELLED', 'RESCHEDULED', 'COMPLETED', 'NO_SHOW']);
    var attendance = zeros(['PENDING', 'PRESENT', 'LATE', 'NO_SHOW', 'EXCUSED']);
    var outcomes = zeros(['STRONG_YES', 'YES', 'MAYBE', 'NO', 'NEEDS_FOLLOWUP']);
    var held = data.bookings.filter(function (b) { return b.status !== 'CANCELLED' && b.status !== 'RESCHEDULED'; });
    data.bookings.forEach(function (b) { byStatus[b.status] += 1; });
    held.forEach(function (b) { attendance[b.attendance || 'PENDING'] += 1; });
    data.evaluations.forEach(function (e) { outcomes[e.outcome] += 1; });
    return {
      fromDateIst: data.from,
      toDateIst: data.to,
      totalBookings: data.bookings.length,
      bookingsByStatus: byStatus,
      attendance: attendance,
      outcomes: outcomes,
      // A blocked slot only ever offered the seats that were taken before it was blocked.
      seatsOffered: data.slots.reduce(function (sum, s) {
        return sum + Number(s.status === 'BLOCKED' ? s.bookedCount || 0 : s.capacity || 0);
      }, 0),
      seatsBooked: data.slots.reduce(function (sum, s) { return sum + Number(s.bookedCount || 0); }, 0),
      averageScore: average(data.evaluations.map(function (e) { return Number(e.overallScore); })),
      interviewers: interviewerActivity(data, held),
    };
  }

  function getReport(actor, payload) {
    Rbac.authorize(actor, 'reports.export');
    return buildReport(loadRange(payload));
  }

  var EXPORTS = {
    bookings: {
      headers: ['Booking ID', 'Date (IST)', 'Slot', 'Start (UTC)', 'Candidate', 'Candidate email', 'Interviewer', 'Status', 'Attendance', 'Topic', 'Cancel reason'],
      rows: function (data) {
        return data.bookings.map(function (b) {
          var d = BookingService.toBookingDTO(b, data.ctx.slots[b.slotId], data.ctx.users);
          return [d.id, d.slotDateIst, d.slotLabel, d.slotStartUtc, d.candidateName || '', d.candidateEmail || '', d.interviewerName || '', d.status, d.attendance, d.topicNote, d.cancelReason];
        });
      },
    },
    evaluations: {
      headers: ['Evaluation ID', 'Date (IST)', 'Candidate', 'Interviewer', 'Overall (of 5)', 'Outcome', 'Scores', 'Candidate feedback', 'Published'],
      rows: function (data) {
        return data.evaluations.map(function (e) {
          var d = EvaluationService.toEvaluationDTO(e, data.ctx);
          var scores = d.criteriaScores.map(function (c) { return c.label + ': ' + c.score + '/' + c.maxScore; }).join('; ');
          return [d.id, d.slotDateIst, d.candidateName, d.interviewerName, d.overallScore, d.outcome, scores, d.candidateFeedback, d.isPublished ? 'Yes' : 'No'];
        });
      },
    },
    interviewers: {
      headers: ['Interviewer', 'Assigned', 'Completed', 'Scorecards', 'Average score (of 5)'],
      rows: function (data) {
        return buildReport(data).interviewers.map(function (i) {
          return [i.name, i.assigned, i.completed, i.evaluated, i.averageScore === null ? '' : i.averageScore];
        });
      },
    },
  };

  function exportReport(actor, payload) {
    Rbac.authorize(actor, 'reports.export');
    var kind = String(payload.kind);
    if (['bookings', 'evaluations', 'interviewers'].indexOf(kind) < 0) {
      Security.fail('VALIDATION_ERROR', 'Unknown export type.');
    }
    var data = loadRange(payload);
    var rows = EXPORTS[kind].rows(data);
    SheetsRepo.withScriptLock(function () {
      SheetsRepo.appendAudit(actor, 'reports.export', 'reports', kind, 'Exported ' + rows.length + ' rows (' + data.from + ' to ' + data.to + ')', {});
    });
    return { filename: kind + '_' + data.from + '_' + data.to + '.csv', headers: EXPORTS[kind].headers, rows: rows };
  }

  return { getReport: getReport, exportReport: exportReport };
})();
