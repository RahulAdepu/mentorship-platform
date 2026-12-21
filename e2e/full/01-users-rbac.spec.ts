import { expect, test } from '@playwright/test';
import { USERS, expectNoHorizontalOverflow, openAs, shot, waitForLoaded } from './helpers';

test.describe('Users & RBAC', () => {
  test('founder filters users, changes a role, suspends and reactivates an account', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/users');
    await expect(page.getByRole('heading', { name: 'Users & RBAC Management' })).toBeVisible();
    await waitForLoaded(page);

    // Everyone from the setup is listed (desktop table).
    for (const u of Object.values(USERS)) await expect(page.getByText(u.email, { exact: true }).first()).toBeVisible();

    // Filters
    await page.getByLabel('Role', { exact: true }).selectOption('CANDIDATE');
    await expect(page.getByRole('row').filter({ hasText: '@e2e.test' })).toHaveCount(3);
    await page.getByLabel('Role', { exact: true }).selectOption('ALL');
    await page.getByLabel('Search').fill('chen');
    await expect(page.getByRole('row').filter({ hasText: '@e2e.test' })).toHaveCount(1);
    await page.getByLabel('Search').fill('nobody-matches-this');
    await expect(page.getByText('No matching users')).toBeVisible();
    await page.getByLabel('Search').fill('');

    // Invite a throwaway candidate and exercise role + status changes on them.
    await page.getByRole('button', { name: 'Invite user' }).click();
    const invite = page.getByRole('dialog', { name: 'Invite User' });
    await invite.getByLabel('Full name').fill('Dora Candidate');
    await invite.getByLabel('Email address').fill('dora@e2e.test');
    await invite.getByRole('button', { name: 'Send invite' }).click();
    await expect(page.getByText('Invited dora@e2e.test as Candidate.')).toBeVisible();

    // Inviting the same address twice is refused with a readable message.
    await page.getByRole('button', { name: 'Invite user' }).click();
    await invite.getByLabel('Full name').fill('Dora Again');
    await invite.getByLabel('Email address').fill('dora@e2e.test');
    await invite.getByRole('button', { name: 'Send invite' }).click();
    await expect(invite.getByRole('alert')).toHaveText('A user with this email already exists.');
    await expect(invite).not.toContainText(/CONFLICT|VALIDATION_ERROR|INTERNAL/);
    await shot(page, 'users-invite-duplicate-1280');
    await invite.getByRole('button', { name: 'Cancel' }).click();

    const doraRow = page.getByRole('row').filter({ hasText: 'dora@e2e.test' });
    await expect(doraRow.getByText('INVITED')).toBeVisible();
    await page.getByLabel('Role for dora@e2e.test', { exact: true }).selectOption('INTERVIEWER');
    await expect(page.getByText('Updated dora@e2e.test to Interviewer.')).toBeVisible();
    await page.getByLabel('Role for dora@e2e.test', { exact: true }).selectOption('CANDIDATE');
    await expect(page.getByText('Updated dora@e2e.test to Candidate.')).toBeVisible();

    // Nobody can suspend themselves.
    // (exact match: cofounder@e2e.test also contains founder@e2e.test)
    const selfRow = page.getByRole('row').filter({ has: page.getByText(USERS.founder.email, { exact: true }) });
    await expect(selfRow.getByRole('button', { name: 'Suspend' })).toBeDisabled();

    // Suspending asks first; going back changes nothing.
    await doraRow.getByRole('button', { name: 'Suspend' }).click();
    const confirm = page.getByRole('dialog', { name: /Suspend .*\?/ });
    await expect(confirm).toContainText('dora@e2e.test');
    await confirm.getByRole('button', { name: 'Go back' }).click();
    await expect(confirm).toBeHidden();
    await expect(doraRow.getByText('INVITED')).toBeVisible();
    await doraRow.getByRole('button', { name: 'Suspend' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Suspend user' }).click();
    await expect(page.getByText('Suspended dora@e2e.test and revoked active sessions.')).toBeVisible();
    await expect(doraRow.getByText('SUSPENDED')).toBeVisible();
    await doraRow.getByRole('button', { name: 'Reactivate' }).click();
    await expect(page.getByText('Reactivated dora@e2e.test.')).toBeVisible();

    // Audit preview picks up the changes.
    await expect(page.getByRole('heading', { name: 'Recent Identity Audit Events' })).toBeVisible();
    await expect(page.getByText(/dora@e2e\.test/).last()).toBeVisible();

    await expectNoHorizontalOverflow(page, 'users');
    await shot(page, 'users-1280');
    await context.close();
  });

  test('ownership transfer needs the exact recipient email', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/users');
    await waitForLoaded(page);
    // Ownership can only go to staff; candidates are never offered it.
    await expect(
      page.getByRole('row').filter({ hasText: USERS.asha.email }).getByRole('button', { name: 'Transfer' }),
    ).toHaveCount(0);
    await expect(page.getByText(/IST$/).first()).toBeVisible(); // audit preview times carry date and zone
    const row = page.getByRole('row').filter({ hasText: USERS.cofounder.email });
    await row.getByRole('button', { name: 'Transfer' }).click();
    const dialog = page.getByRole('dialog', { name: 'Transfer Primary Ownership' });
    await expect(dialog).toContainText(USERS.cofounder.email);
    await dialog.getByLabel('Confirm recipient email').fill('wrong@e2e.test');
    await dialog.getByRole('button', { name: 'Confirm transfer' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Confirmation email does not match.');
    await expect(dialog).not.toContainText(/VALIDATION_ERROR|FORBIDDEN/);
    await shot(page, 'users-transfer-guard-1280');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    // Still the founder.
    await expect(page.getByRole('complementary').getByText('Founder', { exact: true })).toBeVisible();
    await context.close();
  });

  test('co-founder cannot edit or invite founders', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'cofounder', '/admin/users');
    await waitForLoaded(page);
    await expect(page.getByLabel(`Role for ${USERS.founder.email}`, { exact: true })).toBeDisabled();
    const founderRow = page.getByRole('row').filter({ has: page.getByText(USERS.founder.email, { exact: true }) });
    await expect(founderRow.getByRole('button')).toHaveCount(1);
    await expect(founderRow.getByRole('button', { name: 'Suspend' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Transfer' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Invite user' }).click();
    const invite = page.getByRole('dialog', { name: 'Invite User' });
    await expect(invite.getByLabel('Role').locator('option')).toHaveText(['Candidate', 'Interviewer', 'Co-Founder']);
    await expect(invite.getByText('Only the primary Founder can invite another Founder.')).toBeVisible();
    await context.close();
  });
});
