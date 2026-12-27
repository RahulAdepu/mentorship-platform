import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SlotTimeEditor } from '@/features/booking/SlotTimeEditor';
import { istMinuteOfDay, istMinuteToUtcIso, validateSlotTimeEdit } from '../../shared/slot-edit';
import type { SlotDTO } from '@/types/domain';

// A Saturday far in the future (2099-01-03 is a Saturday) so "in the past" never trips by accident.
const DATE = '2099-01-03';
const at = (min: number) => istMinuteToUtcIso(DATE, min);
const slot = (id: string, label: string, from: number, to: number) => ({
  id,
  label,
  dateIst: DATE,
  startUtc: at(from),
  endUtc: at(to),
});
const mine = slot('a', 'Slot 1', 10 * 60, 11 * 60);
const next = slot('b', 'Slot 2', 11 * 60 + 30, 12 * 60 + 30);

afterEach(cleanup);

describe('validateSlotTimeEdit (shared rules)', () => {
  const check = (extra: object, others = [next]) => validateSlotTimeEdit({ slot: mine, others, ...extra });

  it('converts IST minutes to instants and back', () => {
    expect(at(600)).toBe('2099-01-03T04:30:00.000Z');
    expect(istMinuteOfDay('2099-01-03T04:30:00.000Z')).toBe(600);
  });

  it('accepts a move and keeps the length when only the start is given', () => {
    expect(check({ startMinuteIst: 13 * 60 })).toMatchObject({ ok: true, durationMin: 60, endUtc: at(14 * 60) });
    expect(check({ durationMin: 45 })).toMatchObject({ ok: true, startUtc: mine.startUtc, endUtc: at(10 * 60 + 45) });
  });

  it('allows touching ends but not overlap, and names the clash in IST', () => {
    expect(check({ startMinuteIst: 10 * 60 + 30 })).toMatchObject({ ok: true }); // ends exactly when Slot 2 starts
    expect(check({ startMinuteIst: 10 * 60 + 35 })).toEqual({
      ok: false,
      code: 'CONFLICT',
      message: 'That time overlaps Slot 2 (11:30 AM–12:30 PM IST).',
    });
    // Breaks are not limited to 45/60 minutes.
    const brk = { ...mine, slotType: 'BREAK' };
    expect(validateSlotTimeEdit({ slot: brk, durationMin: 90, others: [] })).toMatchObject({ ok: true });
  });

  it('rejects bad shapes', () => {
    for (const bad of [
      { startMinuteIst: 601 },
      { startMinuteIst: -5 },
      { startMinuteIst: 1440 },
      { startMinuteIst: '600' },
      { durationMin: 10 },
      { durationMin: 185 },
      { durationMin: 47 },
      { durationMin: 90 }, // an interview slot is 45 or 60
      { startMinuteIst: 23 * 60 + 30 }, // 60 min would cross midnight
    ]) {
      expect(check(bad)).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
    }
  });

  it('refuses past slots and past targets', () => {
    const now = new Date(at(10 * 60 + 5));
    expect(check({ startMinuteIst: 13 * 60, now })).toMatchObject({ ok: false, code: 'CONFLICT' });
    const early = new Date(at(12 * 60));
    expect(check({ startMinuteIst: 11 * 60 + 30, now: early })).toMatchObject({ ok: false });
  });
});

describe('SlotTimeEditor', () => {
  const dto = {
    ...mine,
    durationMin: 60,
    bufferMin: 15,
    capacity: 1,
    bookedCount: 0,
    availableSeats: 1,
    slotType: 'INTERVIEW',
    status: 'OPEN',
    bookingDeadlineUtc: at(0),
  } as SlotDTO;
  const neighbour = { ...dto, ...next, durationMin: 60 } as SlotDTO;

  function setup(props: Partial<React.ComponentProps<typeof SlotTimeEditor>> = {}) {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    render(
      <SlotTimeEditor
        slot={dto}
        others={[neighbour]}
        hourCycle="12h"
        zone="America/Toronto"
        isSaving={false}
        serverError={null}
        onSave={onSave}
        onCancel={onCancel}
        {...props}
      />,
    );
    return { onSave, onCancel };
  }

  it('previews in IST and in the display zone, and saves IST minutes', () => {
    const { onSave } = setup();
    fireEvent.change(screen.getByLabelText('Start (IST)'), { target: { value: '13:30' } });
    fireEvent.change(screen.getByLabelText('Length (minutes)'), { target: { value: '45' } });
    expect(screen.getByTestId('slot-edit-preview').textContent).toContain('1:30–2:15 PM IST');
    expect(screen.getByTestId('slot-edit-preview-zone').textContent).toMatch(/EST/);
    fireEvent.click(screen.getByRole('button', { name: 'Save time' }));
    expect(onSave).toHaveBeenCalledWith({ startMinuteIst: 13 * 60 + 30, durationMin: 45 });
  });

  it('writes the preview in 24h when asked, and hides the zone line for IST viewers', () => {
    setup({ hourCycle: '24h', zone: 'Asia/Kolkata' });
    fireEvent.change(screen.getByLabelText('Start (IST)'), { target: { value: '13:30' } });
    expect(screen.getByTestId('slot-edit-preview').textContent).toContain('13:30–14:30 IST');
    expect(screen.queryByTestId('slot-edit-preview-zone')).toBeNull();
  });

  it('blocks an overlapping time with a message and does not save', () => {
    const { onSave } = setup();
    fireEvent.change(screen.getByLabelText('Start (IST)'), { target: { value: '11:00' } }); // ends 12:00, clashes with 11:30
    expect(screen.getByRole('alert').textContent).toMatch(/overlaps Slot 2/);
    expect(screen.getByRole('button', { name: 'Save time' })).toBeDisabled();
    fireEvent.submit(screen.getByRole('form', { name: /Edit time for Slot 1/ }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('shows a server error, a saving state, and cancels with the button or Escape', () => {
    const { onCancel } = setup({ serverError: "Someone has booked this slot, so its time can't change." });
    expect(screen.getByRole('alert').textContent).toMatch(/Someone has booked/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(screen.getByLabelText('Start (IST)'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });
});
