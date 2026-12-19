/**
 * Technical operations: change requests and team demos.
 */
var OpsService = (function () {
  var PRIORITIES = ['P0', 'P1', 'P2', 'P3'];

  // Mirrors CHANGE_REQUEST_TRANSITIONS in src/lib/evaluations.ts.
  var TRANSITIONS = {
    PROPOSED: ['TRIAGED', 'REJECTED'],
    TRIAGED: ['IN_PROGRESS', 'REJECTED'],
    IN_PROGRESS: ['IN_REVIEW', 'TRIAGED'],
    IN_REVIEW: ['APPROVED', 'IN_PROGRESS', 'REJECTED'],
    APPROVED: ['DEPLOYED', 'IN_PROGRESS'],
    DEPLOYED: [],
    REJECTED: ['PROPOSED'],
  };

  function toChangeRequestDTO(r, users) {
    return {
      id: String(r.id),
      title: String(r.title),
      description: String(r.description || ''),
      category: String(r.category || ''),
      priority: String(r.priority),
      status: String(r.status),
      requestedByName: EvaluationService.nameOf(users, r.requestedBy),
      assignedTo: r.assignedTo ? String(r.assignedTo) : null,
      assignedToName: r.assignedTo ? EvaluationService.nameOf(users, r.assignedTo) : null,
      devNotes: String(r.devNotes || ''),
      qaNotes: String(r.qaNotes || ''),
      createdAt: String(r.createdAt),
      updatedAt: String(r.updatedAt),
    };
  }

  function listChangeRequests(actor) {
    Rbac.authorize(actor, 'ops.cr_manage');
    var users = SheetsRepo.indexByPk('users');
    return SheetsRepo.listAll('change_requests')
      .sort(BookingService.newestFirst)
      .map(function (r) { return toChangeRequestDTO(r, users); });
  }

  function createChangeRequest(actor, payload) {
    Rbac.authorize(actor, 'ops.cr_manage');
    var title = Security.sanitizeText(payload.title, 100);
    var description = Security.sanitizeText(payload.description, 4000);
    if (title.length < 3 || description.length < 5) {
      Security.fail('VALIDATION_ERROR', 'Add a title and a short description.');
    }
    if (PRIORITIES.indexOf(payload.priority) < 0) {
      Security.fail('VALIDATION_ERROR', 'Choose a priority from P0 to P3.');
    }
    return SheetsRepo.withScriptLock(function () {
      var ts = SheetsRepo.nowIso();
      var rec = SheetsRepo.insert('change_requests', {
        id: SheetsRepo.nextId('crq'),
        title: title,
        description: description,
        category: Security.sanitizeText(payload.category, 100) || 'General',
        priority: payload.priority,
        status: 'PROPOSED',
        requestedBy: actor.id,
        assignedTo: '',
        devNotes: '',
        qaNotes: '',
        createdAt: ts,
        updatedAt: ts,
        version: 1,
      });
      SheetsRepo.appendAudit(actor, 'changeRequests.create', 'change_requests', rec.id, rec.priority + ' ' + title, {});
      return toChangeRequestDTO(rec, SheetsRepo.indexByPk('users'));
    });
  }

  function updateChangeRequest(actor, payload) {
    Rbac.authorize(actor, 'ops.cr_manage');
    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('change_requests', payload.changeRequestId);
      if (!found) Security.fail('NOT_FOUND', 'Change request not found.');
      var rec = found.record;
      var patch = {};
      if (payload.status !== undefined && payload.status !== rec.status) {
        if (TRANSITIONS[rec.status].indexOf(payload.status) < 0) {
          Security.fail('CONFLICT', 'A change request cannot go from ' + rec.status + ' to ' + payload.status + '.');
        }
        patch.status = payload.status;
      }
      if (payload.priority !== undefined) {
        if (PRIORITIES.indexOf(payload.priority) < 0) {
          Security.fail('VALIDATION_ERROR', 'Choose a priority from P0 to P3.');
        }
        patch.priority = payload.priority;
      }
      if (payload.assignedTo !== undefined) {
        if (payload.assignedTo) AdminService.requireStaff(payload.assignedTo, 'Assign an active team member.');
        patch.assignedTo = payload.assignedTo || '';
      }
      if (payload.devNotes !== undefined) patch.devNotes = Security.sanitizeText(payload.devNotes, 4000);
      if (payload.qaNotes !== undefined) patch.qaNotes = Security.sanitizeText(payload.qaNotes, 4000);

      var updated = SheetsRepo.updateByPk('change_requests', rec.id, patch, rec.version);
      SheetsRepo.appendAudit(actor, 'changeRequests.update', 'change_requests', rec.id, patch.status ? rec.status + ' → ' + patch.status : 'Updated details', {});
      return toChangeRequestDTO(updated, SheetsRepo.indexByPk('users'));
    });
  }

  function attendeeIds(d) {
    return JSON.parse(d.attendeeIdsJson || '[]');
  }

  function toDemoDTO(d, users) {
    var ids = attendeeIds(d);
    return {
      id: String(d.id),
      title: String(d.title),
      presenterId: String(d.presenterId),
      presenterName: EvaluationService.nameOf(users, d.presenterId),
      startUtc: String(d.startUtc),
      endUtc: String(d.endUtc),
      meetingLink: String(d.meetingLink || ''),
      attendeeIds: ids,
      attendeeNames: ids.map(function (id) { return EvaluationService.nameOf(users, id); }),
      status: String(d.status),
      summaryNotes: String(d.summaryNotes || ''),
      calendarSyncStatus: String(d.calendarSyncStatus || 'NOT_STARTED'),
    };
  }

  function listDemos(actor) {
    Rbac.authorize(actor, 'ops.demos_manage');
    var users = SheetsRepo.indexByPk('users');
    return SheetsRepo.listAll('technical_demos')
      .filter(function (d) {
        return (
          Rbac.isAdmin(actor) ||
          String(d.presenterId) === String(actor.id) ||
          attendeeIds(d).indexOf(String(actor.id)) >= 0
        );
      })
      .sort(function (a, b) { return String(b.startUtc).localeCompare(String(a.startUtc)); })
      .map(function (d) { return toDemoDTO(d, users); });
  }

  function createDemo(actor, payload) {
    Rbac.authorize(actor, 'ops.cr_manage');
    var title = Security.sanitizeText(payload.title, 100);
    if (title.length < 3) Security.fail('VALIDATION_ERROR', 'Add a title for the demo.');
    var start = new Date(payload.startUtc).getTime();
    var end = new Date(payload.endUtc).getTime();
    if (isNaN(start) || isNaN(end) || end <= start) {
      Security.fail('VALIDATION_ERROR', 'The end time must be after the start time.');
    }
    if (start <= Date.now()) Security.fail('VALIDATION_ERROR', 'Schedule the demo in the future.');
    var link = Security.sanitizeText(payload.meetingLink, 500);
    if (link && !Security.isSafeHttpUrl(link)) {
      Security.fail('VALIDATION_ERROR', 'The meeting link must start with http:// or https://.');
    }
    return SheetsRepo.withScriptLock(function () {
      var presenter = AdminService.requireStaff(payload.presenterId, 'Choose an active presenter.');
      var ids = (Array.isArray(payload.attendeeIds) ? payload.attendeeIds : []).map(String).filter(function (id, i, all) {
        return id !== String(presenter.id) && all.indexOf(id) === i;
      });
      ids.forEach(function (id) { AdminService.requireStaff(id, 'Attendees must be active team members.'); });
      var ts = SheetsRepo.nowIso();
      var rec = SheetsRepo.insert('technical_demos', {
        id: SheetsRepo.nextId('dmo'),
        title: title,
        presenterId: presenter.id,
        startUtc: new Date(start).toISOString(),
        endUtc: new Date(end).toISOString(),
        meetingLink: link,
        attendeeIdsJson: JSON.stringify(ids),
        status: 'SCHEDULED',
        summaryNotes: '',
        calendarEventId: '',
        calendarSyncStatus: 'PENDING',
        createdAt: ts,
        updatedAt: ts,
        version: 1,
      });
      NotificationService.enqueue([
        { channel: 'CALENDAR', template: 'demo.upsert', entityId: rec.id, revision: 1, email: presenter.email },
      ]);
      SheetsRepo.appendAudit(actor, 'demos.create', 'technical_demos', rec.id, 'Scheduled ' + title, {});
      return toDemoDTO(rec, SheetsRepo.indexByPk('users'));
    });
  }

  function updateDemo(actor, payload) {
    Rbac.authorize(actor, 'ops.cr_manage');
    return SheetsRepo.withScriptLock(function () {
      var found = SheetsRepo.findByPk('technical_demos', payload.demoId);
      if (!found) Security.fail('NOT_FOUND', 'Demo not found.');
      var rec = found.record;
      var patch = {};
      if (payload.status !== undefined) {
        if (payload.status !== 'COMPLETED' && payload.status !== 'CANCELLED') {
          Security.fail('VALIDATION_ERROR', 'Demos can be completed or cancelled.');
        }
        if (rec.status !== 'SCHEDULED') Security.fail('CONFLICT', 'This demo is already closed.');
        patch.status = payload.status;
      }
      if (payload.summaryNotes !== undefined) patch.summaryNotes = Security.sanitizeText(payload.summaryNotes, 4000);
      var updated = SheetsRepo.updateByPk('technical_demos', rec.id, patch, rec.version);
      var users = SheetsRepo.indexByPk('users');
      if (patch.status === 'CANCELLED' && users[rec.presenterId]) {
        NotificationService.enqueue([
          { channel: 'CALENDAR', template: 'demo.delete', entityId: rec.id, revision: updated.version, email: users[rec.presenterId].email },
        ]);
      }
      SheetsRepo.appendAudit(actor, 'demos.update', 'technical_demos', rec.id, 'Updated ' + rec.title + ' (' + updated.status + ')', {});
      return toDemoDTO(updated, users);
    });
  }

  return {
    attendeeIds: attendeeIds,
    listChangeRequests: listChangeRequests,
    createChangeRequest: createChangeRequest,
    updateChangeRequest: updateChangeRequest,
    listDemos: listDemos,
    createDemo: createDemo,
    updateDemo: updateDemo,
  };
})();
