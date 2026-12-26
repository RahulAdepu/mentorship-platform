import { expect, test } from '@playwright/test';
import {
  expectNoHorizontalOverflow,
  newUserContext,
  openAs,
  shot,
  signIn,
  signOutButton,
  sinkMails,
  waitForLoaded,
} from './helpers';

const REQUESTER = { email: 'requester@e2e.test', name: 'Riya Requester' };
const REQUEST_CODE_RE = /access request code is: (\d{6})/;

/**
 * Access requests (docs/ACCESS_REQUESTS.md): a stranger confirms their email with a code and asks for
 * access on the login page; the founder sees the badge, reviews the request on the Access requests
 * page (also at 390px) and approves it; the newcomer then signs in normally.
 */
test.describe('Access requests', () => {
  test('a stranger requests access, the founder approves, the newcomer signs in', async ({ browser }) => {
    test.setTimeout(120_000);

    // 1. The requester, in their own browser.
    const requesterContext = await newUserContext(browser);
    const page = await requesterContext.newPage();
    await page.goto('/#/login');
    await page.getByRole('button', { name: 'Request access' }).click();
    await expect(page.getByRole('heading', { name: 'Request access' })).toBeVisible();
    const before = (await sinkMails(REQUESTER.email)).length;
    await page.getByLabel('Your email address').fill(REQUESTER.email);
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await expect(page.getByLabel('6-digit code from the email')).toBeVisible();
    let code = '';
    await expect
      .poll(async () => {
        const mine = await sinkMails(REQUESTER.email);
        code = mine.length > before ? (REQUEST_CODE_RE.exec(mine[mine.length - 1]!.text)?.[1] ?? '') : '';
        return code;
      })
      .toMatch(/^\d{6}$/);
    await page.getByLabel('6-digit code from the email').fill(code);
    await page.getByRole('button', { name: 'Confirm email' }).click();

    await expect(page.getByText('Verified by email code')).toBeVisible();
    await page.getByLabel('Full name').fill(REQUESTER.name);
    await page.getByLabel('Message for the team (optional)').fill('Final-year student, keen to practise interviews.');
    await page.getByRole('checkbox', { name: /administrators may see my name/i }).check();
    await shot(page, 'request-access-form-1280');
    await page.getByRole('button', { name: 'Send request' }).click();
    await expect(page.getByRole('heading', { name: 'Request sent' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("You'll get an email when an administrator reviews it.")).toBeVisible();
    await shot(page, 'request-access-sent-1280');

    // 2. The founder: nav badge, the page, approve.
    const { context: founderContext, page: admin } = await openAs(browser, 'founder', '/admin');
    await expect(admin.getByText(/access requests? waiting for review/i)).toBeVisible();
    const navLink = admin.getByRole('complementary', { name: 'Primary sidebar navigation' }).getByRole('link', {
      name: /access requests/i,
    });
    await expect(navLink.getByLabel(/pending/)).toBeVisible();
    await navLink.click();
    await expect(admin.getByRole('heading', { name: 'Access requests' })).toBeVisible();
    await waitForLoaded(admin);
    const row = admin.getByRole('listitem', { name: `Request from ${REQUESTER.name}` });
    await expect(row).toBeVisible();
    await expect(row.getByText(REQUESTER.email)).toBeVisible();
    await expect(row.getByText('Email code')).toBeVisible();
    await expect(row.getByText(/keen to practise interviews/)).toBeVisible();
    await expectNoHorizontalOverflow(admin, 'access requests @1280');
    await shot(admin, 'access-requests-1280');

    await row.getByRole('button', { name: 'Approve' }).click();
    const dialog = admin.getByRole('dialog');
    await expect(dialog.getByLabel('Role')).toHaveValue('CANDIDATE');
    await dialog.getByRole('button', { name: 'Approve' }).click();
    await expect(admin.getByText(`${REQUESTER.name} was approved and invited.`)).toBeVisible();
    await expect(row).toHaveCount(0);

    // The decision is under Approved, with who decided and the role.
    await admin.getByRole('tab', { name: /approved/i }).click();
    const decided = admin.getByRole('listitem', { name: `Request from ${REQUESTER.name}` });
    await expect(decided.getByText(/approved .* by Farah Founder as Candidate/)).toBeVisible();
    await founderContext.close();

    // 3. Phone width: the page stays usable at 390px.
    const { context: phoneContext, page: phone } = await openAs(browser, 'founder', '/admin/requests', {
      viewport: { width: 390, height: 844 },
    });
    await expect(phone.getByRole('heading', { name: 'Access requests' })).toBeVisible();
    await phone.getByRole('tab', { name: /all/i }).click();
    await expect(phone.getByRole('listitem', { name: `Request from ${REQUESTER.name}` })).toBeVisible();
    await expectNoHorizontalOverflow(phone, 'access requests @390');
    await shot(phone, 'access-requests-390');
    await phoneContext.close();

    // 4. The approval email arrives (cron) and the newcomer signs in like any invited person.
    await page.getByRole('button', { name: 'Back to sign in' }).click();
    await signIn(page, REQUESTER.email);
    await expect(page).toHaveURL(/#\/candidate$/);
    await expect(signOutButton(page)).toBeVisible();
    await requesterContext.close();
  });
});
