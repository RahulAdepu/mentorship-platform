const THEME_KEY = 'miop_theme_v1';

/** The colour scheme the person picked last on this device. */
export function readStoredDarkMode(): boolean {
  try {
    return localStorage.getItem(THEME_KEY) === 'dark';
  } catch {
    return false;
  }
}

export function isDarkModeActive(): boolean {
  return document.documentElement.classList.contains('dark');
}

/** Applies the scheme to the page and, unless told not to, remembers it for the next visit. */
export function applyDarkMode(dark: boolean, remember = true): void {
  document.documentElement.classList.toggle('dark', dark);
  if (!remember) return;
  try {
    localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
  } catch {
    // Storage can be unavailable in restricted browsing modes; the choice then lasts until reload.
  }
}
