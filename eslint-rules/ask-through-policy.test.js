import { describe, it } from 'node:test';
import base from '@rogo/eslint-config/base';
import { RuleTester } from 'eslint';
import rule from './ask-through-policy.js';

RuleTester.describe = describe;
RuleTester.it = it;
const parser = base.find((entry) => entry.languageOptions?.parser)?.languageOptions?.parser;
const tester = new RuleTester({
  languageOptions: { parser, ecmaVersion: 'latest', sourceType: 'module' },
});
const filename = '/repo/apps/api/src/dispatch/core/consumer.ts';
const invalid = (code, messageId) => ({ filename, code, errors: [{ messageId }] });
tester.run('ask-through-policy', rule, {
  valid: [
    {
      filename,
      code: "import { getAskPolicy } from './ask.js'; getAskPolicy().selection('change_impact');",
    },
    { filename, code: 'const cap = budget.substantiveLimit; send({ maxTurns: cap });' },
    { filename, code: "import type { AskPolicyService } from './AskPolicyService.js';" },
    {
      filename: '/repo/apps/api/src/models/core/ask/ask.ts',
      code: "import { AskPolicyService } from './AskPolicyService.js'; new AskPolicyService(deps);",
    },
    {
      filename: '/repo/apps/api/src/agent-execution/core/domain/execution-budget.ts',
      code: 'const limit = budget.hardLimit - 8;',
    },
    {
      filename: '/repo/apps/api/src/models/core/ask/evidence-execution.ts',
      code: "import { resolveEvidenceBudget } from './execution-budget.js'; resolveEvidenceBudget(input);",
    },
    {
      filename,
      code: "import { askPurpose as purpose } from './purposes.js'; purpose(id).maxOutputTokens;",
    },
  ],
  invalid: [
    invalid("import { AskPolicyService as Other } from './AskPolicyService.js';", 'policy'),
    invalid("import { askDeclaration } from './declarations.js';", 'policy'),
    invalid("import { ASK_DECLARATIONS } from './declarations.js';", 'policy'),
    invalid("import { askPurpose as purpose } from './purposes.js'; purpose(id).model;", 'policy'),
    invalid("import { askPurpose } from './purposes.js'; askPurpose(id).needsTools;", 'policy'),
    invalid("import { resolveEvidenceBudget } from './execution-budget.js';", 'budget'),
    invalid('const turns = budget.substantiveLimit + 5;', 'budget'),
    invalid('const { hardLimit: cap } = budget; const turns = cap * 2;', 'budget'),
    invalid('const limit = budget.responseByteLimit; const bigger = limit + 100;', 'budget'),
    invalid('const budget = { substantiveLimit: 96 };', 'budget'),
    invalid('budget.toolCallLimit += 10;', 'budget'),
    invalid('budget.repairLimit++;', 'budget'),
  ],
});
