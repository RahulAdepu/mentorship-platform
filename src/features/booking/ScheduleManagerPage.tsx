import { useMemo, useState, type FormEvent, type KeyboardEvent } from 'react';
import { CalendarCog, Coffee, Lock, Pencil, Plus, RefreshCw, Trash2, Unlock } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { useAuth } from '@/features/auth/AuthContext';
import {
  BREAK_LABEL_MAX,
  getUpcomingSaturdaysIst,
  isSaturdayIst,
  validateBreakDraft,
  type BreakDraft,
} from '@/lib/scheduling';
import { humanize } from '@/features/shared/format';
import { getErrorMessage } from '@/lib/errorMessages';
import { plural } from '@/lib/plural';
import {
  IST_ZONE,
  dayDifferenceHint,
  formatDay,
  formatHourOfDay,
  formatIstMinutesRange,
  formatMinutes24,
  formatTimeRange,
  groupByDay,
  type HourCycle,
} from '@/lib/datetime';
import { SlotTimeEditor } from './SlotTimeEditor';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { useSettings, useUpdateSettings } from '@/hooks/useSettings';
import { useSlots, useGenerateSlots, useUpdateSlot } from '@/hooks/useSlots';
import type { PanelBreakSetting, PlatformSettings } from '@/types/domain';

const saturdayLabel = (dateIst: string) => formatDay(`${dateIst}T12:00:00+05:30`, IST_ZONE, 'long');

const MAX_BREAKS = 12;

/** The settings the template form saves; the draft differs from the server when any of these do. */
const TEMPLATE_KEYS = [
  'windowStartHourIst',
  'windowEndHourIst',
  'defaultDurationMin',
  'bufferMinutes',
  'defaultCapacityPerSlot',
  'cancelCutoffHours',
  'bookingDeadlineHours',
  'maxActiveBookingsPerCandidate',
  'defaultBreaks',
] as const satisfies readonly (keyof PlatformSettings)[];

function pickTemplate(s: PlatformSettings) {
  return Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, s[k]])) as Pick<
    PlatformSettings,
    (typeof TEMPLATE_KEYS)[number]
  >;
}

export const HOUR_CYCLE_KEY = 'miop_schedule_hour_cycle_v1';

function readHourCycle(): HourCycle {
  try {
    return localStorage.getItem(HOUR_CYCLE_KEY) === '24h' ? '24h' : '12h';
  } catch {
    return '12h';
  }
}

function writeHourCycle(cycle: HourCycle): void {
  try {
    localStorage.setItem(HOUR_CYCLE_KEY, cycle);
  } catch {
    // Storage can be unavailable (private mode); the toggle still works for this page view.
  }
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

function HourCycleToggle({ value, onChange }: { value: HourCycle; onChange: (cycle: HourCycle) => void }) {
  return (
    <div role="group" aria-label="Time format" className="inline-flex rounded-md border border-border bg-surface p-0.5">
      {(['12h', '24h'] as const).map((cycle) => (
        <button
          key={cycle}
          type="button"
          aria-pressed={value === cycle}
          onClick={() => onChange(cycle)}
          className={`h-8 min-w-[2.75rem] rounded px-2 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            value === cycle ? 'bg-brand-600 text-white' : 'text-ink-muted hover:bg-surface-muted'
          }`}
        >
          {cycle}
        </button>
      ))}
    </div>
  );
}

export function ScheduleManagerPage() {
  const { token } = useAuth();
  const { zone } = useDisplayZone();
  const saturdays = useMemo(() => getUpcomingSaturdaysIst(6), []);

  const [selectedDate, setSelectedDate] = useState<string>(saturdays[1] ?? saturdays[0] ?? '');
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'regenerate' | 'close' | null>(null);

  // Local settings draft for the template form
  const [settingsDraft, setSettingsDraft] = useState<PlatformSettings | null>(null);

  // Add-break inline inputs
  const [newBreakLabel, setNewBreakLabel] = useState('');
  const [newBreakStart, setNewBreakStart] = useState('15:30');
  const [newBreakEnd, setNewBreakEnd] = useState('15:45');
  const [addBreakError, setAddBreakError] = useState<string | null>(null);

  // Inline edit of one break row at a time
  const [editingBreakId, setEditingBreakId] = useState<string | null>(null);
  const [breakEdit, setBreakEdit] = useState<BreakDraft>({ label: '', start: '', end: '' });
  const [editBreakError, setEditBreakError] = useState<string | null>(null);

  // One slot's "Edit time" form open at a time, plus the server's last complaint about it.
  const [editingSlotId, setEditingSlotId] = useState<string | null>(null);
  const [slotEditError, setSlotEditError] = useState<string | null>(null);

  const [hourCycle, setHourCycleState] = useState<HourCycle>(readHourCycle);
  function setHourCycle(cycle: HourCycle) {
    setHourCycleState(cycle);
    writeHourCycle(cycle);
  }

  const {
    data: serverSettings,
    isLoading: settingsLoading,
    error: settingsError,
    refetch: refetchSettings,
  } = useSettings(token);
  const {
    data: slots = [],
    isLoading: slotsLoading,
    error: slotsError,
    refetch: refetchSlots,
  } = useSlots(token, selectedDate);

  // Use draft if the user has edited locally; otherwise use server data
  const settings = settingsDraft ?? serverSettings ?? null;
  const slotDays = useMemo(() => groupByDay(slots, (s) => s.startUtc, zone), [slots, zone]);

  const hasUnsavedChanges =
    !!settingsDraft &&
    !!serverSettings &&
    JSON.stringify(pickTemplate(settingsDraft)) !== JSON.stringify(pickTemplate(serverSettings));
  const windowError =
    settings && settings.windowEndHourIst <= settings.windowStartHourIst
      ? 'End time must be after the start time.'
      : undefined;

  const loading = settingsLoading || slotsLoading;
  const loadError = settingsError ?? slotsError;

  const updateSettingsMutation = useUpdateSettings(token);
  const generateSlotsMutation = useGenerateSlots(token);
  const updateSlotMutation = useUpdateSlot(token);
  const saving = updateSettingsMutation.isPending || generateSlotsMutation.isPending || updateSlotMutation.isPending;

  function editSettings(patch: Partial<PlatformSettings>) {
    if (!settings) return;
    setSettingsDraft({ ...settings, ...patch });
  }

  function handleToggleBookingsOpen() {
    if (!settings) return;
    setError(null);
    setStatusMsg(null);
    updateSettingsMutation.mutate(
      { bookingsOpen: !settings.bookingsOpen },
      {
        onSuccess: (data) => {
          setSettingsDraft(data);
          setStatusMsg(data.bookingsOpen ? 'Bookings are now open to candidates.' : 'Bookings are now closed.');
        },
        onError: (err) => setError(getErrorMessage(err)),
      },
    );
  }

  function handleSaveTemplate(e: FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setError(null);
    setStatusMsg(null);
    if (windowError) return; // shown under End time
    const dayStart = settings.windowStartHourIst * 60;
    const dayEnd = settings.windowEndHourIst * 60;
    const outside = settings.defaultBreaks.find((b) => b.startMinuteIst < dayStart || b.endMinuteIst > dayEnd);
    if (outside) {
      setError(
        `${outside.label} (${formatIstMinutesRange(outside.startMinuteIst, outside.endMinuteIst, hourCycle)}) falls outside the day. Edit or remove it, or widen the hours.`,
      );
      return;
    }
    updateSettingsMutation.mutate(pickTemplate(settings), {
      onSuccess: (data) => {
        setSettingsDraft(data);
        setStatusMsg('Default Saturday template and panel breaks saved.');
      },
      onError: (err) => setError(getErrorMessage(err)),
    });
  }

  const sortBreaks = (list: PanelBreakSetting[]) => [...list].sort((a, b) => a.startMinuteIst - b.startMinuteIst);

  function handleAddBreak() {
    if (!settings) return;
    if (settings.defaultBreaks.length >= MAX_BREAKS) {
      setAddBreakError(`You can have at most ${MAX_BREAKS} breaks.`);
      return;
    }
    const result = validateBreakDraft(
      { label: newBreakLabel, start: newBreakStart, end: newBreakEnd },
      settings.defaultBreaks,
      settings,
      { cycle: hourCycle },
    );
    if (!result.ok) {
      setAddBreakError(result.error);
      return;
    }
    setAddBreakError(null);
    editSettings({
      defaultBreaks: sortBreaks([...settings.defaultBreaks, { id: `brk_${Date.now()}`, ...result.value }]),
    });
    setNewBreakLabel('');
  }

  function handleRemoveBreak(id: string) {
    if (!settings) return;
    if (editingBreakId === id) handleCancelEditBreak();
    editSettings({
      defaultBreaks: settings.defaultBreaks.filter((b) => b.id !== id),
    });
  }

  function handleStartEditBreak(brk: PanelBreakSetting) {
    setEditingBreakId(brk.id);
    setBreakEdit({
      label: brk.label,
      start: formatMinutes24(brk.startMinuteIst),
      end: formatMinutes24(Math.min(brk.endMinuteIst, 23 * 60 + 59)),
    });
    setEditBreakError(null);
  }

  function handleCancelEditBreak() {
    setEditingBreakId(null);
    setEditBreakError(null);
  }

  function handleSaveEditBreak() {
    if (!settings || !editingBreakId) return;
    const result = validateBreakDraft(breakEdit, settings.defaultBreaks, settings, {
      excludeId: editingBreakId,
      cycle: hourCycle,
    });
    if (!result.ok) {
      setEditBreakError(result.error);
      return;
    }
    editSettings({
      defaultBreaks: sortBreaks(
        settings.defaultBreaks.map((b) => (b.id === editingBreakId ? { ...b, ...result.value } : b)),
      ),
    });
    handleCancelEditBreak();
  }

  function handleEditBreakKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.key === 'Enter') {
      e.preventDefault(); // never submit the template form from here
      handleSaveEditBreak();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      handleCancelEditBreak();
    }
  }

  function handleGenerateFromTemplate(replaceExisting: boolean) {
    if (!isSaturdayIst(selectedDate)) {
      setError('Selected date must be a Saturday.');
      return;
    }
    setError(null);
    setStatusMsg(null);
    generateSlotsMutation.mutate(
      {
        dateIst: selectedDate,
        replaceOpenUnbooked: replaceExisting,
      },
      {
        onSuccess: (data) => {
          setStatusMsg(`Generated ${plural(data.length, 'slot')} (including panel breaks) for ${selectedDate}.`);
          void refetchSlots();
        },
        onError: (err) => setError(getErrorMessage(err)),
      },
    );
  }

  function handleToggleBlock(slot: { id: string; slotType: string; status: string; label: string }) {
    if (slot.slotType === 'BREAK') return;
    setError(null);
    setStatusMsg(null);
    const nextStatus = slot.status === 'BLOCKED' ? 'OPEN' : 'BLOCKED';
    updateSlotMutation.mutate(
      { slotId: slot.id, status: nextStatus },
      {
        onSuccess: (data) => {
          setStatusMsg(`${slot.label} is now ${humanize(data.status).toLowerCase()}.`);
        },
        onError: (err) => setError(getErrorMessage(err)),
      },
    );
  }

  function handleCapacityDelta(slot: { id: string; slotType: string; capacity: number }, delta: number) {
    if (slot.slotType === 'BREAK') return;
    const nextCap = slot.capacity + delta;
    if (nextCap < 1) return;
    setError(null);
    updateSlotMutation.mutate(
      { slotId: slot.id, capacity: nextCap },
      {
        onError: (err) => setError(getErrorMessage(err)),
      },
    );
  }

  /** Saves a new start/length for the slot being edited; on success closes the form (the list refetches). */
  function handleSaveSlotTime(
    slot: { id: string; label: string },
    edit: { startMinuteIst: number; durationMin: number },
  ) {
    setSlotEditError(null);
    setError(null);
    setStatusMsg(null);
    updateSlotMutation.mutate(
      { slotId: slot.id, ...edit },
      {
        onSuccess: () => {
          setEditingSlotId(null);
          setStatusMsg(`${slot.label} moved.`);
        },
        onError: (err) => setSlotEditError(getErrorMessage(err)),
      },
    );
  }

  function handleRefresh() {
    void refetchSettings();
    void refetchSlots();
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-ink md:text-4xl">Schedule and slot controls</h1>
          <p className="mt-2 text-base text-ink-muted">
            Saturday-only IST scheduling with configurable timing, panel breaks, and open/close switch.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={handleRefresh}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Refresh
        </Button>
      </div>

      {error && <Alert tone="error">{error}</Alert>}
      {statusMsg && <Alert tone="success">{statusMsg}</Alert>}

      {loading ? (
        <LoadingState label="Loading schedule configuration..." />
      ) : loadError || !settings ? (
        <ErrorState
          title="Couldn't load the schedule"
          error={loadError}
          message={loadError ? undefined : 'Unable to load schedule settings.'}
          onRetry={handleRefresh}
        />
      ) : (
        <>
          {/* Global Open / Close Control */}
          <Card className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div
                className={`flex h-10 w-10 items-center justify-center rounded-lg ${
                  settings.bookingsOpen
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                    : 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                }`}
              >
                {settings.bookingsOpen ? (
                  <Unlock className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <Lock className="h-5 w-5" aria-hidden="true" />
                )}
              </div>
              <div>
                <p className="text-sm font-semibold text-ink">
                  Candidate Bookings:{' '}
                  <Badge tone={settings.bookingsOpen ? 'success' : 'danger'}>
                    {settings.bookingsOpen ? 'OPEN' : 'CLOSED'}
                  </Badge>
                </p>
                <p className="text-xs text-ink-muted">
                  Closing stops new self-service bookings and candidate reschedules immediately.
                </p>
              </div>
            </div>
            <Button
              variant={settings.bookingsOpen ? 'quietDanger' : 'primary'}
              isLoading={saving}
              onClick={() => (settings.bookingsOpen ? setConfirming('close') : handleToggleBookingsOpen())}
            >
              {settings.bookingsOpen ? 'Close bookings' : 'Open bookings'}
            </Button>
          </Card>

          {/* Default Saturday Template & Panel Breaks */}
          <Card>
            <CardHeader
              title="Default Saturday template and panel breaks"
              description="Customize hours (IST), duration, buffers, and default breaks before generating any Saturday."
              className="flex-nowrap"
              action={
                <div className="flex shrink-0 items-center gap-2">
                  <CalendarCog className="hidden h-5 w-5 text-brand-600 sm:block" aria-hidden="true" />
                  <HourCycleToggle value={hourCycle} onChange={setHourCycle} />
                </div>
              }
            />
            <form onSubmit={handleSaveTemplate} className="space-y-5">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Select
                  label="Start time (IST)"
                  value={String(settings.windowStartHourIst)}
                  onChange={(e) => editSettings({ windowStartHourIst: Number(e.target.value) })}
                  options={range(0, 22).map((h) => ({ value: String(h), label: formatHourOfDay(h, hourCycle) }))}
                />
                <Select
                  label="End time (IST)"
                  value={String(settings.windowEndHourIst)}
                  onChange={(e) => editSettings({ windowEndHourIst: Number(e.target.value) })}
                  options={range(1, 24).map((h) => ({ value: String(h), label: formatHourOfDay(h, hourCycle) }))}
                  error={windowError}
                />
                <Select
                  label="Slot duration"
                  value={String(settings.defaultDurationMin)}
                  onChange={(e) =>
                    editSettings({
                      defaultDurationMin: Number(e.target.value) === 45 ? 45 : 60,
                    })
                  }
                  options={[
                    { value: '60', label: '60 minutes' },
                    { value: '45', label: '45 minutes' },
                  ]}
                />
                <Input
                  label="Buffer between slots (min)"
                  type="number"
                  min={0}
                  max={60}
                  value={settings.bufferMinutes}
                  onChange={(e) => editSettings({ bufferMinutes: Number(e.target.value) })}
                />
                <Input
                  label="Default capacity / slot"
                  type="number"
                  min={1}
                  max={50}
                  value={settings.defaultCapacityPerSlot}
                  onChange={(e) => editSettings({ defaultCapacityPerSlot: Number(e.target.value) })}
                />
                <Input
                  label="Booking deadline (hrs before)"
                  type="number"
                  min={0}
                  max={168}
                  value={settings.bookingDeadlineHours}
                  onChange={(e) => editSettings({ bookingDeadlineHours: Number(e.target.value) })}
                />
                <Input
                  label="Cancel cutoff (hrs before)"
                  type="number"
                  min={0}
                  max={168}
                  value={settings.cancelCutoffHours}
                  onChange={(e) => editSettings({ cancelCutoffHours: Number(e.target.value) })}
                />
                <Input
                  label="Max active bookings / candidate"
                  type="number"
                  min={1}
                  max={10}
                  value={settings.maxActiveBookingsPerCandidate}
                  onChange={(e) =>
                    editSettings({
                      maxActiveBookingsPerCandidate: Number(e.target.value),
                    })
                  }
                />
              </div>

              {/* Panel Breaks Editor */}
              <div className="rounded-lg border border-border bg-surface-muted/40 p-4">
                <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink">
                  <Coffee className="h-4 w-4 text-amber-600" aria-hidden="true" />
                  <span>Panel break windows (IST)</span>
                </div>
                {settings.defaultBreaks.length === 0 ? (
                  <p className="mb-3 text-xs text-ink-muted">No breaks configured.</p>
                ) : (
                  <ul className="mb-3 space-y-2">
                    {settings.defaultBreaks.map((brk) =>
                      editingBreakId === brk.id ? (
                        <li
                          key={brk.id}
                          data-testid="break-row"
                          aria-label={`Editing ${brk.label}`}
                          className="space-y-2 rounded-lg border border-brand-600/50 bg-surface-elevated px-3 py-2 text-sm"
                          onKeyDown={handleEditBreakKeyDown}
                        >
                          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_8rem]">
                            <Input
                              label="Label"
                              aria-label={`Label for ${brk.label}`}
                              maxLength={BREAK_LABEL_MAX + 20}
                              autoFocus
                              value={breakEdit.label}
                              aria-invalid={editBreakError ? 'true' : undefined}
                              aria-describedby={editBreakError ? `break-edit-error-${brk.id}` : undefined}
                              onChange={(e) => setBreakEdit((d) => ({ ...d, label: e.target.value }))}
                            />
                            <div className="grid grid-cols-2 gap-2 sm:contents">
                              <Input
                                label="Start"
                                aria-label={`Start for ${brk.label}`}
                                type="time"
                                value={breakEdit.start}
                                onChange={(e) => setBreakEdit((d) => ({ ...d, start: e.target.value }))}
                              />
                              <Input
                                label="End"
                                aria-label={`End for ${brk.label}`}
                                type="time"
                                value={breakEdit.end}
                                onChange={(e) => setBreakEdit((d) => ({ ...d, end: e.target.value }))}
                              />
                            </div>
                          </div>
                          {editBreakError && (
                            <p
                              id={`break-edit-error-${brk.id}`}
                              role="alert"
                              className="text-xs font-medium text-red-600 dark:text-red-400"
                            >
                              {editBreakError}
                            </p>
                          )}
                          <div className="flex justify-end gap-2">
                            <Button variant="ghost" size="sm" onClick={handleCancelEditBreak}>
                              Cancel
                            </Button>
                            <Button variant="secondary" size="sm" onClick={handleSaveEditBreak}>
                              Save break
                            </Button>
                          </div>
                        </li>
                      ) : (
                        <li
                          key={brk.id}
                          data-testid="break-row"
                          className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm"
                        >
                          {/* Label and time stack on phones and sit side by side from sm up; the edit
                              and delete buttons never wrap onto their own line. */}
                          <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:gap-2">
                            <span className="break-words font-medium text-ink">{brk.label}</span>
                            <span className="whitespace-nowrap text-xs text-ink-muted">
                              {formatIstMinutesRange(brk.startMinuteIst, brk.endMinuteIst, hourCycle)}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="shrink-0 px-2.5"
                              aria-label={`Edit ${brk.label}`}
                              onClick={() => handleStartEditBreak(brk)}
                            >
                              <Pencil className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="shrink-0 px-2.5"
                              aria-label={`Remove ${brk.label}`}
                              onClick={() => handleRemoveBreak(brk.id)}
                            >
                              <Trash2 className="h-4 w-4 text-red-600 dark:text-red-400" aria-hidden="true" />
                            </Button>
                          </div>
                        </li>
                      ),
                    )}
                  </ul>
                )}
                <div
                  className="grid gap-2 sm:grid-cols-4"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
                      e.preventDefault(); // Enter adds the break instead of saving the whole template
                      handleAddBreak();
                    }
                  }}
                >
                  <Input
                    label="Break label"
                    placeholder="e.g. Afternoon Stretch"
                    maxLength={BREAK_LABEL_MAX + 20}
                    value={newBreakLabel}
                    onChange={(e) => setNewBreakLabel(e.target.value)}
                  />
                  <Input
                    label="Start (IST)"
                    type="time"
                    value={newBreakStart}
                    onChange={(e) => setNewBreakStart(e.target.value)}
                  />
                  <Input
                    label="End (IST)"
                    type="time"
                    value={newBreakEnd}
                    onChange={(e) => setNewBreakEnd(e.target.value)}
                  />
                  <div className="flex items-end">
                    <Button
                      variant="secondary"
                      className="w-full"
                      onClick={handleAddBreak}
                      leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                    >
                      Add break
                    </Button>
                  </div>
                </div>
                {addBreakError && (
                  <p role="alert" className="mt-2 text-xs font-medium text-red-600 dark:text-red-400">
                    {addBreakError}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-3">
                {hasUnsavedChanges && (
                  <p data-testid="unsaved-hint" className="text-xs font-medium text-amber-700 dark:text-amber-300">
                    Unsaved changes. Save the template to apply them.
                  </p>
                )}
                <Button type="submit" isLoading={saving}>
                  Save default template
                </Button>
              </div>
            </form>
          </Card>

          {/* Saturday Slot Timeline */}
          <Card>
            <CardHeader
              title="Saturday slot timeline"
              description="Generate a Saturday from the default template, adjust seat capacity, block/unblock slots, or change the time of any slot nobody has booked."
            />
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <div className="min-w-[220px]">
                <Select
                  label="Select Saturday (IST)"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  options={saturdays.map((d) => ({ value: d, label: saturdayLabel(d) }))}
                />
              </div>
              <Button
                variant="primary"
                isLoading={saving}
                onClick={() => (slots.length > 0 ? setConfirming('regenerate') : handleGenerateFromTemplate(false))}
              >
                {slots.length > 0 ? 'Regenerate unbooked day' : 'Generate from template'}
              </Button>
            </div>

            {slots.length === 0 ? (
              <EmptyState
                title="No slots generated for this Saturday"
                description="Click 'Generate from template' above to create interview slots and built-in panel breaks automatically."
              />
            ) : (
              <div className="space-y-4">
                {slotDays.map((day) => (
                  <section key={day.key} aria-label={day.label} className="space-y-2">
                    <h3 className="text-sm font-semibold text-ink" data-testid="slot-day">
                      {day.label}
                      {(() => {
                        const hint = dayDifferenceHint(day.items[0]!.startUtc, zone);
                        return hint && <span className="ml-2 text-xs font-normal text-ink-muted">{hint}</span>;
                      })()}
                    </h3>
                    {day.items.map((slot) => {
                      const isBreak = slot.slotType === 'BREAK';
                      // Only unbooked, not-yet-started slots and breaks can move; the server re-checks.
                      const canEditTime = slot.bookedCount === 0 && new Date(slot.startUtc).getTime() > Date.now();
                      const editing = editingSlotId === slot.id;
                      const editTimeButton = canEditTime && !editing && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="min-h-[44px]"
                          aria-label={`Edit time for ${slot.label}`}
                          onClick={() => {
                            setSlotEditError(null);
                            setEditingSlotId(slot.id);
                          }}
                          leftIcon={<Pencil className="h-4 w-4" aria-hidden="true" />}
                        >
                          Edit time
                        </Button>
                      );
                      return (
                        <div
                          key={slot.id}
                          className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 ${
                            isBreak
                              ? 'border-transparent bg-surface-muted'
                              : slot.status === 'BLOCKED'
                                ? 'border-border bg-surface-muted/70 opacity-80'
                                : 'border-border bg-surface-elevated'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              {isBreak && <Coffee className="h-4 w-4 text-amber-600" aria-hidden="true" />}
                              <span className="text-sm font-semibold text-ink">{slot.label}</span>
                              <Badge
                                tone={
                                  isBreak
                                    ? 'warning'
                                    : slot.status === 'OPEN'
                                      ? 'success'
                                      : slot.status === 'FULL'
                                        ? 'brand'
                                        : 'neutral'
                                }
                              >
                                {isBreak ? 'Panel break' : humanize(slot.status)}
                              </Badge>
                            </div>
                            <p className="mt-0.5 text-xs text-ink-muted">
                              <span className="font-medium text-ink" data-testid="slot-time">
                                {formatTimeRange(slot.startUtc, slot.endUtc, zone)}
                              </span>
                              {!isBreak && ` · ${slot.durationMin}m (+${slot.bufferMin}m buffer)`}
                            </p>
                          </div>

                          {isBreak && editTimeButton}
                          {!isBreak && (
                            <div className="flex flex-wrap items-center gap-2">
                              <div className="flex items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1 text-xs">
                                <span
                                  className="text-ink-muted"
                                  title={slot.bookedCount > 0 ? "Booked slots can't be moved" : undefined}
                                >
                                  {slot.bookedCount}/{slot.capacity} booked
                                  {slot.bookedCount > 0 && (
                                    <span className="sr-only">. Booked slots can't be moved.</span>
                                  )}
                                </span>
                                <button
                                  type="button"
                                  aria-label={`Decrease capacity for ${slot.label}`}
                                  disabled={slot.capacity <= Math.max(1, slot.bookedCount)}
                                  onClick={() => void handleCapacityDelta(slot, -1)}
                                  className="ml-1 flex h-8 w-8 items-center justify-center rounded font-bold hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  −
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Increase capacity for ${slot.label}`}
                                  onClick={() => void handleCapacityDelta(slot, 1)}
                                  className="flex h-8 w-8 items-center justify-center rounded font-bold hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  +
                                </button>
                              </div>
                              <Button
                                variant="secondary"
                                size="sm"
                                aria-label={`${slot.status === 'BLOCKED' ? 'Unblock' : 'Block'} ${slot.label}`}
                                onClick={() => void handleToggleBlock(slot)}
                              >
                                {slot.status === 'BLOCKED' ? 'Unblock' : 'Block slot'}
                              </Button>
                              {editTimeButton}
                            </div>
                          )}
                          {editing && (
                            <SlotTimeEditor
                              slot={slot}
                              others={slots.filter((o) => o.id !== slot.id)}
                              hourCycle={hourCycle}
                              zone={zone}
                              isSaving={updateSlotMutation.isPending}
                              serverError={slotEditError}
                              onSave={(edit) => handleSaveSlotTime(slot, edit)}
                              onCancel={() => setEditingSlotId(null)}
                            />
                          )}
                        </div>
                      );
                    })}
                  </section>
                ))}
              </div>
            )}
          </Card>
        </>
      )}

      <ConfirmDialog
        open={confirming === 'regenerate'}
        title={`Regenerate ${selectedDate}?`}
        description="Open slots nobody has booked are deleted and rebuilt from the default template. Booked slots are kept."
        confirmLabel="Regenerate slots"
        isLoading={generateSlotsMutation.isPending}
        onConfirm={() => {
          setConfirming(null);
          handleGenerateFromTemplate(true);
        }}
        onCancel={() => setConfirming(null)}
      />
      <ConfirmDialog
        open={confirming === 'close'}
        title="Close bookings?"
        description="Candidates will not be able to book or reschedule until you open bookings again. Existing bookings stay."
        confirmLabel="Close bookings"
        isLoading={updateSettingsMutation.isPending}
        onConfirm={() => {
          setConfirming(null);
          handleToggleBookingsOpen();
        }}
        onCancel={() => setConfirming(null)}
      />
    </div>
  );
}
