import { useCallback, useState, type FormEvent } from 'react';
import { Download } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Stat } from '@/components/ui/Stat';
import { humanize } from '@/features/shared/format';
import { PageHeader } from '@/features/shared/PageHeader';
import { useAction, useLoad } from '@/features/shared/useApi';
import { buildCsv, downloadCsv } from '@/lib/csv';
import { OUTCOME_LABELS } from '@/lib/evaluations';
import { CANONICAL_TIMEZONE } from '@/lib/timezone';
import { apiClient } from '@/services/apiClient';
import type { EvaluationOutcome, ExportKind } from '@/types/domain';

/** Calendar date in India, offset by whole days. */
function istDate(offsetDays: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: CANONICAL_TIMEZONE }).format(
    new Date(Date.now() + offsetDays * 86_400_000),
  );
}

const EXPORTS: Array<{ kind: ExportKind; label: string }> = [
  { kind: 'bookings', label: 'Bookings' },
  { kind: 'evaluations', label: 'Scorecards' },
  { kind: 'interviewers', label: 'Interviewer activity' },
];

function Breakdown({ title, rows }: { title: string; rows: Array<[string, number]> }) {
  return (
    <Card>
      <CardHeader title={title} />
      <dl className="space-y-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-ink-muted">{label}</dt>
            <dd className="font-medium tabular-nums text-ink">{value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

export function ReportsPage() {
  const [range, setRange] = useState(() => ({ fromDateIst: istDate(-30), toDateIst: istDate(30) }));
  const [form, setForm] = useState(range);
  const load = useCallback((token: string) => ({ report: apiClient.getReport(token, range) }), [range]);
  const { data, error, reload } = useLoad(load);
  const action = useAction();

  function apply(e: FormEvent) {
    e.preventDefault();
    action.clear();
    setRange({ ...form });
  }

  async function exportCsv(kind: ExportKind) {
    const file = await action.run(
      kind,
      (t) => apiClient.exportReport(t, { ...range, kind }),
      (d) => `${d.filename} downloaded with ${d.rows.length} ${d.rows.length === 1 ? 'row' : 'rows'}.`,
    );
    if (file) downloadCsv(file.filename, buildCsv(file.headers, file.rows));
  }

  const report = data?.report;
  const attended = report ? report.attendance.PRESENT + report.attendance.LATE : 0;
  const marked = report ? attended + report.attendance.NO_SHOW + report.attendance.EXCUSED : 0;
  const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '–');

  return (
    <div className="space-y-6">
      <PageHeader title="Reports" description="Interviews by date, with CSV downloads for spreadsheets." />

      <form onSubmit={apply} className="flex flex-wrap items-end gap-3">
        <Input
          label="From"
          type="date"
          required
          value={form.fromDateIst}
          onChange={(e) => setForm({ ...form, fromDateIst: e.target.value })}
        />
        <Input
          label="To"
          type="date"
          required
          value={form.toDateIst}
          onChange={(e) => setForm({ ...form, toDateIst: e.target.value })}
        />
        <Button type="submit" variant="secondary">
          Show range
        </Button>
      </form>

      {action.error && <Alert tone="error">{action.error}</Alert>}
      {action.notice && <Alert tone="success">{action.notice}</Alert>}
      {error && <ErrorState message={error} onRetry={() => void reload()} />}
      {!report && !error && <LoadingState label="Building report..." />}

      {report && !error && (
        <>
          <p className="text-sm text-ink-muted">
            Interviews from {report.fromDateIst} to {report.toDateIst}
          </p>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Bookings made" value={report.totalBookings} />
            <Stat
              label="Seats filled"
              value={percent(report.seatsBooked, report.seatsOffered)}
              note={`${report.seatsBooked} of ${report.seatsOffered}`}
            />
            <Stat label="Attendance" value={percent(attended, marked)} note={`${attended} of ${marked} marked`} />
            <Stat
              label="Average score"
              value={report.averageScore === null ? '–' : `${report.averageScore.toFixed(1)} / 5`}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Breakdown
              title="Booking status"
              rows={Object.entries(report.bookingsByStatus).map(([k, v]) => [humanize(k), v])}
            />
            <Breakdown
              title="Attendance"
              rows={Object.entries(report.attendance).map(([k, v]) => [k === 'PENDING' ? 'Not marked' : humanize(k), v])}
            />
            <Breakdown
              title="Outcomes"
              rows={Object.entries(report.outcomes).map(([k, v]) => [OUTCOME_LABELS[k as EvaluationOutcome], v])}
            />
          </div>

          <Card className="overflow-x-auto">
            <CardHeader title="Interviewer activity" />
            {report.interviewers.length === 0 ? (
              <p className="text-sm text-ink-muted">No interviewers were active in this range.</p>
            ) : (
              <table className="w-full min-w-[520px] text-left text-sm">
                <thead className="border-b border-border text-xs text-ink-muted">
                  <tr>
                    <th scope="col" className="py-2 pr-4 font-medium">Name</th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">Assigned</th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">Completed</th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">Scored</th>
                    <th scope="col" className="py-2 text-right font-medium">Average given</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border tabular-nums">
                  {report.interviewers.map((i) => (
                    <tr key={i.interviewerId}>
                      <th scope="row" className="py-2.5 pr-4 font-medium text-ink">{i.name}</th>
                      <td className="py-2.5 pr-4 text-right">{i.assigned}</td>
                      <td className="py-2.5 pr-4 text-right">{i.completed}</td>
                      <td className="py-2.5 pr-4 text-right">{i.evaluated}</td>
                      <td className="py-2.5 text-right">{i.averageScore?.toFixed(1) ?? '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          <Card>
            <CardHeader
              title="Download CSV"
              description="For the range shown above. Private interviewer notes are never included."
            />
            <div className="flex flex-wrap gap-2">
              {EXPORTS.map((x) => (
                <Button
                  key={x.kind}
                  variant="secondary"
                  isLoading={action.busy === x.kind}
                  disabled={action.busy !== null}
                  leftIcon={<Download className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void exportCsv(x.kind)}
                >
                  {x.label}
                </Button>
              ))}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
