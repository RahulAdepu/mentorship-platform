import { expect, test, type Page } from '@playwright/test';
import { expectNoHorizontalOverflow, newUserContext, openAs, shot, waitForLoaded, type UserKey } from './helpers';

/** Every visible form control has a label, and every button has a name (icon-only ones via aria-label). */
async function expectAccessibleControls(page: Page, label: string) {
  const problems = await page.evaluate(() => {
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    };
    const named = (el: Element) =>
      Boolean(
        el.getAttribute('aria-label')?.trim() ||
        el.getAttribute('aria-labelledby') ||
        ((el as HTMLInputElement).labels?.length ?? 0) > 0 ||
        el.closest('label'),
      );
    const out: string[] = [];
    for (const el of document.querySelectorAll('input:not([type=hidden]), select, textarea')) {
      if (visible(el) && !named(el))
        out.push(`unlabelled ${el.tagName.toLowerCase()} ${el.getAttribute('name') ?? ''}`);
    }
    for (const el of document.querySelectorAll('button, a[href]')) {
      if (visible(el) && !el.textContent?.trim() && !el.getAttribute('aria-label')?.trim() && !el.getAttribute('title'))
        out.push(`unnamed ${el.tagName.toLowerCase()} ${el.outerHTML.slice(0, 80)}`);
    }
    return out;
  });
  expect(problems, label).toEqual([]);
}

const PAGES: Array<{ user: UserKey; routes: string[] }> = [
  {
    user: 'founder',
    routes: [
      '/admin',
      '/admin/bookings',
      '/admin/bookings?tab=waitlist',
      '/admin/bookings?tab=switches',
      '/admin/schedule',
      '/admin/users',
      '/admin/users?tab=audit',
      '/admin/settings',
      '/interviewer/evaluations',
      '/ops',
      '/ops?tab=demos',
      '/ops?tab=notifications',
      '/ops?tab=audit',
      '/ops?tab=backups',
      '/reports',
      '/profile',
    ],
  },
  { user: 'interviewer', routes: ['/interviewer', '/interviewer/evaluations', '/profile'] },
  { user: 'asha', routes: ['/candidate', '/candidate/slots', '/candidate/history', '/profile'] },
];

const WIDTHS = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

const shotName = (user: string, route: string, width: number) =>
  `${user}${route.replace(/[/?=]+/g, '-')}-${width}`.replace(/-+/g, '-');

test.describe('Every page at desktop and phone width', () => {
  for (const { user, routes } of PAGES) {
    for (const viewport of WIDTHS) {
      test(`${user} pages at ${viewport.width}px`, async ({ browser }) => {
        const { context, page } = await openAs(browser, user, routes[0]!, { viewport });
        for (const route of routes) {
          await page.goto(`/#${route}`);
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
          await waitForLoaded(page);
          await expect(page.getByText(/GMT[+-]\d/)).toHaveCount(0); // India times are labelled IST, never GMT+5:30
          await expect(page.getByText(/INTERNAL_ERROR|VALIDATION_ERROR|\[object Object\]|undefined|NaN/)).toHaveCount(
            0,
          );
          await expectNoHorizontalOverflow(page, `${user} ${route} @${viewport.width}`);
          await expectAccessibleControls(page, `${user} ${route}`);
          await shot(page, shotName(user, route, viewport.width));
        }
        if (viewport.width < 768) {
          await page.getByRole('button', { name: 'Open navigation menu' }).click();
          await expect(page.getByRole('navigation', { name: 'Mobile menu' })).toBeVisible();
          // Wait for the slide-in to finish: the panel ends flush with the right edge, fully on screen.
          const panel = page.getByRole('dialog', { name: 'Navigation' });
          await expect
            .poll(async () => {
              const box = await panel.boundingBox();
              return box ? Math.round(box.x + box.width) : -1;
            })
            .toBe(viewport.width);
          await expectNoHorizontalOverflow(page, `${user} mobile menu`);
          await shot(page, `${user}-mobile-menu-390`);
          // The menu floats over the page: the backdrop closes it, and so does Escape.
          await page.mouse.click(10, viewport.height / 2);
          await expect(page.getByRole('dialog', { name: 'Navigation' })).toHaveCount(0);
          await page.getByRole('button', { name: 'Open navigation menu' }).click();
          await page.keyboard.press('Escape');
          await expect(page.getByRole('dialog', { name: 'Navigation' })).toHaveCount(0);
        }
        await context.close();
      });
    }
  }

  test('schedule break rows stay on one line with their delete button at 390px', async ({ browser }) => {
    const { context, page } = await openAs(browser, 'founder', '/admin/schedule', {
      viewport: { width: 390, height: 844 },
    });
    await waitForLoaded(page);
    const rows = page.getByTestId('break-row');
    expect(await rows.count()).toBeGreaterThan(0);
    for (const row of await rows.all()) {
      const box = (await row.boundingBox())!;
      const del = (await row.getByRole('button', { name: /^Remove / }).boundingBox())!;
      // The delete button sits inside the row, on the right, not wrapped onto a line of its own.
      expect(del.y).toBeGreaterThanOrEqual(box.y);
      expect(del.y + del.height).toBeLessThanOrEqual(box.y + box.height + 1);
      expect(del.x).toBeGreaterThan(box.x + box.width / 2);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      await expect(row).toContainText('IST');
    }
    await shot(page, 'schedule-breaks-390');
    await context.close();
  });

  test('keyboard focus is visible', async ({ browser }) => {
    const context = await newUserContext(browser);
    const page = await context.newPage();
    await page.goto('/#/login');
    await page.getByLabel('Email address').focus();
    await page.keyboard.press('Tab');
    const ring = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const s = getComputedStyle(el);
      return { tag: el.tagName, outline: s.outlineStyle, shadow: s.boxShadow };
    });
    expect(['BUTTON', 'A', 'INPUT', 'SELECT']).toContain(ring.tag);
    expect(ring.outline !== 'none' || ring.shadow !== 'none').toBe(true);
    await context.close();
  });

  test('legal pages signed out, at desktop and phone width', async ({ browser }) => {
    const LEGAL = ['terms', 'privacy', 'cookies', 'acceptable-use', 'accessibility', 'copyright'];
    for (const viewport of WIDTHS) {
      const context = await newUserContext(browser, undefined, { viewport });
      const page = await context.newPage();
      for (const slug of LEGAL) {
        await page.goto(`/#/legal/${slug}`);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(page.getByRole('navigation', { name: 'On this page' })).toBeVisible();
        await expect(page.getByRole('contentinfo')).toContainText('All rights reserved.');
        await expectNoHorizontalOverflow(page, `legal ${slug} @${viewport.width}`);
        await expectAccessibleControls(page, `legal ${slug}`);
        await shot(page, `legal-${slug}-${viewport.width}`);
      }
      await context.close();
    }
  });

  test('security.txt and robots.txt are served as plain files', async ({ request }) => {
    const sec = await request.get('/.well-known/security.txt');
    expect(sec.ok()).toBe(true);
    expect(await sec.text()).toContain('Contact: https://github.com/RahulAdepu');
    expect(await (await request.get('/robots.txt')).text()).toContain('User-agent: *');
  });

  test('login page at phone width', async ({ browser }) => {
    const context = await newUserContext(browser, undefined, { viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto('/#/login');
    await expect(page.getByRole('heading', { name: 'Mentorship Interview Platform' })).toBeVisible();
    await expectNoHorizontalOverflow(page, 'login @390');
    await shot(page, 'login-390');
    await context.close();
  });
});
