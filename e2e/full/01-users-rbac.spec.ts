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

    // An address that already has an account (any case) is refused with a readable 409.
    await page.getByRole('button', { name: 'Invite user' }).click();
    await invite.getByLabel('Full name').fill('Asha Again');
    await invite.getByLabel('Email address').fill(USERS.asha.email.toUpperCase());
    await invite.getByRole('button', { name: 'Send invite' }).click();
    await expect(invite.getByRole('alert')).toHaveText(
      `${USERS.asha.email} already has an account (active Candidate).`,
    );
    await expect(invite).not.toContainText(/CONFLICT|VALIDATION_ERROR|INTERNAL/);
    await shot(page, 'users-invite-duplicate-1280');
    // A pending invite is re-sent instead, but not twice within a minute.
    await invite.getByLabel('Email address').fill('DORA@e2e.test');
    await invite.getByRole('button', { name: 'Send invite' }).click();
    await expect(invite.getByRole('alert')).toHaveText(/An invite was sent to dora@e2e\.test less than a minute ago/);
    // Names follow the shared rules (here: an invisible zero-width space).
    await invite.getByLabel('Full name').fill('Ad\u200Bmin');
    await invite.getByRole('button', { name: 'Send invite' }).click();
    await expect(invite.getByText(/invisible character \(U\+200B\)/)).toBeVisible();
    await invite.getByRole('button', { name: 'Cancel' }).click();

    const doraRow = page.getByRole('row').filter({ hasText: 'dora@e2e.test' });
    await expect(doraRow.getByText('INVITED')).toBeVisible();
    // Role changes ask first; going back keeps the old role.
    await page.getByLabel('Role for dora@e2e.test', { exact: true }).selectOption('INTERVIEWER');
    const roleDialog = page.getByRole('dialog', { name: 'Change Dora Candidate to Interviewer?' });
    await roleDialog.getByRole('button', { name: 'Go back' }).click();
    await expect(page.getByLabel('Role for dora@e2e.test', { exact: true })).toHaveValue('CANDIDATE');
    await page.getByLabel('Role for dora@e2e.test', { exact: true }).selectOption('INTERVIEWER');
    await roleDialog.getByRole('button', { name: 'Change role' }).click();
    await expect(page.getByText('Updated dora@e2e.test to Interviewer.')).toBeVisible();
    await page.getByLabel('Role for dora@e2e.test', { exact: true }).selectOption('CANDIDATE');
    await page.getByRole('dialog').getByRole('button', { name: 'Change role' }).click();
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
    await page
      .getByRole('dialog', { name: /Reactivate .*\?/ })
      .getByRole('button', { name: 'Reactivate user' })
      .click();
    // Dora never signed in, so she goes back to Invited rather than Active.
    await expect(
      page.getByText('Reactivated dora@e2e.test. They have never signed in, so they are back to Invited.'),
    ).toBeVisible();
    await expect(doraRow.getByText('INVITED')).toBeVisible();

    // Detail drawer: profile, counts and history.
    await doraRow.getByRole('button', { name: 'Details' }).click();
    const drawer = page.getByRole('dialog', { name: 'Dora Candidate' });
    await expect(drawer.getByText('0 total, 0 upcoming')).toBeVisible();
    await expect(drawer.getByText(/Changed dora@e2e\.test status to INVITED/)).toBeVisible();
    await shot(page, 'users-detail-drawer-1280');
    // Revoking is offered for a pending invite (exercised in the bulk test: later specs book for Dora).
    await expect(drawer.getByRole('button', { name: 'Revoke invite' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();

    // The old bottom preview card is gone; identity events live on their own tab.
    await expect(page.getByText('Recent Identity Audit Events')).toHaveCount(0);
    await expectNoHorizontalOverflow(page, 'users');
    await shot(page, 'users-1280');

    await page.getByRole('tab', { name: 'Identity audit' }).click();
    await expect(page).toHaveURL(/[?&]tab=audit/);
    await expect(page.getByRole('heading', { name: 'Identity audit' })).toBeVisible();
    const identity = page.getByRole('table', { name: 'Identity events, newest first' });
    await expect(identity.getByText(/Changed dora@e2e\.test status to INVITED/).first()).toBeVisible();
    await expect(identity.getByText(/^(bookings|evaluations|settings|slots)\./)).toHaveCount(0);
    await page.getByRole('button', { name: 'Critical' }).click();
    await expect(identity.getByText('Medium')).toHaveCount(0);
    await expectNoHorizontalOverflow(page, 'users identity audit');
    await shot(page, 'users-identity-audit-1280');
    // Survives a reload, and the Users tab drops the parameter again.
    await page.reload();
    await expect(page.getByRole('tab', { name: 'Identity audit' })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: 'Users' }).click();
    await expect(page).not.toHaveURL(/tab=audit/);
    await expect(page.getByRole('navigation', { name: 'Pagination' })).toBeVisible();
    await context.close();
  });

  test('bulk invite previews every line and invites only the valid ones', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/users');
    await waitForLoaded(page);
    await page.getByRole('button', { name: 'Bulk invite' }).click();
    const dialog = page.getByRole('dialog', { name: 'Bulk invite' });
    await dialog
      .getByLabel('People to invite')
      .fill(
        [
          'Nguyễn Văn A <nguyen@e2e.test>',
          "O'Brien, obrien@e2e.test",
          'Broken line',
          `Asha Dup <${USERS.asha.email}>`,
        ].join('\n'),
      );
    await expect(dialog.getByText('3 ready, 1 with problems.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Preview' }).click();
    await expect(dialog.getByText(/No email address/)).toBeVisible();
    await shot(page, 'users-bulk-preview-1280');
    await dialog.getByRole('button', { name: 'Invite 3 people' }).click();
    await expect(dialog.getByText('2 invited, 0 re-sent, 1 not invited.')).toBeVisible();
    await expect(dialog.getByText(/already has an account/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Done' }).click();

    // Counts and the search find them; then clean up so later specs see the original users.
    await page.getByLabel('Search').fill('e2e.test');
    for (const email of ['nguyen@e2e.test', 'obrien@e2e.test']) {
      const row = page.getByRole('row').filter({ hasText: email });
      await expect(row.getByText('INVITED')).toBeVisible();
      await row.getByRole('button', { name: 'Details' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Revoke invite' }).click();
      await page
        .getByRole('dialog', { name: /Revoke the invite/ })
        .getByRole('button', { name: 'Revoke invite' })
        .click();
      await expect(page.getByText(`Revoked the invite for ${email}.`)).toBeVisible();
    }
    await context.close();
  });

  test('ownership transfer needs the exact recipient email', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/users');
    await waitForLoaded(page);
    // Ownership can only go to staff; candidates are never offered it.
    await expect(
      page.getByRole('row').filter({ hasText: USERS.asha.email }).getByRole('button', { name: 'Transfer' }),
    ).toHaveCount(0);
    await expect(page.getByText(/^\w{3}, \w{3} \d{1,2}, \d{1,2}(:\d{2})? [AP]M$/).first()).toBeVisible(); // audit preview times carry the date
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
    // Only Details (read-only) and a disabled Suspend.
    await expect(founderRow.getByRole('button')).toHaveText(['Details', 'Suspend']);
    await expect(founderRow.getByRole('button', { name: 'Suspend' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Transfer' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Invite user' }).click();
    const invite = page.getByRole('dialog', { name: 'Invite User' });
    await expect(invite.getByLabel('Role').locator('option')).toHaveText(['Candidate', 'Interviewer', 'Co-Founder']);
    await expect(invite.getByText('Only the primary Founder can invite another Founder.')).toBeVisible();
    await context.close();
  });
});
