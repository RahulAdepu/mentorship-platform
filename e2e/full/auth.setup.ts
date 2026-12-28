import { expect, test as setup } from '@playwright/test';
import { mkdirSync, rmSync } from 'node:fs';
import {
  AUTH_DIR,
  SHOTS_DIR,
  USERS,
  authFile,
  expectNoHorizontalOverflow,
  newUserContext,
  shot,
  signIn,
  type UserKey,
} from './helpers';

/**
 * The founder (FOUNDER_EMAIL) signs in on the empty database, invites the team and three candidates,
 * then every invited person signs in with their own emailed code in their own browser context.
 * Sessions are saved so the specs can open each person's portal without new codes.
 */
setup('founder bootstraps the platform and everyone signs in', async ({ browser }) => {
  setup.setTimeout(180_000);
  rmSync(AUTH_DIR, { recursive: true, force: true });
  rmSync(SHOTS_DIR, { recursive: true, force: true });
  mkdirSync(AUTH_DIR, { recursive: true });

  const founderContext = await newUserContext(browser);
  const page = await founderContext.newPage();

  await page.goto('/');
  await expect(page).toHaveURL(/#\/login$/);
  await expect(page.getByRole('heading', { name: 'Mentorship Interview Platform' })).toBeVisible();
  await expect(page.getByText(/local dev otp preview/i)).toHaveCount(0);
  await shot(page, 'login-1280');

  // Client-side validation before anything is sent.
  await page.getByLabel('Email address').fill('not-an-email');
  await page.getByRole('button', { name: 'Send verification code' }).click();
  await expect(page.getByText('Please enter a valid email address.')).toBeVisible();

  // A wrong code is rejected with a readable message.
  await page.getByLabel('Email address').fill(USERS.founder.email);
  await page.getByRole('button', { name: 'Send verification code' }).click();
  await page.getByLabel('6-digit verification code').fill('000000');
  await page.getByRole('button', { name: 'Verify & sign in' }).click();
  await expect(page.getByText(/incorrect verification code|invalid or expired/i)).toBeVisible();
  await shot(page, 'login-wrong-code-1280');
  await page.getByRole('button', { name: 'Use a different email' }).click();

  await signIn(page, USERS.founder.email);
  await expect(page).toHaveURL(/#\/admin$/);
  await expect(page.getByRole('heading', { name: 'Admin and operations portal' })).toBeVisible();

  // Give the bootstrapped founder a real name (defaults to the email's local part).
  await page.getByRole('link', { name: 'My profile' }).click();
  await expect(page.getByText('Your profile is empty')).toBeVisible();
  await page.getByRole('button', { name: 'Build your profile' }).click();
  await page.getByLabel('Full name').fill(USERS.founder.name);
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText('Profile saved.')).toBeVisible();

  await page.getByRole('link', { name: 'Users and access' }).click();
  await expect(page.getByRole('heading', { name: 'Users and access' })).toBeVisible();

  const invitees: UserKey[] = ['cofounder', 'interviewer', 'asha', 'bilal', 'chen'];

  // Invite form validation.
  await page.getByRole('button', { name: 'Invite user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite user' });
  await dialog.getByLabel('Full name').fill('X');
  await dialog.getByLabel('Email address').fill('bad');
  await dialog.getByRole('button', { name: 'Send invite' }).click();
  await expect(dialog.getByText('Email must contain exactly one @, like name@example.com.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  for (const key of invitees) {
    const u = USERS[key];
    await page.getByRole('button', { name: 'Invite user' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Full name').fill(u.name);
    await dialog.getByLabel('Email address').fill(u.email);
    await dialog.getByLabel('Role').selectOption({ label: u.role });
    await dialog.getByRole('button', { name: 'Send invite' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(`Invited ${u.email} as ${u.role}.`)).toBeVisible();
  }
  await expect(page.getByText('cofounder@e2e.test').first()).toBeVisible();
  await expectNoHorizontalOverflow(page, 'users page');
  await founderContext.storageState({ path: authFile('founder') });
  await founderContext.close();

  const homes: Record<UserKey, RegExp> = {
    founder: /#\/admin$/,
    cofounder: /#\/admin$/,
    interviewer: /#\/interviewer$/,
    asha: /#\/candidate$/,
    bilal: /#\/candidate$/,
    chen: /#\/candidate$/,
  };
  for (const key of invitees) {
    const context = await newUserContext(browser);
    const p = await context.newPage();
    await signIn(p, USERS[key].email);
    await expect(p).toHaveURL(homes[key]);
    const u = USERS[key];
    if ('username' in u) {
      // Candidates choose a username before booking (docs/USERNAMES.md); set through the API, as the app does.
      const status = await p.evaluate(
        async (username) =>
          (
            await fetch('/api/me/username', {
              method: 'PUT',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ username }),
            })
          ).status,
        u.username,
      );
      expect(status, `username for ${key}`).toBe(200);
    }
    await context.storageState({ path: authFile(key) });
    await context.close();
  }
});
