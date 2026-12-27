import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow, openAs, shot, waitForLoaded } from './helpers';

test.describe('Settings', () => {
  test('registration mode, rubric edits and validation', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/settings');
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await waitForLoaded(page);

    // Registration mode: save is only enabled once something changed.
    const saveRegistration = page.getByRole('button', { name: 'Save registration' });
    await expect(saveRegistration).toBeDisabled();
    await page.getByLabel('Registration').selectOption('OPEN_SELF_SIGNUP');
    await saveRegistration.click();
    await expect(page.getByText('Registration setting saved.')).toBeVisible();
    await page.getByLabel('Registration').selectOption('INVITE_ONLY');
    await saveRegistration.click();
    await expect(page.getByText('Registration setting saved.')).toBeVisible();
    await expect(saveRegistration).toBeDisabled();

    // Rubric: an empty label is blocked in the browser, nothing is saved.
    const first = page.getByRole('textbox', { name: 'Criterion 1' });
    await expect(first).toHaveValue('Problem Solving & Approach');
    await first.fill('');
    await page.getByRole('button', { name: 'Save criteria' }).click();
    expect(await first.evaluate((el: HTMLInputElement) => el.validity.valid)).toBe(false);
    await expect(page.getByText('Scorecard criteria saved.')).toHaveCount(0);

    // A valid edit, an added criterion and a removed one are saved.
    await first.fill('Problem Solving');
    await page.getByRole('button', { name: 'Add criterion' }).click();
    await page.getByRole('textbox', { name: 'Criterion 5' }).fill('System Design');
    await page.getByLabel('Out of').nth(4).fill('10');
    await page.getByRole('button', { name: 'Save criteria' }).click();
    await expect(page.getByText('Scorecard criteria saved.')).toBeVisible();

    await page.getByRole('button', { name: 'Remove System Design' }).click();
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/settings') && r.request().method() === 'PATCH');
    await page.getByRole('button', { name: 'Save criteria' }).click();
    expect((await saved).ok()).toBe(true);
    await expect(page.getByText('Scorecard criteria saved.')).toBeVisible();

    await page.reload();
    await waitForLoaded(page);
    await expect(page.getByRole('textbox', { name: 'Criterion 1' })).toHaveValue('Problem Solving');
    await expect(page.getByRole('textbox', { name: 'Criterion 5' })).toHaveCount(0);

    await expectNoHorizontalOverflow(page, 'settings');
    await shot(page, 'settings-1280');
    await context.close();
  });

  test("'Founders can interview' is off by default and can be switched", async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/settings');
    await waitForLoaded(page);
    const toggle = page.getByRole('switch', { name: 'Founders can interview' });
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByRole('link', { name: 'My interviews' })).toHaveCount(0);
    await toggle.click();
    await expect(page.getByText('Founders can now be assigned as interviewers.')).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('link', { name: 'My interviews' }).first()).toBeVisible();
    // Back to the default so later specs see only interviewers in the picker.
    await toggle.click();
    await expect(page.getByText('Founders are no longer offered as interviewers.')).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await context.close();
  });

  test("'Assign interviewers automatically' is on by default and can be switched off", async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/settings');
    await waitForLoaded(page);
    const toggle = page.getByRole('switch', { name: 'Assign interviewers automatically' });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(page.getByText('New bookings will wait for you to assign an interviewer.')).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    // Left off on purpose: the booking and evaluation specs that follow assign interviewers by hand.
    // Automatic assignment itself is tested in api/src/routes/auto-assign.test.ts.
    await context.close();
  });

  test('closing bookings stops candidates from booking', async ({ browser }) => {
    const admin = await openAs(browser, 'founder', '/admin/settings');
    await waitForLoaded(admin.page);
    await expect(admin.page.getByRole('heading', { name: 'Bookings are open' })).toBeVisible();
    await admin.page.getByRole('button', { name: 'Close bookings' }).click();
    // Closing asks first.
    const confirmClose = admin.page.getByRole('dialog', { name: 'Close bookings?' });
    await expect(confirmClose).toContainText('Existing bookings stay.');
    await confirmClose.getByRole('button', { name: 'Close bookings' }).click();
    await expect(admin.page.getByText('Bookings closed.')).toBeVisible();
    await expect(admin.page.getByRole('heading', { name: 'Bookings are closed' })).toBeVisible();

    const candidate = await openAs(browser, 'chen', '/candidate');
    await expect(candidate.page.getByText('Booking window currently closed')).toBeVisible();
    await candidate.page.getByRole('link', { name: 'Book a slot' }).click();
    await expect(candidate.page.getByText('Bookings temporarily closed')).toBeVisible();
    await shot(candidate.page, 'candidate-bookings-closed-1280');

    await admin.page.getByRole('button', { name: 'Open bookings' }).click();
    await expect(admin.page.getByText('Bookings opened.')).toBeVisible();
    await candidate.page.reload();
    await expect(candidate.page.getByRole('heading', { name: 'Book a Saturday interview' })).toBeVisible();
    await expect(candidate.page.getByText('Bookings temporarily closed')).toHaveCount(0);

    await admin.context.close();
    await candidate.context.close();
  });
});
