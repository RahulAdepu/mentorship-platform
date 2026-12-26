import { expect, test } from '@playwright/test';
import { USERS, goTo, newUserContext, openAs, shot, signIn, signOutButton, waitForLoaded } from './helpers';

test.describe('Access control and sessions', () => {
  test('a candidate is kept out of every staff page', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'asha', '/candidate');
    for (const route of [
      '/admin',
      '/admin/bookings',
      '/admin/schedule',
      '/admin/users',
      '/admin/settings',
      '/ops',
      '/reports',
      '/interviewer',
      '/interviewer/evaluations',
    ]) {
      await goTo(page, route);
      await expect(page.getByRole('heading', { name: 'Access restricted' }), route).toBeVisible();
    }
    await shot(page, 'candidate-access-restricted-1280');
    await page.getByRole('button', { name: 'Go to my portal' }).click();
    await expect(page).toHaveURL(/#\/candidate$/);
    await expect(page.getByRole('link', { name: 'Users and access' })).toHaveCount(0);
    await context.close();
  });

  test('signed-out visitors are sent to the login page', async ({ browser }) => {
    const context = await newUserContext(browser);
    const page = await context.newPage();
    for (const route of ['/admin', '/candidate', '/interviewer', '/reports']) {
      await page.goto(`/#${route}`);
      await expect(page).toHaveURL(/#\/login$/);
    }
    await context.close();
  });

  test('the session survives a reload and a new tab', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'bilal', '/candidate/history');
    await page.reload();
    await expect(signOutButton(page)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'History, results and requests' })).toBeVisible();

    const secondTab = await context.newPage();
    await secondTab.goto('/#/candidate');
    await expect(signOutButton(secondTab)).toBeVisible();
    await expect(secondTab.getByText(USERS.bilal.email).first()).toBeAttached();
    // The raw session token never lands in script-readable storage (the cookie is HttpOnly).
    const stored = await secondTab.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }));
    expect(stored).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    await context.close();
  });

  test("after sign-out the next person sees none of the previous person's data", async ({ browser }) => {
    const context = await newUserContext(browser);
    const page = await context.newPage();
    await signIn(page, USERS.chen.email);
    await page.getByRole('link', { name: 'History and results' }).click();
    await page.getByRole('tab', { name: 'Slot switches' }).click();
    await expect(page.getByText('Reason: Exam clash, any later slot works')).toBeVisible();

    await signOutButton(page).click();
    await expect(page).toHaveURL(/#\/login$/);
    await page.goBack();
    await expect(page).toHaveURL(/#\/login$/);
    await expect(page.getByText(/Exam clash/)).toHaveCount(0);

    await signIn(page, USERS.bilal.email);
    await expect(page.getByText(USERS.bilal.email).first()).toBeAttached();
    await page.getByRole('link', { name: 'History and results' }).click();
    await waitForLoaded(page);
    await page.getByRole('tab', { name: 'Slot switches' }).click();
    await expect(page.getByText('No slot-switch requests submitted.')).toBeVisible();
    const html = await page.content();
    expect(html).not.toContain(USERS.chen.email);
    expect(html).not.toContain('Exam clash');
    expect(html).not.toContain('Chen Candidate');
    await context.close();
  });

  test('dark mode is the default, applies across pages, and the choice is remembered', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin');
    await expect(page.locator('html')).toHaveClass(/dark/); // new visitors start dark
    await page.getByRole('link', { name: 'Reports' }).click();
    await waitForLoaded(page);
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.getByRole('button', { name: 'Switch to light mode' }).first()).toBeVisible();
    await shot(page, 'reports-dark-1280');
    await page.getByRole('link', { name: 'Bookings' }).click();
    await waitForLoaded(page);
    await shot(page, 'admin-bookings-dark-1280');

    await page.reload();
    await expect(signOutButton(page)).toBeVisible();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.getByRole('button', { name: 'Switch to light mode' }).first().click();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await page.reload(); // light is remembered too
    await expect(signOutButton(page)).toBeVisible();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await page.getByRole('button', { name: 'Switch to dark mode' }).first().click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await context.close();
  });
});
