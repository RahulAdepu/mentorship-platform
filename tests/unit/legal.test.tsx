import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '@/app/App';
import { LEGAL_DOCS, LEGAL_INFO } from '@/features/legal/legalInfo';

const root = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

function openSignedOut(hash: string) {
  sessionStorage.clear();
  window.location.hash = hash;
  render(<App />);
}

afterEach(cleanup);

describe('Legal pages', () => {
  it.each(LEGAL_DOCS.map((d) => [d.slug, d.title]))('/legal/%s renders signed out', async (slug, title) => {
    openSignedOut(`#/legal/${slug}`);
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByText('Last updated:')).toBeInTheDocument();
    const toc = screen.getByRole('navigation', { name: 'On this page' });
    expect(within(toc).getAllByRole('link').length).toBeGreaterThan(2);
    // Signed out, the way back is to sign in, not into the app.
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '#/login');
  });

  it('lists every document on /legal and sends unknown slugs there', async () => {
    openSignedOut('#/legal/nope');
    expect(await screen.findByRole('heading', { level: 1, name: 'Legal' })).toBeInTheDocument();
    for (const d of LEGAL_DOCS)
      expect(screen.getAllByRole('link', { name: new RegExp(d.title) }).length).toBeGreaterThan(0);
  });

  it('contents links scroll within the page without changing the route', async () => {
    openSignedOut('#/legal/privacy');
    const toc = await screen.findByRole('navigation', { name: 'On this page' });
    fireEvent.click(within(toc).getByRole('link', { name: 'Your rights' }));
    expect(window.location.hash).toBe('#/legal/privacy');
    expect(document.activeElement).toHaveAttribute('id', 'rights');
  });

  it('the privacy policy says what candidates see of each other: usernames, not names', async () => {
    openSignedOut('#/legal/privacy');
    await screen.findByRole('heading', { level: 1, name: 'Privacy Policy' });
    const text = document.body.textContent ?? '';
    expect(text).toContain('the username each of them chose');
    expect(text).toContain('not their real name');
    expect(text).not.toContain('last initial');
    expect(LEGAL_INFO.lastUpdated).toBe('2026-12-27');
  });

  it('the privacy policy names the real processors and publishes no email address', async () => {
    openSignedOut('#/legal/privacy');
    await screen.findByRole('heading', { level: 1, name: 'Privacy Policy' });
    const text = document.body.textContent ?? '';
    for (const name of ['Cloudflare', 'Vercel', 'Resend', 'PIPEDA', 'DPDP', 'GDPR', 'My profile']) {
      expect(text).toContain(name);
    }
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
  });
});

describe('Site footer', () => {
  it('shows copyright, legal links and the developer credit on the login page', async () => {
    openSignedOut('#/login');
    const footer = await screen.findByRole('contentinfo');
    expect(footer).toHaveTextContent(`© 2026 ${LEGAL_INFO.owner}. All rights reserved.`);
    const legal = within(footer).getByRole('navigation', { name: 'Legal' });
    for (const [label, slug] of [
      ['Terms', 'terms'],
      ['Privacy', 'privacy'],
      ['Cookies', 'cookies'],
      ['Accessibility', 'accessibility'],
    ]) {
      expect(within(legal).getByRole('link', { name: label })).toHaveAttribute('href', `#/legal/${slug}`);
    }
    const gh = within(footer).getByRole('link', { name: /github/i });
    expect(gh).toHaveAttribute('href', 'https://github.com/RahulAdepu');
    expect(gh).toHaveAttribute('target', '_blank');
    expect(gh).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('the login page asks for agreement to the Terms and Privacy Policy', async () => {
    openSignedOut('#/login');
    const line = (await screen.findByText(/by continuing you agree to the/i)).closest('p')!;
    expect(within(line).getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', '#/legal/terms');
    expect(within(line).getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '#/legal/privacy');
  });

  it('is on every legal page too', async () => {
    openSignedOut('#/legal/terms');
    await screen.findByRole('heading', { level: 1, name: 'Terms of Service' });
    expect(screen.getByRole('contentinfo')).toHaveTextContent('Developed by Rahul Adepu');
  });
});

describe('Repository legal files', () => {
  it('security.txt has the RFC 9116 fields and a future expiry', () => {
    const txt = read('public/.well-known/security.txt');
    expect(txt).toMatch(/^Contact: https:\/\/github\.com\/RahulAdepu$/m);
    expect(txt).toMatch(/^Preferred-Languages: en$/m);
    expect(txt).not.toMatch(/mailto:|@/);
    const expires = /^Expires: (\S+)$/m.exec(txt)?.[1];
    expect(expires).toBeDefined();
    expect(Date.parse(expires!)).toBeGreaterThan(Date.now());
  });

  it('LICENSE reserves all rights and package.json is UNLICENSED', () => {
    expect(read('LICENSE')).toContain('All rights reserved.');
    const pkg = JSON.parse(read('package.json')) as { license: string; private: boolean; author: string };
    expect(pkg).toMatchObject({ license: 'UNLICENSED', private: true });
    expect(pkg.author).toContain('Rahul Adepu');
  });

  it('Vercel serves .well-known and robots.txt as files, not the app', () => {
    const vercel = JSON.parse(read('vercel.json')) as { rewrites: Array<{ source: string; destination: string }> };
    const spa = vercel.rewrites.find((r) => r.destination === '/index.html')!;
    const re = new RegExp(`^${spa.source}$`);
    expect(re.test('/.well-known/security.txt')).toBe(false);
    expect(re.test('/robots.txt')).toBe(false);
    expect(re.test('/some/page')).toBe(true);
    expect(read('public/robots.txt')).toMatch(/^User-agent: \*/m);
  });
});
