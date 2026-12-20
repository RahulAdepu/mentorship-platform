import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import { unwrap } from './helpers';
import type {
  InviteUserPayload,
  UpdateUserRolePayload,
  UpdateUserStatusPayload,
  TransferOwnershipPayload,
  UpdateSelfProfilePayload,
  ListUsersFilters,
} from '@/services/contract';

export function useUsers(token: string | null, filters?: ListUsersFilters) {
  return useQuery({
    queryKey: ['users', filters],
    queryFn: () => apiClient.listUsers(token!, filters).then(unwrap),
    enabled: !!token,
  });
}

export function useAuditLog(token: string | null) {
  return useQuery({
    queryKey: ['audit-log'],
    queryFn: () => apiClient.listIdentityAudit(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useInviteUser(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: InviteUserPayload) => apiClient.inviteUser(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

export function useUpdateUserRole(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdateUserRolePayload) => apiClient.updateUserRole(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

export function useUpdateUserStatus(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdateUserStatusPayload) => apiClient.updateUserStatus(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

export function useTransferOwnership(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: TransferOwnershipPayload) => apiClient.transferOwnership(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

export function useUpdateProfile(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdateSelfProfilePayload) => apiClient.updateSelfProfile(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}
