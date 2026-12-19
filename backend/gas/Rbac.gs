/**
 * Authoritative server-side RBAC policy engine.
 * Mirrors docs/RBAC_MATRIX.md. Always receives session-resolved actor — NEVER client-supplied role/id.
 */
var Rbac = (function () {
  var ROLES = ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'];
  var ASSIGNABLE_STATUSES = ['ACTIVE', 'SUSPENDED', 'INVITED'];

  var PERMISSION_MAP = {
    'ownership.manage': ['FOUNDER'],
    'users.manage': ['FOUNDER', 'CO_FOUNDER'],
    'settings.manage': ['FOUNDER', 'CO_FOUNDER'],
    'slots.manage': ['FOUNDER', 'CO_FOUNDER'],
    'slots.view': ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'],
    'bookings.manage_all': ['FOUNDER', 'CO_FOUNDER'],
    'bookings.view_assigned': ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER'],
    'bookings.book_self': ['FOUNDER', 'CO_FOUNDER', 'CANDIDATE'],
    'evaluations.submit': ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER'],
    'evaluations.view_private': ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER'],
    'evaluations.publish': ['FOUNDER', 'CO_FOUNDER'],
    'results.view_own': ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'],
    'waitlist.manage_all': ['FOUNDER', 'CO_FOUNDER'],
    'waitlist.join_self': ['FOUNDER', 'CO_FOUNDER', 'CANDIDATE'],
    'switch_requests.approve': ['FOUNDER', 'CO_FOUNDER'],
    'switch_requests.create': ['FOUNDER', 'CO_FOUNDER', 'CANDIDATE'],
    'ops.cr_manage': ['FOUNDER', 'CO_FOUNDER'],
    'ops.demos_manage': ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER'],
    'reports.export': ['FOUNDER', 'CO_FOUNDER'],
    'audit.view': ['FOUNDER', 'CO_FOUNDER'],
    'notifications.manage': ['FOUNDER', 'CO_FOUNDER'],
  };

  function isValidRole(role) {
    return ROLES.indexOf(role) >= 0;
  }

  function isValidStatus(status) {
    return ASSIGNABLE_STATUSES.indexOf(status) >= 0;
  }

  function hasPermission(role, permission) {
    var allowed = PERMISSION_MAP[permission];
    return Array.isArray(allowed) && allowed.indexOf(role) >= 0;
  }

  function requirePermission(actor, permission) {
    if (!actor || actor.status !== 'ACTIVE') {
      return { allowed: false, code: 'UNAUTHORIZED', message: 'Authentication required.' };
    }
    if (!hasPermission(actor.role, permission)) {
      return { allowed: false, code: 'FORBIDDEN', message: 'You do not have permission for this action.' };
    }
    return { allowed: true };
  }

  /** Same check, as a guard that throws. */
  function authorize(actor, permission) {
    var check = requirePermission(actor, permission);
    if (!check.allowed) Security.fail(check.code, check.message);
  }

  function isAdmin(actor) {
    return actor.role === 'FOUNDER' || actor.role === 'CO_FOUNDER';
  }

  /**
   * Enforces primary-ownership protection when inviting, changing roles, or suspending users.
   */
  function canModifyTargetUser(actor, target, nextRole, nextStatus, activeFounderCount) {
    var base = requirePermission(actor, 'users.manage');
    if (!base.allowed) return base;

    if (!target) {
      return { allowed: false, code: 'NOT_FOUND', message: 'User not found.' };
    }

    // Co-Founders cannot modify any Founder account or grant the FOUNDER role.
    if (actor.role === 'CO_FOUNDER') {
      if (target.role === 'FOUNDER') {
        return {
          allowed: false,
          code: 'FORBIDDEN',
          message: 'Co-Founders cannot modify or suspend a Founder account.',
        };
      }
      if (nextRole === 'FOUNDER') {
        return {
          allowed: false,
          code: 'FORBIDDEN',
          message: 'Only a Founder can assign the Founder role.',
        };
      }
    }

    // Prevent locking out the platform by demoting/suspending the last active Founder.
    if (target.role === 'FOUNDER' && target.status === 'ACTIVE') {
      var demoting = nextRole && nextRole !== 'FOUNDER';
      var suspending = nextStatus && nextStatus !== 'ACTIVE';
      if ((demoting || suspending) && activeFounderCount <= 1) {
        return {
          allowed: false,
          code: 'CONFLICT',
          message: 'Cannot demote or suspend the last active Founder. Transfer ownership first.',
        };
      }
    }

    return { allowed: true };
  }

  function canTransferOwnership(actor, target) {
    var base = requirePermission(actor, 'ownership.manage');
    if (!base.allowed) return base;

    if (!target || target.status !== 'ACTIVE') {
      return {
        allowed: false,
        code: 'VALIDATION_ERROR',
        message: 'Target account must be an active user.',
      };
    }
    if (target.id === actor.id) {
      return {
        allowed: false,
        code: 'VALIDATION_ERROR',
        message: 'You are already the primary owner.',
      };
    }
    return { allowed: true };
  }

  return {
    ROLES: ROLES,
    hasPermission: hasPermission,
    isValidRole: isValidRole,
    isValidStatus: isValidStatus,
    requirePermission: requirePermission,
    authorize: authorize,
    isAdmin: isAdmin,
    canModifyTargetUser: canModifyTargetUser,
    canTransferOwnership: canTransferOwnership,
  };
})();
