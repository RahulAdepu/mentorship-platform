/**
 * Google Apps Script Web App Entrypoint (JSON-RPC over text/plain POST).
 * Enforces rate limits, token verification, server-side RBAC, LockService, and safe errors.
 */
var MAX_BODY_BYTES = 64 * 1024;

function jsonOutput(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function doGet(e) {
  // If a 'payload' query parameter is present, treat it as a POST body.
  // This is the CORS fallback: browsers that cannot follow the GAS 302
  // redirect on POST send the JSON payload as a GET query parameter instead.
  var payloadParam = e && e.parameter && e.parameter.payload;
  if (payloadParam) {
    return doPost({ postData: { contents: payloadParam } });
  }
  return jsonOutput({
    ok: true,
    service: 'mentorship-platform-api',
    message: 'Use HTTPS POST for API actions.',
  });
}

function doPost(e) {
  var requestId = 'unknown';
  try {
    var rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '';
    if (!rawBody || rawBody.length > MAX_BODY_BYTES) {
      return jsonOutput(Security.errResponse(requestId, 'VALIDATION_ERROR', 'Invalid request body size.'));
    }

    var body = JSON.parse(rawBody);
    requestId = Security.sanitizeText(body.requestId || 'unknown', 64);
    var action = Security.sanitizeText(body.action || '', 64);
    var token = body.token ? String(body.token) : '';
    var payload = body.payload && typeof body.payload === 'object' ? body.payload : {};

    var result = routeAction(action, token, payload, requestId);
    return jsonOutput(result);
  } catch (err) {
    if (err && err.safe) {
      return jsonOutput(Security.errResponse(requestId, err.code, err.message));
    }
    var known = ['BUSY_RETRY', 'CONFLICT', 'NOT_FOUND'];
    var code = err && known.indexOf(err.code) >= 0 ? err.code : 'INTERNAL_ERROR';
    var safeMsg =
      code === 'BUSY_RETRY'
        ? 'The server is busy processing another request. Please retry shortly.'
        : code === 'CONFLICT'
          ? 'This record was modified concurrently. Please refresh and try again.'
          : code === 'NOT_FOUND'
            ? 'Requested record was not found.'
            : 'An unexpected error occurred. Please try again.';
    console.error('API Error [' + requestId + ']:', err);
    return jsonOutput(Security.errResponse(requestId, code, safeMsg));
  }
}

function resolveSessionActor(token) {
  if (!token) return null;
  var tokenHash = Security.hashWithPepper(token, 'session');
  var found = SheetsRepo.findByPk('sessions', tokenHash);
  if (!found) return null;
  var sess = found.record;
  if (sess.revokedAt) return null;
  if (new Date(sess.expiresAt).getTime() < Date.now()) return null;

  var userFound = SheetsRepo.findByPk('users', sess.userId);
  if (!userFound || userFound.record.status !== 'ACTIVE') return null;
  return userFound.record;
}

function revokeAllUserSessions(userId) {
  var all = SheetsRepo.listAll('sessions');
  var ts = SheetsRepo.nowIso();
  all.forEach(function (sess) {
    if (String(sess.userId) === String(userId) && !sess.revokedAt) {
      SheetsRepo.updateByPk('sessions', sess.tokenHash, { revokedAt: ts });
    }
  });
}

function findUserByEmail(email) {
  var norm = Security.normalizeEmail(email);
  var all = SheetsRepo.listAll('users');
  for (var i = 0; i < all.length; i++) {
    if (Security.normalizeEmail(all[i].email) === norm) return all[i];
  }
  return null;
}

/** Built per request because Apps Script does not guarantee file load order. */
function serviceRoutes() {
  return {
    'settings.get': function () { return BookingService.loadSettings(); },
    'settings.update': BookingService.updateSettings,
    'slots.list': BookingService.listSlots,
    'slots.generateSaturday': BookingService.generateSaturdaySlots,
    'slots.update': BookingService.updateSlot,
    'bookings.create': BookingService.createBooking,
    'bookings.cancel': BookingService.cancelBooking,
    'bookings.reschedule': BookingService.rescheduleBooking,
    'bookings.listMine': BookingService.listMyBookings,
    'bookings.listAll': BookingService.listAllBookings,
    'results.listMine': BookingService.listMyPublishedResults,
    'waitlist.listMine': BookingService.listMyWaitlists,
    'waitlist.join': BookingService.joinWaitlist,
    'waitlist.leave': BookingService.leaveWaitlist,
    'switchRequests.listMine': BookingService.listMySwitchRequests,
    'switchRequests.create': BookingService.createSwitchRequest,
    'switchRequests.cancel': BookingService.cancelSwitchRequest,

    'admin.manualBooking': AdminService.createManualBooking,
    'bookings.assignInterviewer': AdminService.assignInterviewer,
    'waitlist.listAll': AdminService.listAllWaitlists,
    'waitlist.updateStatus': AdminService.updateWaitlistStatus,
    'switchRequests.listAll': AdminService.listAllSwitchRequests,
    'switchRequests.review': AdminService.reviewSwitchRequest,

    'bookings.listAssigned': EvaluationService.listAssignedBookings,
    'bookings.markAttendance': EvaluationService.markAttendance,
    'evaluations.list': EvaluationService.listEvaluations,
    'evaluations.save': EvaluationService.saveEvaluation,
    'evaluations.publish': EvaluationService.publishEvaluation,

    'changeRequests.list': OpsService.listChangeRequests,
    'changeRequests.create': OpsService.createChangeRequest,
    'changeRequests.update': OpsService.updateChangeRequest,
    'demos.list': OpsService.listDemos,
    'demos.create': OpsService.createDemo,
    'demos.update': OpsService.updateDemo,

    'notifications.list': NotificationService.listNotifications,
    'notifications.retry': NotificationService.retryNotification,
    'notifications.process': NotificationService.processNow,

    'reports.get': ReportService.getReport,
    'reports.export': ReportService.exportReport,
  };
}

function routeAction(action, token, payload, requestId) {
  if (action === 'system.health') {
    return Security.okResponse(requestId, {
      status: 'ok',
      mode: 'gas',
      environment: APP_CONFIG.getAppEnv(),
      timestampUtc: SheetsRepo.nowIso(),
    });
  }

  // --- Public Auth Endpoints ---
  if (action === 'auth.requestOtp') {
    var email = Security.normalizeEmail(payload.email);
    if (!Security.isValidEmail(email)) {
      return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Please enter a valid email address.');
    }
    if (!Security.checkRateLimit('otp_req_' + email, 3, 300)) {
      return Security.errResponse(requestId, 'RATE_LIMITED', 'Too many code requests. Please wait a few minutes.');
    }

    // Generic response prevents user enumeration even for uninvited/suspended emails.
    var genericOk = Security.okResponse(requestId, {
      sent: true,
      expiresInSeconds: APP_CONFIG.DEFAULTS.OTP_TTL_SECONDS,
    });

    var existing = findUserByEmail(email);
    if (existing && existing.status === 'SUSPENDED') {
      return genericOk;
    }
    if (!existing) {
      // Open sign-up lets strangers trigger email, so the whole platform shares one hourly cap.
      var open = BookingService.loadSettings().registrationMode === 'OPEN_SELF_SIGNUP';
      if (!open || !Security.checkRateLimit('self_signup', APP_CONFIG.DEFAULTS.SELF_SIGNUPS_PER_HOUR, 3600)) {
        return genericOk;
      }
    }

    var otpCode = Security.generateSixDigitOtp();
    var expiresAt = new Date(Date.now() + APP_CONFIG.DEFAULTS.OTP_TTL_SECONDS * 1000).toISOString();

    SheetsRepo.withScriptLock(function () {
      SheetsRepo.insert('auth_challenges', {
        id: SheetsRepo.nextId('otp'),
        email: email,
        codeHash: Security.hashWithPepper(otpCode, 'otp|' + email),
        expiresAt: expiresAt,
        attempts: 0,
        consumedAt: '',
        createdAt: SheetsRepo.nowIso(),
      });
    });

    MailApp.sendEmail({
      to: email,
      subject: 'Your Mentorship Platform verification code',
      body:
        'Your one-time verification code is: ' +
        otpCode +
        '\n\nThis code expires in 10 minutes. If you did not request it, ignore this email.',
    });

    return genericOk;
  }

  if (action === 'auth.verifyOtp') {
    var vEmail = Security.normalizeEmail(payload.email);
    var vCode = String(payload.code || '').trim();
    if (!Security.isValidEmail(vEmail) || !Security.isValidOtp(vCode)) {
      return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Enter a valid email and 6-digit code.');
    }
    if (!Security.checkRateLimit('otp_ver_' + vEmail, 10, 300)) {
      return Security.errResponse(requestId, 'RATE_LIMITED', 'Too many verification attempts. Please wait.');
    }

    return SheetsRepo.withScriptLock(function () {
      var challenges = SheetsRepo.listAll('auth_challenges').filter(function (c) {
        return Security.normalizeEmail(c.email) === vEmail && !c.consumedAt;
      });
      if (challenges.length === 0) {
        return Security.errResponse(requestId, 'UNAUTHORIZED', 'Verification code is invalid or expired.');
      }
      var latest = challenges[challenges.length - 1];
      if (new Date(latest.expiresAt).getTime() < Date.now()) {
        return Security.errResponse(requestId, 'UNAUTHORIZED', 'Verification code has expired.');
      }
      if (Number(latest.attempts) >= APP_CONFIG.DEFAULTS.OTP_MAX_ATTEMPTS) {
        return Security.errResponse(requestId, 'RATE_LIMITED', 'Too many invalid attempts. Request a new code.');
      }

      var expectedHash = Security.hashWithPepper(vCode, 'otp|' + vEmail);
      if (!Security.timingSafeEqual(expectedHash, latest.codeHash)) {
        SheetsRepo.updateByPk('auth_challenges', latest.id, { attempts: Number(latest.attempts) + 1 });
        return Security.errResponse(requestId, 'UNAUTHORIZED', 'Incorrect verification code.');
      }

      var user = findUserByEmail(vEmail);
      if (!user && BookingService.loadSettings().registrationMode === 'OPEN_SELF_SIGNUP') {
        var signupTs = SheetsRepo.nowIso();
        user = SheetsRepo.insert('users', {
          id: SheetsRepo.nextId('usr'),
          email: vEmail,
          fullName: Security.sanitizeText(vEmail.split('@')[0], 100),
          role: 'CANDIDATE',
          emailVerified: true,
          status: 'ACTIVE',
          timezone: APP_CONFIG.DEFAULTS.CANONICAL_TIMEZONE,
          lastLoginAt: '',
          createdAt: signupTs,
          updatedAt: signupTs,
          version: 1,
        });
      }
      if (!user || user.status === 'SUSPENDED') {
        return Security.errResponse(requestId, 'FORBIDDEN', 'Account is not active.');
      }

      var ts = SheetsRepo.nowIso();
      SheetsRepo.updateByPk('auth_challenges', latest.id, { consumedAt: ts });

      var updatedUser = SheetsRepo.updateByPk('users', user.id, {
        emailVerified: true,
        status: 'ACTIVE',
        timezone: Security.sanitizeText(payload.timezone || user.timezone, 64),
        lastLoginAt: ts,
      });

      var rawToken = Security.generateOpaqueToken();
      var ttlHours =
        updatedUser.role === 'FOUNDER' || updatedUser.role === 'CO_FOUNDER'
          ? APP_CONFIG.DEFAULTS.SESSION_TTL_ADMIN_HOURS
          : APP_CONFIG.DEFAULTS.SESSION_TTL_USER_HOURS;
      var sessExpiry = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();

      SheetsRepo.insert('sessions', {
        tokenHash: Security.hashWithPepper(rawToken, 'session'),
        userId: updatedUser.id,
        expiresAt: sessExpiry,
        revokedAt: '',
        createdAt: ts,
      });

      SheetsRepo.appendAudit(updatedUser, 'auth.login', 'user', updatedUser.id, 'Signed in via Email OTP', {});

      return Security.okResponse(requestId, {
        token: rawToken,
        expiresAt: sessExpiry,
        user: Security.toUserDTO(updatedUser),
      });
    });
  }

  // --- Authenticated Routes ---
  if (token && !Security.checkRateLimit('token_' + token, APP_CONFIG.DEFAULTS.RATE_LIMIT_MAX_REQUESTS, APP_CONFIG.DEFAULTS.RATE_LIMIT_WINDOW_SECONDS)) {
    return Security.errResponse(requestId, 'RATE_LIMITED', 'Too many requests. Please wait a minute.');
  }
  var actor = resolveSessionActor(token);
  if (!actor) {
    return Security.errResponse(requestId, 'UNAUTHORIZED', 'Session expired or invalid. Please sign in.');
  }

  if (action === 'auth.getSession') {
    return Security.okResponse(requestId, Security.toUserDTO(actor));
  }

  if (action === 'auth.logout') {
    SheetsRepo.withScriptLock(function () {
      var tokenHash = Security.hashWithPepper(token, 'session');
      SheetsRepo.updateByPk('sessions', tokenHash, { revokedAt: SheetsRepo.nowIso() });
      SheetsRepo.appendAudit(actor, 'auth.logout', 'user', actor.id, 'Signed out and revoked session', {});
    });
    return Security.okResponse(requestId, { revoked: true });
  }

  if (action === 'profile.updateSelf') {
    var selfName = Security.sanitizeText(payload.fullName, 100);
    var selfTz = Security.sanitizeText(payload.timezone, 64);
    if (selfName.length < 2) {
      return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Full name must be at least 2 characters.');
    }
    var updatedSelf = SheetsRepo.withScriptLock(function () {
      var u = SheetsRepo.updateByPk('users', actor.id, {
        fullName: selfName,
        timezone: selfTz || actor.timezone,
      });
      SheetsRepo.appendAudit(actor, 'profile.updateSelf', 'user', actor.id, 'Updated own profile details', {});
      return u;
    });
    return Security.okResponse(requestId, Security.toUserDTO(updatedSelf));
  }

  if (action === 'users.list') {
    var listCheck = Rbac.requirePermission(actor, 'users.manage');
    if (!listCheck.allowed) return Security.errResponse(requestId, listCheck.code, listCheck.message);

    var roleFilter = Security.sanitizeText(payload.role || 'ALL', 20);
    var statusFilter = Security.sanitizeText(payload.status || 'ALL', 20);
    var search = Security.sanitizeText(payload.search || '', 100).toLowerCase();

    var rows = SheetsRepo.listAll('users')
      .filter(function (u) {
        if (roleFilter !== 'ALL' && u.role !== roleFilter) return false;
        if (statusFilter !== 'ALL' && u.status !== statusFilter) return false;
        if (search && String(u.email).toLowerCase().indexOf(search) < 0 && String(u.fullName).toLowerCase().indexOf(search) < 0) {
          return false;
        }
        return true;
      })
      .map(Security.toUserDTO);

    return Security.okResponse(requestId, rows);
  }

  if (action === 'users.invite') {
    var invCheck = Rbac.requirePermission(actor, 'users.manage');
    if (!invCheck.allowed) return Security.errResponse(requestId, invCheck.code, invCheck.message);

    var invEmail = Security.normalizeEmail(payload.email);
    var invName = Security.sanitizeText(payload.fullName, 100);
    var invRole = Security.sanitizeText(payload.role, 20);
    if (!Security.isValidEmail(invEmail) || invName.length < 2 || !Rbac.isValidRole(invRole)) {
      return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Provide valid email, name, and role.');
    }
    if (actor.role === 'CO_FOUNDER' && invRole === 'FOUNDER') {
      return Security.errResponse(requestId, 'FORBIDDEN', 'Only a Founder can invite another Founder.');
    }

    return SheetsRepo.withScriptLock(function () {
      if (findUserByEmail(invEmail)) {
        return Security.errResponse(requestId, 'CONFLICT', 'A user with this email already exists.');
      }
      var ts = SheetsRepo.nowIso();
      var created = SheetsRepo.insert('users', {
        id: SheetsRepo.nextId('usr'),
        email: invEmail,
        fullName: invName,
        role: invRole,
        emailVerified: false,
        status: 'INVITED',
        timezone: Security.sanitizeText(payload.timezone || APP_CONFIG.DEFAULTS.CANONICAL_TIMEZONE, 64),
        lastLoginAt: '',
        createdAt: ts,
        updatedAt: ts,
        version: 1,
      });
      SheetsRepo.appendAudit(actor, 'users.invite', 'user', created.id, 'Invited ' + invEmail + ' as ' + invRole, {
        email: invEmail,
        role: invRole,
      });
      NotificationService.enqueue([
        { channel: 'EMAIL', template: 'user.invited', entityId: created.id, email: invEmail },
      ]);
      return Security.okResponse(requestId, Security.toUserDTO(created));
    });
  }

  if (action === 'users.updateRole') {
    var nextRole = Security.sanitizeText(payload.role, 20);
    if (!Rbac.isValidRole(nextRole)) {
      return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Invalid role.');
    }
    return SheetsRepo.withScriptLock(function () {
      var targetFound = SheetsRepo.findByPk('users', payload.userId);
      var founderCount = SheetsRepo.listAll('users').filter(function (u) {
        return u.role === 'FOUNDER' && u.status === 'ACTIVE';
      }).length;
      var check = Rbac.canModifyTargetUser(actor, targetFound ? targetFound.record : null, nextRole, null, founderCount);
      if (!check.allowed) return Security.errResponse(requestId, check.code, check.message);

      var updated = SheetsRepo.updateByPk('users', targetFound.record.id, { role: nextRole }, targetFound.record.version);
      SheetsRepo.appendAudit(
        actor,
        'users.updateRole',
        'user',
        updated.id,
        'Changed ' + updated.email + ' role to ' + nextRole,
        { fromRole: targetFound.record.role, toRole: nextRole },
      );
      return Security.okResponse(requestId, Security.toUserDTO(updated));
    });
  }

  if (action === 'users.updateStatus') {
    var nextStatus = Security.sanitizeText(payload.status, 20);
    if (nextStatus !== 'ACTIVE' && nextStatus !== 'SUSPENDED') {
      return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Status must be ACTIVE or SUSPENDED.');
    }
    return SheetsRepo.withScriptLock(function () {
      var targetFound = SheetsRepo.findByPk('users', payload.userId);
      var founderCount = SheetsRepo.listAll('users').filter(function (u) {
        return u.role === 'FOUNDER' && u.status === 'ACTIVE';
      }).length;
      var check = Rbac.canModifyTargetUser(actor, targetFound ? targetFound.record : null, null, nextStatus, founderCount);
      if (!check.allowed) return Security.errResponse(requestId, check.code, check.message);

      var updated = SheetsRepo.updateByPk('users', targetFound.record.id, { status: nextStatus }, targetFound.record.version);
      if (nextStatus === 'SUSPENDED') {
        revokeAllUserSessions(updated.id);
      }
      SheetsRepo.appendAudit(
        actor,
        'users.updateStatus',
        'user',
        updated.id,
        'Changed ' + updated.email + ' status to ' + nextStatus,
        { status: nextStatus },
      );
      return Security.okResponse(requestId, Security.toUserDTO(updated));
    });
  }

  if (action === 'users.transferOwnership') {
    return SheetsRepo.withScriptLock(function () {
      var targetFound = SheetsRepo.findByPk('users', payload.targetUserId);
      var check = Rbac.canTransferOwnership(actor, targetFound ? targetFound.record : null);
      if (!check.allowed) return Security.errResponse(requestId, check.code, check.message);

      if (Security.normalizeEmail(payload.confirmEmail) !== Security.normalizeEmail(targetFound.record.email)) {
        return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Confirmation email does not match.');
      }

      var prevOwner = SheetsRepo.updateByPk('users', actor.id, { role: 'CO_FOUNDER' }, actor.version);
      var newOwner = SheetsRepo.updateByPk('users', targetFound.record.id, { role: 'FOUNDER' }, targetFound.record.version);
      SheetsRepo.appendAudit(
        actor,
        'ownership.transfer',
        'user',
        newOwner.id,
        'Transferred primary ownership from ' + prevOwner.email + ' to ' + newOwner.email,
        { previousOwnerId: prevOwner.id, newOwnerId: newOwner.id },
      );
      return Security.okResponse(requestId, {
        previousOwner: Security.toUserDTO(prevOwner),
        newOwner: Security.toUserDTO(newOwner),
      });
    });
  }

  if (action === 'audit.listIdentity') {
    var auditCheck = Rbac.requirePermission(actor, 'audit.view');
    if (!auditCheck.allowed) return Security.errResponse(requestId, auditCheck.code, auditCheck.message);

    var events = SheetsRepo.listAll('audit_logs').slice(-200).reverse().map(function (e) {
      return {
        id: String(e.id),
        timestampUtc: String(e.timestampUtc),
        actorId: String(e.actorId),
        actorRole: String(e.actorRole),
        action: String(e.action),
        entityType: String(e.entityType),
        entityId: String(e.entityId),
        summary: String(e.summary),
      };
    });
    return Security.okResponse(requestId, events);
  }

  // --- Service Routes: each handler authorizes, throws Security.fail on refusal, and returns data ---
  var routes = serviceRoutes();
  // Own properties only, so "constructor" and friends are not callable actions.
  if (Object.prototype.hasOwnProperty.call(routes, action)) {
    return Security.okResponse(requestId, routes[action](actor, payload));
  }

  return Security.errResponse(requestId, 'VALIDATION_ERROR', 'Unknown API action.');
}
