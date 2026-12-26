import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { expectNoHorizontalOverflow, moveInterviewToPast, openAs, shot, waitForLoaded } from './helpers';

const PRIVATE_NOTE = 'PRIVATE-NOTE-hesitant on trade-offs';
const FEEDBACK = 'Clear thinking on caching; practise estimating load before designing.';

async function fillScorecard(page: Page, scores: number[], feedback: string) {
  const dialog = page.getByRole('dialog', { name: 'Scorecard: Asha Candidate' });
  await expect(dialog).toBeVisible();
  const groups = dialog.getByRole('group');
  await expect(groups).toHaveCount(scores.length);
  for (const [i, score] of scores.entries()) {
    await groups.nth(i).getByText(String(score), { exact: true }).click();
    await expect(groups.nth(i).getByRole('radio', { name: String(score) })).toBeChecked();
  }
  await dialog.getByLabel('Outcome').selectOption({ label: 'Yes' });
  await dialog.getByLabel('Feedback for the candidate').fill(feedback);
  await dialog.getByLabel('Private notes').fill(PRIVATE_NOTE);
  await dialog.getByRole('button', { name: 'Save scorecard' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/Scorecard saved for Asha Candidate/)).toBeVisible();
}

test.describe('Interviewer schedule and scorecards', () => {
  test('interviewer sees assigned interviews and can add them to a calendar', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'interviewer', '/interviewer');
    await expect(page.getByRole('heading', { name: 'My schedule' })).toBeVisible();
    await waitForLoaded(page);
    await expect(page.getByText('Asha Candidate', { exact: true })).toBeVisible();
    await expect(page.getByText('Bilal Candidate', { exact: true })).toBeVisible();
    await expect(page.getByText('Chen Candidate', { exact: true })).toHaveCount(0); // not assigned to Ivan
    await expect(page.getByText('Topic: =1+2')).toBeVisible();

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Add to calendar' }).first().click();
    const ics = readFileSync((await (await download).path())!, 'utf8');
    expect(ics).toContain('SUMMARY:Mentorship interview: Asha Candidate');
    await expectNoHorizontalOverflow(page, 'interviewer schedule');
    await shot(page, 'interviewer-schedule-1280');

    // Staff-only portals stay closed to interviewers.
    await page.goto('/#/admin/users');
    await expect(page.getByText('Access restricted')).toBeVisible();
    await context.close();
  });

  test('attendance, scorecard, publish, and the candidate sees only public feedback', async ({ browser }) => {
    moveInterviewToPast('asha@e2e.test');
    moveInterviewToPast('bilal@e2e.test', 3);

    const ivan = await openAs(browser, 'interviewer', '/interviewer');
    const page = ivan.page;
    await waitForLoaded(page);
    await expect(page.getByRole('heading', { name: 'Past interviews' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Nothing assigned yet' })).toBeVisible();

    await page.getByLabel('Attendance for Bilal Candidate').selectOption('NO_SHOW');
    await expect(page.getByText('Attendance saved for Bilal Candidate.')).toBeVisible();
    await page.getByLabel('Attendance for Asha Candidate').selectOption('PRESENT');
    await expect(page.getByText('Attendance saved for Asha Candidate.')).toBeVisible();
    await expect(page.getByLabel('Attendance for Asha Candidate')).toHaveValue('PRESENT');
    await shot(page, 'interviewer-attendance-1280');

    // Scorecard opened from the schedule. First with feedback too short to publish.
    await page.getByRole('link', { name: 'Scorecard' }).click();
    await expect(page).toHaveURL(/#\/interviewer\/evaluations/);
    await fillScorecard(page, [4, 3, 5, 4], 'Good');
    await expect(page.getByText('Draft', { exact: true })).toBeVisible();
    await expect(page.getByText(PRIVATE_NOTE)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Publish to candidate' })).toHaveCount(0); // interviewers can't
    await shot(page, 'interviewer-scorecard-saved-1280');

    // The admin cannot publish without enough feedback.
    const admin = await openAs(browser, 'founder', '/interviewer/evaluations');
    await waitForLoaded(admin.page);
    await admin.page.getByRole('button', { name: 'Publish to candidate' }).click();
    await expect(admin.page.getByRole('alert')).toHaveText(
      'Add candidate feedback (at least 10 characters) before publishing.',
    );

    // The interviewer improves the feedback; the admin publishes.
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByRole('dialog').getByLabel('Feedback for the candidate').fill(FEEDBACK);
    await page.getByRole('dialog').getByRole('button', { name: 'Save scorecard' }).click();
    await expect(page.getByText(/Scorecard saved for Asha Candidate/)).toBeVisible();

    await admin.page.reload();
    await waitForLoaded(admin.page);
    await admin.page.getByRole('button', { name: 'Publish to candidate' }).click();
    await expect(admin.page.getByText('Published to Asha Candidate.')).toBeVisible();
    await expect(admin.page.getByText('Published', { exact: true })).toBeVisible();
    await expect(admin.page.getByRole('button', { name: 'Unpublish' })).toBeVisible();
    await shot(admin.page, 'admin-evaluations-1280');

    // Candidate: published scores and feedback, never the private notes.
    const asha = await openAs(browser, 'asha', '/candidate/history');
    await waitForLoaded(asha.page);
    await expect(asha.page.getByText(FEEDBACK)).toBeVisible();
    await expect(asha.page.getByText('Overall: 4.0 / 5')).toBeVisible();
    await expect(asha.page.getByText(/PRIVATE-NOTE/)).toHaveCount(0);
    await expect(asha.page.getByText('PRESENT', { exact: true })).toBeVisible();
    await shot(asha.page, 'candidate-results-1280');
    await asha.page.getByRole('link', { name: 'Candidate Home' }).click();
    await expect(asha.page.getByText('Latest published feedback')).toBeVisible();
    await expect(asha.page.getByText(FEEDBACK)).toBeVisible();
    expect(await asha.page.content()).not.toContain('PRIVATE-NOTE');

    await ivan.context.close();
    await admin.context.close();
    await asha.context.close();
  });
});
