import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow, openAs, shot, sinkMails, waitForLoaded } from './helpers';

const tomorrowIst = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 86_400_000));

test.describe('Technical operations', () => {
  test('change requests: create, move through the lifecycle, edit', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/ops');
    await expect(page.getByRole('heading', { name: 'Technical operations' })).toBeVisible();
    await waitForLoaded(page);
    await expect(page.getByText('No change requests')).toBeVisible();

    const dialog = page.getByRole('dialog', { name: /change request/ });
    await page.getByRole('button', { name: 'New change request' }).click();
    await dialog.getByLabel('Title').fill('ab');
    await dialog.getByLabel('What should change, and why?').fill('Too short title should be blocked');
    await dialog.getByRole('button', { name: 'Save' }).click();
    expect(await dialog.getByLabel('Title').evaluate((el: HTMLInputElement) => el.validity.valid)).toBe(false);

    await dialog.getByLabel('Title').fill('E2E: speed up slot list');
    await dialog.getByLabel('Area (optional)').fill('Booking');
    await dialog.getByLabel('Priority').selectOption('P1');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Change request created.')).toBeVisible();
    await expect(page.getByText('E2E: speed up slot list')).toBeVisible();
    await expect(page.getByText('Proposed', { exact: true })).toBeVisible();

    for (const step of ['triaged', 'in progress', 'in review', 'approved', 'deployed']) {
      await page.getByRole('button', { name: `Move to ${step}` }).click();
      await expect(page.getByText(`Moved to ${step}.`)).toBeVisible();
    }
    await expect(page.getByText('Deployed', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Move to/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Edit' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit change request' });
    await edit.getByLabel('Assigned to').selectOption({ label: 'Ivan Interviewer' });
    await edit.getByLabel('Developer notes').fill('Added an index on date_ist');
    await edit.getByLabel('QA notes').fill('Verified on staging');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Change request updated.')).toBeVisible();
    await expect(page.getByText(/with Ivan Interviewer/)).toBeVisible();
    await expect(page.getByText('Dev: Added an index on date_ist')).toBeVisible();
    await expect(page.getByText('QA: Verified on staging')).toBeVisible();
    await expectNoHorizontalOverflow(page, 'ops changes');
    await shot(page, 'ops-changes-1280');
    await context.close();
  });

  test('demos: validation, schedule, complete, and the presenter sees it', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/ops?tab=demos');
    await waitForLoaded(page);
    const dialog = page.getByRole('dialog', { name: 'Schedule a demo' });

    async function fillDemo(title: string, start: string, end: string, link: string) {
      await page.getByRole('button', { name: 'Schedule a demo' }).click();
      await dialog.getByLabel('Title').fill(title);
      await dialog.getByLabel('Presenter').selectOption({ label: 'Ivan Interviewer' });
      await dialog.getByLabel('Date').fill(tomorrowIst());
      await dialog.getByLabel('Starts (IST)').fill(start);
      await dialog.getByLabel('Ends (IST)').fill(end);
      await dialog.getByLabel('Meeting link (optional)').fill(link);
      await dialog.getByRole('checkbox', { name: 'Cora Cofounder' }).check();
      await dialog.getByRole('button', { name: 'Schedule demo' }).click();
    }

    await fillDemo('Scorecard walkthrough', '18:30', '18:00', 'https://meet.example.com/abc');
    await expect(dialog.getByRole('alert')).toHaveText('The end time must be after the start time.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    await fillDemo('Scorecard walkthrough', '18:00', '18:30', 'javascript:alert(1)');
    await expect(dialog.getByRole('alert')).toHaveText('The meeting link must start with http:// or https://.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    await fillDemo('Scorecard walkthrough', '18:00', '18:30', 'https://meet.example.com/abc');
    await expect(page.getByText('Demo scheduled.')).toBeVisible();
    await expect(page.getByText(/[AP]M( \(\+1\))? · Ivan Interviewer with Cora Cofounder/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'https://meet.example.com/abc' })).toBeVisible();

    await fillDemo('Reports demo', '19:00', '19:30', '');
    await expect(page.getByText('Demo scheduled.')).toBeVisible();
    // Complete the second one (cards list the newest first; the innermost match is the card itself).
    const reportsDemo = page
      .getByRole('main')
      .locator('div')
      .filter({ has: page.getByText('Reports demo', { exact: true }) })
      .filter({ has: page.getByRole('button', { name: 'Complete' }) })
      .last();
    await reportsDemo.getByRole('button', { name: 'Complete' }).click();
    const complete = page.getByRole('dialog', { name: 'Complete demo' });
    await complete.getByLabel('Summary').fill('Shown the new reports; ship next week.');
    await complete.getByRole('button', { name: 'Mark complete' }).click();
    await expect(page.getByText('Demo marked complete.')).toBeVisible();
    await expect(page.getByText('Shown the new reports; ship next week.')).toBeVisible();
    await shot(page, 'ops-demos-1280');

    const ivan = await openAs(browser, 'interviewer', '/interviewer');
    await expect(ivan.page.getByRole('heading', { name: 'Demos' })).toBeVisible();
    await expect(ivan.page.getByText('Scorecard walkthrough')).toBeVisible();
    await expect(ivan.page.getByText('Reports demo')).toHaveCount(0);
    await expect(ivan.page.getByRole('link', { name: 'Join' })).toHaveAttribute('href', 'https://meet.example.com/abc');
    await ivan.context.close();
    await context.close();
  });

  test('notifications: "Deliver now" sends queued email to the mail sink', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/ops?tab=notifications');
    await waitForLoaded(page);
    await expect(page.getByText(/to asha@e2e\.test/).first()).toBeVisible();
    await shot(page, 'ops-notifications-before-1280');

    const before = (await sinkMails()).filter((m) => !/verification code/i.test(m.subject)).length;
    await page.getByRole('button', { name: 'Deliver now' }).click();
    await expect(page.getByText('Delivery run finished. See the list for results.')).toBeVisible();
    await expect(page.getByText('Sent', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/^Sent \w{3}, \w{3} \d{1,2}, \d{1,2}(:\d{2})? [AP]M$/).first()).toBeVisible();

    await expect
      .poll(async () => (await sinkMails()).filter((m) => !/verification code/i.test(m.subject)).length)
      .toBeGreaterThan(before);
    const ashaMail = (await sinkMails('asha@e2e.test')).filter((m) => !/verification code/i.test(m.subject));
    expect(ashaMail.length).toBeGreaterThan(0);
    expect(ashaMail.map((m) => m.text).join('\n')).not.toContain('PRIVATE-NOTE');
    await shot(page, 'ops-notifications-1280');
    await context.close();
  });

  test('audit trail lists recent changes', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/ops?tab=audit');
    await waitForLoaded(page);
    const table = page.getByRole('table', { name: 'Most recent changes, newest first' });
    await expect(table).toBeVisible();
    expect(await table.getByRole('row').count()).toBeGreaterThan(10);
    await expect(table.getByRole('row').nth(1)).toContainText(/\d [AP]M/);
    await expect(table).toContainText('Farah Founder');
    await expectNoHorizontalOverflow(page, 'ops audit');
    await shot(page, 'ops-audit-1280');
    await context.close();
  });

  test('backups: the founder runs one now and it is listed; the co-founder can only look', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/ops?tab=backups');
    await waitForLoaded(page);
    await expect(page.getByRole('heading', { name: 'Database backups' })).toBeVisible();
    await expect(page.getByText(/Every Sunday at 04:00 UTC/)).toBeVisible();
    await page.getByRole('button', { name: 'Run backup now' }).click();
    const dialog = page.getByRole('dialog', { name: 'Back up the database now?' });
    await dialog.getByRole('button', { name: 'Run backup' }).click();
    await expect(page.getByText(/^Backup \d{4}-\d{2}-\d{2}T\d{4}Z (finished|started)/)).toBeVisible();
    const row = page.getByTestId('backup-row').first();
    // A large database continues on the cron; wrangler dev here has no cron, so fire it by hand if needed.
    await expect
      .poll(
        async () => {
          const text = (await row.textContent()) ?? '';
          if (!text.includes('Incomplete')) return text;
          await fetch('http://127.0.0.1:8793/cdn-cgi/local/scheduled');
          await page.reload();
          await waitForLoaded(page);
          return (await row.textContent()) ?? '';
        },
        { timeout: 30_000 },
      )
      .toContain('Complete');
    await expect(row).toContainText('Manual');
    await expect(row).toContainText(/\d+ rows · \d+ tables/);
    await expectNoHorizontalOverflow(page, 'ops backups');
    await shot(page, 'ops-backups-1280');
    await context.close();

    const co = await openAs(browser, 'cofounder', '/ops?tab=backups');
    await waitForLoaded(co.page);
    await expect(co.page.getByTestId('backup-row').first()).toContainText('Complete');
    await expect(co.page.getByRole('button', { name: 'Run backup now' })).toHaveCount(0);
    await co.context.close();
  });
});
