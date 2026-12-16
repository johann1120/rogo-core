// `rogo/plan-file-named-by-its-owners` (plan-file-named-by-its-owners.js; `plan-phases-and-steps.md`
// invariant 1): a file naming `plan.yaml` or `PLAN_FILE_YAML` — in code or a comment — is reported
// unless the `allow` option lists it by its repository path; a file naming neither is never. The
// rule is text-only, so the cases are plain JavaScript under ESLint's default parser. Run by
// `pnpm test:eslint-rules` (`node --test eslint-rules/`), a `pnpm check` stage.

import { describe, it } from 'node:test';

import { RuleTester } from 'eslint';

import rule from './plan-file-named-by-its-owners.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

const STORE = 'apps/api/src/change-requests/core/deliverables/plan-file-store.ts';
const allow = [STORE];

tester.run('plan-file-named-by-its-owners', rule, {
  valid: [
    // Names neither.
    { code: 'const file = "design.md";', filename: '/repo/apps/api/src/a.ts' },
    {
      code: 'const plan = store.read(id);',
      filename: '/repo/apps/api/src/a.ts',
      options: [{ allow }],
    },
    // An owner the allow-list names, by its repository path.
    {
      code: 'export const PLAN_FILE_YAML = "plan.yaml";',
      filename: `/repo/${STORE}`,
      options: [{ allow }],
    },
    // The path relative to where ESLint runs.
    { code: '// reads plan.yaml', filename: STORE, options: [{ allow }] },
  ],
  invalid: [
    {
      code: 'const text = readFileSync(`${dir}/plan.yaml`, "utf8");',
      filename: '/repo/apps/api/src/change-requests/core/other.ts',
      options: [{ allow }],
      errors: [{ messageId: 'named', data: { name: 'plan.yaml' } }],
    },
    // A comment counts: the walk this replaced read the whole text.
    {
      code: '// the planner writes plan.yaml\nexport {};',
      filename: '/repo/apps/web/src/x.tsx',
      errors: [{ messageId: 'named', data: { name: 'plan.yaml' } }],
    },
    {
      code: 'import { PLAN_FILE_YAML } from "./names.js";',
      filename: '/repo/apps/api/src/b.ts',
      options: [{ allow }],
      errors: [{ messageId: 'named', data: { name: 'PLAN_FILE_YAML' } }],
    },
    // A path that only ends like an allowed one is not it.
    {
      code: '// plan.yaml',
      filename: '/repo/apps/api/src/change-requests/core/deliverables/my-plan-file-store.ts',
      options: [{ allow }],
      errors: [{ messageId: 'named', data: { name: 'plan.yaml' } }],
    },
  ],
});
