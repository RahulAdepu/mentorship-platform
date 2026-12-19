import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '@/app/App';

describe('Phase 2 — Users & RBAC Portal UI Flow', () => {
  it('allows Founder to sign in, open Users & RBAC, and open the Invite modal', async () => {
    window.location.hash = '#/login';
    render(<App />);

    const emailInput = await screen.findByLabelText(/email address/i);
    fireEvent.change(emailInput, { target: { value: 'founder@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /send verification code/i }));

    // Read dev preview OTP code shown by LocalDevAdapter
    const previewAlert = await screen.findByText(/local dev otp preview/i);
    const codeMatch = previewAlert.parentElement?.textContent?.match(/\b\d{6}\b/);
    expect(codeMatch).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/6-digit verification code/i), {
      target: { value: codeMatch![0] },
    });
    fireEvent.click(screen.getByRole('button', { name: /verify & sign in/i }));

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /admin & operations portal/i }),
      ).toBeInTheDocument();
    });

    // Navigate to Users & RBAC
    const usersLinks = screen.getAllByRole('link', { name: /users & rbac/i });
    fireEvent.click(usersLinks[0]!);

    expect(
      await screen.findByRole('heading', { name: /users & rbac management/i }),
    ).toBeInTheDocument();

    // Wait for seeded users to render
    expect(await screen.findAllByText(/priya nair/i)).not.toHaveLength(0);

    // Open Invite modal
    fireEvent.click(screen.getByRole('button', { name: /invite user/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send invite/i })).toBeInTheDocument();
  });
});
