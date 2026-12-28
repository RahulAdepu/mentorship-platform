import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';
import { AuthProvider } from '@/features/auth/AuthContext';
import { UsernameForm } from '@/features/profile/UsernameForm';
import { USERNAME_RULES_TEXT, usernameChangeableAt, usernameTooSoonMessage } from '../../shared/username';

/** The app's local backend lives for the whole file, so a chosen name stays chosen. */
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
}

const gate = () => screen.findByRole('heading', { name: 'Choose your username', level: 1 });
const nav = () => screen.queryAllByRole('link', { name: /my profile/i });
const username = () => screen.getByRole('textbox', { name: 'Username' });
const typeName = (value: string) => fireEvent.change(username(), { target: { value } });

beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
afterAll(() => void vi.useRealTimers());
afterEach(cleanup);

describe('Choose your username gate', () => {
  it('is all a candidate without a username sees, on every page, with sign-out', async () => {
    await signIn('kavya.rao@example.com');
    expect(await gate()).toBeInTheDocument();
    expect(nav()).toHaveLength(0);
    for (const path of ['/candidate/slots', '/profile', '/candidate/history']) {
      window.location.hash = `#${path}`;
      expect(await gate()).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Book slot' })).not.toBeInTheDocument();
      expect(nav()).toHaveLength(0);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByLabelText(/email address/i)).toBeInTheDocument();
  });

  it('offers six DevOps-style ideas, three with the first name; a tap fills the field; More ideas reshuffles', async () => {
    await signIn('kavya.rao@example.com');
    await gate();
    const group = await screen.findByRole('group', { name: 'Ideas: tap one to use it, or type your own' });
    const chips = () => within(group).getAllByRole('button');
    expect(chips()).toHaveLength(6);
    const first = chips().map((b) => b.textContent!);
    expect(first.slice(0, 3).every((t) => t.includes('kavya'))).toBe(true);
    for (const t of first) expect(t).toMatch(/^@[a-z][a-z0-9_]{2,14}$/);

    fireEvent.click(chips()[1]!);
    expect(username()).toHaveValue(first[1]!.slice(1));
    expect(chips()[1]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    const before = new Set(first);
    for (let i = 0; i < 3 && chips().every((b) => before.has(b.textContent!)); i++) {
      fireEvent.click(screen.getByRole('button', { name: 'More ideas' }));
      await vi.waitFor(() => expect(chips().some((b) => !before.has(b.textContent!))).toBe(true));
    }
    expect(chips()).toHaveLength(6);
    // The picked idea stays in the field while new ideas appear.
    expect(username()).toHaveValue(first[1]!.slice(1));
  });

  it('hints the format, shows server errors, then lands on the candidate home', async () => {
    await signIn('kavya.rao@example.com');
    await gate();
    expect(screen.getByText(USERNAME_RULES_TEXT)).toBeInTheDocument();
    expect(screen.getByText(/After this, you can change it once every 30 days\./)).toBeInTheDocument();

    typeName('1kavya');
    expect(screen.getByRole('alert')).toHaveTextContent('Usernames must start with a letter.');

    typeName('Ananya_V');
    fireEvent.click(screen.getByRole('button', { name: 'Save username' }));
    expect(await screen.findByText('That username is taken.')).toBeInTheDocument();

    typeName('kavya_r');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save username' }));
    expect((await screen.findAllByRole('link', { name: /my profile/i })).length).toBeGreaterThan(0);
    expect(window.location.hash).toBe('#/candidate');
  });

  it('never gates staff', async () => {
    await signIn('founder@example.com');
    expect((await screen.findAllByRole('link', { name: /my profile/i })).length).toBeGreaterThan(0);
    expect(screen.queryByText('Choose your username')).not.toBeInTheDocument();
    fireEvent.click(nav()[0]!);
    await screen.findByRole('heading', { name: 'My profile', level: 1 });
    expect(screen.queryByRole('form', { name: 'Username' })).not.toBeInTheDocument();
  });
});

describe('a reserved name already held', () => {
  it('shows no error until the field differs, and allows recasing', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <UsernameForm current="mentor" submitLabel="Change username" onSaved={() => {}} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    typeName('Mentor');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    typeName('support');
    expect(screen.getByRole('alert')).toHaveTextContent('That username is reserved. Choose another.');
  });
});

describe('My profile username', () => {
  it('shows @username, changes it once, then refuses another change with the date', async () => {
    await signIn('candidate@example.com');
    await screen.findAllByRole('link', { name: /my profile/i });
    fireEvent.click(nav()[0]!);
    const form = within(await screen.findByRole('form', { name: 'Username' }));
    expect(screen.getByText('@ananya_v')).toBeInTheDocument();
    expect(screen.getByText('You can change it once every 30 days.')).toBeInTheDocument();

    typeName('ananya_new');
    fireEvent.click(form.getByRole('button', { name: 'Change username' }));
    expect(await screen.findByText('@ananya_new')).toBeInTheDocument();

    const until = usernameChangeableAt(new Date().toISOString())!;
    expect(screen.getByText(usernameTooSoonMessage(until))).toBeInTheDocument();
    expect(username()).toBeDisabled();
    expect(form.getByRole('button', { name: 'Change username' })).toBeDisabled();
  });
});
