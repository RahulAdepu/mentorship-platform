import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';
import { buildIcs } from '@/lib/ics';

/** The app's local backend lives for the whole file, so people can hand work to each other. */
async function signIn(email: string) {
  sessionStorage.clear();
  window.location.hash = '#/login';
  render(<App />);
  await completeLogin(email);
}

/** Runs the OTP login form that is currently on screen. */
async function completeLogin(email: string) {
  vi.setSystemTime(Date.now() + 10_000); // past the resend cooldown
  fireEvent.change(await screen.findByLabelText(/email address/i), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: /send verification code/i }));
  const preview = await screen.findByText(/local dev otp preview/i);
  const code = /\b\d{6}\b/.exec(preview.parentElement!.textContent!)![0];
  fireEvent.change(screen.getByLabelText(/6-digit verification code/i), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: /verify & sign in/i }));
  await screen.findAllByRole('link', { name: /my profile/i });
}

const go = (name: RegExp) => fireEvent.click(screen.getAllByRole('link', { name })[0]!);
// Radix tabs activate on mousedown, which fireEvent.click alone doesn't send.
const openTab = (name: RegExp) => {
  const tab = screen.getByRole('tab', { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
};

beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
afterAll(() => void vi.useRealTimers());
afterEach(cleanup);

describe('Portals', () => {
  it('lets an interviewer score an interview and an admin publish it', async () => {
    await signIn('interviewer@example.com');
    expect(await screen.findByRole('heading', { name: 'My schedule' })).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText('Attendance for Dev Patel'), { target: { value: 'LATE' } });
    expect(await screen.findByText('Attendance saved for Dev Patel.')).toBeInTheDocument();

    // The schedule links straight into the open scorecard.
    const row = screen.getByText('Dev Patel').closest('.bg-card') as HTMLElement;
    fireEvent.click(within(row).getByRole('link', { name: /scorecard/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Scorecard: Dev Patel' });
    for (const group of within(dialog).getAllByRole('group')) {
      fireEvent.click(within(group).getByRole('radio', { name: '4' }));
    }
    fireEvent.change(within(dialog).getByLabelText('Outcome'), { target: { value: 'YES' } });
    fireEvent.change(within(dialog).getByLabelText('Feedback for the candidate'), {
      target: { value: 'Good structure. Work on trade-offs.' },
    });
    fireEvent.change(within(dialog).getByLabelText('Private notes'), { target: { value: 'STAFF-ONLY' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save scorecard' }));
    expect(await screen.findByText(/scorecard saved for dev patel/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publish to candidate' })).not.toBeInTheDocument();
    cleanup();

    await signIn('founder@example.com');
    go(/evaluations/i);
    const name = await screen.findByText('Dev Patel');
    fireEvent.click(
      within(name.closest('.bg-card') as HTMLElement).getByRole('button', { name: 'Publish to candidate' }),
    );
    expect(await screen.findByText('Published to Dev Patel.')).toBeInTheDocument();
    cleanup();

    await signIn('dev.patel@example.com');
    expect(await screen.findByText('Good structure. Work on trade-offs.')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('STAFF-ONLY');
  });

  it("doesn't show the previous person's data after sign-out on the same browser", async () => {
    await signIn('dev.patel@example.com');
    expect(await screen.findByText('Good structure. Work on trade-offs.')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Sign out' })[0]!);
    await completeLogin('candidate@example.com');
    expect(screen.queryByText('Good structure. Work on trade-offs.')).not.toBeInTheDocument();
    expect(screen.queryByText(/dev patel/i)).not.toBeInTheDocument();
  });

  it('lets an admin book a candidate and assign an interviewer', async () => {
    await signIn('cofounder@example.com');
    go(/^bookings$/i);
    const open = await screen.findByRole('button', { name: 'Book for a candidate' });
    await screen.findByRole('tab', { name: /waiting list/i });
    fireEvent.click(open);
    const dialog = screen.getByRole('dialog');
    const choose = (label: string, match: RegExp) => {
      const select = within(dialog).getByLabelText(label);
      const option = within(select)
        .getAllByRole('option')
        .find((o) => match.test(o.textContent!))!;
      fireEvent.change(select, { target: { value: option.getAttribute('value') } });
    };
    choose('Candidate', /Ananya Verma/);
    choose('Slot', /left\)/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Book interview' }));
    expect(await screen.findByText('Interview booked.')).toBeInTheDocument();

    const picker = await screen.findByLabelText('Interviewer for Ananya Verma');
    fireEvent.change(picker, { target: { value: 'usr_interviewer_01' } });
    expect(await screen.findByText('Interviewer assigned.')).toBeInTheDocument();
  });

  it('opens every admin page, and is honest that local mode sends nothing', async () => {
    await signIn('founder@example.com');
    expect(await screen.findByText('Needs attention')).toBeInTheDocument();

    go(/settings/i);
    expect(await screen.findByDisplayValue('Problem Solving & Approach')).toBeInTheDocument();
    go(/reports/i);
    expect(await screen.findByText('Interviewer activity', { selector: 'h2' })).toBeInTheDocument();

    go(/tech ops/i);
    fireEvent.click(await screen.findByRole('button', { name: 'New change request' }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Fix reminders' } });
    fireEvent.change(screen.getByLabelText('What should change, and why?'), { target: { value: 'They arrive late' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Move to triaged' }));
    expect(await screen.findByText('Moved to triaged.')).toBeInTheDocument();

    openTab(/notifications/i);
    fireEvent.click(screen.getByRole('button', { name: 'Deliver now' }));
    expect(await screen.findByText(/never sends email or calendar events/i)).toBeInTheDocument();
    openTab(/audit trail/i);
    expect(await screen.findByText('P2 Fix reminders')).toBeInTheDocument();
    expect(screen.getAllByText('High').length).toBeGreaterThan(0);
  });

  it('keeps candidates out of staff pages', async () => {
    await signIn('candidate@example.com');
    for (const path of ['/admin/bookings', '/interviewer/evaluations', '/ops', '/reports', '/admin/settings']) {
      window.location.hash = `#${path}`;
      expect(await screen.findByText('Access restricted')).toBeInTheDocument();
    }
  });
});

describe('Calendar files', () => {
  it('escapes text and folds long lines', () => {
    const ics = buildIcs({
      uid: 'bkg_1',
      title: 'Interview: Ana, Ben; C',
      startUtc: '2027-01-09T03:30:00.000Z',
      endUtc: '2027-01-09T04:30:00.000Z',
      description: `Line one\nBEGIN:VEVENT ${'é'.repeat(80)}`,
    });
    expect(ics).toContain('DTSTART:20270109T033000Z\r\n');
    expect(ics).toContain('SUMMARY:Interview: Ana\\, Ben\\; C\r\n');
    expect(ics.match(/^BEGIN:VEVENT/gm)).toHaveLength(1);
    for (const line of ics.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  });
});
