import { useEffect, useState, type FormEvent } from 'react';
import { Download } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Stat } from '@/components/ui/Stat';
import { useAuth } from '@/features/auth/AuthContext';
import { humanize } from '@/features/shared/format';
import { PageHeader } from '@/features/shared/PageHeader';
import { useReport, useExport } from '@/hooks/useReports';
import { buildCsv, downloadCsv } from '@/lib/csv';
import { getErrorMessage } from '@/lib/errorMessages';
import { OUTCOME_LABELS } from '@/lib/evaluations';
import { plural } from '@/lib/plural';
import { CANONICAL_TIMEZONE } from '@/lib/timezone';
import type { EvaluationOutcome, ExportKind } from '@/types/domain';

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
  const { token } = useAuth();
  const [range, setRange] = useState(() => ({ fromDateIst: istDate(-30), toDateIst: istDate(30) }));
  const [form, setForm] = useState(range);

  const reportMut = useReport(token);
  const exportMut = useExport(token);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    reportMut.mutate(range);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range]);

  function apply(e: FormEvent) {
    e.preventDefault();
    setNotice(null);
    setRange({ ...form });
  }

  async function exportCsv(kind: ExportKind) {
    setNotice(null);
    try {
      const file = await exportMut.mutateAsync({ ...range, kind });
      downloadCsv(file.filename, buildCsv(file.headers, file.rows));
      setNotice(`${file.filename} downloaded with ${plural(file.rows.length, 'row')}.`);
    } catch {
      // exportMut.error will show
    }
  }

  const report = reportMut.data;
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

      {exportMut.error && <Alert tone="error">{getErrorMessage(exportMut.error)}</Alert>}
      {reportMut.error && !reportMut.isPending && (
        <ErrorState title="Couldn't build the report" error={reportMut.error} onRetry={() => reportMut.mutate(range)} />
      )}
      {notice && <Alert tone="success">{notice}</Alert>}
      {reportMut.isPending && <LoadingState label="Building report..." />}

      {report && !reportMut.isPending && (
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
              rows={Object.entries(report.attendance).map(([k, v]) => [
                k === 'PENDING' ? 'Not marked' : humanize(k),
                v,
              ])}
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
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Name
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">
                      Assigned
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">
                      Completed
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">
                      Scored
                    </th>
                    <th scope="col" className="py-2 text-right font-medium">
                      Average given
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border tabular-nums">
                  {report.interviewers.map((i) => (
                    <tr key={i.interviewerId}>
                      <th scope="row" className="py-2.5 pr-4 font-medium text-ink">
                        {i.name}
                      </th>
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
                  isLoading={exportMut.isPending}
                  disabled={exportMut.isPending}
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
