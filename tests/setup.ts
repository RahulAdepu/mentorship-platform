import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// The full run loads ~80 files in parallel, and a page's first visit also transforms its lazy chunk
// (seen: 700ms+). Testing Library's 1s default for findBy/waitFor is too tight for that.
configure({ asyncUtilTimeout: 5000 });
