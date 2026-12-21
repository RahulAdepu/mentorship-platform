import { useState } from 'react';
import { UserRound } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Button } from '@/components/ui/Button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/Modal';
import { useAuth } from '@/features/auth/AuthContext';
import { useUserProfile } from '@/hooks/useProfile';
import { ProfileView } from './ProfileView';

/** A small "Profile" button that opens a candidate's profile read-only. The server decides who may see it. */
export function ViewProfileButton({ userId, name }: { userId: string; name: string }) {
  const { token } = useAuth();
  const [open, setOpen] = useState(false);
  const query = useUserProfile(token, open ? userId : null);

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={() => setOpen(true)}
        leftIcon={<UserRound aria-hidden="true" />}
        aria-label={`View profile of ${name}`}
      >
        Profile
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] w-[calc(100%-1.5rem)] max-w-2xl overflow-y-auto p-4 sm:p-5">
          <DialogHeader>
            <DialogTitle>Profile: {name}</DialogTitle>
            <DialogDescription>Read-only. Only the candidate can change it.</DialogDescription>
          </DialogHeader>
          {query.isLoading ? (
            <LoadingState label="Loading profile..." />
          ) : query.isError || !query.data ? (
            <ErrorState
              title="Couldn't load this profile"
              message={query.error?.message ?? 'Please try again.'}
              onRetry={() => void query.refetch()}
            />
          ) : (
            <ProfileView profile={query.data} emptyHint="Not added yet." />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
