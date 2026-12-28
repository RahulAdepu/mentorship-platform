import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CandidateBookingPage } from '@/features/booking/CandidateBookingPage';
import type { BookingDTO, SlotDTO } from '@/types/domain';

const slot = (label: string, over: Partial<SlotDTO>): SlotDTO => ({
  id: label,
  dateIst: '2099-01-03',
  startUtc: '2099-01-03T04:30:00.000Z',
  endUtc: '2099-01-03T05:30:00.000Z',
  durationMin: 60,
  bufferMin: 15,
  capacity: 1,
  bookedCount: 1,
  availableSeats: 0,
  slotType: 'INTERVIEW',
  label,
  status: 'FULL',
  bookingDeadlineUtc: '2099-01-02T04:30:00.000Z',
  holderName: '@tony_dev',
  heldByMe: false,
  ...over,
});

const defaultSlots = [slot('Theirs', {}), slot('Mine', { heldByMe: true, holderName: '@ram_k' })];
/** What the selected Saturday shows, the viewer's booking, and their slot when it is on another Saturday. */
let onScreen = defaultSlots;
let bookings: BookingDTO[] = [];
let elsewhere: SlotDTO[] = [];

const booking = {
  id: 'bkg_own',
  slotId: 'Own',
  slotLabel: 'Own',
  slotStartUtc: '2098-12-27T04:30:00.000Z',
  slotEndUtc: '2098-12-27T05:30:00.000Z',
  slotDurationMin: 60,
  status: 'CONFIRMED',
  topicNote: '',
} as BookingDTO;
const own = (bookingDeadlineUtc: string) =>
  slot('Own', { dateIst: '2098-12-27', heldByMe: true, holderName: '@ram_k', bookingDeadlineUtc });
const OPEN_UNTIL = '2098-12-26T04:30:00.000Z';
const PASSED = '2000-01-01T00:00:00.000Z';
const idle = { mutateAsync: vi.fn() };

vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ token: 't' }) }));
vi.mock('@/hooks/useDisplayZone', () => ({ useDisplayZone: () => ({ zone: 'Asia/Kolkata' }) }));
vi.mock('@/hooks/useSettings', () => ({ useSettings: () => ({ data: { bookingsOpen: true } }) }));
vi.mock('@/hooks/useSlots', () => ({
  useSlots: (_token: string, dateIst?: string) => ({
    // With a date: that Saturday only. Without: every slot.
    data: dateIst ? onScreen : [...elsewhere, ...onScreen],
    refetch: vi.fn(),
  }),
}));
vi.mock('@/hooks/useBookings', () => ({
  useMyBookings: () => ({ data: bookings, refetch: vi.fn() }),
  useMySwitchRequests: () => ({ data: [], refetch: vi.fn() }),
  useCreateSwitchRequest: () => idle,
  useCreateBooking: () => idle,
  useCancelBooking: () => idle,
  useRescheduleBooking: () => idle,
}));

afterEach(() => {
  cleanup();
  onScreen = defaultSlots;
  bookings = [];
  elsewhere = [];
});

const swapButtons = () => screen.queryAllByRole('button', { name: 'Request swap' });

describe('booked slot cards', () => {
  it("names the holder of a full slot and marks the viewer's own slot", () => {
    render(<CandidateBookingPage />);
    const theirs = within(screen.getByRole('group', { name: 'Theirs' }));
    expect(theirs.getByText('Booked by @tony_dev')).toBeInTheDocument();
    expect(theirs.getAllByText('Full').length).toBeGreaterThan(0);

    const mine = within(screen.getByRole('group', { name: 'Mine' }));
    expect(mine.getAllByText('Your slot').length).toBeGreaterThan(0);
    expect(mine.queryByText(/booked by/i)).not.toBeInTheDocument();
    expect(mine.queryByText('Full')).not.toBeInTheDocument();
  });
});

describe('a holder who has not chosen a username', () => {
  it('reads "Booked" and never "by Booked" or "Ask Booked"', async () => {
    bookings = [booking];
    elsewhere = [own(OPEN_UNTIL)];
    onScreen = [slot('Theirs', { holderName: 'Booked' })];
    render(<CandidateBookingPage />);
    const theirs = within(screen.getByRole('group', { name: 'Theirs' }));
    expect(theirs.getByText('Booked')).toBeInTheDocument();
    expect(screen.queryByText(/booked by/i)).not.toBeInTheDocument();

    fireEvent.click(theirs.getByRole('button', { name: 'Request swap' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Ask the holder to swap' }));
    fireEvent.change(dialog.getByLabelText('Note'), { target: { value: 'Exam clash' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText('Swap request sent.')).toBeInTheDocument();
  });
});

describe('Request swap button', () => {
  const withBooking = (ownDeadline = OPEN_UNTIL) => {
    bookings = [booking];
    elsewhere = [own(ownDeadline)];
  };

  it('shows on a slot someone else holds', () => {
    withBooking();
    render(<CandidateBookingPage />);
    expect(swapButtons()).toHaveLength(1);
  });

  it("is hidden once the viewer's own cut-off has passed, even with their Saturday off screen", () => {
    withBooking(PASSED);
    render(<CandidateBookingPage />);
    expect(swapButtons()).toHaveLength(0);
  });

  it('is hidden after the target cut-off', () => {
    withBooking();
    onScreen = [slot('Theirs', { bookingDeadlineUtc: PASSED })];
    render(<CandidateBookingPage />);
    expect(swapButtons()).toHaveLength(0);
  });

  it('is not offered on a break', () => {
    withBooking();
    onScreen = [slot('Lunch', { slotType: 'BREAK' })];
    render(<CandidateBookingPage />);
    expect(screen.getByText('Lunch')).toBeInTheDocument();
    expect(swapButtons()).toHaveLength(0);
  });

  it('is hidden while rescheduling', () => {
    withBooking();
    render(<CandidateBookingPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }));
    expect(screen.getByText('Rescheduling mode active')).toBeInTheDocument();
    expect(swapButtons()).toHaveLength(0);
  });
});
