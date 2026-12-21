import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** Reads the light (:root) and dark (.dark) theme tokens from the stylesheet. */
const css = readFileSync(path.resolve(__dirname, '../../src/styles/index.css'), 'utf8');
function tokens(selector: ':root' | '.dark'): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  const block = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

type Rgb = [number, number, number];
function parse(value: string): Rgb {
  if (value.startsWith('#')) {
    const hex = value.slice(1);
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;
  }
  const [h, s, l] = value.split(/\s+/).map((part) => parseFloat(part)) as [number, number, number];
  const sat = s / 100;
  const light = l / 100;
  const a = sat * Math.min(light, 1 - light);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}
const luminance = (rgb: Rgb) => {
  const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(parse(a)), luminance(parse(b))].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const PAIRS: Array<[string, string]> = [
  ['primary-foreground', 'primary'],
  ['destructive-foreground', 'destructive'],
  ['secondary-foreground', 'secondary'],
  ['foreground', 'background'],
  ['color-ink', 'color-surface'],
  ['color-ink', 'color-surface-elevated'],
  ['color-ink-muted', 'color-surface-elevated'],
  ['color-ink-muted', 'color-surface'],
];

describe('theme contrast (WCAG AA, 4.5:1 for normal text)', () => {
  for (const theme of [':root', '.dark'] as const) {
    const t = tokens(theme);
    for (const [fg, bg] of PAIRS) {
      it(`${theme === ':root' ? 'light' : 'dark'}: ${fg} on ${bg}`, () => {
        expect(t[fg], `${fg} defined`).toBeTruthy();
        expect(t[bg], `${bg} defined`).toBeTruthy();
        expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
