import { useCallback, useState } from 'react';
import { Pencil, UserRound } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Modal } from '@/components/ui/Modal';
import { Toast } from '@/components/ui/Toast';
import { useAuth } from '@/features/auth/AuthContext';
import { PageHeader } from '@/features/shared/PageHeader';
import { useProfile, useUpdateProfile } from '@/hooks/useProfile';
import { getErrorMessage } from '@/lib/errorMessages';
import { isAdminRole } from '@/lib/rbac';
import { ProfileEditor } from './ProfileEditor';
import { ProfileView } from './ProfileView';
import { UsernameCard } from './UsernameCard';
import { isProfileEmpty, toFormState, toPayload, type ProfileFormState } from './profileForm';

/** Self-service details / skills profile, available to every role. */
export function MyProfilePage() {
  const { user, token, updateLocalUser } = useAuth();
  const profileQuery = useProfile(token);
  const updateMutation = useUpdateProfile(token);
  const [editing, setEditing] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const dismissToast = useCallback(() => setToast(null), []);

  if (!user) return null;
  const isAdmin = isAdminRole(user.role);
  const description = isAdmin
    ? 'Your details and skills. Founders and co-founders can see your profile.'
    : user.role === 'CANDIDATE'
      ? 'Your details and skills. Founders, co-founders and the interviewers assigned to you can see it.'
      : 'Your details and skills. Founders and co-founders can see your profile.';

  function startEditing() {
    setServerError(null);
    setEditing(true);
  }

  function handleSave(form: ProfileFormState) {
    setServerError(null);
    updateMutation.mutate(toPayload(form), {
      onSuccess: (saved) => {
        if (user) {
          // Picking a different zone makes it a manual choice (the server records the same).
          const manual = saved.timezone !== user.timezone;
          updateLocalUser({
            ...user,
            fullName: saved.fullName,
            timezone: saved.timezone,
            timezoneSource: manual ? 'manual' : user.timezoneSource,
          });
        }
        setEditing(false);
        setToast('Profile saved.');
      },
      onError: (err) => setServerError(getErrorMessage(err)),
    });
  }

  function handleCancel(dirty: boolean) {
    if (dirty) setConfirmDiscard(true);
    else setEditing(false);
  }

  const editButton = (
    <Button onClick={startEditing} leftIcon={<Pencil aria-hidden="true" />}>
      Edit profile
    </Button>
  );

  let body;
  if (profileQuery.isLoading) {
    body = <LoadingState label="Loading your profile..." />;
  } else if (profileQuery.isError || !profileQuery.data) {
    body = (
      <ErrorState
        title="Couldn't load your profile"
        error={profileQuery.error}
        onRetry={() => void profileQuery.refetch()}
      />
    );
  } else if (editing) {
    body = (
      <ProfileEditor
        initial={toFormState(profileQuery.data)}
        isSaving={updateMutation.isPending}
        serverError={serverError}
        showPhoneHint={!isAdmin}
        onSave={handleSave}
        onCancel={handleCancel}
      />
    );
  } else if (isProfileEmpty(profileQuery.data)) {
    body = (
      <EmptyState
        icon={<UserRound className="h-6 w-6" aria-hidden="true" />}
        title="Your profile is empty"
        description="Add a headline, your skills, and experience so the people you work with know your background."
        action={
          <Button onClick={startEditing} leftIcon={<Pencil aria-hidden="true" />}>
            Build your profile
          </Button>
        }
      />
    );
  } else {
    body = <ProfileView profile={profileQuery.data} headerAction={editButton} emptyHint="Not added yet." />;
  }

  return (
    <div className="space-y-8">
      <PageHeader title="My profile" description={description} />
      {user.role === 'CANDIDATE' && user.username && (
        <UsernameCard user={{ ...user, username: user.username }} onSaved={() => setToast('Username saved.')} />
      )}
      {body}
      <Modal
        open={confirmDiscard}
        title="Discard unsaved changes?"
        description="Your edits to this profile will be lost."
        onClose={() => setConfirmDiscard(false)}
      >
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={() => setConfirmDiscard(false)}>
            Keep editing
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              setConfirmDiscard(false);
              setEditing(false);
              setServerError(null);
            }}
          >
            Discard changes
          </Button>
        </div>
      </Modal>
      <Toast message={toast} onDismiss={dismissToast} />
    </div>
  );
}
