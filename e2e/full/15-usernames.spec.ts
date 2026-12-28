import { expect, test } from '@playwright/test';
import {
  USERS,
  chooseUsername,
  expectNoHorizontalOverflow,
  goTo,
  newUserContext,
  openAs,
  shot,
  signIn,
  waitForLoaded,
} from './helpers';

// Runs last: invites one more candidate, who has no username yet (docs/USERNAMES.md).
const DINA = { email: 'dina@e2e.test', name: 'Dina Candidate', username: 'dina_c' };

test.describe('Usernames', () => {
  test('a new candidate chooses a username before anything else, then sees it on My profile', async ({ browser }) => {
    const admin = await openAs(browser, 'founder', '/admin/users');
    await admin.page.getByRole('button', { name: 'Invite user' }).click();
    const invite = admin.page.getByRole('dialog', { name: 'Invite user' });
    await invite.getByLabel('Full name').fill(DINA.name);
    await invite.getByLabel('Email address').fill(DINA.email);
    await invite.getByLabel('Role').selectOption({ label: 'Candidate' });
    await invite.getByRole('button', { name: 'Send invite' }).click();
    await expect(invite).toBeHidden();

    const context = await newUserContext(browser);
    const page = await context.newPage();
    await signIn(page, DINA.email);
    const gate = page.getByRole('heading', { name: 'Choose your username', level: 1 });
    await expect(gate).toBeVisible();
    await goTo(page, '/candidate/slots');
    await expect(gate).toBeVisible();
    await expect(page.getByRole('button', { name: 'Book slot' })).toHaveCount(0);

    const field = page.getByRole('textbox', { name: 'Username' });
    // Six ideas from the real Worker, three with the first name; a tap fills the field (docs/USERNAMES.md).
    const ideas = page.getByRole('group', { name: 'Ideas: tap one to use it, or type your own' }).getByRole('button');
    await expect(ideas).toHaveCount(6);
    const firstIdea = (await ideas.first().textContent())!;
    expect(firstIdea).toContain('dina');
    await ideas.first().click();
    await expect(field).toHaveValue(firstIdea.slice(1));
    await page.getByRole('button', { name: 'More ideas' }).click();
    await expect(ideas).toHaveCount(6);

    await field.fill('1dina');
    await expect(page.getByText('Usernames must start with a letter.')).toBeVisible();
    // Taken, whatever the casing.
    await field.fill(USERS.asha.username.toUpperCase());
    await page.getByRole('button', { name: 'Save username' }).click();
    await expect(page.getByText('That username is taken.')).toBeVisible();
    await expectNoHorizontalOverflow(page, 'choose username @1280');
    await shot(page, 'choose-username-1280');

    await chooseUsername(page, DINA.username);
    await page.getByRole('link', { name: 'Book a slot' }).click();
    await waitForLoaded(page);
    await expect(page.getByRole('heading', { name: 'Book a Saturday interview' })).toBeVisible();
    await expect(page.getByRole('group').first()).toBeVisible();

    await page.getByRole('link', { name: 'My profile' }).click();
    await expect(page.getByText(`@${DINA.username}`, { exact: true })).toBeVisible();
    await shot(page, 'profile-username-1280');

    await admin.page.reload();
    await waitForLoaded(admin.page);
    await admin.page.getByLabel('Search').fill(DINA.email);
    await expect(admin.page.getByRole('cell', { name: `@${DINA.username}` })).toBeVisible();
    await context.close();
    await admin.context.close();
  });
});
