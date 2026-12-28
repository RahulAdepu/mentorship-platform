import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IncomingSwaps } from '@/features/candidate/IncomingSwaps';
import { DisplayZoneContext, buildDisplayZone } from '@/hooks/useDisplayZone';
import { formatSlot } from '@/lib/datetime';
import type { SlotSwitchRequestDTO } from '@/types/domain';

const refetch = vi.fn();
let incoming: { data?: SlotSwitchRequestDTO[]; error: Error | null } = { error: null };
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ token: 't' }) }));
vi.mock('@/hooks/useBookings', () => ({
  useIncomingSwapRequests: () => ({ ...incoming, refetch }),
  useRespondToSwap: () => ({ mutate: vi.fn(), isPending: false }),
}));

afterEach(cleanup);

const ZONE = 'America/Toronto';
const RAM_START = '2027-01-02T13:00:00.000Z'; // 8 AM in Toronto
const RAM_END = '2027-01-02T14:00:00.000Z';
const TONY_START = '2027-01-02T15:00:00.000Z';
const TONY_END = '2027-01-02T16:00:00.000Z';

const swap: SlotSwitchRequestDTO = {
  id: 'swr_1',
  requesterBookingId: '',
  requesterId: '',
  currentSlotLabel: '2027-01-02 · Slot 4',
  targetSlotId: 'slt_9',
  targetSlotLabel: '2027-01-02 · Slot 9',
  currentSlotStartUtc: RAM_START,
  currentSlotEndUtc: RAM_END,
  targetSlotStartUtc: TONY_START,
  targetSlotEndUtc: TONY_END,
  reason: 'Exam clash that morning',
  status: 'PENDING',
  reviewNote: '',
  createdAt: '2026-12-27T10:00:00.000Z',
  kind: 'SWAP',
  counterpartyBookingId: 'bkg_tony',
  counterpartyName: null,
  requesterShortName: '@ram_k',
  expiresAt: '2027-01-01T13:00:00.000Z',
};

const renderInZone = () =>
  render(
    <DisplayZoneContext.Provider value={buildDisplayZone(ZONE, false, () => {})}>
      <IncomingSwaps />
    </DisplayZoneContext.Provider>,
  );

describe('incoming swap requests', () => {
  it('offers a retry when they cannot be loaded', () => {
    incoming = { error: new Error('The server is unreachable.') };
    renderInZone();
    expect(screen.getByRole('alert')).toHaveTextContent('The server is unreachable.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('calls a requester without a username "another candidate"', () => {
    incoming = { data: [{ ...swap, requesterShortName: 'Booked' }], error: null };
    renderInZone();
    expect(screen.getByText(/^Another candidate wants to swap: your /)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Accept swap with another candidate' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept this swap?' });
    expect(within(dialog).getByText(/and another candidate takes your slot\.$/)).toBeVisible();
    expect(screen.queryByText(/Booked/)).not.toBeInTheDocument();
  });

  it('shows both interview times in the viewer’s zone, on the card and in the confirm dialog', () => {
    incoming = { data: [swap], error: null };
    renderInZone();
    const ramTime = formatSlot(RAM_START, RAM_END, ZONE);
    const tonyTime = formatSlot(TONY_START, TONY_END, ZONE);
    expect(ramTime).toMatch(/Jan 2/);
    expect(ramTime).toMatch(/8/);
    expect(screen.getByText(`@ram_k wants to swap: your ${tonyTime} for their ${ramTime}`)).toBeInTheDocument();
    expect(screen.queryByText(/Slot 9|Slot 4/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Accept swap with @ram_k' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept this swap?' });
    expect(within(dialog).getByText(`Your interview moves to ${ramTime}, and @ram_k takes your slot.`)).toBeVisible();
  });
});
