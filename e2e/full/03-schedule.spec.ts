import { expect, test } from '@playwright/test';
import {
  expectNoHorizontalOverflow,
  openAs,
  saturdayLabel,
  shot,
  slotText,
  upcomingSaturdaysIst,
  waitForLoaded,
} from './helpers';

const [, SATURDAY] = upcomingSaturdaysIst(2);

test.describe('Schedule & slots', () => {
  test('template validation, generating a Saturday, capacity and blocking', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/schedule');
    await expect(page.getByRole('heading', { name: 'Schedule & Slot Controls' })).toBeVisible();
    await waitForLoaded(page);

    // Slots default to one seat.
    await expect(page.getByLabel('Default capacity / slot')).toHaveValue('1');

    // Break editor validation (client side).
    await page.getByLabel('Break label').fill('');
    await page.getByRole('button', { name: 'Add break' }).click();
    await expect(page.getByText('Enter a break label and valid IST start/end times (end after start).')).toBeVisible();

    // Server-side validation: end hour before start hour.
    await page.getByLabel('Start hour (IST, 0–23)').fill('15');
    await page.getByLabel('End hour (IST, 1–24)').fill('10');
    await page.getByRole('button', { name: 'Save default template' }).click();
    await expect(page.getByRole('alert')).toContainText('End hour must be greater than start hour');
    await expect(page.getByRole('alert')).not.toContainText('VALIDATION_ERROR');
    await shot(page, 'schedule-validation-1280');

    // Back to the saved template, add a break and save.
    await page.reload();
    await waitForLoaded(page);
    await expect(page.getByLabel('Start hour (IST, 0–23)')).toHaveValue('9');
    await page.getByLabel('Break label').fill('Panel Sync');
    await page.getByLabel('Start (IST)').fill('18:00');
    await page.getByLabel('End (IST)').fill('18:15');
    await page.getByRole('button', { name: 'Add break' }).click();
    await expect(page.getByText('Panel Sync')).toBeVisible();
    await page.getByRole('button', { name: 'Save default template' }).click();
    await expect(page.getByText('Default Saturday template and panel breaks saved.')).toBeVisible();

    // Generate the Saturday candidates see first.
    await expect(page.getByLabel('Select Saturday (IST)')).toHaveValue(SATURDAY!);
    await expect(page.getByText('No slots generated for this Saturday')).toBeVisible();
    await page.getByRole('button', { name: 'Generate from template' }).click();
    await expect(page.getByText(new RegExp(`Generated \\d+ slots .* for ${SATURDAY}`))).toBeVisible();
    await expect(page.getByText('Slot 1', { exact: true })).toBeVisible();
    await expect(page.getByText('Lunch Break', { exact: true }).last()).toBeVisible();
    await expect(page.getByText('Panel Sync', { exact: true }).last()).toBeVisible();
    // Times follow the viewer's zone (Toronto: 9 AM IST is Friday evening); the switch shows IST.
    const [torontoDay, torontoRange] = slotText(SATURDAY!, '09:00').split(' · ');
    await expect(page.getByTestId('slot-day').first()).toContainText(torontoDay!);
    await expect(page.getByTestId('slot-day').first()).toContainText('Fri in Toronto · Sat in India');
    await expect(page.getByTestId('slot-time').first()).toHaveText(torontoRange!);
    const showIst = page.getByRole('switch', { name: 'Display times in IST' });
    await showIst.click();
    await expect(page.getByTestId('zone-label')).toHaveText('Times in IST (India)');
    await expect(page.getByTestId('slot-time').first()).toHaveText('9–10 AM');
    await expect(page.getByTestId('slot-day')).toHaveText([saturdayLabel(SATURDAY!)]);
    await showIst.click();
    await expect(page.getByTestId('zone-label')).toHaveText('Times in Eastern Time (Toronto)');

    // Regenerating an unbooked day is allowed.
    await page.getByRole('button', { name: 'Regenerate unbooked day' }).click();
    await page
      .getByRole('dialog', { name: `Regenerate ${SATURDAY}?` })
      .getByRole('button', { name: 'Regenerate slots' })
      .click();
    await expect(page.getByText(new RegExp(`Generated \\d+ slots .* for ${SATURDAY}`))).toBeVisible();

    // Slots get one seat by default (Slot 1 is used to test a full slot). Capacity can go up and back down,
    // but never below one seat. Slot 2 is blocked.
    const slot1Card = page.getByRole('button', { name: 'Decrease capacity for Slot 1' }).locator('..');
    await expect(slot1Card).toContainText('0/1 booked');
    await expect(page.getByRole('button', { name: 'Decrease capacity for Slot 1' })).toBeDisabled();
    await page.getByRole('button', { name: 'Increase capacity for Slot 1' }).click();
    await expect(slot1Card).toContainText('0/2 booked');
    await page.getByRole('button', { name: 'Decrease capacity for Slot 1' }).click();
    await expect(slot1Card).toContainText('0/1 booked');
    await page.getByRole('button', { name: 'Block Slot 2' }).click();
    await expect(page.getByText('Slot 2 is now BLOCKED.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Unblock Slot 2' })).toBeVisible();

    // Block and unblock Slot 5 to check the round trip.
    await page.getByRole('button', { name: 'Block Slot 5' }).click();
    await expect(page.getByText('Slot 5 is now BLOCKED.')).toBeVisible();
    await page.getByRole('button', { name: 'Unblock Slot 5' }).click();
    await expect(page.getByText('Slot 5 is now OPEN.')).toBeVisible();

    await expectNoHorizontalOverflow(page, 'schedule');
    await shot(page, 'schedule-1280');
    await context.close();
  });
});
