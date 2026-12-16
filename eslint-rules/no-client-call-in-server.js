// `rogo/no-client-call-in-server` — a server file never takes a value other than a component from a
// `'use client'` module (_plans/conversation-windows-and-detail-level.md, 1.2). On the server an
// export of a client module is a client reference: rendering a component through it is the point,
// but calling a function through it — or reading a constant — throws, and a production build hides
// the message behind the generic "An error occurred in the Server Components render" and a digest
// (the run's pop-out crashed exactly so, calling `runRefOf` from `PoppedOutRunThread.tsx`).
//
// A server file is one under the web app's `app/` folder whose first statement is not
// `'use client'`, or any file importing `server-only`. In it, a value import whose name is not
// PascalCase (`runRefOf`, `useThing`, `POP_OUT_REFRESH_MS`), from a module whose first statement is
// `'use client'`, is reported. Type imports and components are allowed. The module is resolved from
// the import's source: `@/` is the web app's `src/` (the web app is the `apps/web` folder above the
// linted file), `./` and `../` are relative; a package is never read.
//
// Its two limits:
//   - `.eslintcache` keys a file's result on that file alone: when only the imported module gains
//     `'use client'`, a cached lint does not re-lint the page. The cold lint of `check:all`, the
//     build box and the deploy recipe (`ROGO_LINT_NO_CACHE=1`) catches it.
//   - A barrel without `'use client'` that re-exports a client module escapes it: the rule reads
//     the module the import names, not the re-export hops behind it.

import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js'];
const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/;
const USE_CLIENT = /^(['"])use client\1/;

// The web app's root (`…/apps/web`) above a file, or null when the file is not in it.
function webRootOf(filename) {
  const marker = `${path.sep}apps${path.sep}web${path.sep}`;
  const at = filename.lastIndexOf(marker);
  return at === -1 ? null : filename.slice(0, at + marker.length - 1);
}

// Whether a program's directive prologue says `'use client'`.
function isClientProgram(program) {
  for (const statement of program.body) {
    if (statement.type !== 'ExpressionStatement' || statement.expression.type !== 'Literal') break;
    if (typeof statement.expression.value !== 'string') break;
    if (statement.expression.value === 'use client') return true;
  }
  return false;
}

// Whether a source text's first statement is `'use client'`: leading blanks and comments skipped.
function startsUseClient(text) {
  let rest = text.replace(/^﻿/, '');
  for (;;) {
    rest = rest.trimStart();
    if (rest.startsWith('//')) {
      const end = rest.indexOf('\n');
      rest = end === -1 ? '' : rest.slice(end + 1);
    } else if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/');
      rest = end === -1 ? '' : rest.slice(end + 2);
    } else {
      return USE_CLIENT.test(rest);
    }
  }
}

function resolveModule(source, filename, webRoot) {
  let base;
  if (source.startsWith('@/')) {
    if (webRoot === null) return null;
    base = path.join(webRoot, 'src', source.slice(2));
  } else if (source.startsWith('./') || source.startsWith('../')) {
    base = path.resolve(path.dirname(filename), source);
  } else {
    return null;
  }
  for (const extension of EXTENSIONS) {
    const candidate = base + extension;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a module the linted file imports
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

// The name a value import is known by: the export's own name, else the local one.
function nameOf(specifier) {
  if (specifier.type === 'ImportSpecifier') {
    return specifier.imported.type === 'Identifier'
      ? specifier.imported.name
      : String(specifier.imported.value);
  }
  return specifier.local.name;
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        "A server file takes only components and types from a 'use client' module: any other export is a client reference there, and calling it throws.",
    },
    schema: [],
    messages: {
      clientCall:
        "`{{name}}` comes from a 'use client' module ({{source}}): on the server it is a client reference, and calling or reading it throws. Move it into a module without 'use client' and import it from there; only components and types may come from a client module.",
    },
  },
  create(context) {
    const filename = context.filename;
    const webRoot = webRootOf(filename);
    const underApp =
      webRoot !== null && filename.startsWith(`${path.join(webRoot, 'app')}${path.sep}`);
    const clientModules = new Map();
    const isClientModule = (file) => {
      if (!clientModules.has(file)) {
        let client = false;
        try {
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- a module the linted file imports
          client = startsUseClient(readFileSync(file, 'utf8'));
        } catch {
          // An unreadable module is not known to be a client one; the import itself fails elsewhere.
          client = false;
        }
        clientModules.set(file, client);
      }
      return clientModules.get(file);
    };

    return {
      Program(program) {
        if (isClientProgram(program)) return;
        const imports = program.body.filter((s) => s.type === 'ImportDeclaration');
        const serverOnly = imports.some((s) => s.source.value === 'server-only');
        if (!underApp && !serverOnly) return;
        for (const declaration of imports) {
          if (declaration.importKind === 'type') continue;
          const source = String(declaration.source.value);
          const values = declaration.specifiers.filter(
            (s) => s.importKind !== 'type' && !PASCAL_CASE.test(nameOf(s)),
          );
          if (values.length === 0) continue;
          const file = resolveModule(source, filename, webRoot);
          if (file === null || !isClientModule(file)) continue;
          for (const specifier of values) {
            context.report({
              node: specifier,
              messageId: 'clientCall',
              data: { name: nameOf(specifier), source },
            });
          }
        }
      },
    };
  },
};

export default rule;
