import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';

async function signIn(email: string) {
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

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
afterAll(() => void vi.useRealTimers());
afterEach(cleanup);

describe('My Profile', () => {
  it('replaces the old Security & RBAC tab in every portal', async () => {
    await signIn('founder@example.com');
    expect(screen.queryByRole('link', { name: /security & rbac/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('link', { name: /my profile/i })[0]!);
    expect(await screen.findByRole('heading', { name: 'My Profile', level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/client-side permissions mirror/i)).not.toBeInTheDocument();
  });

  it('lets a candidate build, validate, save and cancel edits to their profile', async () => {
    await signIn('candidate@example.com');
    fireEvent.click(screen.getAllByRole('link', { name: /my profile/i })[0]!);
    expect(await screen.findByText('Your profile is empty')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Build your profile' }));
    type('Headline', 'Frontend engineer');
    type('Location', 'Pune, India');
    type('Years of experience', '61');
    type('Portfolio', 'http://example.com/me');
    expect(screen.queryByLabelText(/resume/i)).not.toBeInTheDocument();

    // Skills: add, reject a duplicate, change the level, remove.
    type('New skill', 'React');
    fireEvent.change(screen.getByLabelText('Level'), { target: { value: 'EXPERT' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add skill' }));
    type('New skill', 'react');
    fireEvent.click(screen.getByRole('button', { name: 'Add skill' }));
    expect(screen.getByText('"react" is already listed.')).toBeInTheDocument();
    type('New skill', 'SQL');
    fireEvent.click(screen.getByRole('button', { name: 'Add skill' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove SQL' }));
    expect(screen.queryByRole('button', { name: 'Remove SQL' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Level for React')).toHaveValue('EXPERT');

    fireEvent.click(screen.getByRole('button', { name: 'Add experience' }));
    type('Company', 'Acme');
    type('Title', 'Engineer');
    type('Start month', '2022-06');
    type('End month', '2021-01');

    // Client validation mirrors the server limits and blocks the save.
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Please fix the highlighted fields')).toBeInTheDocument();
    expect(screen.getByText('Years of experience must be at most 60.')).toBeInTheDocument();
    expect(screen.getAllByText('Portfolio link must be a full https:// link.').length).toBeGreaterThan(0);
    expect(screen.getByText('End month cannot be before the start month.')).toBeInTheDocument();

    type('Years of experience', '3');
    type('Portfolio', 'https://example.com/me');
    type('End month', '');
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    expect(await screen.findByText('Profile saved.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ananya Verma' })).toBeInTheDocument();
    expect(screen.getByText('Frontend engineer')).toBeInTheDocument();
    const skills = screen.getByRole('list', { name: 'Skills' });
    expect(within(skills).getByText('React')).toBeInTheDocument();
    expect(within(skills).getByText('Expert')).toBeInTheDocument();
    expect(screen.getByText('Engineer · Acme')).toBeInTheDocument();
    expect(screen.getByText(/Jun 2022 – Present/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /portfolio/i })).toHaveAttribute('href', 'https://example.com/me');
    expect(screen.queryByText(/resume/i)).not.toBeInTheDocument();

    // Cancel with unsaved changes asks first; "Keep editing" keeps the draft.
    fireEvent.click(screen.getByRole('button', { name: 'Edit profile' }));
    type('Headline', 'Changed my mind');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const confirm = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Headline')).toHaveValue('Changed my mind');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Discard unsaved changes?' })).getByRole('button', {
        name: 'Discard changes',
      }),
    );
    expect(await screen.findByText('Frontend engineer')).toBeInTheDocument();
    expect(screen.queryByText('Changed my mind')).not.toBeInTheDocument();

    // Cancel without changes needs no confirmation.
    fireEvent.click(screen.getByRole('button', { name: 'Edit profile' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit profile' })).toBeInTheDocument();
  });

  it('shows an assigned candidate’s profile read-only to the interviewer, without the phone number', async () => {
    await signIn('interviewer@example.com');
    fireEvent.click(await screen.findByRole('button', { name: 'View profile of Dev Patel' }));
    const dialog = await screen.findByRole('dialog', { name: 'Profile: Dev Patel' });
    expect(await within(dialog).findByText('Backend engineer moving into distributed systems')).toBeInTheDocument();
    expect(within(dialog).getByText('Go')).toBeInTheDocument();
    expect(within(dialog).queryByText(/\+44/)).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /edit profile/i })).not.toBeInTheDocument();
  });
});
