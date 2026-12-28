import { useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ErrorState } from '@/components/feedback/States';
import { useAuth } from '@/features/auth/AuthContext';
import { handleOf, switchCurrentSlotText, switchTargetSlotText } from '@/features/shared/format';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { useIncomingSwapRequests, useRespondToSwap } from '@/hooks/useBookings';
import { getErrorMessage } from '@/lib/errorMessages';
import type { SlotSwitchRequestDTO } from '@/types/domain';

type Decision = 'ACCEPT' | 'DECLINE';

/**
 * Swaps other candidates have asked of the viewer, with Accept and Decline (docs/SLOT_SWAPS.md).
 * In the request, "target" is the viewer's slot and "current" is the requester's.
 */
export function IncomingSwaps() {
  const { token } = useAuth();
  const { data: requests = [], error, refetch } = useIncomingSwapRequests(token);
  const respond = useRespondToSwap(token);
  const { zone } = useDisplayZone();
  const [confirming, setConfirming] = useState<{ request: SlotSwitchRequestDTO; decision: Decision } | null>(null);
  const [outcome, setOutcome] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const pending = requests.filter((r) => r.status === 'PENDING');
  const accepting = confirming?.decision === 'ACCEPT';
  const asker = (r?: SlotSwitchRequestDTO) => handleOf(r?.requesterShortName) ?? 'another candidate';

  function answer() {
    if (!confirming) return;
    const { request, decision } = confirming;
    setOutcome(null);
    respond.mutate(
      { switchRequestId: request.id, decision },
      {
        onSuccess: () =>
          setOutcome({
            tone: 'success',
            text:
              decision === 'ACCEPT'
                ? 'Swap accepted. Your interview has moved.'
                : 'Swap declined. Your booking stays as it is.',
          }),
        onError: (err) => setOutcome({ tone: 'error', text: getErrorMessage(err) }),
        onSettled: () => setConfirming(null),
      },
    );
  }

  return (
    <>
      {error && <ErrorState title="Couldn't load swap requests" error={error} onRetry={() => void refetch()} />}
      {outcome && <Alert tone={outcome.tone}>{outcome.text}</Alert>}
      {pending.length > 0 && (
        <Card>
          <CardHeader title="Swap requests for you" description="You decide. No administrator is involved." />
          <ul className="divide-y divide-border text-sm">
            {pending.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-medium text-ink">
                    {handleOf(r.requesterShortName) ?? 'Another candidate'} wants to swap: your{' '}
                    {switchTargetSlotText(r, zone)} for their {switchCurrentSlotText(r, zone)}
                  </p>
                  <p className="break-words text-xs text-ink-muted">Note: {r.reason}</p>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    aria-label={`Accept swap with ${asker(r)}`}
                    onClick={() => setConfirming({ request: r, decision: 'ACCEPT' })}
                  >
                    Accept
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={`Decline swap with ${asker(r)}`}
                    onClick={() => setConfirming({ request: r, decision: 'DECLINE' })}
                  >
                    Decline
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <ConfirmDialog
        open={confirming !== null}
        title={accepting ? 'Accept this swap?' : 'Decline this swap?'}
        description={
          accepting
            ? `Your interview moves to ${confirming ? switchCurrentSlotText(confirming.request, zone) : ''}, and ${asker(confirming?.request)} takes your slot.`
            : 'Your booking stays as it is.'
        }
        confirmLabel={accepting ? 'Accept swap' : 'Decline swap'}
        tone={accepting ? 'primary' : 'danger'}
        isLoading={respond.isPending}
        onConfirm={answer}
        onCancel={() => setConfirming(null)}
      />
    </>
  );
}
