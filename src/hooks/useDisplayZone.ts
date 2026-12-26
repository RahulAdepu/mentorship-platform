import { createContext, useContext } from 'react';
import { IST_ZONE, detectBrowserTimeZone, friendlyZoneName, isIndiaTimeZone } from '@/lib/datetime';

/** Which zone every time on screen is shown in: the viewer's own (default) or IST. */
export interface DisplayZone {
  /** Pass this to the datetime formatters. */
  zone: string;
  /** The browser's zone. */
  localZone: string;
  /** IST is being shown (always true when the viewer is in India). */
  showIst: boolean;
  /** False when the viewer is in India: local time already is IST, so there is nothing to switch. */
  canToggle: boolean;
  setShowIst: (show: boolean) => void;
  /** "Eastern Time (Toronto)", "IST (India)" */
  label: string;
}

export const SHOW_IST_KEY = 'miop_show_ist_v1';

export function readShowIst(): boolean {
  try {
    return localStorage.getItem(SHOW_IST_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeShowIst(show: boolean): void {
  try {
    if (show) localStorage.setItem(SHOW_IST_KEY, '1');
    else localStorage.removeItem(SHOW_IST_KEY);
  } catch {
    // Storage can be unavailable (private mode); the switch still works for this page view.
  }
}

export function buildDisplayZone(
  localZone: string,
  wantIst: boolean,
  setShowIst: (show: boolean) => void,
): DisplayZone {
  const inIndia = isIndiaTimeZone(localZone);
  const showIst = inIndia || wantIst;
  const zone = showIst ? IST_ZONE : localZone;
  return { zone, localZone, showIst, canToggle: !inIndia, setShowIst, label: friendlyZoneName(zone) };
}

/** Outside the provider (isolated component tests): local time, no switch. */
export const DisplayZoneContext = createContext<DisplayZone>(
  buildDisplayZone(detectBrowserTimeZone(), false, () => {}),
);

export function useDisplayZone(): DisplayZone {
  return useContext(DisplayZoneContext);
}
