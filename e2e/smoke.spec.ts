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
