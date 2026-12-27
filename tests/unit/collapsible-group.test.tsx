import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CollapsibleGroup } from '@/components/ui/CollapsibleGroup';
import { defaultOpenKeys } from '@/lib/dateGroups';

describe('defaultOpenKeys', () => {
  const today = '2027-01-02';
  it('opens every current/future group when there are three or fewer', () => {
    expect([...defaultOpenKeys(['2027-01-02', '2027-01-09', '2027-01-16'], today)]).toEqual([
      '2027-01-02',
      '2027-01-09',
      '2027-01-16',
    ]);
  });
  it('opens only the nearest group when there are more than three', () => {
    const keys = ['2027-01-30', '2027-01-09', '2027-01-16', '2027-01-23'];
    expect([...defaultOpenKeys(keys, today)]).toEqual(['2027-01-09']);
  });
  it('keeps past groups collapsed and does not count them', () => {
    const open = defaultOpenKeys(['2026-12-26', '2026-12-19', '2027-01-09'], today);
    expect([...open]).toEqual(['2027-01-09']);
  });
});

describe('CollapsibleGroup', () => {
  it('toggles with aria-expanded and aria-controls', () => {
    render(
      <CollapsibleGroup title="Sat, Jan 2" countLabel="2 bookings">
        <p>Row</p>
      </CollapsibleGroup>,
    );
    const button = screen.getByRole('button', { name: /Sat, Jan 2/ });
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const panel = document.getElementById(button.getAttribute('aria-controls') as string) as HTMLElement;
    expect(panel).toContainElement(screen.getByText('Row'));
    expect(panel.inert).toBe(false);
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(panel.inert).toBe(true);
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
  });

  it('starts closed when defaultOpen is false', () => {
    render(
      <CollapsibleGroup title="Sat, Dec 19" defaultOpen={false}>
        <p>Row</p>
      </CollapsibleGroup>,
    );
    expect(screen.getByRole('button', { name: /Sat, Dec 19/ })).toHaveAttribute('aria-expanded', 'false');
  });
});
