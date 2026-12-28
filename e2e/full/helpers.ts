import { expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IST_ZONE, formatDay, formatSlot } from '../../shared/datetime';

export const BASE_URL = 'http://localhost:5173';
const MAIL_SINK = 'http://127.0.0.1:8794/emails';
export const AUTH_DIR = path.join(tmpdir(), 'ui-e2e-auth');
export const SHOTS_DIR = path.join(tmpdir(), 'ui-e2e-shots');

export const USERS = {
  founder: { email: 'founder@e2e.test', name: 'Farah Founder', role: 'Founder' },
  cofounder: { email: 'cofounder@e2e.test', name: 'Cora Cofounder', role: 'Co-Founder' },
  interviewer: { email: 'interviewer@e2e.test', name: 'Ivan Interviewer', role: 'Interviewer' },
  asha: { email: 'asha@e2e.test', name: 'Asha Candidate', role: 'Candidate', username: 'asha_c' },
  bilal: { email: 'bilal@e2e.test', name: 'Bilal Candidate', role: 'Candidate', username: 'bilal_c' },
  chen: { email: 'chen@e2e.test', name: 'Chen Candidate', role: 'Candidate', username: 'chen_c' },
} as const;
export type UserKey = keyof typeof USERS;

export const authFile = (key: UserKey) => path.join(AUTH_DIR, `${key}.json`);

export interface SinkMail {
  id: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  receivedAt: string;
}

/** The only direct HTTP the suite does: read what the Worker "emailed". */
export async function sinkMails(to?: string): Promise<SinkMail[]> {
  const res = await fetch(MAIL_SINK);
  const all = (await res.json()) as SinkMail[];
  return to ? all.filter((m) => m.to.includes(to)) : all;
}

/** The browser zone every e2e context runs in (playwright configs use the same). */
export const E2E_TIMEZONE = 'America/Toronto';

const OTP_RE = /verification code is: (\d{6})/;

/** Each context gets its own client address, so the API's per-client rate limits behave like real users. */
let clientCounter = 20;
export async function newUserContext(
  browser: Browser,
  user?: UserKey,
  options: Parameters<Browser['newContext']>[0] = {},
): Promise<BrowserContext> {
  clientCounter += 1;
  return browser.newContext({
    baseURL: BASE_URL,
    // Like the owner (Canada): times show in Toronto by default, IST behind the switch.
    timezoneId: E2E_TIMEZONE,
    locale: 'en-US',
    viewport: { width: 1280, height: 800 },
    acceptDownloads: true,
    storageState: user ? authFile(user) : undefined,
    extraHTTPHeaders: { 'X-Forwarded-For': `10.20.0.${clientCounter}` },
    ...options,
  });
}

/** Opens a page for a user whose session `auth.setup.ts` saved. */
export async function openAs(browser: Browser, user: UserKey, route = '/', options = {}) {
  const context = await newUserContext(browser, user, options);
  const page = await context.newPage();
  await page.goto(`/#${route}`);
  // On phones "Sign out" sits in the closed menu, so check for the signed-in navigation instead.
  await expect(
    page
      .getByRole('complementary', { name: 'Primary sidebar navigation' })
      .or(page.getByRole('navigation', { name: 'Mobile bottom navigation' })),
  ).toBeVisible();
  return { context, page };
}

export function signOutButton(page: Page) {
  return page.getByRole('button', { name: 'Sign out' }).first();
}

/** Signs in through the login form, reading the one-time code from the mail sink. */
export async function signIn(page: Page, email: string) {
  if (!/#\/login/.test(page.url())) await page.goto('/#/login');
  const before = (await sinkMails(email)).length;
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Send verification code' }).click();
  await expect(page.getByLabel('6-digit verification code')).toBeVisible();

  let code = '';
  await expect
    .poll(
      async () => {
        const mine = await sinkMails(email);
        code = mine.length > before ? (OTP_RE.exec(mine[mine.length - 1]!.text)?.[1] ?? '') : '';
        return code;
      },
      { message: `OTP email for ${email}` },
    )
    .toMatch(/^\d{6}$/);

  await page.getByLabel('6-digit verification code').fill(code);
  await page.getByRole('button', { name: 'Verify & sign in' }).click();
  await expect(signOutButton(page)).toBeVisible();
}

/** Fills and saves the first-time "Choose your username" screen (docs/USERNAMES.md). */
export async function chooseUsername(page: Page, username: string) {
  await page.getByRole('textbox', { name: 'Username' }).fill(username);
  await page.getByRole('button', { name: 'Save username' }).click();
  await expect(page).toHaveURL(/#\/candidate$/);
}

/** Navigates with the in-app hash router (no reload). */
export async function goTo(page: Page, route: string) {
  await page.evaluate((r) => {
    window.location.hash = `#${r}`;
  }, route);
}

export async function shot(page: Page, name: string) {
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), fullPage: true });
}

export async function expectNoHorizontalOverflow(page: Page, label: string) {
  const sizes = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(sizes.scrollWidth, `${label} overflows horizontally`).toBeLessThanOrEqual(sizes.clientWidth);
}

/** Waits until no spinner ("role=status" loading states) is visible. */
export async function waitForLoaded(page: Page) {
  await expect(page.getByRole('status').filter({ hasText: /loading|verifying|building/i })).toHaveCount(0);
}

/**
 * Test-only time travel. The Worker only lets staff mark attendance and score an interview once it
 * has started, and slots can only be created for upcoming Saturdays, so this moves the slot of a
 * candidate's confirmed booking into the past directly in the local D1 file (never a remote DB).
 */
export function moveInterviewToPast(candidateEmail: string, hoursAgo = 2) {
  if (!/^[\w.+-]+@[\w.-]+$/.test(candidateEmail)) throw new Error('unexpected email');
  const start = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const end = new Date(Date.now() - (hoursAgo - 1) * 3_600_000).toISOString();
  const dateIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(start));
  const sql =
    `UPDATE interview_slots SET date_ist = '${dateIst}', start_utc = '${start}', end_utc = '${end}', ` +
    `booking_deadline_utc = '${start}' ` +
    `WHERE id IN (SELECT b.slot_id FROM bookings b JOIN users u ON u.id = b.candidate_id ` +
    `WHERE u.email = '${candidateEmail}' AND b.status = 'CONFIRMED');`;
  const dir = mkdtempSync(path.join(tmpdir(), 'ui-e2e-sql-'));
  const file = path.join(dir, 'time-travel.sql');
  writeFileSync(file, sql);
  const persistDir = process.env.E2E_PERSIST_DIR ?? path.join(tmpdir(), 'ui-e2e-d1');
  const isWindows = process.platform === 'win32';
  const result = spawnSync(
    isWindows ? 'npx.cmd' : 'npx',
    [
      'wrangler',
      'd1',
      'execute',
      'mentorship-dev',
      '--env',
      'dev',
      '--local',
      '--persist-to',
      persistDir,
      '--file',
      file,
    ],
    { encoding: 'utf8', shell: isWindows, env: { ...process.env, CI: '1' } },
  );
  rmSync(dir, { recursive: true, force: true });
  if (result.status !== 0) throw new Error(`time travel failed: ${result.stderr || result.stdout}`);
}

/** The Saturday the booking pages pre-select (the second upcoming Saturday in IST). */
export function upcomingSaturdaysIst(count = 4, from = new Date()): string[] {
  const ist = new Date(from.getTime() + 330 * 60_000);
  const day = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
  const until = (6 - new Date(day).getUTCDay() + 7) % 7;
  return Array.from({ length: count }, (_, i) =>
    new Date(day + (until + i * 7) * 86_400_000).toISOString().slice(0, 10),
  );
}

/** "Sat, Jan 9": a Saturday tab / heading (the dates are India dates). */
export const saturdayLabel = (dateIst: string) => formatDay(`${dateIst}T12:00:00+05:30`, IST_ZONE);

/** How the app shows a slot that starts at `hhmm` India time on `dateIst`, in `zone` (Toronto by default). */
export function slotText(dateIst: string, hhmm: string, minutes = 60, zone = E2E_TIMEZONE): string {
  const start = new Date(`${dateIst}T${hhmm}:00+05:30`);
  return formatSlot(start, new Date(start.getTime() + minutes * 60_000), zone);
}

/** Selects the <option> whose text contains every piece (option labels carry zone-dependent times). */
export async function selectOptionContaining(select: Locator, ...pieces: string[]) {
  let option = select.locator('option');
  for (const piece of pieces) option = option.filter({ hasText: piece });
  await select.selectOption({ label: (await option.first().textContent())! });
}
