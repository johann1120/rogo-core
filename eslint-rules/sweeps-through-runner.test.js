import { describe, it } from 'node:test';
import base from '@rogo/eslint-config/base';
import { RuleTester } from 'eslint';
import rule from './sweeps-through-runner.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;
const parser = base.find((entry) => entry.languageOptions?.parser)?.languageOptions?.parser;
const tester = new RuleTester({
  languageOptions: { parser, ecmaVersion: 'latest', sourceType: 'module' },
});
const filename = '/repo/apps/api/src/platform/core/example.ts';
tester.run('sweeps-through-runner', rule, {
  valid: [
    { filename, code: 'startSweep({ name: "maintenance", intervalMs: 1000, work: callback });' },
    { filename, code: 'setTimeout(callback, 1000);' },
    { filename: '/repo/apps/api/src/run-context.ts', code: 'setInterval(callback, 1000);' },
    {
      filename: '/repo/apps/api/src/dispatch/core/background/claim-heartbeat.ts',
      code: 'setInterval(callback, 1000);',
    },
  ],
  invalid: [
    'setInterval(callback, 1000);',
    'globalThis.setInterval(callback, 1000);',
    'timers["setInterval"](callback, 1000);',
    'import { setInterval as repeat } from "node:timers"; repeat(callback, 1000);',
    'import { setInterval as repeat } from "node:timers/promises"; repeat(1000);',
  ].map((code) => ({ filename, code, errors: [{ messageId: 'interval' }] })),
});
