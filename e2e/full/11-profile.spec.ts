import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow, openAs, shot, waitForLoaded } from './helpers';

test.describe('My profile', () => {
  test('a candidate builds and saves their profile; it survives a reload', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'asha', '/candidate');
    await page.getByRole('link', { name: 'My profile' }).click();
    await expect(page.getByRole('heading', { name: 'My profile', level: 1 })).toBeVisible();
    await expect(page.getByText(/client-side permissions mirror/i)).toHaveCount(0);
    await page.getByRole('button', { name: 'Build your profile' }).click();

    await page.getByLabel('Headline').fill('Aspiring backend engineer');
    await page.getByLabel('Location').fill('Bengaluru, India');
    await page.getByLabel('Years of experience').fill('2');
    await page.getByLabel('Phone (optional)').fill('+91 98000 11111');
    await page.getByLabel('Portfolio').fill('http://example.com/asha');
    await page.getByLabel('About you').fill('I like databases.\nAnd distributed systems.');
    for (const [name, level] of [
      ['Go', 'ADVANCED'],
      ['PostgreSQL', 'INTERMEDIATE'],
    ] as const) {
      await page.getByLabel('New skill').fill(name);
      await page.getByLabel('Level', { exact: true }).selectOption(level);
      await page.getByRole('button', { name: 'Add skill' }).click();
    }
    await page.getByRole('button', { name: 'Add experience' }).click();
    await page.getByLabel('Company').fill('Example Corp');
    await page.getByLabel('Title').fill('Backend Intern');
    await page.getByLabel('Start month').fill('2024-01');
    await page.getByRole('button', { name: 'Add education' }).click();
    await page.getByLabel('Institution').fill('Example University');
    await page.getByLabel('Degree').fill('B.E.');
    await page.getByLabel('Start year').fill('2020');
    await page.getByLabel('End year').fill('2024');

    // The server-mirrored rule: links must be https.
    await page.getByRole('button', { name: 'Save profile' }).click();
    await expect(page.getByText('Please fix the highlighted fields')).toBeVisible();
    await page.getByLabel('Portfolio').fill('https://example.com/asha');
    await expectNoHorizontalOverflow(page, 'profile editor @1280');
    await page.getByRole('button', { name: 'Save profile' }).click();

    await expect(page.getByText('Profile saved.')).toBeVisible();
    await expect(page.getByText('Aspiring backend engineer')).toBeVisible();
    await expect(page.getByRole('list', { name: 'Skills' }).getByText('PostgreSQL')).toBeVisible();
    await expect(page.getByText('Backend Intern · Example Corp')).toBeVisible();
    await shot(page, 'asha-profile-1280');

    await page.reload();
    await waitForLoaded(page);
    await expect(page.getByText('Aspiring backend engineer')).toBeVisible();
    await expect(page.getByRole('link', { name: /portfolio/i })).toHaveAttribute('href', 'https://example.com/asha');
    await expect(page.getByText(/resume/i)).toHaveCount(0); // details only: no resume link any more
    await expect(page.getByText('+91 98000 11111')).toBeVisible(); // the owner sees their own number

    // Cancelling with unsaved edits asks first.
    await page.getByRole('button', { name: 'Edit profile' }).click();
    await page.getByLabel('Headline').fill('Something else');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page
      .getByRole('dialog', { name: 'Discard unsaved changes?' })
      .getByRole('button', { name: 'Discard changes' })
      .click();
    await expect(page.getByText('Aspiring backend engineer')).toBeVisible();
    await context.close();
  });

  test('the profile editor fits a phone screen', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'asha', '/profile', { viewport: { width: 390, height: 844 } });
    await waitForLoaded(page);
    await expectNoHorizontalOverflow(page, 'profile view @390');
    await page.getByRole('button', { name: 'Edit profile' }).click();
    await expect(page.getByLabel('Headline')).toHaveValue('Aspiring backend engineer');
    await expectNoHorizontalOverflow(page, 'profile editor @390');
    await shot(page, 'asha-profile-edit-390');
    await context.close();
  });

  test('the assigned interviewer sees the profile read-only, without the phone number', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'interviewer', '/interviewer');
    await waitForLoaded(page);
    await page.getByRole('button', { name: 'View profile of Asha Candidate' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Profile: Asha Candidate' });
    await expect(dialog.getByText('Aspiring backend engineer')).toBeVisible();
    await expect(dialog.getByText('Go', { exact: true })).toBeVisible();
    await expect(dialog.getByText('+91 98000 11111')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Edit profile' })).toHaveCount(0);
    await context.close();
  });

  test('a founder sees the profile, phone included, from the bookings list', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/bookings');
    await waitForLoaded(page);
    await page.getByLabel('Show').selectOption('ALL'); // Asha's interview is in the past by now
    // Past date groups start collapsed: open them all.
    for (const toggle of await page.getByRole('main').locator('button[aria-expanded="false"]').all())
      await toggle.click();
    await page.getByRole('button', { name: 'View profile of Asha Candidate' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Profile: Asha Candidate' });
    await expect(dialog.getByText('+91 98000 11111')).toBeVisible();
    await context.close();
  });
});
