import { expect, test, type Page } from '@playwright/test';
import {
  chooseUsername,
  expectNoHorizontalOverflow,
  newUserContext,
  openAs,
  shot,
  signIn,
  signOutButton,
} from './helpers';

// Account merge (docs/ACCOUNT_MERGE.md): one person invited twice. The founder merges the old
// address into the new one with the wizard; the old address then signs in to the kept account.
const KEEP = { name: 'Mina Merge', email: 'mina@e2e.test' };
const DUP = { name: 'Mina Old', email: 'mina.old@e2e.test' };

async function invite(page: Page, person: { name: string; email: string }) {
  await page.getByRole('button', { name: 'Invite user' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill(person.name);
  await dialog.getByLabel('Email address').fill(person.email);
  await dialog.getByRole('button', { name: 'Send invite' }).click();
  await expect(dialog).toBeHidden();
}

async function pick(page: Page, region: string, search: string, email: string) {
  const section = page.getByRole('dialog').getByRole('region', { name: region });
  await section.getByRole('searchbox').fill(search);
  await section.getByRole('button', { name: new RegExp(email.replace(/\./g, '\\.')) }).click();
  await expect(section.getByText(email, { exact: true })).toBeVisible();
}

test.describe('Merge accounts', () => {
  test('the founder merges a duplicate with the wizard; the old email signs in to the kept account', async ({
    browser,
  }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/users');
    await expect(page.getByRole('heading', { name: /users and access/i })).toBeVisible();
    await invite(page, KEEP);
    await invite(page, DUP);

    // The duplicate signed in once, so it has a session the merge must end.
    const dupContext = await newUserContext(browser);
    const dupPage = await dupContext.newPage();
    await signIn(dupPage, DUP.email);

    await page.getByRole('button', { name: 'Merge accounts' }).click();
    const wizard = page.getByRole('dialog');
    await expect(wizard.getByRole('heading', { name: 'Merge accounts' })).toBeVisible();
    // Chosen the wrong way round first, then swapped.
    await pick(page, 'Account to keep', 'mina.old', DUP.email);
    await pick(page, 'Duplicate to remove', 'mina@', KEEP.email);
    await wizard.getByRole('button', { name: /swap which account/i }).click();
    await expect(wizard.getByRole('region', { name: 'Account to keep' }).getByText(KEEP.email)).toBeVisible();
    await expectNoHorizontalOverflow(page, 'merge wizard step 1 @1280');

    await wizard.getByRole('button', { name: 'Review merge' }).click();
    await expect(wizard.getByRole('heading', { name: 'What moves to the kept account' })).toBeVisible();
    await expect(
      wizard.getByRole('region', { name: 'Account to keep' }).getByText('Keep', { exact: true }),
    ).toBeVisible();
    await expect(
      wizard.getByRole('region', { name: 'Duplicate to remove' }).getByText('Remove', { exact: true }),
    ).toBeVisible();
    await expect(wizard.getByText(/after the merge, the person signs in with/i)).toContainText(DUP.email);
    await shot(page, 'merge-wizard-preview-1280');

    await wizard.getByRole('button', { name: 'Continue' }).click();
    const mergeButton = wizard.getByRole('button', { name: 'Merge accounts' });
    await expect(mergeButton).toBeDisabled();
    await wizard.getByLabel(`Type ${DUP.email} to confirm`).fill(DUP.email.toUpperCase());
    await mergeButton.click();
    await expect(wizard.getByText('Accounts merged')).toBeVisible();
    await wizard.getByRole('button', { name: `Open ${KEEP.name}` }).click();

    // The drawer of the kept account lists the extra address and the CRITICAL audit entry.
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByText('Also signs in with')).toBeVisible();
    await expect(drawer.getByText(DUP.email, { exact: true })).toBeVisible();
    await expect(drawer.getByText(/merged mina\.old@e2e\.test into mina@e2e\.test/i)).toBeVisible();
    await page.keyboard.press('Escape');

    // Hidden from the list unless "Show merged accounts" is ticked.
    await page.getByLabel('Search').fill('mina');
    await expect(page.getByRole('row').filter({ hasText: KEEP.email })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: DUP.name })).toHaveCount(0);
    await page.getByLabel('Show merged accounts').check();
    await expect(
      page.getByRole('row').filter({ hasText: DUP.name }).getByText('MERGED', { exact: true }),
    ).toBeVisible();

    // The duplicate's old session is over; signing in with its address lands on Mina Merge.
    await dupPage.reload();
    await expect(dupPage.getByLabel('Email address')).toBeVisible();
    await signIn(dupPage, DUP.email);
    await expect(signOutButton(dupPage)).toBeVisible();
    // Neither account had a username, so the kept candidate is asked for one first.
    await chooseUsername(dupPage, 'mina_m');
    await expect(dupPage.getByText(KEEP.name).first()).toBeVisible();

    await dupContext.close();
    await context.close();
  });

  test('the wizard fits a 390px phone and co-founders do not see it', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/users', {
      viewport: { width: 390, height: 844 },
    });
    await page.getByRole('button', { name: 'Merge accounts' }).click();
    await expect(page.getByRole('dialog').getByRole('region', { name: 'Account to keep' })).toBeVisible();
    await expectNoHorizontalOverflow(page, 'merge wizard @390');
    await shot(page, 'merge-wizard-390');
    await context.close();

    const co = await openAs(browser, 'cofounder', '/admin/users');
    await expect(co.page.getByRole('heading', { name: /users and access/i })).toBeVisible();
    await expect(co.page.getByRole('button', { name: 'Merge accounts' })).toHaveCount(0);
    await co.context.close();
  });
});
