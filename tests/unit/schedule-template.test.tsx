import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';
import { HOUR_CYCLE_KEY } from '@/features/booking/ScheduleManagerPage';
import { formatHourOfDay, formatIstMinutesRange, formatMinutes24 } from '@/lib/datetime';
import { validateBreakDraft } from '@/lib/scheduling';
import { queryClient } from '@/lib/queryClient';

/** Signs in through the real login page (local demo backend shows the code on screen). */
async function signIn(email: string) {
  sessionStorage.clear();
  window.location.hash = '#/login';
  render(<App />);
  vi.setSystemTime(Date.now() + 10_000); // past the OTP resend cooldown
  fireEvent.change(await screen.findByLabelText(/email address/i), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: /send verification code/i }));
  const preview = await screen.findByText(/local dev otp preview/i);
  const code = /\b\d{6}\b/.exec(preview.parentElement!.textContent!)![0];
  fireEvent.change(screen.getByLabelText(/6-digit verification code/i), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: /verify & sign in/i }));
  await screen.findAllByRole('link', { name: /my profile/i });
}

async function openSchedule() {
  await signIn('founder@example.com');
  fireEvent.click(screen.getAllByRole('link', { name: /schedule and slots/i })[0]!);
  await screen.findAllByTestId('break-row', {}, { timeout: 5000 });
}

const rows = () => screen.getAllByTestId('break-row');
const rowFor = (label: string) => rows().find((r) => within(r).queryByText(label, { exact: true }))!;
const set = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

function startEdit(label: string) {
  fireEvent.click(screen.getByRole('button', { name: `Edit ${label}` }));
  return screen.getByRole('listitem', { name: `Editing ${label}` });
}

beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
afterAll(() => void vi.useRealTimers());
afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
});

describe('template time helpers', () => {
  it('labels hours and break ranges in 12h and 24h', () => {
    expect(formatHourOfDay(9, '12h')).toBe('9 AM');
    expect(formatHourOfDay(12, '12h')).toBe('12 PM');
    expect(formatHourOfDay(20, '12h')).toBe('8 PM');
    expect(formatHourOfDay(24, '12h')).toBe('12 AM (midnight)');
    expect(formatHourOfDay(0, '12h')).toBe('12 AM (midnight)');
    expect(formatHourOfDay(9, '24h')).toBe('09:00');
    expect(formatHourOfDay(24, '24h')).toBe('24:00');
    expect(formatMinutes24(675)).toBe('11:15');
    expect(formatIstMinutesRange(660, 675, '24h')).toBe('11:00–11:15 IST');
    expect(formatIstMinutesRange(660, 675)).toBe('11–11:15 AM IST');
  });

  it('validates a break draft', () => {
    const others = [{ id: 'a', label: 'Lunch', startMinuteIst: 780, endMinuteIst: 840 }];
    const day = { windowStartHourIst: 9, windowEndHourIst: 20 };
    const check = (label: string, start: string, end: string, excludeId?: string) =>
      validateBreakDraft({ label, start, end }, others, day, { excludeId });
    expect(check('  Stretch   time ', '15:00', '15:15')).toEqual({
      ok: true,
      value: { label: 'Stretch time', startMinuteIst: 900, endMinuteIst: 915 },
    });
    expect(check('   ', '15:00', '15:15')).toEqual({ ok: false, error: 'Enter a break label.' });
    expect(check('x'.repeat(41), '15:00', '15:15')).toMatchObject({ ok: false, error: /40 characters/ });
    expect(check('Late', '15:15', '15:00')).toEqual({ ok: false, error: 'The break must end after it starts.' });
    expect(check('Late', '19:30', '20:30')).toMatchObject({ ok: false, error: /within the day \(9 AM – 8 PM IST\)/ });
    expect(check('Early', '08:30', '09:15')).toMatchObject({ ok: false, error: /within the day/ });
    expect(check('Clash', '13:30', '14:30')).toEqual({ ok: false, error: 'Overlaps Lunch (1–2 PM IST).' });
    expect(check('Touching', '14:00', '14:15')).toMatchObject({ ok: true });
    expect(check('Lunch moved', '13:30', '14:30', 'a')).toMatchObject({ ok: true }); // itself is not a clash
  });
});

describe('panel break editor', () => {
  it('edits a break inline: save keeps the list sorted and marks the template unsaved; cancel and Escape discard', async () => {
    await openSchedule();
    expect(screen.queryByTestId('unsaved-hint')).not.toBeInTheDocument();

    // Cancel discards.
    let row = startEdit('Morning Tea Break');
    set(within(row).getByLabelText('Label for Morning Tea Break'), 'Changed');
    fireEvent.click(within(row).getByRole('button', { name: 'Cancel' }));
    expect(rowFor('Morning Tea Break')).toBeInTheDocument();
    expect(screen.queryByText('Changed')).not.toBeInTheDocument();
    expect(screen.queryByTestId('unsaved-hint')).not.toBeInTheDocument();

    // Escape discards too.
    row = startEdit('Morning Tea Break');
    set(within(row).getByLabelText('Label for Morning Tea Break'), 'Changed');
    fireEvent.keyDown(within(row).getByLabelText('Label for Morning Tea Break'), { key: 'Escape' });
    expect(screen.queryByRole('listitem', { name: /^Editing / })).not.toBeInTheDocument();
    expect(rowFor('Morning Tea Break')).toBeInTheDocument();

    // Only one row is edited at a time.
    startEdit('Morning Tea Break');
    startEdit('Lunch Break');
    expect(screen.getAllByRole('listitem', { name: /^Editing / })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Moving the morning break after lunch re-sorts the list; Enter saves the row (not the template).
    row = startEdit('Morning Tea Break');
    set(within(row).getByLabelText('Label for Morning Tea Break'), '  Afternoon Tea  ');
    set(within(row).getByLabelText('Start for Morning Tea Break'), '15:00');
    set(within(row).getByLabelText('End for Morning Tea Break'), '15:20');
    fireEvent.keyDown(within(row).getByLabelText('End for Morning Tea Break'), { key: 'Enter' });
    expect(screen.queryByRole('listitem', { name: /^Editing / })).not.toBeInTheDocument();
    expect(rows().map((r) => r.textContent)).toEqual([
      expect.stringContaining('Lunch Break'),
      expect.stringContaining('Afternoon Tea3–3:20 PM IST'),
      expect.stringContaining('Evening Break'),
    ]);
    expect(screen.getByTestId('unsaved-hint')).toHaveTextContent('Unsaved changes');
    expect(screen.queryByText('Default Saturday template and panel breaks saved.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save default template' }));
    expect(await screen.findByText('Default Saturday template and panel breaks saved.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('unsaved-hint')).not.toBeInTheDocument());

    // Put it back for the other tests (the local backend lives for the whole file).
    row = startEdit('Afternoon Tea');
    set(within(row).getByLabelText('Label for Afternoon Tea'), 'Morning Tea Break');
    set(within(row).getByLabelText('Start for Afternoon Tea'), '11:00');
    set(within(row).getByLabelText('End for Afternoon Tea'), '11:15');
    fireEvent.click(within(row).getByRole('button', { name: 'Save break' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save default template' }));
    await waitFor(() => expect(screen.queryByTestId('unsaved-hint')).not.toBeInTheDocument());
  });

  it('shows validation errors next to the row being edited and keeps it open', async () => {
    await openSchedule();
    const row = startEdit('Evening Break');
    const label = within(row).getByLabelText('Label for Evening Break');
    const start = within(row).getByLabelText('Start for Evening Break');
    const end = within(row).getByLabelText('End for Evening Break');
    const save = () => fireEvent.click(within(row).getByRole('button', { name: 'Save break' }));

    set(label, '   ');
    save();
    expect(within(row).getByRole('alert')).toHaveTextContent('Enter a break label.');
    expect(label).toHaveAttribute('aria-invalid', 'true');

    set(label, 'Evening Break');
    set(start, '17:15');
    set(end, '17:00');
    save();
    expect(within(row).getByRole('alert')).toHaveTextContent('The break must end after it starts.');

    set(start, '19:45');
    set(end, '20:15');
    save();
    expect(within(row).getByRole('alert')).toHaveTextContent('The break must fall within the day (9 AM – 8 PM IST).');

    set(start, '13:45');
    set(end, '14:15');
    save();
    expect(within(row).getByRole('alert')).toHaveTextContent('Overlaps Lunch Break (1–2 PM IST).');

    expect(screen.getByRole('listitem', { name: 'Editing Evening Break' })).toBeInTheDocument();
    expect(screen.queryByTestId('unsaved-hint')).not.toBeInTheDocument();

    // Adding uses the same rules.
    fireEvent.change(screen.getByLabelText('Break label'), { target: { value: 'Overlap' } });
    fireEvent.change(screen.getByLabelText('Start (IST)'), { target: { value: '11:10' } });
    fireEvent.change(screen.getByLabelText('End (IST)'), { target: { value: '11:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add break' }));
    expect(await screen.findByText('Overlaps Morning Tea Break (11–11:15 AM IST).')).toBeInTheDocument();
  });

  it('switches template times between 12h and 24h and remembers the choice', async () => {
    await openSchedule();
    const toggle = screen.getByRole('group', { name: 'Time format' });
    expect(within(toggle).getByRole('button', { name: '12h' })).toHaveAttribute('aria-pressed', 'true');
    const startSelect = screen.getByLabelText('Start time (IST)') as HTMLSelectElement;
    const endSelect = screen.getByLabelText('End time (IST)') as HTMLSelectElement;
    expect(startSelect.selectedOptions[0]!.textContent).toBe('9 AM');
    expect(endSelect.selectedOptions[0]!.textContent).toBe('8 PM');
    expect(within(endSelect).getByRole('option', { name: '12 AM (midnight)' })).toHaveValue('24');
    expect(rowFor('Morning Tea Break')).toHaveTextContent('11–11:15 AM IST');

    fireEvent.click(within(toggle).getByRole('button', { name: '24h' }));
    expect(within(toggle).getByRole('button', { name: '24h' })).toHaveAttribute('aria-pressed', 'true');
    expect(startSelect.selectedOptions[0]!.textContent).toBe('09:00');
    expect(endSelect.selectedOptions[0]!.textContent).toBe('20:00');
    expect(within(endSelect).getByRole('option', { name: '24:00' })).toHaveValue('24');
    expect(rowFor('Morning Tea Break')).toHaveTextContent('11:00–11:15 IST');
    expect(localStorage.getItem(HOUR_CYCLE_KEY)).toBe('24h');

    // End must come after start; the error sits under End time and nothing is saved.
    fireEvent.change(endSelect, { target: { value: '8' } });
    expect(screen.getByText('End time must be after the start time.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save default template' }));
    expect(screen.queryByText('Default Saturday template and panel breaks saved.')).not.toBeInTheDocument();
    fireEvent.change(endSelect, { target: { value: '20' } });
    expect(screen.queryByText('End time must be after the start time.')).not.toBeInTheDocument();

    // A later visit keeps 24h.
    cleanup();
    queryClient.clear();
    await openSchedule();
    expect(
      within(screen.getByRole('group', { name: 'Time format' })).getByRole('button', { name: '24h' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect((screen.getByLabelText('Start time (IST)') as HTMLSelectElement).selectedOptions[0]!.textContent).toBe(
      '09:00',
    );
  });
});
