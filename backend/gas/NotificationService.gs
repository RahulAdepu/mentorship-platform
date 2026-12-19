/**
 * Email and calendar delivery. Business actions only queue rows; a 5-minute trigger delivers them,
 * so a Gmail or Calendar outage never blocks or undoes a booking.
 *
 * Delivery is at-least-once. Each attempt is recorded before sending, so a crash delays a retry
 * instead of looping.
 */
var NotificationService = (function () {
  var BACKOFF_MINUTES = [5, 15, 60, 240];
  var CLAIM_MINUTES = 10;
  var MAX_RUN_MS = 4 * 60 * 1000; // Apps Script stops a run at 6 minutes.

  /**
   * Call inside the script lock. Items: { channel, template, entityId, email, revision? }.
   * The event key includes the revision, so the same event is never queued twice.
   */
  function enqueue(items) {
    if (!items.length) return;
    var seen = {};
    SheetsRepo.listAll('notifications').forEach(function (n) { seen[n.eventKey] = true; });
    var ts = SheetsRepo.nowIso();
    items.forEach(function (item) {
      var key = [item.template, item.entityId, item.revision || 0, item.email].join('|');
      if (seen[key]) return;
      seen[key] = true;
      SheetsRepo.insert('notifications', {
        id: SheetsRepo.nextId('ntf'),
        eventKey: key,
        channel: item.channel,
        recipientEmail: item.email,
        template: item.template,
        payloadJson: JSON.stringify({ entityId: item.entityId }),
        status: 'PENDING',
        attempts: 0,
        lastError: '',
        nextRetryAt: '',
        sentAt: '',
        createdAt: ts,
        updatedAt: ts,
        version: 1,
      });
    });
  }

  // ---------- Email ----------

  function formatIst(iso) {
    return Utilities.formatDate(new Date(iso), APP_CONFIG.DEFAULTS.CANONICAL_TIMEZONE, "EEE, d MMM yyyy, h:mm a") + ' IST';
  }

  function record(table, id) {
    var found = SheetsRepo.findByPk(table, id);
    if (!found) throw new Error('Missing ' + table + ' record for this notification.');
    return found.record;
  }

  function bookingContext(bookingId) {
    var booking = record('bookings', bookingId);
    return { booking: booking, slot: record('interview_slots', booking.slotId) };
  }

  function meetingLinkFor(interviewerId) {
    var found = interviewerId ? SheetsRepo.findByPk('interviewers', interviewerId) : null;
    var link = found ? String(found.record.meetingLink || '') : '';
    return Security.isSafeHttpUrl(link) ? link : '';
  }

  /** Returns { subject, lines }. No scores or private notes are ever put in an email. */
  function renderEmail(template, entityId) {
    var ctx;
    switch (template) {
      case 'user.invited':
        return {
          subject: 'You have been invited to the Mentorship Platform',
          lines: ['An account has been created for you. Sign in with this email address to get a one-time code.'],
        };
      case 'booking.confirmed':
        ctx = bookingContext(entityId);
        return {
          subject: 'Interview confirmed: ' + formatIst(ctx.slot.startUtc),
          lines: ['Your mentorship interview is confirmed.', 'When: ' + formatIst(ctx.slot.startUtc), 'You can reschedule or cancel in the app before the cutoff.'],
        };
      case 'booking.rescheduled':
        ctx = bookingContext(entityId);
        return {
          subject: 'Interview moved: ' + formatIst(ctx.slot.startUtc),
          lines: ['Your mentorship interview has a new time.', 'New time: ' + formatIst(ctx.slot.startUtc)],
        };
      case 'booking.cancelled':
        ctx = bookingContext(entityId);
        return {
          subject: 'Interview cancelled: ' + formatIst(ctx.slot.startUtc),
          lines: ['The interview on ' + formatIst(ctx.slot.startUtc) + ' has been cancelled.', 'Reason: ' + ctx.booking.cancelReason],
        };
      case 'interviewer.assigned':
        ctx = bookingContext(entityId);
        return {
          subject: 'Interview assigned to you: ' + formatIst(ctx.slot.startUtc),
          lines: [
            'You have been assigned an interview.',
            'Candidate: ' + record('users', ctx.booking.candidateId).fullName,
            'When: ' + formatIst(ctx.slot.startUtc),
            'Topic: ' + (ctx.booking.topicNote || 'Not specified'),
          ],
        };
      case 'waitlist.offered':
        var entry = record('waitlists', entityId);
        return {
          subject: 'An interview seat may be available on ' + entry.targetDateIst,
          lines: ['A seat has opened for ' + entry.targetDateIst + '.', 'Book it in the app before ' + formatIst(entry.offerExpiresAt) + '. Seats are not held.'],
        };
      case 'switch.rejected':
        return {
          subject: 'Your slot switch request was not approved',
          lines: ['Your original interview time still stands.', 'Note from the team: ' + record('slot_switch_requests', entityId).reviewNote],
        };
      case 'evaluation.published':
        return {
          subject: 'Your interview feedback is ready',
          lines: ['Feedback from your mentorship interview is now available. Sign in to read it.'],
        };
      default:
        throw new Error('Unknown email template: ' + template);
    }
  }

  function sendEmail(n, entityId) {
    var mail = renderEmail(n.template, entityId);
    var url = APP_CONFIG.getAppUrl();
    MailApp.sendEmail({
      to: String(n.recipientEmail),
      // Line breaks in a subject could forge headers.
      subject: mail.subject.replace(/[\r\n]+/g, ' '),
      body: mail.lines.concat(url ? ['', url] : []).join('\n'),
      name: 'Mentorship Platform',
    });
  }

  // ---------- Calendar ----------

  function getCalendar() {
    var id = APP_CONFIG.getCalendarId();
    var calendar = id ? CalendarApp.getCalendarById(id) : CalendarApp.getDefaultCalendar();
    if (!calendar) throw new Error('Calendar not found. Check the CALENDAR_ID script property.');
    return calendar;
  }

  function emailsOf(userIds) {
    var users = SheetsRepo.indexByPk('users');
    return userIds
      .filter(function (id) { return id && users[id]; })
      .map(function (id) { return String(users[id].email); });
  }

  /** What should be on the calendar for this record, or null when nothing should be. */
  function desiredEvent(table, entityId) {
    if (table === 'bookings') {
      var ctx = bookingContext(entityId);
      if (ctx.booking.status !== 'CONFIRMED') return null;
      var link = meetingLinkFor(ctx.booking.interviewerId);
      return {
        title: 'Mentorship interview',
        start: new Date(ctx.slot.startUtc),
        end: new Date(ctx.slot.endUtc),
        description: ['Topic: ' + (ctx.booking.topicNote || 'Not specified')].concat(link ? ['Join: ' + link] : []).join('\n'),
        guests: emailsOf([ctx.booking.candidateId, ctx.booking.interviewerId]),
      };
    }
    var demo = record('technical_demos', entityId);
    if (demo.status !== 'SCHEDULED') return null;
    return {
      title: 'Demo: ' + demo.title,
      start: new Date(demo.startUtc),
      end: new Date(demo.endUtc),
      description: demo.meetingLink ? 'Join: ' + demo.meetingLink : '',
      guests: emailsOf([demo.presenterId].concat(OpsService.attendeeIds(demo))),
    };
  }

  function saveSync(table, entityId, patch) {
    SheetsRepo.withScriptLock(function () {
      SheetsRepo.updateByPk(table, entityId, patch);
    });
  }

  /** Makes the calendar match the record as it is now, so late or repeated runs are harmless. */
  function syncCalendar(n, entityId) {
    var table = n.template.indexOf('demo.') === 0 ? 'technical_demos' : 'bookings';
    var eventId = String(record(table, entityId).calendarEventId || '');
    var wanted = desiredEvent(table, entityId);
    var event = eventId ? getCalendar().getEventById(eventId) : null;

    if (!wanted) {
      var past = table === 'technical_demos'
        ? record(table, entityId).status === 'COMPLETED'
        : ['COMPLETED', 'NO_SHOW'].indexOf(record(table, entityId).status) >= 0;
      if (past) return; // Keep finished events as history.
      if (event) event.deleteEvent();
      saveSync(table, entityId, { calendarEventId: '', calendarSyncStatus: 'SYNCED' });
      return;
    }
    if (!event) {
      event = getCalendar().createEvent(wanted.title, wanted.start, wanted.end, {
        description: wanted.description,
        guests: wanted.guests.join(','),
        sendInvites: true,
      });
    } else {
      event.setTitle(wanted.title);
      event.setTime(wanted.start, wanted.end);
      event.setDescription(wanted.description);
      var current = event.getGuestList().map(function (g) { return g.getEmail(); });
      current.forEach(function (email) { if (wanted.guests.indexOf(email) < 0) event.removeGuest(email); });
      wanted.guests.forEach(function (email) { if (current.indexOf(email) < 0) event.addGuest(email); });
    }
    saveSync(table, entityId, { calendarEventId: event.getId(), calendarSyncStatus: 'SYNCED' });
  }

  // ---------- Queue processor ----------

  function inMinutes(minutes) {
    return new Date(Date.now() + minutes * 60000).toISOString();
  }

  function patchNotification(id, patch) {
    SheetsRepo.withScriptLock(function () { SheetsRepo.updateByPk('notifications', id, patch); });
  }

  function recordFailure(n, entityId, attempt, err) {
    var dead = attempt >= APP_CONFIG.DEFAULTS.NOTIFICATION_MAX_ATTEMPTS;
    patchNotification(n.id, {
      status: dead ? 'DEAD_LETTER' : 'FAILED',
      lastError: Security.sanitizeText(err && err.message ? err.message : err, 300),
      nextRetryAt: dead ? '' : inMinutes(BACKOFF_MINUTES[attempt - 1]),
    });
    if (dead && n.channel === 'CALENDAR') {
      var table = n.template.indexOf('demo.') === 0 ? 'technical_demos' : 'bookings';
      if (SheetsRepo.findByPk(table, entityId)) saveSync(table, entityId, { calendarSyncStatus: 'FAILED' });
    }
  }

  function deliverDue() {
    var started = Date.now();
    var now = SheetsRepo.nowIso();
    var result = { sent: 0, failed: 0 };
    var due = SheetsRepo.listAll('notifications').filter(function (n) {
      return (n.status === 'PENDING' || n.status === 'FAILED') && (!n.nextRetryAt || String(n.nextRetryAt) <= now);
    });
    var emailsLeft = MailApp.getRemainingDailyQuota() - APP_CONFIG.DEFAULTS.EMAIL_QUOTA_RESERVE;

    for (var i = 0; i < due.length; i++) {
      if (result.sent + result.failed >= APP_CONFIG.DEFAULTS.NOTIFICATION_BATCH_SIZE) break;
      if (Date.now() - started > MAX_RUN_MS) break;
      var n = due[i];
      if (n.channel === 'EMAIL') {
        if (emailsLeft <= 0) continue; // Stays queued for tomorrow without using up an attempt.
        emailsLeft -= 1;
      }
      var attempt = Number(n.attempts || 0) + 1;
      var entityId = JSON.parse(n.payloadJson || '{}').entityId;
      patchNotification(n.id, { attempts: attempt, nextRetryAt: inMinutes(CLAIM_MINUTES) });
      try {
        if (n.channel === 'EMAIL') sendEmail(n, entityId);
        else syncCalendar(n, entityId);
      } catch (err) {
        console.error('Notification ' + n.id + ' failed:', err);
        recordFailure(n, entityId, attempt, err);
        result.failed += 1;
        continue;
      }
      patchNotification(n.id, { status: 'SENT', lastError: '', nextRetryAt: '', sentAt: SheetsRepo.nowIso() });
      result.sent += 1;
    }
    return result;
  }

  /** Returns null when another run is already delivering. */
  function processQueue() {
    // Both the trigger and the web app run as the deploying account, so a user lock keeps this to
    // one run at a time without blocking bookings.
    var lock = LockService.getUserLock();
    if (!lock.tryLock(1000)) return null;
    try {
      return deliverDue();
    } finally {
      lock.releaseLock();
    }
  }

  // ---------- Admin actions ----------

  function toNotificationDTO(n) {
    return {
      id: String(n.id),
      channel: String(n.channel),
      recipientEmail: String(n.recipientEmail),
      template: String(n.template),
      status: String(n.status),
      attempts: Number(n.attempts || 0),
      lastError: String(n.lastError || ''),
      nextRetryAt: n.nextRetryAt ? String(n.nextRetryAt) : null,
      sentAt: n.sentAt ? String(n.sentAt) : null,
      createdAt: String(n.createdAt),
    };
  }

  function listNotifications(actor) {
    Rbac.authorize(actor, 'notifications.manage');
    return SheetsRepo.listAll('notifications').reverse().slice(0, 200).map(toNotificationDTO);
  }

  function retryNotification(actor, payload) {
    Rbac.authorize(actor, 'notifications.manage');
    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('notifications', payload.notificationId);
      if (!found) Security.fail('NOT_FOUND', 'Notification not found.');
      if (found.record.status !== 'FAILED' && found.record.status !== 'DEAD_LETTER') {
        Security.fail('CONFLICT', 'Only failed notifications can be retried.');
      }
      var updated = SheetsRepo.updateByPk('notifications', found.record.id, {
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: '',
      }, found.record.version);
      SheetsRepo.appendAudit(actor, 'notifications.retry', 'notifications', updated.id, 'Requeued ' + updated.template, {});
      return toNotificationDTO(updated);
    });
  }

  function processNow(actor) {
    Rbac.authorize(actor, 'notifications.manage');
    return processQueue() || Security.fail('BUSY_RETRY', 'Notifications are already being delivered. Try again shortly.');
  }

  return {
    enqueue: enqueue,
    processQueue: processQueue,
    processNow: processNow,
    listNotifications: listNotifications,
    retryNotification: retryNotification,
  };
})();
