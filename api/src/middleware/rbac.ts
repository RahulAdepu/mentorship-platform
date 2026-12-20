import type { MiddlewareHandler } from 'hono';
import type { Permission, Role } from '../../../shared/types';
import { AppError } from '../lib/errors';

const PERMISSION_MAP: Record<Permission, Role[]> = {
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

export function hasPermission(role: Role, permission: Permission): boolean {
  return PERMISSION_MAP[permission]?.includes(role) ?? false;
}

export function isAdmin(role: Role): boolean {
  return role === 'FOUNDER' || role === 'CO_FOUNDER';
}

export function requirePermission(permission: Permission): MiddlewareHandler {
  return async (c, next) => {
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHORIZED', 'Authentication required.', 401);
    if (!hasPermission(actor.role, permission)) {
      throw new AppError('FORBIDDEN', 'You do not have permission for this action.', 403);
    }
    await next();
  };
}

export function authorize(role: Role, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw new AppError('FORBIDDEN', 'You do not have permission for this action.', 403);
  }
}
