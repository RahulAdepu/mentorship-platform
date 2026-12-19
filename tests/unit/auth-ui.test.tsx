import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '@/app/App';

describe('Phase 1 — App Shell & Auth Entry', () => {
  it('redirects unauthenticated users to the Email OTP login screen with Dev Banner', async () => {
    window.location.hash = '#/';
    render(<App />);

    expect(
      await screen.findByRole('heading', { name: /mentorship interview platform/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/local dev adapter active/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send verification code/i })).toBeInTheDocument();
  });
});
