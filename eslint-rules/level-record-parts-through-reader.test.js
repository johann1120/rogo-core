// `rogo/level-record-parts-through-reader` (level-record-parts-through-reader.js;
// plan-review-on-the-shared-doer-reviewer-base 6.2): a read of a level record's part key off a
// loosely typed value — a member access, a destructuring, `in`, `Object.hasOwn`,
// `Object.getOwnPropertyDescriptor`, `Reflect.get` / `has` / `getOwnPropertyDescriptor` (off an
// `object` too), a call of a key getter the file declares — is reported; a typed value, the
// reader's own views, a payload or submit by name, a write, a key other records share, an imported
// helper and a key getter's call on an `unknown` value are not. The rule reads types, so the
// cases lint files of a throwaway tree with its own tsconfig through the TypeScript parser's project
// service; the reader's module sits at its real path under that tree
// (`packages/api-schemas/src/governance/delivery.ts`). Which files the rule sees is
// eslint.config.js's business, not the rule's. Run by `pnpm test:eslint-rules`
// (`node --test eslint-rules/`), a `pnpm check` stage.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import base from '@rogo/eslint-config/base';
import { Linter, RuleTester } from 'eslint';

import rule, { NOT_PART_KEYS, PART_KEYS } from './level-record-parts-through-reader.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// The TypeScript parser the shared config lints with (typescript-eslint is its dependency, not the
// root's).
const parser = base.find((config) => config.languageOptions?.parser)?.languageOptions?.parser;

const root = mkdtempSync(path.join(tmpdir(), 'level-record-parts-'));
after(() => {
  rmSync(root, { recursive: true, force: true });
});
function write(relative, text) {
  const file = path.join(root, relative);
  /* eslint-disable security/detect-non-literal-fs-filename -- the spec's own throwaway tree */
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  /* eslint-enable security/detect-non-literal-fs-filename */
  return file;
}

write(
  'tsconfig.json',
  JSON.stringify({
    compilerOptions: { strict: true, target: 'es2022', module: 'nodenext', noEmit: true },
    include: ['**/*.ts'],
  }),
);
// The reader, at its path: a view with properties of its own (and an index signature for an
// extension's fields), and the bare record alias its flat view returns.
write(
  'packages/api-schemas/src/governance/delivery.ts',
  [
    'export type Json = Record<string, unknown>;',
    'export type DeliveredOf = { readonly documents: readonly string[] } & {',
    '  readonly [field: string]: unknown;',
    '};',
    'export interface DoerDelivery {',
    '  readonly obligations: { readonly ledger: Json | null };',
    '  readonly documentConformance: readonly unknown[];',
    '  readonly delivered: DeliveredOf;',
    '}',
    'export declare function readDoerDelivery(output: unknown): DoerDelivery;',
    'export declare function flatLegacyView(output: Json): Json;',
    '',
  ].join('\n'),
);

const READER =
  "import { flatLegacyView, readDoerDelivery, type Json } from '../packages/api-schemas/src/governance/delivery.js';\n";
// Each case's file; its text is the case's code, so the file on disk only places it.
const file = write('src/reads.ts', 'export {};\n');
const submissionFile = write('src/deliverables/submission-file.ts', 'export {};\n');
const pricingFile = write('src/pricing.ts', 'export {};\n');
const pricingRead = {
  allow: [
    {
      files: ['src/pricing.ts'],
      keys: ['completion'],
      reason: 'External token pricing field, not a level record.',
    },
  ],
};

const tester = new RuleTester({
  languageOptions: {
    parser,
    ecmaVersion: 'latest',
    sourceType: 'module',
    parserOptions: { projectService: { allowDefaultProject: ['*.ts'] }, tsconfigRootDir: root },
  },
});

const loose = 'declare const outputData: Record<string, unknown>;\n';
const part = (key) => ({ messageId: 'partRead', data: { key } });

tester.run('level-record-parts-through-reader', rule, {
  valid: [
    {
      filename: pricingFile,
      code: 'declare const pricing: Record<string, unknown>; export const rate = pricing["completion"];',
      options: [pricingRead],
    },
    // A typed value: the key is a declared property.
    {
      filename: file,
      code: 'interface Payload { documentConformance: unknown[] }\ndeclare const v: Payload;\nexport const rows = v.documentConformance;',
    },
    // The reader's views: a declared part, and an extension's field off a view's index signature.
    {
      filename: file,
      code: `${READER}export const a = readDoerDelivery({}).obligations.ledger;\nexport const b = readDoerDelivery({}).delivered['renderedDocuments'];\nexport const c = readDoerDelivery({}).documentConformance;`,
    },
    // A payload or a submit by name reads the level's own submit.
    {
      filename: file,
      code: `${loose}declare const payload: Record<string, unknown>;\ndeclare const memberPayload: Record<string, unknown>;\ndeclare function payloadOf(x: unknown): Record<string, unknown>;\ndeclare const submit: Record<string, unknown>;\ndeclare const record: { payload: Record<string, unknown>; submitted: Record<string, unknown> };\nexport const x = [payload['documentConformance'], memberPayload.upstreamConformance, payloadOf(outputData).documentConformance, submit['upstreamConformance'], record.payload.documentConformance, record.submitted.deferredSpecs];`,
    },
    // A write is the writer's business, not a read.
    {
      filename: file,
      code: `${loose}outputData['structuredVerdict'] = {};\noutputData.forWorkflow = {};\ndelete outputData.deliveredTree;`,
    },
    // Keys other records share are no part keys: a step output's payload and decision, an input's
    // failed list and upstream, a draft's budget continuation, a triage's depth.
    {
      filename: file,
      code: `${loose}declare const inputData: Record<string, unknown>;\nexport const x = [outputData['payload'], outputData.decision, outputData.comments, inputData['failedList'], inputData.upstream, inputData.reviewed, outputData.budgetContinuation, outputData.depth, outputData.touchedAreas, outputData.evidence];`,
    },
    // A computed key that is no part key, or not a literal.
    {
      filename: file,
      code: `${loose}declare const key: string;\nconst OTHER = 'summary';\nexport const x = [outputData[key], outputData[OTHER]];`,
    },
    // `Reflect` off a typed value, and a key other records share (`checks`), off any value.
    {
      filename: file,
      code: `${loose}interface Payload { documentConformance: unknown[] }\ndeclare const v: Payload;\ndeclare const o: object;\nexport const x = [Reflect.get(v, 'documentConformance'), Reflect.get(o, 'checks'), Reflect.has(outputData, 'run'), Reflect.get(outputData, 'upstream')];`,
    },
    // A key getter of the file, called on an `unknown` value (a gate context): any record at all.
    {
      filename: file,
      code: `function fieldOf(value: unknown, key: string): unknown {\n  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;\n}\ndeclare const ctx: unknown;\nexport const revise = fieldOf(ctx, 'revise');`,
    },
    // A getter whose read is none of the recognised forms (a `Map` over the entries).
    {
      filename: file,
      code: `${loose}function fieldOf(row: Record<string, unknown>, key: string): unknown {\n  return new Map(Object.entries(row)).get(key);\n}\nexport const x = fieldOf(outputData, 'delivered');`,
    },
    // A helper the file does not declare (its body is not seen), and a local function that takes a
    // record and a name but reads nothing of the record by it.
    {
      filename: file,
      code: `${loose}declare function attemptEvidence(run: unknown, field: string): unknown;\nfunction label(record: Record<string, unknown>, name: string): string {\n  return \`\${name}: \${String(Object.keys(record).length)}\`;\n}\nexport const x = [attemptEvidence(outputData, 'documentConformance'), label(outputData, 'forWorkflow')];`,
    },
    // A read the allow-list keeps, in the file it names.
    {
      filename: submissionFile,
      code: `${loose}export const marked = outputData['identity'];`,
      options: [
        {
          allow: [
            {
              files: ['src/deliverables/submission-file.ts'],
              keys: ['identity'],
              reason: 'a file shape',
            },
          ],
        },
      ],
    },
  ],
  invalid: [
    {
      filename: file,
      code: `${loose}export const view = outputData.completion;`,
      options: [pricingRead],
      errors: [part('completion')],
    },
    {
      filename: pricingFile,
      code: `${loose}export const view = outputData.delivered;`,
      options: [pricingRead],
      errors: [part('delivered')],
    },
    // The plan's scratch read: a part's legacy key off a stored output.
    {
      filename: file,
      code: `${loose}export const rows = outputData['documentConformance'];`,
      errors: [part('documentConformance')],
    },
    // A dot read, through optional chaining, on a record that may be null.
    {
      filename: file,
      code: 'declare const output: Record<string, unknown> | null;\nexport const ledger = output?.obligationLedger;',
      errors: [part('obligationLedger')],
    },
    // A record nested in another (`verdict.outputData`), and the delivery layout's own parts.
    {
      filename: file,
      code: 'declare const verdict: { outputData: Record<string, unknown> | null };\nexport const x = [verdict.outputData?.forWorkflow, verdict.outputData?.["attestations"], verdict.outputData?.delivered];',
      errors: [part('forWorkflow'), part('attestations'), part('delivered')],
    },
    // `any`.
    {
      filename: file,
      code: 'declare const parsed: any;\nexport const copy = parsed.structuredVerdict;',
      errors: [part('structuredVerdict')],
    },
    // A computed key whose type is a part key.
    {
      filename: file,
      code: `${loose}const KEY = 'gateFailedList';\nexport const list = outputData[KEY];`,
      errors: [part('gateFailedList')],
    },
    // Destructuring, of a variable and of a parameter; the payload beside it is no part.
    {
      filename: file,
      code: `${loose}const { structuredVerdict, payload } = outputData;\nexport function f({ claimVerdicts }: Record<string, unknown>) { return [structuredVerdict, payload, claimVerdicts]; }`,
      errors: [part('structuredVerdict'), part('claimVerdicts')],
    },
    // `in`, `Object.hasOwn` and `Object.getOwnPropertyDescriptor`.
    {
      filename: file,
      code: `${loose}export const x = ['deliveredTree' in outputData, Object.hasOwn(outputData, 'reviseFailedList'), Object.getOwnPropertyDescriptor(outputData, 'upstreamConformance')];`,
      errors: [part('deliveredTree'), part('reviseFailedList'), part('upstreamConformance')],
    },
    // `Reflect.get`, `Reflect.has` and `Reflect.getOwnPropertyDescriptor`, off a loose record and
    // off an `object` (the value a narrowed `unknown` is).
    {
      filename: file,
      code: `${loose}declare const narrowed: object;\nexport const x = [Reflect.get(outputData, 'documentConformance'), Reflect.has(outputData, 'forWorkflow'), Reflect.getOwnPropertyDescriptor(outputData, 'delivered'), Reflect.get(narrowed, 'obligationLedger')];`,
      errors: [
        part('documentConformance'),
        part('forWorkflow'),
        part('delivered'),
        part('obligationLedger'),
      ],
    },
    // A key getter the file declares — by an index, by `Object.getOwnPropertyDescriptor`, by `in`,
    // or through another key getter of the file — called with a part key on a loose record.
    {
      filename: file,
      code: `${loose}function fieldOf(row: Record<string, unknown>, key: string): unknown {\n  return row[key];\n}\nconst ownOf = (row: Record<string, unknown>, key: string): unknown =>\n  Object.getOwnPropertyDescriptor(row, key)?.value;\nfunction holds(row: Record<string, unknown>, key: string): boolean {\n  return key in row;\n}\nconst childOf = (row: Record<string, unknown>, key: string): unknown => fieldOf(row, key);\nexport const x = [fieldOf(outputData, 'structuredVerdict'), ownOf(outputData, 'revise'), holds(outputData, 'attestations'), childOf(outputData, 'claimVerdicts'), childOf(outputData, 'payload')];`,
      errors: [
        part('structuredVerdict'),
        part('revise'),
        part('attestations'),
        part('claimVerdicts'),
      ],
    },
    // The flat legacy view is the reader's bare record alias, no view: a legacy key off it is a read
    // by key.
    {
      filename: file,
      code: `${READER}declare const record: Json;\nexport const x = [flatLegacyView(record)['attestedLedgers'], flatLegacyView(record).escapedFindings];`,
      errors: [part('attestedLedgers'), part('escapedFindings')],
    },
    // An allow entry keeps only its keys, only in its files.
    {
      filename: file,
      code: `${loose}export const x = [outputData['identity'], outputData['revise']];`,
      options: [
        {
          allow: [{ files: ['src/reads.ts'], keys: ['identity'], reason: 'why' }],
        },
      ],
      errors: [part('revise')],
    },
    {
      filename: submissionFile,
      code: `${loose}export const x = outputData['identity'];`,
      options: [{ allow: [{ files: ['src/reads.ts'], keys: ['identity'], reason: 'why' }] }],
      errors: [part('identity')],
    },
  ],
});

const lintWith = (entry) =>
  new Linter().verify('const x = 1;', {
    plugins: { rogo: { rules: { 'level-record-parts-through-reader': rule } } },
    rules: { 'rogo/level-record-parts-through-reader': ['error', { allow: [entry] }] },
  });

describe('level-record-parts-through-reader keys and allow-list', () => {
  it('holds the part keys apart from the keys other records share', () => {
    const shared = Object.keys(NOT_PART_KEYS);
    assert.deepEqual(
      PART_KEYS.filter((key) => shared.includes(key)),
      [],
    );
    for (const why of Object.values(NOT_PART_KEYS)) assert.match(why, /\S/);
  });

  it('accepts files, part keys and a reason', () => {
    assert.deepEqual(lintWith({ files: ['apps/a.ts'], keys: ['identity'], reason: 'why' }), []);
  });

  for (const [what, entry] of [
    ['no reason', { files: ['apps/a.ts'], keys: ['identity'] }],
    ['a blank reason', { files: ['apps/a.ts'], keys: ['identity'], reason: '  ' }],
    ['a key the rule never reports', { files: ['apps/a.ts'], keys: ['payload'], reason: 'why' }],
    ['a glob', { files: ['apps/**/a.ts'], keys: ['identity'], reason: 'why' }],
    ['no keys', { files: ['apps/a.ts'], keys: [], reason: 'why' }],
  ]) {
    it(`refuses an entry with ${what}`, () => {
      assert.throws(() => lintWith(entry), /level-record-parts-through-reader/);
    });
  }
});
