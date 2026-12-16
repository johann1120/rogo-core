// Document-driven-governance lint (doc-catalog Phase 1): compile a repo's authored
// `_rogo/**/*.md` documents and report everything wrong with them.
//
//   pnpm documents:lint [path]         (default: cwd)
//   pnpm documents:lint [path] --fix   number every bulleted obligation list in place first
//                                      (design-review-convergence 7.1), then lint
//
// Three severities, the code-map lint's discipline:
//
//   ADVISORY a functional area named by a former id (the central list's
//            `formerly`): it resolves, the current id is better. Never fails.
//   WARNING  sloppy authoring — modality on a non-rule, blocking with no
//            evidence, blocking with no scope (a row owed from every step
//            it reaches). The catalog is still usable.
//   ERROR    the schema doc's hard rules — unknown vocabulary (a functional
//            area that is neither current nor former included), a dead
//            activity key, a blocking document nobody sees. CI must refuse.
//
// The base set (`BASE_SLOTS`): `_rogo/rogo.yaml`'s `documents.docsRoot` (default
// `_docs/architecture`) and `documents.baseSet` (default `warn`) say where the explanations live
// and whether a missing slot or `_docs` file is a WARNING or an ERROR. An empty catalog is checked
// too, so a repo that requires the set and has no documents fails.
//
// Exit 1 on errors only; warnings and advisories report but pass.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the linted repo root */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import { compileDocumentIndex } from '../src/governance/core/document-driven-governance/compile.js';
import { numberBulletedItems } from '../src/governance/core/obligation-ledger/fix.js';
import { lintRepoDocuments, lintReport } from './documents-lint-repo.js';

const args = process.argv.slice(2);
const targetArg = args.find((arg) => !arg.startsWith('--'));

// Relative args resolve against where the user ran `pnpm documents:lint`
// (INIT_CWD), not this package's directory.
const base = process.env['INIT_CWD'] ?? process.cwd();
const target = path.resolve(base, targetArg ?? '.');

// --fix: rewrite each bulleted obligation list as a numbered one (the ids are the positions
// already, so none changes), then compile and lint what is now on disk.
if (args.includes('--fix')) {
  const before = await compileDocumentIndex(target);
  for (const doc of before.documents) {
    const file = path.join(target, doc.sourceFile);
    const fixed = numberBulletedItems(await readFile(file, 'utf8'), doc.kind);
    if (fixed === null) continue;
    await writeFile(file, fixed, 'utf8');
    console.log(`fixed: ${doc.sourceFile} — obligation list numbered`);
  }
}

const report = lintReport(target, await lintRepoDocuments(target));
for (const line of report.out) console.log(line);
for (const line of report.err) console.error(line);
// exitCode, not exit(): on a pipe, exit() would cut stdout off.
process.exitCode = report.exitCode;
