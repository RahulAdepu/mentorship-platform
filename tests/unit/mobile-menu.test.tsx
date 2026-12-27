import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({
    token: 't',
    logout: vi.fn(),
    user: { id: 'u1', fullName: 'Asha Rao', email: 'asha@example.com', role: 'FOUNDER' },
  }),
}));
vi.mock('@/hooks/useSettings', () => ({ useSettings: () => ({ data: { foundersCanInterview: false } }) }));
vi.mock('@/hooks/useAccessRequests', () => ({ useAccessRequestSummary: () => ({ data: { pending: 0 } }) }));
vi.mock('@/components/layout/ZoneBar', () => ({ ZoneBar: () => null }));
vi.mock('@/components/layout/DemoBanner', () => ({ DemoBanner: () => null }));
vi.mock('@/components/layout/SiteFooter', () => ({ SiteFooter: () => null }));

import { AppShell } from '@/components/layout/AppShell';

function renderShell() {
  return render(
    <MemoryRouter initialEntries={['/admin']}>
      <Routes>
        <Route path="*" element={<AppShell>page body</AppShell>} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  document.body.style.overflow = '';
});

describe('mobile menu overlay', () => {
  it('opens as a modal panel over the page and locks page scroll', () => {
    renderShell();
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
    const dialog = screen.getByRole('dialog', { name: 'Navigation' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('navigation', { name: 'Mobile menu' })).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('hidden');
    expect(screen.getByRole('button', { name: 'Close navigation menu' })).toHaveFocus();
  });

  it('closes with the close button and gives focus back to the menu button', async () => {
    renderShell();
    const open = screen.getByRole('button', { name: 'Open navigation menu' });
    fireEvent.click(open);
    fireEvent.click(screen.getByRole('button', { name: 'Close navigation menu' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.body.style.overflow).toBe('');
    expect(open).toHaveFocus();
  });

  it('closes on Escape', async () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('closes when the dimmed backdrop is tapped', async () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
    const backdrop = screen.getByRole('dialog').previousElementSibling as HTMLElement;
    fireEvent.click(backdrop);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('closes after picking a page', async () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
    const nav = screen.getByRole('navigation', { name: 'Mobile menu' });
    const link = nav.querySelectorAll('a')[1] as HTMLAnchorElement;
    fireEvent.click(link);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('slides out before it is removed', async () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close navigation menu' }));
    // Still on screen for the slide-out, playing the exit animation and ignoring taps.
    const dialog = screen.getByRole('dialog', { name: 'Navigation' });
    expect(dialog.className).toContain('slide-out-to-right');
    expect(dialog.parentElement?.className).toContain('pointer-events-none');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('closes at once when the device asks for reduced motion', () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q.includes('reduce'),
      media: q,
    })) as unknown as typeof window.matchMedia;
    try {
      renderShell();
      fireEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
      fireEvent.click(screen.getByRole('button', { name: 'Close navigation menu' }));
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      window.matchMedia = original;
    }
  });
});
