import { describe, it } from 'node:test';
import base from '@rogo/eslint-config/base';
import { RuleTester } from 'eslint';
import rule from './no-ambient-access.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;
const parser = base.find((entry) => entry.languageOptions?.parser)?.languageOptions?.parser;
const tester = new RuleTester({
  languageOptions: { parser, ecmaVersion: 'latest', sourceType: 'module' },
});
const filename = '/repo/apps/api/src/work-tracking/core/work-items/work-item-reader.ts';
const frame = 'import { AsyncLocalStorage } from "node:async_hooks";';
tester.run('no-ambient-access', rule, {
  valid: [
    { filename, code: 'import { Viewer } from "../../../shared/core/domain/access-scope.js";' },
    { filename, code: 'import { setTimeout } from "node:timers/promises";' },
    { filename: '/repo/apps/api/src/logger.ts', code: frame },
    { filename: '/repo/apps/api/src/shared/infrastructure/sweeps/SweepExecution.ts', code: frame },
    {
      filename:
        '/repo/apps/api/src/change-requests/infrastructure/temporal/activities/_correlation.ts',
      code: frame,
    },
  ],
  invalid: [
    ...[
      frame,
      'import { AsyncLocalStorage } from "async_hooks";',
      'import * as hooks from "node:async_hooks";',
      'import type { AsyncLocalStorage } from "node:async_hooks";',
      'export { AsyncLocalStorage } from "node:async_hooks";',
      'export * from "node:async_hooks";',
      'const hooks = await import("node:async_hooks");',
      'const { AsyncLocalStorage } = require("node:async_hooks");',
    ].map((code) => ({ filename, code, errors: [{ messageId: 'ambient' }] })),
    {
      filename: '/repo/apps/api/src/shared/core/domain/access-scope.ts',
      code: frame,
      errors: [{ messageId: 'ambient' }],
    },
    {
      filename: '/repo/apps/api/src/organization/core/ports/Grants.port.ts',
      code: frame,
      errors: [{ messageId: 'ambient' }],
    },
  ],
});
