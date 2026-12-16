import path from 'node:path';
import react from '@vitejs/plugin-react';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig, type Plugin } from 'vitest/config';

// Files named `*.browser.spec.tsx` run in a real Chromium (the `browser` project below); every
// other spec runs in node, or in jsdom where it asks for it (the `unit` project).
const BROWSER_SPECS = '**/*.browser.spec.tsx';
// Playwright owns test/e2e/** — vitest must not try to run those.
const EXCLUDE = ['**/node_modules/**', '**/dist/**', '**/.next/**', 'test/e2e/**'];

// The module's text from its first statement: the leading line comments and blank lines dropped.
function directivePart(code: string): string {
  const lines = code.split('\n');
  const first = lines.findIndex((line) => line.trim() !== '' && !line.trim().startsWith('//'));
  return first === -1 ? '' : lines.slice(first).join('\n').trimStart();
}

// A server component (an `app/` page or layout with no 'use client') is never compiled for the
// client: Next renders it on the server, and the React Compiler only compiles for a client. Vitest's
// node specs are a server consumer, so the compiler skips them there; the browser project is a
// client, and a page compiled for one calls a hook (`useMemoCache`) when a spec awaits it outside
// a render. `'use no memo'` keeps such a file out of the compiler, as Next would.
function serverComponentsUncompiled(): Plugin {
  const serverFile = /\/app\/.*\/(page|layout)\.tsx$/;
  return {
    name: 'rogo:server-components-uncompiled',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0] ?? id;
      const client = /^['"]use client['"]/.test(directivePart(code));
      if (!serverFile.test(file) || client) return null;
      return { code: `'use no memo';\n${code}`, map: null };
    },
  };
}

export default defineConfig({
  // JSX for the colocated component specs. Node-environment specs are
  // unaffected — the plugin only transforms, it does not pick an environment.
  // `compiler: true` runs the React Compiler too (via the optional
  // `oxc-transform-react` peer — @vitejs/plugin-react 6 transforms through
  // oxc/rolldown, not Babel, so specs exercise the compiled output.
  plugins: [serverComponentsUncompiled(), react({ compiler: true })],
  // `@/…` is Next's tsconfig path alias; vitest needs it spelled out.
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
  },
  test: {
    // Vitest's 5s default testTimeout is too tight when the host is
    // CPU-starved — `pnpm check` and a change request's `local_verification`
    // run this suite while Docker builds images / workflow agents run, and a
    // starved fork blows 5s mid-render, failing whichever spec was in flight
    // (CR-4's `work-items/page.spec.tsx`, a file it never touched, cost a
    // whole developer cycle). 20s never bites a healthy run but absorbs
    // scheduler starvation; hookTimeout covers setup under the same pressure.
    // Same values as the api's unit project (apps/api/vitest.config.ts).
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // One retry, per test. A retry costs milliseconds; it does not hide a
    // real failure, which fails twice.
    retry: 1,
    // `scripts/check.sh` sets ROGO_TEST_WORKERS (12, or the cores less two) beside the
    // other stages; unset, vitest's default.
    ...(Number(process.env['ROGO_TEST_WORKERS']) > 0 && {
      maxWorkers: Number(process.env['ROGO_TEST_WORKERS']),
    }),
    // Ratchet thresholds — set just under the measured baseline; raise as
    // coverage grows, never lower to get past the gate.
    coverage: {
      provider: 'v8',
      include: ['src/**', 'app/**'],
      thresholds: { statements: 22, branches: 24, functions: 27, lines: 24 },
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          // Default stays node; component specs opt in per-file with
          // `// @vitest-environment jsdom` so pure-logic suites keep running in node.
          environment: 'node',
          // Registers the dialog polyfill for every spec; the setup file itself
          // no-ops when `HTMLDialogElement` doesn't exist (node-environment specs).
          setupFiles: ['./vitest.setup.ts'],
          exclude: [...EXCLUDE, BROWSER_SPECS],
        },
      },
      {
        extends: true,
        // Pre-bundled before the first spec loads: a dependency found mid-run makes Vite re-bundle
        // and reload the page under a running spec, which then sees half-written modules.
        optimizeDeps: {
          // Vite scans what the browser specs import for the dependencies to pre-bundle; the
          // list below names the ones reached only through a dynamic import or a CJS package.
          entries: [BROWSER_SPECS],
          include: [
            'mermaid',
            'next/link',
            'next/navigation',
            'zod',
            '@xyflow/react',
            'elkjs/lib/elk.bundled.js',
            'socket.io-client',
            'clsx',
            'tailwind-merge',
            'class-variance-authority',
            '@testing-library/react',
            'react',
            'react-dom',
            'react-dom/client',
            'react/jsx-runtime',
            'react/jsx-dev-runtime',
          ],
        },
        test: {
          // Layout: real boxes, scrolling, media queries and focus, which jsdom does not have.
          // Headless Chromium through the Playwright already installed for test/e2e; no
          // backend — a spec stubs the api the way the jsdom specs do.
          name: 'browser',
          include: [BROWSER_SPECS],
          exclude: EXCLUDE,
          // Loads app/globals.css (Tailwind and the tokens) and the root layout's body classes.
          setupFiles: ['./test/browser/setup.ts'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
            // The specs set their own viewport (`page.viewport`); this is only the start.
            viewport: { width: 1440, height: 900 },
            screenshotFailures: false,
          },
        },
      },
    ],
  },
});
