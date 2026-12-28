import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import { unwrap } from './helpers';
import type {
  BulkInvitePayload,
  InviteUserPayload,
  UpdateUserDetailsPayload,
  UpdateUserRolePayload,
  UpdateUserStatusPayload,
  TransferOwnershipPayload,
  ListUsersFilters,
  SearchUsersQuery,
} from '@/services/contract';

/** Flat list (newest 500) for pickers on other pages. */
export function useUsers(token: string | null, filters?: ListUsersFilters) {
  return useQuery({
    queryKey: ['users', 'list', filters],
    queryFn: () => apiClient.listUsers(token!, filters).then(unwrap),
    enabled: !!token,
  });
}

/** One page of the Users table; the previous page stays on screen while the next one loads. */
export function useUserSearch(token: string | null, query: SearchUsersQuery) {
  return useQuery({
    queryKey: ['users', 'search', query],
    queryFn: () => apiClient.searchUsers(token!, query).then(unwrap),
    enabled: !!token,
    placeholderData: keepPreviousData,
  });
}

export function useUserDetail(token: string | null, userId: string | null) {
  return useQuery({
    queryKey: ['users', 'detail', userId],
    queryFn: () => apiClient.getUserDetail(token!, userId!).then(unwrap),
    enabled: !!token && !!userId,
  });
}

/** Every user change refreshes the lists, the open detail drawer and the Identity audit tab. */
function useUserMutation<P, R>(fn: (payload: P) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['users'] });
      void qc.invalidateQueries({ queryKey: ['audit-log'] });
    },
  });
}

export function useInviteUser(token: string | null) {
  return useUserMutation((payload: InviteUserPayload) => apiClient.inviteUser(token!, payload).then(unwrap));
}

export function useBulkInvite(token: string | null) {
  return useUserMutation((payload: BulkInvitePayload) => apiClient.bulkInviteUsers(token!, payload).then(unwrap));
}

export function useResendInvite(token: string | null) {
  return useUserMutation((userId: string) => apiClient.resendInvite(token!, userId).then(unwrap));
}

export function useRevokeInvite(token: string | null) {
  return useUserMutation((userId: string) => apiClient.revokeInvite(token!, userId).then(unwrap));
}

/** Founder only (docs/USERNAMES.md). Slot and swap lists show the name too, so refresh them as well. */
export function useClearUsername(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => apiClient.clearUsername(token!, userId).then(unwrap),
    onSettled: () => {
      for (const key of ['users', 'audit-log', 'slots', 'bookings', 'switch-requests']) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
    },
  });
}

export function useUpdateUserDetails(token: string | null) {
  return useUserMutation((payload: UpdateUserDetailsPayload) =>
    apiClient.updateUserDetails(token!, payload).then(unwrap),
  );
}

export function useUpdateUserRole(token: string | null) {
  return useUserMutation((payload: UpdateUserRolePayload) => apiClient.updateUserRole(token!, payload).then(unwrap));
}

export function useUpdateUserStatus(token: string | null) {
  return useUserMutation((payload: UpdateUserStatusPayload) =>
    apiClient.updateUserStatus(token!, payload).then(unwrap),
  );
}

export function useTransferOwnership(token: string | null) {
  return useUserMutation((payload: TransferOwnershipPayload) =>
    apiClient.transferOwnership(token!, payload).then(unwrap),
  );
}
