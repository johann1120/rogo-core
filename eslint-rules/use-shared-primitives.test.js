// `rogo/use-shared-primitives` (use-shared-primitives.js; one-citation-reader-and-shared-helpers
// 8.1): outside the shared homes, a function named like a shared helper, an inline
// `e instanceof Error ? e.message : String(e)`, a `createHash(…)` call and a markdown heading regex
// are reported, unless the `allow` option keeps them for that file. Which files the rule sees (not
// the homes, specs, test helpers or frozen surfaces) is eslint.config.js's business, not the
// rule's. The rule is syntax-only, so the cases are plain JavaScript under ESLint's default
// parser. Run by `pnpm test:eslint-rules` (`node --test eslint-rules/`), a `pnpm check` stage.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Linter, RuleTester } from 'eslint';

import rule from './use-shared-primitives.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
});

// A named copy's message starts with its name; what it says to use is pinned per family below.
const named = (name) => ({
  // eslint-disable-next-line security/detect-non-literal-regexp -- `name` is one of this file's identifiers
  message: new RegExp(String.raw`^\`${name}\` is a copy of a shared helper: use `),
});
const INLINE = { messageId: 'inlineErrorMessage' };
const HASH = { messageId: 'createHash' };
const HEADING = { messageId: 'headingRegex' };

const FINGERPRINTS = 'apps/api/src/change-requests/infrastructure/seeds/SourceFingerprints.ts';
const allow = (files, keep, reason = 'a reason') => [{ allow: [{ files, keep, reason }] }];

tester.run('use-shared-primitives', rule, {
  valid: [
    // Names that only start like a flagged one, or are not a function.
    'function clipboard() {}',
    'function collapsedKey(id) { return "collapsed:" + id; }',
    'function normalizeName(x) { return x; }',
    'function isRecordOf(x) { return x; }',
    'const cut = text.lastIndexOf("x");',
    'const sleep = deps.sleep ?? sleepFor;',
    // A property or a method is not a declaration of the helper.
    'const deps = { sleep: async (ms) => wait(ms) };',
    'class Text { truncate(max) { return max; } }',
    // Calling the shared helper is the point.
    'import { truncate } from "@rogo/api-schemas/primitives"; const s = truncate(text, 80);',
    // Not the errorMessage shape: another value read, another fallback, framing chosen by Error-ness.
    'const m = e instanceof Error ? e.message : JSON.stringify(e);',
    'const m = e instanceof Error ? e.message : e;',
    'const m = e instanceof Error ? other.message : String(e);',
    'const m = e instanceof Error ? e.message : String(other);',
    'const m = e instanceof Error ? "Failed: " + e.message : "Failed";',
    'const m = e instanceof TypeError ? e.message : String(e);',
    'const m = e instanceof Error ? e.stack : String(e);',
    // A hash that is not node's `createHash`.
    'const h = createHmac("sha256", key);',
    'const d = sha256(text);',
    // Regexes that are not a markdown heading: a closing `#` run, a strip, a shell comment.
    'const closing = /^#+$/;',
    'const strip = line.replace(/^#+/, "");',
    'const shim = /^# cmd-shim-target=.*$/m;',
    String.raw`const anchor = /#\{1,6\}/;`,
    'const re = new RegExp(pattern);',
    // The allow-list keeps what it names for the file it names — and only that.
    {
      code: 'const h = createHash("sha256");',
      filename: `/repo/${FINGERPRINTS}`,
      options: allow([FINGERPRINTS], ['createHash']),
    },
    {
      code: 'function slugify(input) { return input; }',
      filename: String.raw`C:\repo\apps\api\src\x\PrismaChangeRequestService.ts`,
      options: allow(['apps/api/src/x/PrismaChangeRequestService.ts'], ['slugify']),
    },
    {
      code: 'const m = error instanceof Error ? error.message : String(error);',
      filename: '/repo/apps/api/src/x/browser-report-parser.ts',
      options: allow(['apps/api/src/x/browser-report-parser.ts'], ['inlineErrorMessage']),
    },
    {
      code: String.raw`const HEADING = /^##[ \t](.+)$/;`,
      filename: '/repo/apps/web/src/a.tsx',
      options: allow(['apps/web/src/b.tsx', 'apps/web/src/a.tsx'], ['headingRegex']),
    },
  ],
  invalid: [
    // Every flagged name, as a function declaration.
    ...[
      'clip',
      'clipped',
      'cut',
      'bounded',
      'shortened',
      'truncate',
      'oneLine',
      'collapse',
      'collapseWhitespace',
      'isRecord',
      'isPlainObject',
      'isObject',
      'escapeRegex',
      'sleep',
      'slugify',
      'messageOf',
      'errorText',
      'normalizePath',
      'normalizeCitedPath',
      'underAnyPrefix',
    ].map((name) => ({ code: `function ${name}(x) { return x; }`, errors: [named(name)] })),
    // Exported, nested, async, and bound to an arrow or a function expression.
    {
      code: 'export function clip(text, max) { return text.slice(0, max); }',
      errors: [named('clip')],
    },
    {
      code: 'function outer() { function oneLine(t) { return t; } return oneLine; }',
      errors: [named('oneLine')],
    },
    {
      code: 'async function sleep(ms) { await new Promise((r) => setTimeout(r, ms)); }',
      errors: [named('sleep')],
    },
    {
      code: String.raw`const collapse = (text) => text.replaceAll(/\s+/g, ' ').trim();`,
      errors: [named('collapse')],
    },
    {
      code: 'export const isRecord = function (v) { return v !== null; };',
      errors: [named('isRecord')],
    },
    // A local name that only delegates is still a second name for the helper.
    {
      code: 'function messageOf(e) { return errorMessage(e, "Something went wrong."); }',
      errors: [named('messageOf')],
    },
    // The message says what to use, per family (bound to an arrow, the other declaration form).
    ...[
      [
        'truncate',
        '`truncate` or `tail` from `@rogo/api-schemas/primitives` (a middle cut is `failureEvidence`, apps/api/src/shared/core/domain/failure-evidence.ts)',
      ],
      [
        'bounded',
        '`truncate` from `@rogo/api-schemas/primitives` for text, `withTimeout` (apps/api/src/shared/core/domain/timeout.ts) for a promise',
      ],
      ['oneLine', '`oneLine` or `firstLine` from `@rogo/api-schemas/primitives`'],
      ['collapseSpaces', '`collapseWhitespace` from `@rogo/api-schemas/primitives`'],
      ['isPlainObject', '`isRecord` from `@rogo/api-schemas/primitives`'],
      ['escapeRegex', '`escapeRegex` from `@rogo/api-schemas/primitives`'],
      ['sleep', '`setTimeout` from `node:timers/promises`'],
      ['slugify', '`slug(text, { fallback })` from `@rogo/api-schemas/primitives`'],
      ['errorText', '`errorMessage(e, fallback?)` from `@rogo/api-schemas/primitives`'],
      ['normalizeRepoPath', '`normalizeRepoPath` from `@rogo/api-schemas/primitives`'],
      ['underAnyPrefix', '`isUnder` from `@rogo/api-schemas/primitives`'],
    ].map(([name, use]) => ({
      code: `const ${name} = (x) => x;`,
      errors: [
        {
          message: `\`${name}\` is a copy of a shared helper: use ${use}. A copy that must stay goes in the \`rogo/use-shared-primitives\` allow-list in eslint.config.js, with its reason.`,
        },
      ],
    })),
    // Inline errorMessage: `String`, a template, a string fallback, optional chaining, negated.
    { code: 'const m = e instanceof Error ? e.message : String(e);', errors: [INLINE] },
    {
      code: 'const m = err.cause instanceof Error ? err.cause.message : String(err.cause);',
      errors: [INLINE],
    },
    { code: `const m = e instanceof Error ? e.message : \`\${e}\`;`, errors: [INLINE] },
    { code: 'const m = e instanceof Error ? e.message : "unknown error";', errors: [INLINE] },
    { code: 'const m = e instanceof Error ? e?.message : String(e);', errors: [INLINE] },
    { code: 'const m = !(e instanceof Error) ? String(e) : e.message;', errors: [INLINE] },
    {
      code: 'log({ detail: error instanceof Error ? error.message : String(error) });',
      errors: [
        {
          message:
            'Use `errorMessage(error)` from `@rogo/api-schemas/primitives` (with a fallback: `errorMessage(error, fallback)`), not an inline `instanceof Error ? .message : …`.',
        },
      ],
    },
    // createHash: bare, through the module, aliased.
    {
      code: 'import { createHash } from "node:crypto"; const h = createHash("sha256");',
      errors: [HASH],
    },
    { code: 'import crypto from "crypto"; const h = crypto.createHash("md5");', errors: [HASH] },
    { code: 'import { createHash as hash } from "node:crypto"; hash("sha1");', errors: [HASH] },
    // Heading regexes: counted, grouped, indented, fixed-level, `#+` before a blank, a RegExp string.
    { code: String.raw`const H = /^#{2,6}[ \t]+(\S.*)$/;`, errors: [HEADING] },
    { code: String.raw`const H = /^(#{1,6})[ \t](.*)$/;`, errors: [HEADING] },
    { code: String.raw`const H = /^(?<level>#{1,6})\s/m;`, errors: [HEADING] },
    { code: String.raw`const H = /^ {0,3}(#{1,6})\s/;`, errors: [HEADING] },
    { code: String.raw`const H = /^\s*#{1,6}\s/;`, errors: [HEADING] },
    { code: String.raw`const H = /^##[ \t](.+)$/gm;`, errors: [HEADING] },
    { code: String.raw`const H = /^###\s(.+)$/;`, errors: [HEADING] },
    { code: String.raw`const H = /^(#+)\s+(.*)$/;`, errors: [HEADING] },
    { code: 'const isHeading = (line) => /^#{1,6} /.test(line);', errors: [HEADING] },
    { code: String.raw`const H = new RegExp('^#{1,6}\\s');`, errors: [HEADING] },
    // The allow-list keeps only what it names, only in the files it names.
    {
      code: 'const h = createHash("sha256");',
      filename: '/repo/apps/api/src/other/SourceFingerprints.ts',
      options: allow([FINGERPRINTS], ['createHash']),
      errors: [HASH],
    },
    {
      code: 'const h = createHash("sha256"); function clip(t) { return t; }',
      filename: `/repo/${FINGERPRINTS}`,
      options: allow([FINGERPRINTS], ['createHash']),
      errors: [named('clip')],
    },
    // A path suffix matches at a segment boundary only.
    {
      code: 'function slugify(s) { return s; }',
      filename: '/repo/apps/api/src/xPrismaChangeRequestService.ts',
      options: allow(['PrismaChangeRequestService.ts'], ['slugify']),
      errors: [named('slugify')],
    },
  ],
});

// The allow-list's own shape: each entry names files (no globs), what it keeps (a check name or a
// flagged function name) and a reason. A malformed entry is a config error, not a silent no-op.
const lintWith = (entry) =>
  new Linter().verify('const x = 1;', {
    plugins: { rogo: { rules: { 'use-shared-primitives': rule } } },
    rules: { 'rogo/use-shared-primitives': ['error', { allow: [entry] }] },
  });

describe('use-shared-primitives allow-list', () => {
  it('accepts files, a kept check or flagged name, and a reason', () => {
    assert.deepEqual(
      lintWith({ files: ['apps/a.ts'], keep: ['createHash', 'normalizeCitedPath'], reason: 'why' }),
      [],
    );
  });

  for (const [what, entry] of [
    ['no reason', { files: ['apps/a.ts'], keep: ['createHash'] }],
    ['a blank reason', { files: ['apps/a.ts'], keep: ['createHash'], reason: '  ' }],
    ['a keep the rule never reports', { files: ['apps/a.ts'], keep: ['within'], reason: 'why' }],
    ['a glob', { files: ['apps/**/a.ts'], keep: ['createHash'], reason: 'why' }],
    ['an absolute path', { files: ['/apps/a.ts'], keep: ['createHash'], reason: 'why' }],
    ['no files', { files: [], keep: ['createHash'], reason: 'why' }],
    ['an unknown key', { files: ['apps/a.ts'], keep: ['createHash'], reason: 'why', why: 'x' }],
  ]) {
    it(`refuses an entry with ${what}`, () => {
      assert.throws(() => lintWith(entry), /use-shared-primitives/);
    });
  }
});
