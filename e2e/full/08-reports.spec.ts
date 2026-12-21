import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { expectNoHorizontalOverflow, openAs, shot, waitForLoaded } from './helpers';

const istDate = (offsetDays: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offsetDays * 86_400_000));

async function downloadCsv(page: Page, button: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: button }).click();
  const file = await download;
  return { name: file.suggestedFilename(), text: readFileSync((await file.path())!, 'utf8') };
}

test.describe('Reports', () => {
  test('date range report and formula-safe CSV exports', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/reports');
    await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();
    await waitForLoaded(page);
    await expect(page.getByText(/^Interviews from \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}$/)).toBeVisible();

    // A range with nothing in it.
    await page.getByLabel('From', { exact: true }).fill(istDate(200));
    await page.getByLabel('To', { exact: true }).fill(istDate(210));
    await page.getByRole('button', { name: 'Show range' }).click();
    await expect(page.getByText(`Interviews from ${istDate(200)} to ${istDate(210)}`)).toBeVisible();
    await expect(page.getByText('No interviewers were active in this range.')).toBeVisible();

    // The range with this run's interviews.
    await page.getByLabel('From', { exact: true }).fill(istDate(-1));
    await page.getByLabel('To', { exact: true }).fill(istDate(30));
    await page.getByRole('button', { name: 'Show range' }).click();
    await expect(page.getByText(`Interviews from ${istDate(-1)} to ${istDate(30)}`)).toBeVisible();
    await expect(page.getByText('Bookings made').locator('..')).not.toContainText(/^Bookings made0$/);
    await expect(page.getByRole('rowheader', { name: 'Ivan Interviewer' })).toBeVisible();
    await expect(page.getByText('Average score').locator('..')).toContainText('4.0 / 5');
    await expectNoHorizontalOverflow(page, 'reports');
    await shot(page, 'reports-1280');

    const bookings = await downloadCsv(page, 'Bookings');
    expect(bookings.name).toMatch(/\.csv$/);
    expect(bookings.text.charCodeAt(0)).toBe(0xfeff); // BOM so Excel reads UTF-8
    expect(bookings.text).toContain("'=1+2"); // the "=1+2" topic is neutralised, not a live formula
    expect(bookings.text).not.toMatch(/(^|,)=1\+2/m);
    await expect(page.getByText(new RegExp(`${bookings.name} downloaded with \\d+ rows?\\.`))).toBeVisible();

    const scorecards = await downloadCsv(page, 'Scorecards');
    expect(scorecards.text).toContain('Asha Candidate');
    expect(scorecards.text).not.toContain('PRIVATE-NOTE');

    const activity = await downloadCsv(page, 'Interviewer activity');
    expect(activity.text).toContain('Ivan Interviewer');
    await context.close();
  });
});
