import { expect, test, type Page } from '@playwright/test';
import {
  expectNoHorizontalOverflow,
  openAs,
  selectOptionContaining,
  shot,
  slotText,
  upcomingSaturdaysIst,
  waitForLoaded,
} from './helpers';

const [, SATURDAY] = upcomingSaturdaysIst(2) as [string, string];
const bookingCard = (page: Page, name: string) =>
  page
    .getByRole('main')
    .locator('div')
    .filter({ has: page.getByText(name, { exact: true }) })
    .filter({
      has: page.getByRole('button', { name: 'Cancel', exact: true }),
    });

test.describe('Admin bookings', () => {
  test('assign interviewers, book for a candidate and cancel it', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/bookings');
    await expect(page.getByRole('heading', { name: 'Bookings', exact: true })).toBeVisible();
    await waitForLoaded(page);
    await expect(page.getByRole('tab', { name: /Bookings/ })).toContainText('3');
    for (const name of ['Asha Candidate', 'Bilal Candidate', 'Chen Candidate'])
      await expect(page.getByText(name, { exact: true })).toBeVisible();
    await expect(page.getByText(/[AP]M( \(\+1\))? · Slot 1$/).first()).toBeVisible();

    await page.getByLabel('Interviewer for Asha Candidate').selectOption({ label: 'Ivan Interviewer' });
    await expect(page.getByText('Interviewer assigned.')).toBeVisible();
    await page.getByLabel('Interviewer for Bilal Candidate').selectOption({ label: 'Ivan Interviewer' });
    await expect(page.getByText('Interviewer assigned.')).toBeVisible();
    await expect(page.getByLabel('Interviewer for Bilal Candidate')).toHaveValue(/usr_/);
    // Founders are not interviewers by default (docs/INTERVIEWER_ASSIGNMENT.md).
    const options = await page.getByLabel('Interviewer for Chen Candidate').locator('option').allTextContents();
    expect(options.some((o) => o.startsWith('Ivan Interviewer'))).toBe(true);
    expect(options.join('|')).not.toMatch(/Farah Founder|Cora Cofounder/);

    // Booking the same candidate twice is refused with a readable message in the dialog.
    // (Tried before Dora is booked: with one seat per slot, hers is the last free one.)
    await page.getByRole('button', { name: 'Book for a candidate' }).click();
    const dialog = page.getByRole('dialog', { name: 'Book for a candidate' });
    await dialog.getByLabel('Candidate').selectOption({ label: 'Asha Candidate (asha@e2e.test)' });
    await dialog.getByLabel('Slot').selectOption({ index: 1 });
    await dialog.getByRole('button', { name: 'Book interview' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('This candidate already has an active booking.');
    await dialog.getByRole('button', { name: 'Go back' }).click();

    // Book on Dora's behalf (she never booked herself).
    await page.getByRole('button', { name: 'Book for a candidate' }).click();
    await dialog.getByLabel('Candidate').selectOption({ label: 'Dora Candidate (dora@e2e.test)' });
    // 6:15 PM IST, shown in Toronto time.
    await selectOptionContaining(dialog.getByLabel('Slot'), slotText(SATURDAY, '18:15'));
    await dialog.getByLabel('Topic (optional)').fill('Booked by admin');
    await shot(page, 'admin-manual-booking-1280');
    await dialog.getByRole('button', { name: 'Book interview' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Interview booked.')).toBeVisible();
    await expect(page.getByText('Dora Candidate', { exact: true })).toBeVisible();

    // Cancel Dora's booking with a reason.
    await bookingCard(page, 'Dora Candidate').last().getByRole('button', { name: 'Cancel' }).click();
    const cancel = page.getByRole('dialog', { name: "Cancel Dora Candidate's interview?" });
    await cancel.getByLabel('Reason').fill('Candidate withdrew');
    await cancel.getByRole('button', { name: 'Cancel interview' }).click();
    await expect(page.getByText('Booking cancelled.')).toBeVisible();
    await page.getByLabel('Show').selectOption('CANCELLED');
    await expect(page.getByText('Reason: Candidate withdrew')).toBeVisible();
    await page.getByLabel('Show').selectOption('UPCOMING');

    await expectNoHorizontalOverflow(page, 'admin bookings');
    await shot(page, 'admin-bookings-1280');
    await context.close();
  });

  test('waiting list: offer a seat and remove the entry', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/bookings?tab=waitlist');
    await waitForLoaded(page);
    await expect(page.getByRole('tab', { name: /Waiting list/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('Bilal Candidate', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(new RegExp(`${SATURDAY} · number 1 in line`))).toBeVisible();
    await page.getByRole('button', { name: 'Offer a seat' }).click();
    await expect(page.getByText('Seat offered. The candidate has 24 hours to book.')).toBeVisible();
    await expect(page.getByText('Offered', { exact: true })).toBeVisible();
    await expect(page.getByText(/^Offer ends \w{3}, \w{3} \d{1,2}, \d{1,2}(:\d{2})? [AP]M$/)).toBeVisible();
    await shot(page, 'admin-waitlist-1280');
    await page.getByRole('button', { name: 'Remove' }).click();
    await page
      .getByRole('dialog', { name: /Remove .* from the waiting list\?/ })
      .getByRole('button', { name: 'Remove from list' })
      .click();
    await expect(page.getByText('Removed from the waiting list.')).toBeVisible();
    await expect(page.getByText('Offered', { exact: true })).toHaveCount(0);
    await context.close();
  });

  test('switch requests: reject one, approve the next', async ({ browser }) => {
    const admin = await openAs(browser, 'founder', '/admin/bookings?tab=switches');
    const page = admin.page;
    await waitForLoaded(page);
    await expect(
      page.getByText(new RegExp(String.raw`^\w{3}, \w{3} \d{1,2} · .+ → \w{3}, \w{3} \d{1,2} · .+$`)).last(),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Reject' }).click();
    const reject = page.getByRole('dialog', { name: 'Reject switch request' });
    await reject.getByLabel('Reason').fill('Slot 5 is reserved for panel calibration');
    await reject.getByRole('button', { name: 'Reject request' }).click();
    await expect(page.getByText('Request rejected. The original booking stands.')).toBeVisible();
    await expect(page.getByText('Our note: Slot 5 is reserved for panel calibration')).toBeVisible();

    // Chen sees the rejection and asks again.
    const chen = await openAs(browser, 'chen', '/candidate/history');
    await chen.page.getByRole('tab', { name: 'Slot switches' }).click();
    await expect(chen.page.getByText('Rejected', { exact: true })).toBeVisible();
    await selectOptionContaining(chen.page.getByLabel('Preferred target slot'), 'Slot 5 · ', '(Available)');
    await chen.page.getByLabel('Reason').fill('Exam clash, any later slot works');
    await chen.page.getByRole('button', { name: 'Submit switch request' }).click();
    await expect(chen.page.getByText('Slot-switch request submitted for review.')).toBeVisible();

    await page.reload();
    await waitForLoaded(page);
    await page.getByRole('button', { name: 'Approve' }).click();
    const approve = page.getByRole('dialog', { name: 'Approve switch request' });
    await expect(approve.getByLabel('Move to').locator('option:checked')).toContainText('Slot 5');
    await approve.getByRole('button', { name: 'Approve and move' }).click();
    await expect(page.getByText('Approved. The booking has moved to the new slot.')).toBeVisible();
    await expect(page.getByText('Approved', { exact: true })).toBeVisible();
    await shot(page, 'admin-switches-1280');

    await chen.page.goto('/#/candidate/slots');
    await chen.page.reload(); // a later visit; cached data within the 30s stale window is not refetched on navigation
    await expect(chen.page.getByText(/Slot 5 · 60 min/)).toBeVisible();
    await admin.context.close();
    await chen.context.close();
  });

  test('admin dashboard summarises what needs attention', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin');
    await expect(page.getByRole('heading', { name: 'Admin and operations portal' })).toBeVisible();
    await expect(page.getByText('Upcoming interviews').locator('..')).toContainText('3');
    await expect(page.getByText('1 upcoming interview without an interviewer')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Next interviews' })).toBeVisible();
    await expect(page.getByText(/[AP]M( \(\+1\))? · Ivan Interviewer/).first()).toBeVisible();
    await page.getByRole('link', { name: /without an interviewer/ }).click();
    await expect(page).toHaveURL(/#\/admin\/bookings$/);
    await shot(page, 'admin-dashboard-1280');
    await context.close();
  });
});
