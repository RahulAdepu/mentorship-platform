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
    await expect(page.getByRole('heading', { name: 'Schedule and slot controls' })).toBeVisible();
    await waitForLoaded(page);

    // Slots default to one seat.
    await expect(page.getByLabel('Default capacity / slot')).toHaveValue('1');

    // Break editor validation (client side).
    await page.getByLabel('Break label').fill('');
    await page.getByRole('button', { name: 'Add break' }).click();
    await expect(page.getByText('Enter a break label.')).toBeVisible();

    // Template hours: end must come after start (checked before saving).
    await page.getByLabel('Start time (IST)').selectOption('15');
    await page.getByLabel('End time (IST)').selectOption('10');
    await expect(page.getByText('End time must be after the start time.')).toBeVisible();
    await page.getByRole('button', { name: 'Save default template' }).click();
    await expect(page.getByText('Default Saturday template and panel breaks saved.')).toHaveCount(0);
    await shot(page, 'schedule-validation-1280');

    // Back to the saved template. The 12h/24h toggle relabels hours and break times.
    await page.reload();
    await waitForLoaded(page);
    await expect(page.getByLabel('Start time (IST)')).toHaveValue('9');
    const timeFormat = page.getByRole('group', { name: 'Time format' });
    await timeFormat.getByRole('button', { name: '24h' }).click();
    await expect(page.getByLabel('Start time (IST)').locator('option:checked')).toHaveText('09:00');
    await expect(page.getByTestId('break-row').filter({ hasText: 'Morning Tea Break' })).toContainText(
      '11:00–11:15 IST',
    );
    await timeFormat.getByRole('button', { name: '12h' }).click();
    await expect(page.getByLabel('Start time (IST)').locator('option:checked')).toHaveText('9 AM');

    // Edit a break inline: an overlap is refused next to the row, then a rename (same times, so the
    // generated slots below stay put) is kept.
    await page.getByRole('button', { name: 'Edit Evening Break' }).click();
    const editing = page.getByRole('listitem', { name: 'Editing Evening Break' });
    await editing.getByLabel('Start for Evening Break').fill('13:30');
    await editing.getByLabel('End for Evening Break').fill('13:45');
    await editing.getByRole('button', { name: 'Save break' }).click();
    await expect(editing.getByRole('alert')).toHaveText('Overlaps Lunch Break (1–2 PM IST).');
    await editing.getByLabel('Label for Evening Break').fill('Evening Stretch');
    await editing.getByLabel('Start for Evening Break').fill('17:00');
    await editing.getByLabel('End for Evening Break').fill('17:15');
    await editing.getByLabel('End for Evening Break').press('Enter');
    await expect(page.getByTestId('break-row').filter({ hasText: 'Evening Stretch' })).toContainText('5–5:15 PM IST');
    await expect(page.getByTestId('unsaved-hint')).toBeVisible();

    // Add a break and save the template.
    await page.getByLabel('Break label').fill('Panel Sync');
    await page.getByLabel('Start (IST)').fill('18:00');
    await page.getByLabel('End (IST)').fill('18:15');
    await page.getByRole('button', { name: 'Add break' }).click();
    await expect(page.getByText('Panel Sync')).toBeVisible();
    await page.getByRole('button', { name: 'Save default template' }).click();
    await expect(page.getByText('Default Saturday template and panel breaks saved.')).toBeVisible();
    await expect(page.getByTestId('unsaved-hint')).toHaveCount(0);
    await page.reload();
    await waitForLoaded(page);
    await expect(page.getByTestId('break-row').filter({ hasText: 'Evening Stretch' })).toContainText('5–5:15 PM IST');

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
    // Slot 5 takes two: the admin books Dora into it later and Chen's approved switch also lands there.
    const slot5Card = page.getByRole('button', { name: 'Increase capacity for Slot 5' }).locator('..');
    await page.getByRole('button', { name: 'Increase capacity for Slot 5' }).click();
    await expect(slot5Card).toContainText('0/2 booked');
    await page.getByRole('button', { name: 'Block Slot 2' }).click();
    await expect(page.getByText('Slot 2 is now blocked.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Unblock Slot 2' })).toBeVisible();

    // Block and unblock Slot 5 to check the round trip.
    await page.getByRole('button', { name: 'Block Slot 5' }).click();
    await expect(page.getByText('Slot 5 is now blocked.')).toBeVisible();
    await page.getByRole('button', { name: 'Unblock Slot 5' }).click();
    await expect(page.getByText('Slot 5 is now open.')).toBeVisible();

    await expectNoHorizontalOverflow(page, 'schedule');
    await shot(page, 'schedule-1280');
    await context.close();
  });
});
