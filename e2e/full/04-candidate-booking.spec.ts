import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  expectNoHorizontalOverflow,
  openAs,
  saturdayLabel,
  selectOptionContaining,
  shot,
  slotText,
  upcomingSaturdaysIst,
  waitForLoaded,
} from './helpers';

const [, SATURDAY] = upcomingSaturdaysIst(2) as [string, string];
const slot = (page: import('@playwright/test').Page, label: string) =>
  page.getByRole('group', { name: label, exact: true });

test.describe('Candidate booking', () => {
  test('Asha books the single-seat slot, sees it confirmed and downloads the calendar file', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'asha', '/candidate');
    await expect(page.getByRole('heading', { name: 'Welcome, Asha' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'No upcoming interview booked' })).toBeVisible();
    await shot(page, 'candidate-home-empty-1280');
    await page.getByRole('button', { name: 'Browse Saturday slots' }).click();

    await expect(page.getByRole('heading', { name: 'Book a Saturday interview' })).toBeVisible();
    await expect(page.getByRole('tab', { name: saturdayLabel(SATURDAY) })).toHaveAttribute('aria-selected', 'true');
    await waitForLoaded(page);

    // Blocked slot cannot be booked; an open slot shows Available (no seat count for candidates).
    await expect(slot(page, 'Slot 2').getByRole('button')).toBeDisabled();
    await expect(slot(page, 'Slot 2').getByRole('button')).toHaveText('Unavailable');
    await expect(slot(page, 'Slot 1')).toContainText('Available');
    await expect(slot(page, 'Slot 1')).toContainText(slotText(SATURDAY, '09:00').split(' · ')[1]!);

    await slot(page, 'Slot 1').getByRole('button', { name: 'Book slot' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm interview booking' });
    await expect(dialog).toContainText('Slot 1 · 60 minutes');
    await expect(dialog).toContainText(slotText(SATURDAY, '09:00'));
    await expect(dialog).toContainText(`India: ${slotText(SATURDAY, '09:00', 60, 'Asia/Kolkata')} IST`);
    await expect(dialog).toContainText('Fri in Toronto · Sat in India');
    await dialog.getByLabel('Optional topic / prep link').fill('Backend system design');
    await shot(page, 'candidate-book-dialog-1280');
    await dialog.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.getByText(`Interview confirmed for Slot 1 · ${slotText(SATURDAY, '09:00')}.`)).toBeVisible();
    await expect(page.getByText('Your confirmed interview')).toBeVisible();
    await expect(page.getByText('Topic: Backend system design')).toBeVisible();
    // Her own booked slot reads "Your slot", not "Full".
    await expect(slot(page, 'Slot 1').getByRole('button')).toHaveText('Your slot');
    await expect(slot(page, 'Slot 1').getByRole('button')).toBeDisabled();
    await expect(slot(page, 'Slot 1')).not.toContainText('Full');
    // One active booking at a time: other slots are not bookable now.
    await expect(slot(page, 'Slot 3').getByRole('button')).toBeDisabled();
    await expectNoHorizontalOverflow(page, 'candidate booking');
    await shot(page, 'candidate-booked-1280');

    await page.getByRole('link', { name: 'Candidate home' }).click();
    await expect(page.getByText('Upcoming confirmed interview')).toBeVisible();
    await expect(page.getByText('Slot 1 · 60 min')).toBeVisible();
    await expect(page.getByText(slotText(SATURDAY, '09:00'))).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Add to calendar' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(`interview-${SATURDAY}.ics`);
    const ics = readFileSync((await download.path())!, 'utf8');
    expect(ics).toContain('BEGIN:VEVENT');
    expect(ics).toContain(`DTSTART:${SATURDAY.replace(/-/g, '')}T033000Z`); // 9:00 AM IST
    expect(ics).toContain('SUMMARY:Mentorship interview');
    expect(ics).toContain('DESCRIPTION:Topic: Backend system design');
    await shot(page, 'candidate-home-booked-1280');
    await context.close();
  });

  test('a full slot shows as unavailable to other candidates', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'chen', '/candidate/slots');
    await waitForLoaded(page);
    await expect(slot(page, 'Slot 1').getByRole('button')).toHaveText('Full');
    await expect(slot(page, 'Slot 1').getByRole('button')).toBeDisabled();
    await expect(slot(page, 'Slot 1')).toContainText('Full');
    await context.close();
  });

  test('Bilal books, reschedules, cancels, books again and uses the waiting list', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'bilal', '/candidate/slots');
    await waitForLoaded(page);

    await slot(page, 'Slot 3').getByRole('button', { name: 'Book slot' }).click();
    const book = page.getByRole('dialog', { name: 'Confirm interview booking' });
    await book.getByLabel('Optional topic / prep link').fill('Frontend performance');
    await book.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.getByText(/^Interview confirmed for Slot 3 · /)).toBeVisible();

    // Reschedule to Slot 4.
    await page.getByRole('button', { name: 'Reschedule' }).click();
    await expect(page.getByText('Rescheduling mode active')).toBeVisible();
    await expect(slot(page, 'Slot 3').getByRole('button')).toHaveText('Current slot');
    await slot(page, 'Slot 4').getByRole('button', { name: 'Move here' }).click();
    const move = page.getByRole('dialog', { name: 'Confirm reschedule' });
    await move.getByLabel('Reason for rescheduling').fill('Prior work commitment');
    await move.getByRole('button', { name: 'Confirm move' }).click();
    await expect(page.getByText(/^Rescheduled to Slot 4 · /)).toBeVisible();
    await expect(page.getByText('Your confirmed interview')).toBeVisible();
    await expect(page.getByText(/Slot 4 · 60 min/)).toBeVisible();

    // Cancel it.
    await page.getByRole('button', { name: 'Cancel booking' }).click();
    const cancel = page.getByRole('dialog', { name: 'Cancel interview booking' });
    await cancel.getByLabel('Cancellation reason').fill('Schedule conflict');
    await cancel.getByRole('button', { name: 'Cancel booking' }).click();
    await expect(page.getByText('Your booking has been cancelled and the seat released.')).toBeVisible();
    await expect(page.getByText('Your confirmed interview')).toHaveCount(0);

    // History shows both changes.
    await page.getByRole('link', { name: 'History and results' }).click();
    await waitForLoaded(page);
    await expect(page.getByText('Reason: Schedule conflict')).toBeVisible();
    await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
    await expect(page.getByText('Rescheduled', { exact: true })).toBeVisible();
    await shot(page, 'candidate-history-1280');

    // Book again, with a topic a spreadsheet would treat as a formula (checked in the CSV export).
    await page.getByRole('link', { name: 'Book a slot' }).click();
    await waitForLoaded(page);
    await slot(page, 'Slot 3').getByRole('button', { name: 'Book slot' }).click();
    await book.getByLabel('Optional topic / prep link').fill('=1+2');
    await book.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.getByText(/^Interview confirmed for Slot 3 · /)).toBeVisible();

    // Waiting list: join, leave, join again.
    await page.getByRole('link', { name: 'History and results' }).click();
    await page.getByRole('tab', { name: 'Waiting list' }).click();
    await expect(page.getByText('You are not on any waiting list.')).toBeVisible();
    await page.getByLabel('Target Saturday (IST)').selectOption(SATURDAY);
    await page.getByRole('button', { name: 'Join waiting list' }).click();
    await expect(page.getByText(`Joined waitlist for ${SATURDAY} at position #1.`)).toBeVisible();
    await expect(page.getByText(`Saturday, ${SATURDAY} · Queue #1`)).toBeVisible();
    await page.getByRole('button', { name: 'Join waiting list' }).click();
    await expect(page.getByRole('alert')).toHaveText('You are already on the waiting list for this Saturday.');
    await page.getByRole('button', { name: 'Leave' }).click();
    await page
      .getByRole('dialog', { name: 'Leave the waiting list?' })
      .getByRole('button', { name: 'Leave waiting list' })
      .click();
    await expect(page.getByText('Removed from waiting list.')).toBeVisible();
    await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Join waiting list' }).click();
    await expect(page.getByText(new RegExp(`Joined waitlist for ${SATURDAY} at position #\\d+\\.`))).toBeVisible();
    await expect(page.getByRole('button', { name: 'Leave' })).toBeVisible();
    await expectNoHorizontalOverflow(page, 'candidate waitlist');
    await shot(page, 'candidate-waitlist-1280');
    await context.close();
  });

  test('Chen books and requests a slot switch', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'chen', '/candidate/slots');
    await waitForLoaded(page);
    await slot(page, 'Slot 4').getByRole('button', { name: 'Book slot' }).click();
    const book = page.getByRole('dialog', { name: 'Confirm interview booking' });
    await book.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.getByText(/^Interview confirmed for Slot 4 · /)).toBeVisible();

    await page.getByRole('link', { name: 'History and results' }).click();
    await page.getByRole('tab', { name: 'Slot switches' }).click();
    await expect(page.getByText(/^Slot 4 · \w{3}, \w{3} \d{1,2} · /)).toBeVisible();

    await page.getByLabel('Reason').fill('Exam clash in the morning');
    await selectOptionContaining(page.getByLabel('Preferred target slot'), 'Slot 5 · ', '(Available)');
    await page.getByRole('button', { name: 'Submit switch request' }).click();
    await expect(page.getByText('Slot-switch request submitted for review.')).toBeVisible();
    // Both slots are shown as interview times ("Sat, Jan 2 · 8–9 AM EST"), not slot labels.
    await expect(
      page.getByText(new RegExp(String.raw`^\w{3}, \w{3} \d{1,2} · .+ → \w{3}, \w{3} \d{1,2} · .+$`)),
    ).toBeVisible();
    await expect(page.getByText('Pending', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    const withdraw = page.getByRole('dialog', { name: 'Withdraw this switch request?' });
    await expect(withdraw).toContainText('Your current booking stays as it is.');
    await withdraw.getByRole('button', { name: 'Withdraw request' }).click();
    await expect(page.getByText('Slot-switch request cancelled.')).toBeVisible();
    await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();

    // A second request stays pending for the admin to review.
    await selectOptionContaining(page.getByLabel('Preferred target slot'), 'Slot 5 · ', '(Available)');
    await page.getByLabel('Reason').fill('Exam clash in the morning');
    await page.getByRole('button', { name: 'Submit switch request' }).click();
    await expect(page.getByText('Slot-switch request submitted for review.')).toBeVisible();
    await expect(page.getByText('Pending', { exact: true })).toBeVisible();
    await shot(page, 'candidate-switch-1280');

    await page.getByRole('link', { name: 'Candidate home' }).click();
    await expect(page.getByText('Waitlist and switches').locator('..')).toContainText('0 / 1');
    await context.close();
  });
});
