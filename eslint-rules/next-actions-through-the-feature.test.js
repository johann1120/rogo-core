// `rogo/next-actions-through-the-feature` (next-actions-through-the-feature.js;
// _plans/next-actions.md 1.6): a per-surface action type in a type position, an object's
// `nextAction` property and a read of a park's `allowedInputs` are reported; the same in a file the
// `allow` option lists is not, and an entry without its phase or reason is a config error. Run by
// `pnpm test:eslint-rules` (`node --test eslint-rules/`), a `pnpm check` stage.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import base from '@rogo/eslint-config/base';
import { Linter, RuleTester } from 'eslint';

import rule from './next-actions-through-the-feature.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const parser = base.find((config) => config.languageOptions?.parser)?.languageOptions?.parser;
const tester = new RuleTester({ languageOptions: { parser } });

const allow = [{ file: 'rules/actions.ts', phase: '6', reason: 'switches to offers in phase 6' }];

tester.run('next-actions-through-the-feature', rule, {
  valid: [
    { code: 'const offers: ActionOffer[] = [];' },
    { code: 'const view = { next: 1, actions: [] };' },
    { code: 'if (offers.some((o) => o.kind === "resume")) run();' },
    { code: 'const kinds = park.allowedInputs;' },
    // The feature's view, and one already built carried on.
    {
      code: 'import { crNextActionOf } from "../next-actions/next-action-view.js"; const f = { nextAction: crNextActionOf(w, o, true) };',
    },
    { code: 'const row = { says: facts.says, nextAction: facts.nextAction };' },
    {
      code: 'const a: InFlightAction[] = []; const b = { nextAction: null };',
      filename: '/repo/apps/api/src/change-requests/core/pipeline/in-flight/rules/actions.ts',
      options: [{ allow }],
    },
  ],
  invalid: [
    {
      code: 'function link(): InFlightAction[] { return []; }',
      errors: [{ messageId: 'actionType' }],
    },
    {
      code: 'let n: import("x").CrNextAction; let d: X.DispatchSuggestion;',
      errors: [{ messageId: 'actionType' }, { messageId: 'actionType' }],
    },
    {
      code: 'const words = { says: "x", nextAction: next() };',
      errors: [{ messageId: 'nextAction' }],
    },
    {
      code: 'import { next } from "./words.js"; const words = { nextAction: next() };',
      errors: [{ messageId: 'nextAction' }],
    },
    {
      code: 'if (state.park.allowedInputs.includes("resume")) go();',
      errors: [{ messageId: 'allowedInputs' }],
    },
    {
      code: 'const ok = park?.allowedInputs.some((k) => k === "override");',
      errors: [{ messageId: 'allowedInputs' }],
    },
    {
      code: 'let a: Suggestion;',
      options: [{ types: ['Suggestion'] }],
      errors: [{ messageId: 'actionType', data: { name: 'Suggestion' } }],
    },
  ],
});

describe('the allow option', () => {
  it('refuses an entry without its phase or reason', () => {
    const linter = new Linter({ configType: 'flat' });
    const lint = (entry) =>
      linter.verify('const a = 1;', [
        {
          languageOptions: { parser },
          plugins: { rogo: { rules: { rule } } },
          rules: { 'rogo/rule': ['error', { allow: [entry] }] },
        },
      ]);
    assert.throws(() => lint({ file: 'a.ts', reason: 'x' }));
    assert.throws(() => lint({ file: 'a.ts', phase: '4' }));
    assert.doesNotThrow(() => lint({ file: 'a.ts', phase: '4', reason: 'x' }));
  });
});
