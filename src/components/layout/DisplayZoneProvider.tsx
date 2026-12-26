import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { detectBrowserTimeZone } from '@/lib/datetime';
import { DisplayZoneContext, buildDisplayZone, readShowIst, writeShowIst } from '@/hooks/useDisplayZone';

/** One shared choice of display zone for the whole app; the IST switch is remembered in localStorage. */
export function DisplayZoneProvider({ children }: { children: ReactNode }) {
  const [localZone] = useState(detectBrowserTimeZone);
  const [wantIst, setWantIst] = useState(readShowIst);

  const setShowIst = useCallback((show: boolean) => {
    writeShowIst(show);
    setWantIst(show);
  }, []);

  const value = useMemo(() => buildDisplayZone(localZone, wantIst, setShowIst), [localZone, wantIst, setShowIst]);
  return <DisplayZoneContext.Provider value={value}>{children}</DisplayZoneContext.Provider>;
}
