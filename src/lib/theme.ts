const THEME_KEY = 'miop_theme_v1';

/** Browser bar colour per scheme: the surface colour of each theme. */
const THEME_COLORS = { dark: '#181715', light: '#ffffff' } as const;

/** Dark unless the person picked light on this device. */
export function readStoredDarkMode(): boolean {
  try {
    return localStorage.getItem(THEME_KEY) !== 'light';
  } catch {
    return true;
  }
}

export function isDarkModeActive(): boolean {
  return document.documentElement.classList.contains('dark');
}

/** Applies the scheme to the page and, unless told not to, remembers it for the next visit. */
export function applyDarkMode(dark: boolean, remember = true): void {
  document.documentElement.classList.toggle('dark', dark);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? THEME_COLORS.dark : THEME_COLORS.light);
  if (!remember) return;
  try {
    localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
  } catch {
    // Storage can be unavailable in restricted browsing modes; the choice then lasts until reload.
  }
}
