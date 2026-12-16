// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the cases are source text holding templates
// `rogo/no-level-activity-literal` (no-level-activity-literal.js; plan-review-on-the-shared-doer-
// reviewer-base 6.3): a declared level's doer or reviewer is never spelled as a string literal. The
// cases lint TypeScript (literal types), so they use the parser the shared config lints with. That
// the names list equals the declarations is apps/api's `level-activity-names.spec.ts`; here it is
// only checked to be the list the rule is configured with. Run by `pnpm test:eslint-rules`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import base from '@rogo/eslint-config/base';
import { RuleTester } from 'eslint';

import levelActivityNames from './level-activity-names.json' with { type: 'json' };
import rule from './no-level-activity-literal.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const parser = base.find((config) => config.languageOptions?.parser)?.languageOptions?.parser;

const tester = new RuleTester({
  languageOptions: { parser, ecmaVersion: 'latest', sourceType: 'module' },
});

const options = [{ names: levelActivityNames }];
const named = (name) => ({ messageId: 'levelName', data: { name } });

describe('level-activity-names.json', () => {
  it('names every level once, the release planner and the code reviewers among them', () => {
    assert.equal(new Set(levelActivityNames).size, levelActivityNames.length);
    for (const name of ['release_planner', 'developer', 'plan_review_l3', 'code_review_l1']) {
      assert.ok(levelActivityNames.includes(name), name);
    }
  });
});

tester.run('no-level-activity-literal', rule, {
  valid: [
    // Read from the declaration or the frozen row.
    { code: 'const doer = developerLevel.doer;', options },
    { code: 'if (row.config.routes_design_corrections === true) route();', options },
    // A name built at run time, or one inside a longer string, is no literal of a name.
    { code: 'const key = `${developerLevel.doer}@phase-2`;', options },
    { code: "const key = 'developer@phase-2';", options },
    { code: 'const reviewer = `plan_review_l${String(level)}`;', options },
    // An identifier key is not a literal.
    { code: 'const byDoer = { developer: 1 };', options },
    // Other activity types are not a level's.
    { code: "const type = 'cr_reviewer';", options },
    { code: "const type = 'local_verification';", options },
    // A comment is never read: `release_planner`.
    { code: '// the `release_planner` routes it\nconst x = 1;', options },
    // No names configured, nothing reported.
    { code: "const type = 'release_planner';", options: [{ names: [] }] },
  ],
  invalid: [
    { code: "const type = 'release_planner';", options, errors: [named('release_planner')] },
    { code: 'const type = "developer";', options, errors: [named('developer')] },
    { code: 'const type = `code_review_l2`;', options, errors: [named('code_review_l2')] },
    {
      code: "if (row.producer === 'solution_architect') route();",
      options,
      errors: [named('solution_architect')],
    },
    {
      code: "const set = new Set(['detailed_design', 'detailed_design_review_l3']);",
      options,
      errors: [named('detailed_design'), named('detailed_design_review_l3')],
    },
    { code: "const x = { 'plan_review_l1': 1 };", options, errors: [named('plan_review_l1')] },
    { code: "type Doer = 'design_review_l1';", options, errors: [named('design_review_l1')] },
  ],
});
