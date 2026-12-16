import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import rule from './completion-through-policy.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;
const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });
const file = 'apps/api/src/change-requests/infrastructure/agents/system/verify.ts';
const legacy = [
  { file, function: 'legacySpecManifest', reason: 'Frozen older dispatches lack exact refs.' },
];

tester.run('completion-through-policy', rule, {
  valid: [
    'const source = await records.get(accepted.recordId);',
    'const eligible = assessment.eligible;',
    'const unknown = conditions.some(condition => condition.state === "unavailable");',
    'const knownPhase = phases.some(phase => phase.id === selectedPhase);',
    {
      code: 'async function legacySpecManifest() { return reader.latestOutputsPerPhase(id); }',
      filename: `/repo/${file}`,
      options: [{ legacy }],
    },
    {
      code: 'const legacySpecManifest = async () => reader.latestOutput(id);',
      filename: file,
      options: [{ legacy }],
    },
  ],
  invalid: [
    {
      code: 'const { latestOutput: select } = reader;',
      errors: [{ messageId: 'recency', data: { method: 'latestOutput' } }],
    },
    {
      code: 'const { ["latestOutputsPerPhase"]: select } = reader;',
      errors: [{ messageId: 'recency', data: { method: 'latestOutputsPerPhase' } }],
    },
    {
      code: 'reader.latestOutput(id);',
      errors: [{ messageId: 'recency', data: { method: 'latestOutput' } }],
    },
    {
      code: 'reader?.["latestOutputsPerPhase"](id);',
      errors: [{ messageId: 'recency', data: { method: 'latestOutputsPerPhase' } }],
    },
    {
      code: 'const select = reader.latestSuccessfulAttempt;',
      errors: [{ messageId: 'recency', data: { method: 'latestSuccessfulAttempt' } }],
    },
    {
      code: 'async function legacySpecManifest() { return reader.latestOutput(id); }',
      filename: '/repo/another.ts',
      options: [{ legacy }],
      errors: [{ messageId: 'recency' }],
    },
    {
      code: 'async function currentManifest() { return reader.latestOutput(id); }',
      filename: `/repo/${file}`,
      options: [{ legacy }],
      errors: [{ messageId: 'recency' }],
    },
    { code: 'steps.every(step => step.status === "done");', errors: [{ messageId: 'decision' }] },
    {
      code: 'steps.some(function (step) { return step.status === "blocked"; });',
      errors: [{ messageId: 'decision' }],
    },
    { code: 'checks.every(check => check.ok);', errors: [{ messageId: 'decision' }] },
    { code: 'checks.some(check => !check["ok"]);', errors: [{ messageId: 'decision' }] },
  ],
});
