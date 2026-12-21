import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow, newUserContext, openAs, shot, waitForLoaded, type UserKey } from './helpers';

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
      '/admin/settings',
      '/interviewer/evaluations',
      '/ops',
      '/ops?tab=demos',
      '/ops?tab=notifications',
      '/ops?tab=audit',
      '/reports',
      '/security',
    ],
  },
  { user: 'interviewer', routes: ['/interviewer', '/interviewer/evaluations', '/security'] },
  { user: 'asha', routes: ['/candidate', '/candidate/slots', '/candidate/history', '/security'] },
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
          await expect(page.getByText(/GMT[+-]\d/)).toHaveCount(0); // IST times carry the IST label
          await expect(page.getByText(/INTERNAL_ERROR|VALIDATION_ERROR|\[object Object\]|undefined|NaN/)).toHaveCount(
            0,
          );
          await expectNoHorizontalOverflow(page, `${user} ${route} @${viewport.width}`);
          await shot(page, shotName(user, route, viewport.width));
        }
        if (viewport.width < 768) {
          await page.getByRole('button', { name: 'Open navigation menu' }).click();
          await expect(page.getByRole('navigation', { name: 'Mobile menu' })).toBeVisible();
          await expectNoHorizontalOverflow(page, `${user} mobile menu`);
          await shot(page, `${user}-mobile-menu-390`);
        }
        await context.close();
      });
    }
  }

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
