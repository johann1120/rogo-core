// The `rogo/cr-facts-through-the-store` check (_plans/one-cr-store.md 3.5, 10.1): every file of the
// api's source the rule sees that still reaches a CR table — a grep for the CR models, relations
// and tables picks the candidates, the rule itself (syntax only) says which of them reach one. The
// rule has no allow-list since every CR fact moved in, so the answer is 0; anything else is listed
// and fails. `pnpm lint` reports the same reaches where they are; this says how many, in one line.
//
//   node scripts/cr-facts-check.mjs   # `--check` is accepted, and is the same run

/* eslint-disable sonarjs/no-os-command-from-path -- `git` from PATH, as the repo's other scripts run it; fixed arguments */
/* eslint-disable security/detect-non-literal-fs-filename -- paths are the repository's own files */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';

import rule from '../eslint-rules/cr-facts-through-the-store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = path.join(ROOT, 'eslint-rules/cr-facts.json');
// The files the rule never sees (eslint.config.js): the store's adapter, specs, fakes.
const OUTSIDE = [
  /^apps\/api\/src\/change-requests\/infrastructure\/data\/prisma\/PrismaCrStore[A-Za-z]*\.ts$/,
  /\.spec\.tsx?$/,
  /\/__fakes__\//,
];

const config = JSON.parse(readFileSync(CONFIG, 'utf8'));
const pattern = [...config.models, ...config.relations, ...config.tables].join('|');
// silent-catch-ok: git grep exits 1 when nothing matches — no candidate, not a failure.
let listed = '';
try {
  listed = execFileSync(
    'git',
    ['grep', '--untracked', '-lwE', pattern, '--', 'apps/api/src/*.ts'],
    {
      cwd: ROOT,
      encoding: 'utf8',
    },
  );
} catch (error) {
  if (error.status !== 1) throw error;
}
const candidates = listed
  .split('\n')
  .filter((file) => file !== '' && !OUTSIDE.some((outside) => outside.test(file)));

const linter = new Linter({ cwd: ROOT });
const reaching = candidates.filter((file) => {
  const messages = linter.verify(
    readFileSync(path.join(ROOT, file), 'utf8'),
    {
      files: ['**/*.ts'],
      languageOptions: { parser: tseslint.parser, ecmaVersion: 'latest', sourceType: 'module' },
      // The file's own directives name rules this run does not load.
      linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' },
      plugins: { rogo: { rules: { 'cr-facts-through-the-store': rule } } },
      rules: { 'rogo/cr-facts-through-the-store': ['error', config] },
    },
    { filename: path.join(ROOT, file) },
  );
  const fatal = messages.find((message) => message.fatal);
  if (fatal !== undefined) throw new Error(`${file}: ${fatal.message}`);
  return messages.some((message) => message.ruleId === 'rogo/cr-facts-through-the-store');
});

if (reaching.length > 0) {
  console.error(
    `cr-facts: ${String(reaching.length)} files reach a CR table outside the CR store's adapter:`,
  );
  for (const file of reaching.toSorted()) console.error(`  ${file}`);
  process.exit(1);
}
console.log(
  `cr-facts: 0 files outside the CR store reach a CR table (${String(candidates.length)} checked)`,
);
