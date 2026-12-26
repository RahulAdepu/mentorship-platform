import { useMemo, useState, type FormEvent } from 'react';
import { CalendarCog, Coffee, Lock, Plus, RefreshCw, Trash2, Unlock } from 'lucide-react';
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
import { getUpcomingSaturdaysIst, isSaturdayIst, parseHHMMToMinutes } from '@/lib/scheduling';
import { getErrorMessage } from '@/lib/errorMessages';
import { plural } from '@/lib/plural';
import {
  IST_ZONE,
  dayDifferenceHint,
  formatDay,
  formatIstMinutesRange,
  formatTimeRange,
  groupByDay,
} from '@/lib/datetime';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { useSettings, useUpdateSettings } from '@/hooks/useSettings';
import { useSlots, useGenerateSlots, useUpdateSlot } from '@/hooks/useSlots';
import type { PanelBreakSetting, PlatformSettings } from '@/types/domain';

const saturdayLabel = (dateIst: string) => formatDay(`${dateIst}T12:00:00+05:30`, IST_ZONE, 'long');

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
          setStatusMsg(data.bookingsOpen ? 'Bookings are now OPEN to candidates.' : 'Bookings are now CLOSED.');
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
    updateSettingsMutation.mutate(
      {
        windowStartHourIst: settings.windowStartHourIst,
        windowEndHourIst: settings.windowEndHourIst,
        defaultDurationMin: settings.defaultDurationMin,
        bufferMinutes: settings.bufferMinutes,
        defaultCapacityPerSlot: settings.defaultCapacityPerSlot,
        cancelCutoffHours: settings.cancelCutoffHours,
        bookingDeadlineHours: settings.bookingDeadlineHours,
        maxActiveBookingsPerCandidate: settings.maxActiveBookingsPerCandidate,
        defaultBreaks: settings.defaultBreaks,
      },
      {
        onSuccess: (data) => {
          setSettingsDraft(data);
          setStatusMsg('Default Saturday template and panel breaks saved.');
        },
        onError: (err) => setError(getErrorMessage(err)),
      },
    );
  }

  function handleAddBreak() {
    if (!settings) return;
    const startMin = parseHHMMToMinutes(newBreakStart);
    const endMin = parseHHMMToMinutes(newBreakEnd);
    if (!newBreakLabel.trim() || startMin === null || endMin === null || endMin <= startMin) {
      setError('Enter a break label and valid IST start/end times (end after start).');
      return;
    }
    const nextBreak: PanelBreakSetting = {
      id: `brk_${Date.now()}`,
      label: newBreakLabel.trim(),
      startMinuteIst: startMin,
      endMinuteIst: endMin,
    };
    setError(null);
    editSettings({
      defaultBreaks: [...settings.defaultBreaks, nextBreak].sort((a, b) => a.startMinuteIst - b.startMinuteIst),
    });
    setNewBreakLabel('');
  }

  function handleRemoveBreak(id: string) {
    if (!settings) return;
    editSettings({
      defaultBreaks: settings.defaultBreaks.filter((b) => b.id !== id),
    });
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
          setStatusMsg(`${slot.label} is now ${data.status}.`);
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

  function handleRefresh() {
    void refetchSettings();
    void refetchSlots();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-ink">Schedule &amp; Slot Controls</h1>
          <p className="mt-1 text-sm text-ink-muted">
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
              variant={settings.bookingsOpen ? 'danger' : 'primary'}
              isLoading={saving}
              onClick={() => (settings.bookingsOpen ? setConfirming('close') : handleToggleBookingsOpen())}
            >
              {settings.bookingsOpen ? 'Close bookings' : 'Open bookings'}
            </Button>
          </Card>

          {/* Default Saturday Template & Panel Breaks */}
          <Card>
            <CardHeader
              title="Default Saturday Template & Panel Breaks"
              description="Customize hours (IST), duration, buffers, and default breaks before generating any Saturday."
              action={<CalendarCog className="h-5 w-5 text-brand-600" aria-hidden="true" />}
            />
            <form onSubmit={handleSaveTemplate} className="space-y-5">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Input
                  label="Start hour (IST, 0–23)"
                  type="number"
                  min={0}
                  max={22}
                  value={settings.windowStartHourIst}
                  onChange={(e) => editSettings({ windowStartHourIst: Number(e.target.value) })}
                />
                <Input
                  label="End hour (IST, 1–24)"
                  type="number"
                  min={1}
                  max={24}
                  value={settings.windowEndHourIst}
                  onChange={(e) => editSettings({ windowEndHourIst: Number(e.target.value) })}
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
                  <span>Panel Break Windows (IST)</span>
                </div>
                {settings.defaultBreaks.length === 0 ? (
                  <p className="mb-3 text-xs text-ink-muted">No breaks configured.</p>
                ) : (
                  <ul className="mb-3 space-y-2">
                    {settings.defaultBreaks.map((brk) => (
                      <li
                        key={brk.id}
                        data-testid="break-row"
                        className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm"
                      >
                        {/* Label and time stack on phones and sit side by side from sm up; the delete
                            button never wraps onto its own line. */}
                        <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:gap-2">
                          <span className="break-words font-medium text-ink">{brk.label}</span>
                          <span className="whitespace-nowrap text-xs text-ink-muted">
                            {formatIstMinutesRange(brk.startMinuteIst, brk.endMinuteIst)}
                          </span>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="shrink-0"
                          aria-label={`Remove ${brk.label}`}
                          onClick={() => handleRemoveBreak(brk.id)}
                        >
                          <Trash2 className="h-4 w-4 text-red-600 dark:text-red-400" aria-hidden="true" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="grid gap-2 sm:grid-cols-4">
                  <Input
                    label="Break label"
                    placeholder="e.g. Afternoon Stretch"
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
              </div>

              <div className="flex justify-end">
                <Button type="submit" isLoading={saving}>
                  Save default template
                </Button>
              </div>
            </form>
          </Card>

          {/* Saturday Slot Timeline */}
          <Card>
            <CardHeader
              title="Saturday Slot Timeline"
              description="Generate a Saturday from the default template, adjust seat capacity, or block/unblock individual slots."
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
                      return (
                        <div
                          key={slot.id}
                          className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 ${
                            isBreak
                              ? 'border-amber-200 bg-amber-50/70 dark:border-amber-900 dark:bg-amber-950/30'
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
                                {isBreak ? 'PANEL BREAK' : slot.status}
                              </Badge>
                            </div>
                            <p className="mt-0.5 text-xs text-ink-muted">
                              <span className="font-medium text-ink" data-testid="slot-time">
                                {formatTimeRange(slot.startUtc, slot.endUtc, zone)}
                              </span>
                              {!isBreak && ` · ${slot.durationMin}m (+${slot.bufferMin}m buffer)`}
                            </p>
                          </div>

                          {!isBreak && (
                            <div className="flex flex-wrap items-center gap-2">
                              <div className="flex items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1 text-xs">
                                <span className="text-ink-muted">
                                  {slot.bookedCount}/{slot.capacity} booked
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
                            </div>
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
