import { useMemo, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import {
  INTERVIEW_DURATIONS_MIN,
  SLOT_EDIT_STEP_MIN,
  SLOT_MAX_DURATION_MIN,
  SLOT_MIN_DURATION_MIN,
  istMinuteOfDay,
  validateSlotTimeEdit,
} from '../../../shared/slot-edit';
import { formatIstMinutesRange, formatMinutes24, formatTimeRange, isIndiaTimeZone, zoneAbbr } from '@/lib/datetime';
import type { HourCycle } from '@/lib/datetime';
import { parseHHMMToMinutes } from '@/lib/scheduling';
import type { SlotDTO } from '@/types/domain';

interface SlotTimeEditorProps {
  slot: SlotDTO;
  /** Every other live slot/break of the same day, so overlaps are caught before the round trip. */
  others: readonly SlotDTO[];
  /** The page's 12h/24h toggle; only changes how the IST preview is written. */
  hourCycle: HourCycle;
  /** The viewer's display zone (ZoneBar); a second preview line shows the range there when it is not IST. */
  zone: string;
  isSaving: boolean;
  /** A server error from the last save attempt, already in plain words. */
  serverError: string | null;
  onSave: (edit: { startMinuteIst: number; durationMin: number }) => void;
  onCancel: () => void;
}

/**
 * Inline form that moves or resizes one unbooked slot or break. Times are typed in IST because slots are
 * defined in IST; a live preview shows the result (and the viewer's own zone when it differs). The
 * server is the authority (it re-checks bookings, overlaps and the past); this form runs the same shared
 * validator first so most mistakes are explained instantly, without a round trip.
 */
export function SlotTimeEditor({
  slot,
  others,
  hourCycle,
  zone,
  isSaving,
  serverError,
  onSave,
  onCancel,
}: SlotTimeEditorProps) {
  const isBreak = slot.slotType === 'BREAK';
  const [start, setStart] = useState(formatMinutes24(istMinuteOfDay(slot.startUtc)));
  const [duration, setDuration] = useState(
    String(Math.round((new Date(slot.endUtc).getTime() - new Date(slot.startUtc).getTime()) / 60_000)),
  );

  // Same validator as the server. Empty or half-typed inputs give a result with an error, never a throw.
  const check = useMemo(() => {
    const startMinute = parseHHMMToMinutes(start);
    const durationMin = duration.trim() === '' ? NaN : Number(duration);
    if (startMinute === null) return { ok: false as const, message: 'Enter a start time.' };
    return validateSlotTimeEdit({
      slot,
      startMinuteIst: startMinute,
      durationMin,
      others,
    });
  }, [start, duration, slot, others]);

  const unchanged = check.ok && check.startUtc === slot.startUtc && check.endUtc === slot.endUtc;
  const error = !check.ok ? check.message : (serverError ?? undefined);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!check.ok || unchanged || isSaving) return;
    onSave({ startMinuteIst: check.startMinuteIst, durationMin: check.durationMin });
  }

  const idBase = `slot-edit-${slot.id}`;
  return (
    <form
      onSubmit={submit}
      aria-label={`Edit time for ${slot.label}`}
      className="mt-3 w-full space-y-3 rounded-lg border border-brand-600/40 bg-surface-elevated p-3"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      {/* Two columns even at 390px: a time and a number are short. min-w-0 stops grid overflow. */}
      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <Input
            id={`${idBase}-start`}
            label="Start (IST)"
            type="time"
            step={SLOT_EDIT_STEP_MIN * 60}
            required
            autoFocus
            value={start}
            onChange={(e) => setStart(e.target.value)}
            aria-describedby={`${idBase}-preview`}
          />
        </div>
        <div className="min-w-0">
          {isBreak ? (
            <Input
              id={`${idBase}-duration`}
              label="Length (minutes)"
              type="number"
              inputMode="numeric"
              min={SLOT_MIN_DURATION_MIN}
              max={SLOT_MAX_DURATION_MIN}
              step={SLOT_EDIT_STEP_MIN}
              required
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              aria-describedby={`${idBase}-preview`}
            />
          ) : (
            // Interview slots are 45 or 60 minutes (a database rule), so offer exactly those.
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idBase}-duration`} className="text-sm font-medium text-ink-secondary">
                Length (minutes)
              </label>
              <select
                id={`${idBase}-duration`}
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
                aria-describedby={`${idBase}-preview`}
                className="h-11 w-full rounded-xl border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                {INTERVIEW_DURATIONS_MIN.map((m) => (
                  <option key={m} value={String(m)}>
                    {m} minutes
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      <div id={`${idBase}-preview`} aria-live="polite" className="text-xs text-ink-muted">
        {check.ok ? (
          <>
            <p data-testid="slot-edit-preview">
              New time:{' '}
              <span className="font-medium text-ink">
                {formatIstMinutesRange(check.startMinuteIst, check.startMinuteIst + check.durationMin, hourCycle)}
              </span>
            </p>
            {!isIndiaTimeZone(zone) && (
              <p data-testid="slot-edit-preview-zone">
                In your time ({zoneAbbr(zone, check.startUtc)}):{' '}
                <span className="font-medium text-ink">{formatTimeRange(check.startUtc, check.endUtc, zone)}</span>
              </p>
            )}
          </>
        ) : (
          <p>Pick a start time and length to see the result.</p>
        )}
      </div>

      {error && (
        <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" className="min-h-[44px]" onClick={onCancel} disabled={isSaving}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          className="min-h-[44px]"
          isLoading={isSaving}
          disabled={!check.ok || unchanged}
        >
          Save time
        </Button>
      </div>
    </form>
  );
}
