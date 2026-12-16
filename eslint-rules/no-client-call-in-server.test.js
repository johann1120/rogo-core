// `rogo/no-client-call-in-server` (no-client-call-in-server.js; conversation-windows 1.2): a server
// file — under the web app's `app/` without `'use client'`, or importing `server-only` — takes only
// components and types from a `'use client'` module. The rule reads the imported module from disk,
// so the cases lint files in a throwaway `apps/web` tree; type imports need the TypeScript parser.
// Run by `pnpm test:eslint-rules` (`node --test eslint-rules/`), a `pnpm check` stage.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import base from '@rogo/eslint-config/base';
import { RuleTester } from 'eslint';

import rule from './no-client-call-in-server.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// The TypeScript parser the shared config lints with (typescript-eslint is its dependency, not the
// root's).
const parser = base.find((config) => config.languageOptions?.parser)?.languageOptions?.parser;

const root = mkdtempSync(path.join(tmpdir(), 'no-client-call-'));
after(() => {
  rmSync(root, { recursive: true, force: true });
});
const web = path.join(root, 'apps', 'web');
function write(relative, text) {
  const file = path.join(web, relative);
  /* eslint-disable security/detect-non-literal-fs-filename -- the spec's own throwaway tree */
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  /* eslint-enable security/detect-non-literal-fs-filename */
  return file;
}

write(
  'src/runs/PoppedOutRunThread.tsx',
  "'use client';\n\nexport function runRefOf(ref) { return ref; }\nexport const REFRESH_MS = 3000;\nexport function PoppedOutRunThread() { return null; }\nexport type RunRef = { id: string };\n",
);
write(
  'src/runs/commented.tsx',
  '// A header comment first.\n/* and a block */\n"use client";\nexport function useRun() { return null; }\n',
);
write('src/runs/runRef.ts', 'export function runRefOf(ref) { return ref; }\n');
write('src/runs/barrel/index.ts', "'use client';\nexport function fromIndex() { return 1; }\n");

const page = path.join(web, 'app', 'conversations', '[id]', 'page.tsx');
const serverModule = path.join(web, 'src', 'lib', 'serverRead.ts');
const clientPage = path.join(web, 'app', 'conversations', 'error.tsx');
const component = path.join(web, 'src', 'components', 'Panel.tsx');

const tester = new RuleTester({
  languageOptions: {
    parser,
    ecmaVersion: 'latest',
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const client = (name, source) => ({ messageId: 'clientCall', data: { name, source } });

tester.run('no-client-call-in-server', rule, {
  valid: [
    // A component rendered from a client module.
    {
      filename: page,
      code: "import { PoppedOutRunThread } from '@/runs/PoppedOutRunThread';\nexport default function Page() { return <PoppedOutRunThread />; }",
    },
    // A type import, whole or per specifier.
    {
      filename: page,
      code: "import type { RunRef } from '@/runs/PoppedOutRunThread';\nexport default function Page() { return null; }",
    },
    {
      filename: page,
      code: "import { type RunRef, PoppedOutRunThread } from '@/runs/PoppedOutRunThread';\nexport default function Page() { return <PoppedOutRunThread />; }",
    },
    // The function from a module without `'use client'`.
    {
      filename: page,
      code: "import { runRefOf } from '@/runs/runRef';\nexport default function Page() { return runRefOf(null); }",
    },
    // A client file itself may import what it likes.
    {
      filename: clientPage,
      code: "'use client';\nimport { runRefOf } from '@/runs/PoppedOutRunThread';\nexport default function Error() { return runRefOf(null); }",
    },
    // Outside `app/` and without `server-only`, a file is not known to be server code.
    {
      filename: component,
      code: "import { runRefOf } from '@/runs/PoppedOutRunThread';\nexport function Panel() { return runRefOf(null); }",
    },
    // A package is never read.
    {
      filename: page,
      code: "import { useState } from 'react';\nexport default function Page() { return null; }",
    },
  ],
  invalid: [
    // A client function called from a server page — the run's pop-out crash.
    {
      filename: page,
      code: "import { PoppedOutRunThread, runRefOf } from '@/runs/PoppedOutRunThread';\nexport default function Page() { return runRefOf(null) && <PoppedOutRunThread />; }",
      errors: [client('runRefOf', '@/runs/PoppedOutRunThread')],
    },
    // A constant is a client reference too.
    {
      filename: page,
      code: "import { REFRESH_MS } from '@/runs/PoppedOutRunThread';\nexport default function Page() { return REFRESH_MS; }",
      errors: [client('REFRESH_MS', '@/runs/PoppedOutRunThread')],
    },
    // `'use client'` after leading comments, a relative path, and a folder's index.
    {
      filename: path.join(web, 'src', 'runs', 'page-like.ts'),
      code: "import 'server-only';\nimport { useRun } from './commented';\nimport { fromIndex } from './barrel';\nexport const x = [useRun, fromIndex];",
      errors: [client('useRun', './commented'), client('fromIndex', './barrel')],
    },
    // A file importing `server-only` is server code wherever it is.
    {
      filename: serverModule,
      code: "import 'server-only';\nimport { runRefOf } from '@/runs/PoppedOutRunThread';\nexport const read = (r) => runRefOf(r);",
      errors: [client('runRefOf', '@/runs/PoppedOutRunThread')],
    },
    // A namespace or default import is known by its local name.
    {
      filename: page,
      code: "import * as run from '@/runs/PoppedOutRunThread';\nexport default function Page() { return run.runRefOf(null); }",
      errors: [client('run', '@/runs/PoppedOutRunThread')],
    },
  ],
});
