// Makes the Next.js DevTools ("N" badge) theme setting drive the app's theme in
// development. The overlay only restyles itself; it persists the choice to a
// file that /devtools-theme exposes, so this polls that value and sets
// `.dark` / `.light` to match. "system" clears both so the `prefers-color-scheme`
// block in globals.css takes over. Renders nothing, never mounted in production.

'use client';

import { useEffect } from 'react';

const POLL_MS = 1000;

export function DevToolsThemeSync() {
  useEffect(() => {
    const media = globalThis.matchMedia('(prefers-color-scheme: dark)');
    let cancelled = false;
    let last: string | null = null;

    function paint(theme: string): void {
      const root = document.documentElement;
      if (theme === 'system') {
        // Hand control back to the CSS `prefers-color-scheme` block.
        root.classList.remove('dark', 'light');
        return;
      }
      root.classList.toggle('dark', theme === 'dark');
      root.classList.toggle('light', theme === 'light');
    }

    async function poll(): Promise<void> {
      let res: Response;
      try {
        res = await fetch('/devtools-theme', { cache: 'no-store' });
      } catch {
        return; // Dev server restarting — try again on the next tick.
      }
      if (cancelled || !res.ok) return;

      const body: unknown = await res.json();
      const theme =
        typeof body === 'object' && body !== null
          ? (body as Record<string, unknown>)['theme']
          : undefined;
      if (typeof theme !== 'string') return;

      last = theme;
      paint(theme);
    }

    void poll();
    const timer = setInterval(() => {
      void poll();
    }, POLL_MS);

    // 'system' tracks the OS live, so react to OS changes between polls too.
    const onMediaChange = (): void => {
      if (last !== null) paint(last);
    };
    media.addEventListener('change', onMediaChange);

    return () => {
      cancelled = true;
      clearInterval(timer);
      media.removeEventListener('change', onMediaChange);
    };
  }, []);

  return null;
}
