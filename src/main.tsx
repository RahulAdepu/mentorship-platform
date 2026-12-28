import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { Analytics } from '@vercel/analytics/react';
import { queryClient } from '@/lib/queryClient';
import { App } from '@/app/App';
import { applyDarkMode, readStoredDarkMode } from '@/lib/theme';
import '@/styles/index.css';

applyDarkMode(readStoredDarkMode(), false);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      <Analytics />
    </QueryClientProvider>
  </StrictMode>,
);
