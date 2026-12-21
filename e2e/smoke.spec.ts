import { expect, test, type Page } from '@playwright/test';

/**
 * Smoke tests against the in-memory local demo backend (see playwright.config.ts).
 * The backend lives inside the page, so tests navigate with in-app links rather than page reloads.
 */

async function completeLogin(page: Page, email: string) {
  await page.getByLabel(/email address/i).fill(email);
  await page.getByRole('button', { name: /send verification code/i }).click();
  const preview = page.getByText(/local dev otp preview/i).locator('..');
  await expect(preview).toContainText(/\b\d{6}\b/);
  const code = /\b\d{6}\b/.exec((await preview.textContent()) ?? '')?.[0];
  if (!code) throw new Error('No OTP code in the local dev preview');
  await page.getByLabel(/6-digit verification code/i).fill(code);
  await page.getByRole('button', { name: /verify & sign in/i }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

async function signIn(page: Page, email: string) {
  await page.goto('/#/login');
  await completeLogin(page, email);
}

/** Changes the hash route without reloading the page (a reload would reset the in-memory backend). */
async function goToRoute(page: Page, path: string) {
  await page.evaluate((p) => {
    window.location.hash = `#${p}`;
  }, path);
}

test('founder signs in with an OTP and lands on the admin dashboard', async ({ page }) => {
  await signIn(page, 'founder@example.com');
  await expect(page).toHaveURL(/#\/admin$/);
  await expect(page.getByRole('heading', { name: 'Admin & Operations Portal' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Needs attention' })).toBeVisible();
});

test('candidate books an open slot and sees it as their booking', async ({ page }) => {
  await signIn(page, 'candidate@example.com');
  await expect(page.getByRole('heading', { name: 'No upcoming interview booked' })).toBeVisible();

  await page.getByRole('link', { name: 'Book Slot' }).click();
  await expect(page.getByRole('heading', { name: 'Book Saturday Interview' })).toBeVisible();
  await page.getByRole('button', { name: 'Book slot' }).first().click();

  const dialog = page.getByRole('dialog', { name: 'Confirm Interview Booking' });
  await dialog.getByLabel('Optional topic / prep link').fill('E2E system design prep');
  await dialog.getByRole('button', { name: 'Confirm booking' }).click();

  await expect(page.getByText(/interview confirmed for/i)).toBeVisible();
  await expect(page.getByText('Your Confirmed Interview')).toBeVisible();
  await expect(page.getByText('Topic: E2E system design prep')).toBeVisible();

  await page.getByRole('link', { name: 'Candidate Home' }).click();
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No upcoming interview booked' })).toBeHidden();
});

test('candidate is kept out of staff pages', async ({ page }) => {
  await signIn(page, 'candidate@example.com');
  for (const path of ['/admin', '/admin/bookings', '/interviewer/evaluations', '/ops', '/reports']) {
    await goToRoute(page, path);
    await expect(page.getByText('Access restricted')).toBeVisible();
  }
});

test("signing out and in as someone else doesn't show the previous user's data", async ({ page }) => {
  await signIn(page, 'candidate@example.com');
  await page.getByRole('link', { name: 'Book Slot' }).click();
  await page.getByRole('button', { name: 'Book slot' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Confirm Interview Booking' });
  await dialog.getByLabel('Optional topic / prep link').fill('PRIVATE-TOPIC-OF-ANANYA');
  await dialog.getByRole('button', { name: 'Confirm booking' }).click();
  await expect(page.getByText('Topic: PRIVATE-TOPIC-OF-ANANYA')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel(/email address/i)).toBeVisible();
  await completeLogin(page, 'dev.patel@example.com');

  await expect(page.getByText('dev.patel@example.com')).toBeVisible();
  await expect(page.getByText('candidate@example.com')).toBeHidden();
  await expect(page.getByRole('heading', { name: /welcome, ananya/i })).toBeHidden();

  await page.getByRole('link', { name: 'Book Slot' }).click();
  await expect(page.getByRole('heading', { name: 'Book Saturday Interview' })).toBeVisible();
  await expect(page.getByText(/PRIVATE-TOPIC-OF-ANANYA/)).toBeHidden();
});

test('every role edits their own profile on the My Profile tab', async ({ page }) => {
  await signIn(page, 'interviewer@example.com');
  await expect(page.getByRole('link', { name: 'Security & RBAC' })).toHaveCount(0);
  await page.getByRole('link', { name: 'My Profile' }).first().click();
  await expect(page.getByRole('heading', { name: 'My Profile', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Build your profile' }).click();
  await page.getByLabel('Headline').fill('Staff engineer, system design interviews');
  await page.getByLabel('New skill').fill('System design');
  await page.getByLabel('Level', { exact: true }).selectOption('EXPERT');
  await page.getByRole('button', { name: 'Add skill' }).click();
  await page.getByLabel('GitHub').fill('https://github.com/rohan');
  await page.getByRole('button', { name: 'Save profile' }).click();

  await expect(page.getByText('Profile saved.')).toBeVisible();
  await expect(page.getByText('Staff engineer, system design interviews')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Skills' }).getByText('Expert')).toBeVisible();
  await expect(page.getByRole('link', { name: /github/i })).toHaveAttribute('href', 'https://github.com/rohan');

  // An assigned candidate's profile opens read-only from the schedule.
  await page.getByRole('link', { name: 'My Schedule' }).first().click();
  await page.getByRole('button', { name: 'View profile of Dev Patel' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Profile: Dev Patel' });
  await expect(dialog.getByText('Backend engineer moving into distributed systems')).toBeVisible();
  await expect(dialog.getByText('+44 20 7946 0000')).toHaveCount(0);
});
