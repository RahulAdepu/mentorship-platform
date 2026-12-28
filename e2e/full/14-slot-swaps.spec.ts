import { expect, test, type Page } from '@playwright/test';
import { expectNoHorizontalOverflow, openAs, shot, waitForLoaded } from './helpers';

// Runs last: a swap makes new bookings (new interviewers, waiting-list entries converted), which
// would change the shared story the earlier specs follow. By now Asha's interview is in the past, so
// she can book again; Chen still holds an upcoming slot.
const slot = (page: Page, label: string) => page.getByRole('group', { name: label, exact: true });
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Books the first open slot and returns its label. */
async function bookFirstOpenSlot(page: Page): Promise<string> {
  await waitForLoaded(page);
  const open = page.getByRole('group').filter({ has: page.getByRole('button', { name: 'Book slot' }) });
  const label = (await open.first().getAttribute('aria-label'))!;
  await slot(page, label).getByRole('button', { name: 'Book slot' }).click();
  await page
    .getByRole('dialog', { name: 'Confirm interview booking' })
    .getByRole('button', { name: 'Confirm booking' })
    .click();
  await expect(page.getByText(new RegExp(`^Interview confirmed for ${label} · `))).toBeVisible();
  return label;
}

test.describe('Slot swaps', () => {
  test('Chen asks Asha to swap, she accepts from home, and both slots move', async ({ browser }) => {
    const asha = await openAs(browser, 'asha', '/candidate/slots');
    const ashaSlot = await bookFirstOpenSlot(asha.page);
    const chen = await openAs(browser, 'chen', '/candidate/slots');
    await waitForLoaded(chen.page);
    const mine = chen.page.getByRole('group').filter({ has: chen.page.getByRole('button', { name: 'Your slot' }) });
    const chenSlot = (await mine.getAttribute('aria-label'))!;

    await expect(slot(chen.page, ashaSlot)).toContainText('Booked by @asha_c');
    // The request shows interview times (same formatter as the slot cards), not slot labels.
    const timeOf = async (label: string) => (await slot(chen.page, label).getByTestId('slot-time').innerText()).trim();
    const [ashaTime, chenTime] = [await timeOf(ashaSlot), await timeOf(chenSlot)];
    await slot(chen.page, ashaSlot).getByRole('button', { name: 'Request swap' }).click();
    const ask = chen.page.getByRole('dialog', { name: 'Ask @asha_c to swap' });
    await ask.getByLabel('Note').fill('Exam clash during my slot');
    await shot(chen.page, 'candidate-swap-ask-1280');
    await ask.getByRole('button', { name: 'Send request' }).click();
    await expect(chen.page.getByText('Swap request sent to @asha_c.')).toBeVisible();
    await expect(slot(chen.page, ashaSlot).getByRole('button', { name: 'Request pending' })).toBeDisabled();

    await asha.page.getByRole('link', { name: 'Candidate home' }).click();
    await asha.page.reload(); // a later visit; cached data within the 30s stale window is not refetched
    const day = String.raw`\w{3}, \w{3} \d{1,2}`;
    await expect(
      asha.page.getByText(
        new RegExp(
          `^@chen_c wants to swap: your ${day} · ${escapeRe(ashaTime)} for their ${day} · ${escapeRe(chenTime)}$`,
        ),
      ),
    ).toBeVisible();
    await expectNoHorizontalOverflow(asha.page, 'candidate incoming swap');
    await shot(asha.page, 'candidate-swap-incoming-1280');
    await asha.page.getByRole('button', { name: 'Accept swap with @chen_c' }).click();
    await asha.page
      .getByRole('dialog', { name: 'Accept this swap?' })
      .getByRole('button', { name: 'Accept swap' })
      .click();
    await expect(asha.page.getByText('Swap accepted. Your interview has moved.')).toBeVisible();
    await expect(asha.page.getByText(`${chenSlot} · 60 min`)).toBeVisible();

    await asha.page.getByRole('link', { name: 'Book a slot' }).click();
    await waitForLoaded(asha.page);
    await expect(slot(asha.page, chenSlot).getByRole('button')).toHaveText('Your slot');
    await expect(slot(asha.page, ashaSlot)).toContainText('Booked by @chen_c');

    await chen.page.reload();
    await waitForLoaded(chen.page);
    await expect(slot(chen.page, ashaSlot).getByRole('button')).toHaveText('Your slot');
    await expect(slot(chen.page, chenSlot)).toContainText('Booked by @asha_c');

    // The admin sees the swap, with nothing to approve.
    const admin = await openAs(browser, 'founder', '/admin/bookings?tab=switches');
    await waitForLoaded(admin.page);
    await expect(
      admin.page.getByText('Swap between Chen Candidate (@chen_c) and Asha Candidate (@asha_c)'),
    ).toBeVisible();
    await admin.context.close();
    await asha.context.close();
    await chen.context.close();
  });
});
