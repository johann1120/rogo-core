// The browser project's setup (vitest.config.ts): the page a browser spec renders into gets
// what the root layout (app/layout.tsx) gives every page — app/globals.css, Tailwind and the
// design tokens, and the body's classes — so a box measured here is the box the app draws.
import '../../app/globals.css';

import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Next's client modules (next/link, next/navigation) read `process.env` as a bundler would have
// replaced it; a browser has no `process`.
Object.assign(globalThis, { process: { env: { NODE_ENV: 'test' } } });

document.documentElement.lang = 'en';
document.body.className = 'min-h-screen bg-background text-foreground antialiased';

// Testing Library's auto-cleanup needs `globals`; this project does not turn them on.
afterEach(() => {
  cleanup();
});
