import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';

/** The app's local backend lives for the whole file, so people can hand work to each other. */
async function signIn(email: string) {
  cleanup();
  sessionStorage.clear();
  window.location.hash = '#/login';
  render(<App />);
  vi.setSystemTime(Date.now() + 10_000); // past the resend cooldown
  fireEvent.change(await screen.findByLabelText(/email address/i), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: /send verification code/i }));
  const preview = await screen.findByText(/local dev otp preview/i);
  const code = /\b\d{6}\b/.exec(preview.parentElement!.textContent!)![0];
  fireEvent.change(screen.getByLabelText(/6-digit verification code/i), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: /verify & sign in/i }));
  await screen.findAllByRole('link', { name: /my profile/i });
}

const goTo = (path: string) => {
  window.location.hash = `#${path}`;
};
const slot = async (label: string) => within(await screen.findByRole('group', { name: label }));
const openSwitchTab = async () => fireEvent.click(await screen.findByRole('tab', { name: /slot switches/i }));

async function book(label: string) {
  goTo('/candidate/slots');
  fireEvent.click((await slot(label)).getByRole('button', { name: 'Book slot' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirm booking' }));
  await screen.findByText(new RegExp(`^Interview confirmed for ${label} `));
}

async function askToSwap(label: string, holder: string, note: string) {
  goTo('/candidate/slots');
  fireEvent.click((await slot(label)).getByRole('button', { name: 'Request swap' }));
  const dialog = within(screen.getByRole('dialog', { name: `Ask ${holder} to swap` }));
  const field = dialog.getByLabelText('Note');
  expect(field).toBeRequired();
  expect(field).toHaveAttribute('minlength', '3');
  expect(field).toHaveAttribute('maxlength', '300');
  fireEvent.change(field, { target: { value: note } });
  fireEvent.click(dialog.getByRole('button', { name: 'Send request' }));
}

beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
afterAll(() => void vi.useRealTimers());
afterEach(() => vi.restoreAllMocks());

describe('Slot swap screens', () => {
  it('asks the holder of a booked slot to swap, once', async () => {
    await signIn('dev.patel@example.com');
    await book('Slot 1');

    await signIn('candidate@example.com');
    goTo('/candidate/slots');
    // Without an active booking there is nothing to swap.
    expect((await slot('Slot 1')).getByText('Booked by @dev_patel')).toBeInTheDocument();
    expect((await slot('Slot 1')).queryByRole('button', { name: 'Request swap' })).not.toBeInTheDocument();
    await book('Slot 3');

    // A note that is only spaces passes the browser check but not the server: shown in the dialog.
    await askToSwap('Slot 1', '@dev_patel', '    ');
    const dialog = screen.getByRole('dialog', { name: 'Ask @dev_patel to swap' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Provide a brief reason');
    fireEvent.change(within(dialog).getByLabelText('Note'), { target: { value: 'Exam clash that morning' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send request' }));

    expect(await screen.findByText('Swap request sent to @dev_patel.')).toBeInTheDocument();
    expect(await (await slot('Slot 1')).findByRole('button', { name: 'Request pending' })).toBeDisabled();

    goTo('/candidate/history');
    await openSwitchTab();
    expect(await screen.findByText('Swap with @dev_patel')).toBeInTheDocument();
    expect(screen.getByText(/an admin can arrange/i)).toBeInTheDocument();
  });

  it('shows the admin the swap read-only', async () => {
    await signIn('founder@example.com');
    goTo('/admin/bookings?tab=switches');
    expect(
      await screen.findByText('Swap between Ananya Verma (@ananya_v) and Dev Patel (@dev_patel)'),
    ).toBeInTheDocument();
  });

  it('lets the holder accept from their home page, and both slots move', async () => {
    await signIn('dev.patel@example.com');
    // Both slots are shown as interview times ("Sat, Jan 2 · 8–9 AM EST"), not slot labels.
    const card = await screen.findByText(/^@ananya_v wants to swap: your \w{3}, .+ · .+ for their \w{3}, .+ · .+$/);
    expect(card.textContent).not.toMatch(/Slot \d/);
    expect(screen.getByText('Note: Exam clash that morning')).toBeInTheDocument();
    fireEvent.click(within(card.closest('li')!).getByRole('button', { name: 'Accept swap with @ananya_v' }));
    const confirm = screen.getByRole('dialog', { name: 'Accept this swap?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Accept swap' }));
    expect(await screen.findByText('Swap accepted. Your interview has moved.')).toBeInTheDocument();
    expect(screen.queryByText(/wants to swap/)).not.toBeInTheDocument();

    goTo('/candidate/slots');
    expect((await slot('Slot 3')).getByRole('button', { name: 'Your slot' })).toBeDisabled();
    expect((await slot('Slot 1')).getByText('Booked by @ananya_v')).toBeInTheDocument();
  });

  it('lets the holder decline from the Slot switches tab', async () => {
    await signIn('dev.patel@example.com');
    await askToSwap('Slot 1', '@ananya_v', 'Changed my mind');
    await screen.findByText('Swap request sent to @ananya_v.');

    await signIn('candidate@example.com');
    goTo('/candidate/history');
    await openSwitchTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Decline swap with @dev_patel' }));
    const confirm = screen.getByRole('dialog', { name: 'Decline this swap?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Decline swap' }));
    expect(await screen.findByText('Swap declined. Your booking stays as it is.')).toBeInTheDocument();
    expect(screen.queryByText(/wants to swap/)).not.toBeInTheDocument();
  });

  it('lets an admin approve a different-slot request into another free slot', async () => {
    // Ananya asks an admin for Slot 4.
    await signIn('candidate@example.com');
    goTo('/candidate/history');
    await openSwitchTab();
    fireEvent.change(await screen.findByLabelText('Preferred target slot'), {
      target: {
        value: within(screen.getByLabelText('Preferred target slot'))
          .getAllByRole('option')
          .find((o) => /^Slot 4 · .*Available/.test(o.textContent!))!
          .getAttribute('value'),
      },
    });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Travelling that morning' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit switch request' }));
    expect(await screen.findByText('Admin request')).toBeInTheDocument();

    await signIn('founder@example.com');
    goTo('/admin/bookings?tab=switches');
    expect(await screen.findByText('Ananya Verma (@ananya_v)')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    // Only the admin request can be reviewed; the swaps have no buttons.
    const dialog = within(screen.getByRole('dialog', { name: 'Approve switch request' }));
    const select = dialog.getByLabelText('Move to') as HTMLSelectElement;
    expect(select.selectedOptions[0]!.textContent).toMatch(/Slot 4$/);
    const options = within(select).getAllByRole('option');
    expect(options.some((o) => /Slot [13]$/.test(o.textContent!))).toBe(false); // taken
    const other = options.find((o) => /Slot 5$/.test(o.textContent!))!;
    fireEvent.change(select, { target: { value: other.getAttribute('value') } });
    fireEvent.click(dialog.getByRole('button', { name: 'Approve and move' }));
    expect(await screen.findByText('Approved. The booking has moved to the new slot.')).toBeInTheDocument();

    await signIn('candidate@example.com');
    goTo('/candidate/slots');
    expect((await slot('Slot 5')).getByRole('button', { name: 'Your slot' })).toBeDisabled();
  });
});
