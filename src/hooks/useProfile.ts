import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import type { UpdateMyProfilePayload } from '@/services/contract';
import { unwrap } from './helpers';

export const PROFILE_KEYS = {
  mine: ['profile', 'me'] as const,
  user: (userId: string) => ['profile', 'user', userId] as const,
};

/** The signed-in user's own profile. */
export function useProfile(token: string | null) {
  return useQuery({
    queryKey: PROFILE_KEYS.mine,
    queryFn: () => apiClient.getMyProfile(token!).then(unwrap),
    enabled: !!token,
  });
}

/** Another user's profile, read-only (pass null to skip loading, e.g. while a dialog is closed). */
export function useUserProfile(token: string | null, userId: string | null) {
  return useQuery({
    queryKey: PROFILE_KEYS.user(userId ?? ''),
    queryFn: () => apiClient.getUserProfile(token!, userId!).then(unwrap),
    enabled: !!token && !!userId,
    retry: false, // a 403 will not change on retry
  });
}

/** Choose or change the name other candidates see (docs/USERNAMES.md). */
export function useSetUsername(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (username: string) => apiClient.setUsername(token!, username).then(unwrap),
    onSuccess: () => {
      // Slots, staff lists and swap requests all show the name.
      void qc.invalidateQueries();
    },
  });
}

/**
 * Username ideas for the form (docs/USERNAMES.md "Suggestions"). Kept until "More ideas" refetches, so the chips
 * do not reshuffle under the person while they read them.
 */
export function useUsernameSuggestions(token: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['username-suggestions'],
    queryFn: () => apiClient.suggestUsernames(token!).then(unwrap),
    enabled: !!token && enabled,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

export function useUpdateProfile(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdateMyProfilePayload) => apiClient.updateMyProfile(token!, payload).then(unwrap),
    onSuccess: (profile) => {
      qc.setQueryData(PROFILE_KEYS.mine, profile);
      // Name changes show up in staff lists and other people's views of this profile.
      void qc.invalidateQueries({ queryKey: ['profile'] });
      void qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
}
