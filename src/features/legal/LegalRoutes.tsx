import { lazy, Suspense } from 'react';
import { LoadingState } from '@/components/feedback/States';

// The policy text is its own chunk: signed-in pages and the login screen never download it.
const LegalCenter = lazy(() => import('./LegalCenter').then((m) => ({ default: m.LegalCenter })));

/** Public routes under /legal (no sign-in needed). Mounted by App as `/legal/*`. */
export function LegalRoutes() {
  return (
    <Suspense fallback={<LoadingState label="Loading page..." />}>
      <LegalCenter />
    </Suspense>
  );
}
