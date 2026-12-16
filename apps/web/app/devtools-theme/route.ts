// Exposes the Next.js DevTools theme preference to the browser.
//
// The DevTools overlay ("N" badge) persists its Light/Dark/System choice to
// .next/dev/cache/next-devtools-config.json and broadcasts updates over the HMR
// socket, which app code cannot subscribe to. Reading that file is the seam that
// lets the N toggle drive the app's own theme in development.
//
// Development only — the overlay does not exist in a production build, so this
// route refuses to serve there rather than inventing a value.
//
// Deliberately NOT under /api: every deployed topology gives that prefix to the
// Rogo API, so a Next.js handler there is shadowed. The tailnet proxy on :5443
// routes / to web and /api to the api, which 404s anything it does not own.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const CONFIG_RELATIVE = '.next/dev/cache/next-devtools-config.json';

// `next dev` may run with cwd at the app dir or at the monorepo root depending
// on how it was launched, so try both rather than assuming one.
const CANDIDATE_PATHS = [CONFIG_RELATIVE, path.join('apps/web', CONFIG_RELATIVE)];

function isDevToolsTheme(value: unknown): value is 'light' | 'dark' | 'system' {
  return value === 'light' || value === 'dark' || value === 'system';
}

export async function GET(): Promise<NextResponse> {
  if (process.env.NODE_ENV === 'production') {
    return NextResponse.json({ error: 'devtools theme is development-only' }, { status: 404 });
  }

  let raw: string | null = null;
  for (const relative of CANDIDATE_PATHS) {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- literal candidates, no user input
      raw = await readFile(path.join(process.cwd(), relative), 'utf8');
      break;
    } catch {
      // Try the next candidate; a miss on all of them is reported below.
    }
  }

  if (raw === null) {
    // Fail loud: the overlay writes this file as soon as a preference is set,
    // so a total miss means the path assumption is wrong, not that the user
    // chose 'system'.
    return NextResponse.json(
      { error: 'next-devtools-config.json not found', searched: CANDIDATE_PATHS },
      { status: 404 },
    );
  }

  const parsed: unknown = JSON.parse(raw);
  const theme: unknown =
    typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)['theme']
      : undefined;

  // The overlay omits `theme` until it is changed; that genuinely means 'system'.
  return NextResponse.json({ theme: isDevToolsTheme(theme) ? theme : 'system' });
}
