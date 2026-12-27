// The settings registry's declarations, value check and resolution
// (_plans/settings-registry/settings-registry.md, 2.1, 2.5, 2.7, 1.9): the shipped list is
// consistent, a bad list is refused at import, a value is checked per kind and never coerced, and a
// value resolves default → env → the most specific valid override.

import {
  putSettingBodySchema,
  settingDescriptorSchema,
  settingHistoryResponseSchema,
  settingParamsSchema,
  settingScopeQuerySchema,
  settingsListResponseSchema,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { describeSetting } from '../../../src/platform/core/domain/settings/descriptor.js';
import { DISPATCH_ACTS } from '../../../src/platform/core/domain/settings/dispatcher.js';
import { CLAUDE_CODE_API_KEY_FOR } from '../../../src/platform/core/domain/settings/harnesses.js';
import {
  declarationsFor,
  isDeclaredKey,
  SETTINGS,
  settingByKey,
} from '../../../src/platform/core/domain/settings/index.js';
import { assertSettingsConsistent } from '../../../src/platform/core/domain/settings/list.js';
import { MAX_DOES_ENTRIES } from '../../../src/platform/core/domain/settings/planning.js';
import {
  classifyOverrides,
  localOverrideOf,
  type ResolveInput,
  resolveSetting,
  snapshotValues,
} from '../../../src/platform/core/domain/settings/resolve.js';
import {
  PREVIEW_MAX_CONCURRENT,
  SUBMIT_REVIEW_GATE_CAPS_COMMENTS,
  SUBMIT_REVIEW_GATE_CAPS_DESCRIPTION,
} from '../../../src/platform/core/domain/settings/review-and-ship.js';
import {
  defineSetting,
  GLOBAL_SCOPE,
  type SettingOverride,
  type SettingScope,
  type TunableSetting,
} from '../../../src/platform/core/domain/settings/setting.js';
import {
  parseEnvValue,
  parseSettingValue,
} from '../../../src/platform/core/domain/settings/value.js';
import {
  ASK_PERSON_ACTIVITIES,
  ASK_PERSON_JUDGE_DEADLINE_MS,
  ASK_PERSON_MAX_PER_STEP,
} from '../../../src/platform/core/domain/settings/workflow.js';

const CUSTOMER: SettingScope = { level: 'customer', id: '11111111-1111-4111-8111-111111111111' };
const REPOSITORY: SettingScope = {
  level: 'repository',
  id: '22222222-2222-4222-8222-222222222222',
};
const CHAIN: readonly SettingScope[] = [REPOSITORY, CUSTOMER, GLOBAL_SCOPE];

function override(key: string, scope: SettingScope, value: unknown): SettingOverride {
  return { key, scope, value, changedBy: 'person-1', changedAt: new Date('2026-10-11T00:00:00Z') };
}

function input(overrides: SettingOverride[] = [], env: Record<string, string> = {}): ResolveInput {
  return { overrides, chain: CHAIN, env };
}

const INT = defineSetting({
  key: 'test-area.count',
  owner: 'test-area',
  kind: 'integer',
  description: 'a count',
  default: 4,
  min: 1,
  max: 8,
  scopes: ['global', 'customer', 'repository'],
  effect: 'live',
  env: 'TEST_COUNT',
});

const NUM = defineSetting({
  key: 'test-area.ratio',
  owner: 'test-area',
  kind: 'number',
  description: 'a ratio',
  default: 0.5,
  min: 0,
  max: 1,
  scopes: ['global'],
  effect: 'live',
});

const BOOL = defineSetting({
  key: 'test-area.enabled',
  owner: 'test-area',
  kind: 'boolean',
  description: 'a switch',
  default: true,
  scopes: ['global', 'customer'],
  effect: 'live',
  env: 'TEST_ENABLED',
});

const STR = defineSetting({
  key: 'test-area.model',
  owner: 'test-area',
  kind: 'string',
  description: 'a model',
  default: null,
  maxLength: 10,
  scopes: ['global'],
  effect: 'restart',
  env: 'TEST_MODEL',
});

const ENUM = defineSetting({
  key: 'test-area.mode',
  owner: 'test-area',
  kind: 'enum',
  description: 'a mode',
  default: 'off',
  options: ['off', 'shadow', 'advise'],
  scopes: ['global'],
  effect: 'live',
  env: 'TEST_MODE',
});

const LIST = defineSetting({
  key: 'test-area.acts',
  owner: 'test-area',
  kind: 'string_list',
  description: 'acting purposes',
  default: [],
  maxItems: 3,
  maxLength: 5,
  scopes: ['global'],
  effect: 'restart',
  env: 'TEST_ACTS',
});

const ENV_ONLY = defineSetting({
  key: 'test-area.logLevel',
  owner: 'test-area',
  kind: 'enum',
  description: 'log level',
  default: 'info',
  options: ['debug', 'info', 'warn'],
  scopes: [],
  effect: 'restart',
  env: 'TEST_LOG_LEVEL',
  envOnly: true,
});

const RENAMED = defineSetting({
  key: 'new-area.count',
  owner: 'new-area',
  kind: 'integer',
  description: 'a renamed count',
  default: 4,
  min: 0,
  max: 8,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
  formerly: ['old-area.count'],
});

// 1.9: one former key split into two declarations of different types.
const SPLIT_INT = defineSetting({
  key: 'split-area.limit',
  owner: 'split-area',
  kind: 'integer',
  description: 'the numeric half',
  default: 1,
  scopes: ['global'],
  effect: 'live',
  formerly: ['old-area.mixed'],
});
const SPLIT_BOOL = defineSetting({
  key: 'split-area.on',
  owner: 'split-area',
  kind: 'boolean',
  description: 'the switch half',
  default: false,
  scopes: ['global'],
  effect: 'live',
  formerly: ['old-area.mixed'],
});

function withoutEnv(setting: TunableSetting): TunableSetting {
  const copy: { -readonly [P in keyof TunableSetting]: TunableSetting[P] } = { ...setting };
  delete copy.env;
  return copy;
}

const TEST_LIST: readonly TunableSetting[] = [
  INT,
  NUM,
  BOOL,
  STR,
  ENUM,
  LIST,
  ENV_ONLY,
  RENAMED,
  SPLIT_INT,
  SPLIT_BOOL,
];

describe('the shipped list', () => {
  it('is consistent and holds the first batch (1.5)', () => {
    expect(() => {
      assertSettingsConsistent(SETTINGS);
    }).not.toThrow();
    // The first batch, and the Dispatcher's switch (6.1); other moves add their own keys.
    expect(SETTINGS.map((s) => s.key)).toEqual(
      expect.arrayContaining([
        'dispatcher.acts',
        'planning.step.maxDoesEntries',
        'review-and-ship.submitReviewGateCaps.comments',
        'review-and-ship.submitReviewGateCaps.description',
      ]),
    );
  });

  it('declares the caps the plan decided', () => {
    expect(MAX_DOES_ENTRIES).toMatchObject({ default: 4, min: 2, max: 8, storedCeiling: 8 });
    expect(SUBMIT_REVIEW_GATE_CAPS_COMMENTS).toMatchObject({
      default: 4000,
      min: 500,
      max: 8000,
      storedCeiling: 20_000,
    });
    expect(SUBMIT_REVIEW_GATE_CAPS_DESCRIPTION).toMatchObject({
      default: 2000,
      min: 200,
      max: 4000,
      storedCeiling: 20_000,
    });
    for (const setting of [
      MAX_DOES_ENTRIES,
      SUBMIT_REVIEW_GATE_CAPS_COMMENTS,
      SUBMIT_REVIEW_GATE_CAPS_DESCRIPTION,
    ]) {
      expect(setting.effect).toBe('change_request');
      expect(setting.scopes).toEqual(['global', 'customer', 'repository']);
    }
  });

  // _plans/mvp-rework/05-asking-the-person.md, "Turning it on": off by default, per activity,
  // frozen when a change request starts.
  it('declares asking the person: the activity list, the per-step cap and the judge deadline', () => {
    expect(SETTINGS.map((setting) => setting.key)).toEqual(
      expect.arrayContaining([
        'workflow.askPerson.activities',
        'workflow.askPerson.maxPerStep',
        'workflow.askPerson.judgeDeadlineMs',
      ]),
    );
    expect(ASK_PERSON_ACTIVITIES).toMatchObject({
      owner: 'workflow',
      kind: 'string_list',
      default: [],
      maxItems: 40,
      maxLength: 100,
    });
    expect(ASK_PERSON_MAX_PER_STEP).toMatchObject({ kind: 'integer', default: 3, min: 0, max: 10 });
    expect(ASK_PERSON_JUDGE_DEADLINE_MS).toMatchObject({ kind: 'integer', default: 120_000 });
    for (const setting of [
      ASK_PERSON_ACTIVITIES,
      ASK_PERSON_MAX_PER_STEP,
      ASK_PERSON_JUDGE_DEADLINE_MS,
    ]) {
      expect(setting.effect).toBe('change_request');
      expect(setting.scopes).toEqual(['global', 'customer', 'repository']);
      expect(setting.env).toBeUndefined();
    }
  });

  // 6.1: the Dispatcher's switch, per customer, read live, written only by the Dispatcher.
  it("declares the Dispatcher's switch: a customer's boolean, off by default, written by its own service", () => {
    expect(DISPATCH_ACTS).toMatchObject({
      key: 'dispatcher.acts',
      owner: 'dispatcher',
      kind: 'boolean',
      default: false,
      scopes: ['customer'],
      effect: 'live',
      ownWriter: true,
    });
    expect(DISPATCH_ACTS.env).toBeUndefined();
    expect(DISPATCH_ACTS.formerly).toEqual(['dispatching-the-work.acts']);
    expect(describeSetting(DISPATCH_ACTS)).toMatchObject({ ownWriter: true, scopes: ['customer'] });
    expect(describeSetting(MAX_DOES_ENTRIES).ownWriter).toBe(false);
  });

  // _plans/claude-api-key-per-use.md, 1.1: which Claude uses go on ANTHROPIC_API_KEY.
  it('declares the API key uses: a global string_list of four, work items and intake by default', () => {
    expect(CLAUDE_CODE_API_KEY_FOR).toMatchObject({
      key: 'harnesses.claudeCode.apiKeyFor',
      owner: 'harnesses',
      kind: 'string_list',
      default: ['work_items', 'intake'],
      options: ['work_items', 'intake', 'cr_work', 'judges'],
      scopes: ['global'],
      effect: 'live',
    });
    expect(settingByKey('harnesses.claudeCode.apiKeyFor')).toBe(CLAUDE_CODE_API_KEY_FOR);
    expect(parseSettingValue(CLAUDE_CODE_API_KEY_FOR, ['cr_work', 'judges']).ok).toBe(true);
    expect(parseSettingValue(CLAUDE_CODE_API_KEY_FOR, ['everything']).ok).toBe(false);
    expect(describeSetting(CLAUDE_CODE_API_KEY_FOR).options).toEqual([
      'work_items',
      'intake',
      'cr_work',
      'judges',
    ]);
  });

  // _plans/rogo-preview-cap-and-build.md, 1.5: the preview cap, per environment, read live.
  it('declares the preview cap: a global-only integer, 2 by default, read live', () => {
    expect(PREVIEW_MAX_CONCURRENT).toMatchObject({
      key: 'review-and-ship.previews.maxConcurrent',
      owner: 'review-and-ship',
      kind: 'integer',
      default: 2,
      min: 1,
      max: 20,
      scopes: ['global'],
      effect: 'live',
    });
    expect(PREVIEW_MAX_CONCURRENT.env).toBeUndefined();
    expect(settingByKey(PREVIEW_MAX_CONCURRENT.key)).toBe(PREVIEW_MAX_CONCURRENT);
    expect(describeSetting(PREVIEW_MAX_CONCURRENT)).toMatchObject({
      scopes: ['global'],
      ownWriter: false,
    });

    expect(resolveSetting(PREVIEW_MAX_CONCURRENT, input()).value).toBe(2);
    const global = override(PREVIEW_MAX_CONCURRENT.key, GLOBAL_SCOPE, 4);
    expect(resolveSetting(PREVIEW_MAX_CONCURRENT, input([global]))).toMatchObject({
      value: 4,
      source: { from: 'override', scope: GLOBAL_SCOPE },
    });
    // Global only: a customer's or a repository's row is never read.
    const narrower = [
      override(PREVIEW_MAX_CONCURRENT.key, REPOSITORY, 9),
      override(PREVIEW_MAX_CONCURRENT.key, CUSTOMER, 7),
    ];
    expect(resolveSetting(PREVIEW_MAX_CONCURRENT, input([...narrower, global])).value).toBe(4);
    expect(classifyOverrides(narrower, SETTINGS).map((u) => u.reason)).toEqual([
      'invalid',
      'invalid',
    ]);
    // Out of bounds falls back to the default and says why.
    for (const bad of [0, 21, 1.5]) {
      const resolved = resolveSetting(
        PREVIEW_MAX_CONCURRENT,
        input([override(PREVIEW_MAX_CONCURRENT.key, GLOBAL_SCOPE, bad)]),
      );
      expect(resolved.value, String(bad)).toBe(2);
      expect(resolved.problems, String(bad)).toHaveLength(1);
    }
  });

  it('looks a key up, current or former', () => {
    expect(settingByKey(MAX_DOES_ENTRIES.key)).toBe(MAX_DOES_ENTRIES);
    expect(isDeclaredKey(MAX_DOES_ENTRIES.key)).toBe(true);
    expect(isDeclaredKey('planning.nothing')).toBe(false);
    expect(declarationsFor(MAX_DOES_ENTRIES.key)).toEqual([MAX_DOES_ENTRIES]);
    expect(declarationsFor('planning.nothing')).toEqual([]);
  });

  it("describes every declaration in the wire's descriptor shape", () => {
    for (const setting of [...SETTINGS, ...TEST_LIST]) {
      const descriptor = describeSetting(setting);
      expect(settingDescriptorSchema.parse(descriptor)).toEqual(descriptor);
      // Serializable as it is: what goes over the wire comes back equal.
      const sent = JSON.stringify(descriptor);
      expect(JSON.parse(sent)).toEqual(descriptor);
    }
    expect(describeSetting(STR)).toMatchObject({ default: null, env: 'TEST_MODEL', options: null });
    expect(describeSetting(ENV_ONLY)).toMatchObject({ envOnly: true, scopes: [] });
  });
});

describe('assertSettingsConsistent', () => {
  it('accepts the test list', () => {
    expect(() => {
      assertSettingsConsistent(TEST_LIST);
    }).not.toThrow();
  });

  const bad: [string, TunableSetting[], RegExp][] = [
    ['a duplicate key', [INT, { ...NUM, key: INT.key }], /declared twice/],
    [
      'a key not starting with its owner',
      [{ ...INT, key: 'other-area.count' }],
      /owner's id first/,
    ],
    ['a key that is only its owner', [{ ...INT, key: 'test-area.' }], /owner's id first/],
    ['a default below min', [{ ...INT, default: 0 }], /refuses its default.*below the minimum/],
    ['a default of the wrong type', [{ ...INT, default: '4' }], /refuses its default/],
    ['a default outside the options', [{ ...ENUM, default: 'loud' }], /refuses its default/],
    [
      'a former key that is also a declared key',
      [INT, { ...RENAMED, formerly: [INT.key] }],
      /former key 'test-area.count' is also a declared key/,
    ],
    ['an enum without options', [{ ...ENUM, options: [] }], /needs options/],
    ['options on a non-enum', [{ ...INT, options: ['a'] }], /only an enum or string_list/],
    ['empty options on a string_list', [{ ...LIST, options: [] }], /cannot be empty/],
    ['a string_list option listed twice', [{ ...LIST, options: ['a', 'a'] }], /listed twice/],
    [
      'a stored ceiling below max',
      [{ ...INT, storedCeiling: 7 }],
      /storedCeiling 7 is below max 8/,
    ],
    ['an env-only setting with scopes', [{ ...ENV_ONLY, scopes: ['global'] }], /lists no scopes/],
    [
      'an env-only change-request setting',
      [{ ...ENV_ONLY, effect: 'change_request' }],
      /cannot be change-request policy/,
    ],
    ['an env-only setting without env', [withoutEnv(ENV_ONLY)], /names its env variable/],
    [
      'a change-request setting its own feature writes',
      [{ ...BOOL, effect: 'change_request', ownWriter: true }],
      /its own feature writes cannot be change-request policy/,
    ],
    ['an env-only setting with a writer', [{ ...ENV_ONLY, ownWriter: true }], /so no writer/],
    ['min above max', [{ ...INT, min: 9 }], /min 9 is above max 8/],
    ['an unknown scope level', [{ ...INT, scopes: ['client' as 'global'] }], /unknown scope level/],
    ['a scope level listed twice', [{ ...INT, scopes: ['global', 'global'] }], /listed twice/],
  ];

  for (const [name, list, message] of bad) {
    it(`throws on ${name}`, () => {
      expect(() => {
        assertSettingsConsistent(list);
      }).toThrow(message);
    });
  }
});

describe('parseSettingValue', () => {
  it('integer: a safe integer within bounds, 0 below min refused', () => {
    expect(parseSettingValue(INT, 8)).toEqual({ ok: true, value: 8 });
    expect(parseSettingValue(INT, 1)).toEqual({ ok: true, value: 1 });
    expect(parseSettingValue(INT, 0)).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/below/),
    });
    expect(parseSettingValue(INT, 9)).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/above/),
    });
    expect(parseSettingValue(INT, 4.5).ok).toBe(false);
    expect(parseSettingValue(INT, '4').ok).toBe(false);
    expect(parseSettingValue(INT, Number.NaN).ok).toBe(false);
    expect(parseSettingValue(INT, 2 ** 60).ok).toBe(false);
    expect(parseSettingValue(INT, null).ok).toBe(false);
    expect(parseSettingValue({ ...RENAMED }, 0)).toEqual({ ok: true, value: 0 });
  });

  it('number: finite, within bounds', () => {
    expect(parseSettingValue(NUM, 0)).toEqual({ ok: true, value: 0 });
    expect(parseSettingValue(NUM, 0.25)).toEqual({ ok: true, value: 0.25 });
    expect(parseSettingValue(NUM, 1.5).ok).toBe(false);
    expect(parseSettingValue(NUM, Number.POSITIVE_INFINITY).ok).toBe(false);
    expect(parseSettingValue(NUM, '0.5').ok).toBe(false);
  });

  it('boolean: true and false, nothing coerced', () => {
    expect(parseSettingValue(BOOL, false)).toEqual({ ok: true, value: false });
    expect(parseSettingValue(BOOL, true)).toEqual({ ok: true, value: true });
    expect(parseSettingValue(BOOL, 0).ok).toBe(false);
    expect(parseSettingValue(BOOL, 'false').ok).toBe(false);
    expect(parseSettingValue(BOOL, null).ok).toBe(false);
  });

  it('string: within maxLength; null only for an optional string', () => {
    expect(parseSettingValue(STR, 'sonnet')).toEqual({ ok: true, value: 'sonnet' });
    expect(parseSettingValue(STR, '')).toEqual({ ok: true, value: '' });
    expect(parseSettingValue(STR, null)).toEqual({ ok: true, value: null });
    expect(parseSettingValue(STR, 'x'.repeat(11)).ok).toBe(false);
    expect(parseSettingValue(STR, 5).ok).toBe(false);
    const required = { ...STR, default: 'a' };
    expect(parseSettingValue(required, null).ok).toBe(false);
  });

  it('enum: one of the options', () => {
    expect(parseSettingValue(ENUM, 'shadow')).toEqual({ ok: true, value: 'shadow' });
    expect(parseSettingValue(ENUM, 'loud')).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/not one of/),
    });
    expect(parseSettingValue(ENUM, 1).ok).toBe(false);
  });

  it('string_list with options: each entry one of them', () => {
    const uses = { ...LIST, maxLength: 20, options: ['work_items', 'intake'] };
    expect(parseSettingValue(uses, ['intake'])).toEqual({ ok: true, value: ['intake'] });
    const refused = parseSettingValue(uses, ['intake', 'work_item']);
    expect(refused.ok).toBe(false);
    expect(refused.ok ? '' : refused.problem).toMatch(/'work_item' is not one of/);
  });

  it('string_list: strings, within maxItems and each within maxLength', () => {
    expect(parseSettingValue(LIST, [])).toEqual({ ok: true, value: [] });
    expect(parseSettingValue(LIST, ['a', 'b'])).toEqual({ ok: true, value: ['a', 'b'] });
    expect(parseSettingValue(LIST, ['a', 'b', 'c', 'd']).ok).toBe(false);
    expect(parseSettingValue(LIST, ['toolong']).ok).toBe(false);
    expect(parseSettingValue(LIST, ['a', 1]).ok).toBe(false);
    expect(parseSettingValue(LIST, 'a,b').ok).toBe(false);
  });
});

describe('parseEnvValue', () => {
  it('reads numbers as Number() does, then checks them', () => {
    expect(parseEnvValue(INT, '6')).toEqual({ ok: true, value: 6 });
    expect(parseEnvValue(INT, ' 6 ')).toEqual({ ok: true, value: 6 });
    expect(parseEnvValue(INT, 'six').ok).toBe(false);
    expect(parseEnvValue(INT, '6.5').ok).toBe(false);
    expect(parseEnvValue(INT, '0').ok).toBe(false);
    expect(parseEnvValue(RENAMED, '0')).toEqual({ ok: true, value: 0 });
    expect(parseEnvValue(NUM, '0.75')).toEqual({ ok: true, value: 0.75 });
  });

  it('reads a boolean as true/1 or false/0, refusing anything else', () => {
    expect(parseEnvValue(BOOL, 'true')).toEqual({ ok: true, value: true });
    expect(parseEnvValue(BOOL, '1')).toEqual({ ok: true, value: true });
    expect(parseEnvValue(BOOL, 'false')).toEqual({ ok: true, value: false });
    expect(parseEnvValue(BOOL, '0')).toEqual({ ok: true, value: false });
    expect(parseEnvValue(BOOL, 'yes').ok).toBe(false);
  });

  it('reads a list comma-separated with blanks dropped, like ROGO_DECIDE_ACT', () => {
    expect(parseEnvValue(LIST, ' a, b ,,c ')).toEqual({ ok: true, value: ['a', 'b', 'c'] });
    expect(parseEnvValue(LIST, 'a,b,c,d').ok).toBe(false);
  });

  it('reads a string and an enum trimmed, as env.ts trims ROGO_ASK_MODEL', () => {
    expect(parseEnvValue(STR, 'haiku')).toEqual({ ok: true, value: 'haiku' });
    expect(parseEnvValue(STR, '  haiku \n')).toEqual({ ok: true, value: 'haiku' });
    expect(parseEnvValue(ENUM, ' advise ')).toEqual({ ok: true, value: 'advise' });
    expect(parseEnvValue(ENUM, 'advise')).toEqual({ ok: true, value: 'advise' });
    expect(parseEnvValue(ENUM, 'Advise').ok).toBe(false);
  });
});

describe('resolveSetting', () => {
  it('is the default with nothing set', () => {
    expect(resolveSetting(INT, input())).toEqual({
      value: 4,
      source: { from: 'default' },
      problems: [],
    });
  });

  it('is the env value over the default', () => {
    expect(resolveSetting(INT, input([], { TEST_COUNT: '6' }))).toEqual({
      value: 6,
      source: { from: 'env', variable: 'TEST_COUNT' },
      problems: [],
    });
  });

  it('treats a blank env variable as unset', () => {
    expect(resolveSetting(INT, input([], { TEST_COUNT: ' ' })).source).toEqual({ from: 'default' });
    expect(resolveSetting(LIST, input([], { TEST_ACTS: '' })).source).toEqual({ from: 'default' });
  });

  it('keeps the default under an env value its setting refuses, and reports it', () => {
    const resolved = resolveSetting(INT, input([], { TEST_COUNT: '99' }));
    expect(resolved.value).toBe(4);
    expect(resolved.source).toEqual({ from: 'default' });
    expect(resolved.problems).toEqual([
      { layer: 'env', variable: 'TEST_COUNT', text: '99', problem: expect.stringMatching(/above/) },
    ]);
  });

  it('is the global override over env', () => {
    const resolved = resolveSetting(
      INT,
      input([override(INT.key, GLOBAL_SCOPE, 5)], { TEST_COUNT: '6' }),
    );
    expect(resolved).toMatchObject({ value: 5, source: { from: 'override', scope: GLOBAL_SCOPE } });
  });

  it('is the customer override over the global one', () => {
    const resolved = resolveSetting(
      INT,
      input([override(INT.key, GLOBAL_SCOPE, 5), override(INT.key, CUSTOMER, 3)]),
    );
    expect(resolved).toMatchObject({ value: 3, source: { from: 'override', scope: CUSTOMER } });
  });

  it('is the repository override over the customer one (the most specific wins)', () => {
    const rows = [
      override(INT.key, GLOBAL_SCOPE, 5),
      override(INT.key, REPOSITORY, 2),
      override(INT.key, CUSTOMER, 3),
    ];
    expect(resolveSetting(INT, input(rows))).toMatchObject({
      value: 2,
      source: { from: 'override', scope: REPOSITORY },
    });
  });

  it('never reads a scope missing from the chain (another customer)', () => {
    const other: SettingScope = { level: 'customer', id: '33333333-3333-4333-8333-333333333333' };
    expect(resolveSetting(INT, input([override(INT.key, other, 3)])).source).toEqual({
      from: 'default',
    });
  });

  it('skips a scope the declaration does not allow', () => {
    // BOOL allows global and customer, not repository.
    const rows = [override(BOOL.key, REPOSITORY, false), override(BOOL.key, CUSTOMER, false)];
    expect(resolveSetting(BOOL, input(rows))).toMatchObject({
      value: false,
      source: { from: 'override', scope: CUSTOMER },
    });
    expect(resolveSetting(BOOL, input([override(BOOL.key, REPOSITORY, false)])).value).toBe(true);
  });

  it('ignores a stored value its setting now refuses, and reports it', () => {
    const lowered = override(INT.key, CUSTOMER, 12);
    const resolved = resolveSetting(INT, input([override(INT.key, GLOBAL_SCOPE, 5), lowered]));
    expect(resolved).toMatchObject({ value: 5, source: { from: 'override', scope: GLOBAL_SCOPE } });
    expect(resolved.problems).toEqual([
      { layer: 'override', override: lowered, problem: expect.stringMatching(/above the maximum/) },
    ]);
  });

  it('honours false and 0 overrides (not treated as unset)', () => {
    expect(resolveSetting(BOOL, input([override(BOOL.key, GLOBAL_SCOPE, false)]))).toMatchObject({
      value: false,
      source: { from: 'override', scope: GLOBAL_SCOPE },
    });
    expect(resolveSetting(RENAMED, input([override(RENAMED.key, REPOSITORY, 0)]))).toMatchObject({
      value: 0,
      source: { from: 'override', scope: REPOSITORY },
    });
    expect(resolveSetting(BOOL, input([], { TEST_ENABLED: '0' }))).toMatchObject({
      value: false,
      source: { from: 'env', variable: 'TEST_ENABLED' },
    });
  });

  it('honours an empty list and a null string override', () => {
    expect(
      resolveSetting(LIST, input([override(LIST.key, GLOBAL_SCOPE, [])], { TEST_ACTS: 'a' })).value,
    ).toEqual([]);
    expect(
      resolveSetting(STR, input([override(STR.key, GLOBAL_SCOPE, null)], { TEST_MODEL: 'x' })),
    ).toMatchObject({ value: null, source: { from: 'override' } });
  });

  it('reads an env-only setting from env alone, ignoring every override', () => {
    const rows = [override(ENV_ONLY.key, GLOBAL_SCOPE, 'debug')];
    expect(resolveSetting(ENV_ONLY, input(rows))).toMatchObject({
      value: 'info',
      source: { from: 'default' },
    });
    expect(resolveSetting(ENV_ONLY, input(rows, { TEST_LOG_LEVEL: 'warn' }))).toMatchObject({
      value: 'warn',
      source: { from: 'env', variable: 'TEST_LOG_LEVEL' },
    });
  });
});

describe('renamed and split keys (1.9, 2.5)', () => {
  it('resolves an override stored under a former key', () => {
    const resolved = resolveSetting(RENAMED, input([override('old-area.count', CUSTOMER, 6)]));
    expect(resolved).toMatchObject({ value: 6, source: { from: 'override', scope: CUSTOMER } });
    expect(classifyOverrides([override('old-area.count', CUSTOMER, 6)], TEST_LIST)).toEqual([]);
  });

  it('lets the new key win over a former key at one scope; the former row is shadowed', () => {
    const former = override('old-area.count', CUSTOMER, 6);
    const current = override(RENAMED.key, CUSTOMER, 7);
    const rows = [former, current];
    expect(resolveSetting(RENAMED, input(rows)).value).toBe(7);
    expect(localOverrideOf(RENAMED, rows, CUSTOMER)).toBe(current);
    expect(classifyOverrides(rows, TEST_LIST)).toEqual([{ override: former, reason: 'shadowed' }]);
  });

  it('lets a more specific former-key row win over a less specific current-key row', () => {
    const rows = [
      override(RENAMED.key, GLOBAL_SCOPE, 7),
      override('old-area.count', REPOSITORY, 2),
    ];
    expect(resolveSetting(RENAMED, input(rows))).toMatchObject({
      value: 2,
      source: { from: 'override', scope: REPOSITORY },
    });
    expect(classifyOverrides(rows, TEST_LIST)).toEqual([]);
  });

  it('resolves a split key for each declaration whose type accepts it, never coercing', () => {
    const row = override('old-area.mixed', GLOBAL_SCOPE, 3);
    expect(declarationsFor('old-area.mixed')).toEqual([]);
    expect(resolveSetting(SPLIT_INT, input([row])).value).toBe(3);
    const asBool = resolveSetting(SPLIT_BOOL, input([row]));
    expect(asBool).toMatchObject({ value: false, source: { from: 'default' } });
    expect(asBool.problems).toHaveLength(1);
    // It resolves for one declaration, so it is not reported.
    expect(classifyOverrides([row], TEST_LIST)).toEqual([]);
    // A value neither half accepts is.
    const neither = override('old-area.mixed', GLOBAL_SCOPE, 'x');
    expect(classifyOverrides([neither], TEST_LIST)).toEqual([
      { override: neither, reason: 'invalid' },
    ]);
  });
});

describe('classifyOverrides (2.7)', () => {
  it('reports an override nothing declares', () => {
    const row = override('gone-area.thing', GLOBAL_SCOPE, 1);
    expect(classifyOverrides([row], TEST_LIST)).toEqual([{ override: row, reason: 'undeclared' }]);
  });

  it('reports a stored value its setting refuses, a disallowed scope and an env-only override', () => {
    const tooBig = override(INT.key, CUSTOMER, 12);
    const wrongScope = override(BOOL.key, REPOSITORY, true);
    const envOnly = override(ENV_ONLY.key, GLOBAL_SCOPE, 'debug');
    const fine = override(INT.key, GLOBAL_SCOPE, 5);
    expect(classifyOverrides([tooBig, wrongScope, envOnly, fine], TEST_LIST)).toEqual([
      { override: tooBig, reason: 'invalid' },
      { override: wrongScope, reason: 'invalid' },
      { override: envOnly, reason: 'invalid' },
    ]);
  });

  it("reports a row whose scope is gone when the reader says so, never global's", () => {
    const customerRow = override(INT.key, CUSTOMER, 5);
    const globalRow = override(INT.key, GLOBAL_SCOPE, 5);
    const rows = [customerRow, globalRow];
    expect(classifyOverrides(rows, TEST_LIST, { scopeExists: () => false })).toEqual([
      { override: customerRow, reason: 'scope_gone' },
    ]);
    expect(classifyOverrides(rows, TEST_LIST, { scopeExists: () => true })).toEqual([]);
    expect(classifyOverrides(rows, TEST_LIST)).toEqual([]);
  });

  it('reports nothing for the shipped list with valid overrides', () => {
    // Each overridable setting at the first level it allows; an env-only one takes no override.
    const scopeFor = { global: GLOBAL_SCOPE, customer: CUSTOMER, repository: REPOSITORY } as const;
    const rows = SETTINGS.filter((s) => s.envOnly !== true && s.scopes.length > 0).map((s) =>
      override(s.key, scopeFor[s.scopes[0] ?? 'global'], s.default),
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(classifyOverrides(rows, SETTINGS)).toEqual([]);
  });
});

describe('snapshotValues (1.3)', () => {
  it('takes the change-request policy settings only, by current key', () => {
    const rows = [override('old-area.count', CUSTOMER, 6), override(INT.key, GLOBAL_SCOPE, 5)];
    const snapshot = snapshotValues(TEST_LIST, (s) => resolveSetting(s, input(rows)).value);
    expect(snapshot).toEqual({ 'new-area.count': 6 });
  });

  it('holds every shipped setting at its default with nothing set', () => {
    const snapshot = snapshotValues(SETTINGS, (s) => resolveSetting(s, input()).value);
    expect(snapshot).toEqual({
      'harnesses.acp.maxUpstreamRetries': 2,
      'harnesses.headless.maxFollowUps': 5,
      'harnesses.headless.maxRejectedSubmits': 14,
      'harnesses.headless.softDeadlineMarginMs': 300_000,
      'planning.step.maxDoesEntries': 4,
      'review-and-ship.detailedDesignReview.independentEvidence': false,
      'review-and-ship.independence.l1': 'none',
      'review-and-ship.independence.l2': 'none',
      'review-and-ship.independence.l3': 'none',
      // verified-review-cycle 5.6: unchanged parts carry their verdicts, so a re-check is scoped.
      'review-and-ship.recheckScope': 'failed',
      'review-and-ship.sessions.architect.doer': 'fresh',
      'review-and-ship.sessions.architect.reviewer': 'fresh',
      'review-and-ship.sessions.detailed_design.doer': 'fresh',
      'review-and-ship.sessions.detailed_design.reviewer': 'fresh',
      'review-and-ship.sessions.planner.doer': 'fresh',
      'review-and-ship.sessions.planner.reviewer': 'fresh',
      'review-and-ship.sessions.developer.doer': 'fresh',
      'review-and-ship.sessions.developer.reviewer': 'fresh',
      'review-and-ship.submitReviewGateCaps.comments': 4000,
      'review-and-ship.submitReviewGateCaps.description': 2000,
      // design-levels-adoption 2.4: a tick is bound to its obligation's own digest.
      'review-and-ship.tickLapse': 'obligation',
      'design.maxNarrativeChars': 240_000,
      'workflow.agentStep.heartbeatTimeoutMs': 90_000,
      'workflow.agentStep.startToCloseTimeoutMs': 7_200_000,
      // _plans/mvp-rework/05-asking-the-person.md: frozen per change request.
      'workflow.askPerson.activities': [],
      'workflow.askPerson.judgeDeadlineMs': 120_000,
      'workflow.askPerson.maxPerStep': 3,
      'harnesses.headless.softTurnCapShare': 0.9,
      'harnesses.headless.completion.ioTimeoutMs': 300_000,
      'harnesses.headless.completion.documentScriptsTimeoutMs': 900_000,
      'harnesses.headless.completion.repoChecksTimeoutMs': 7_200_000,
      // verified-review-cycle 3.2: the reading claim verifier's budget, frozen per change request.
      'harnesses.headless.claimVerifier.turnsPerClaim': 25,
      'harnesses.headless.claimVerifier.msPerClaim': 180_000,
      'harnesses.headless.claimVerifier.attempts': 2,
      'harnesses.headless.maxContinuations': 2,
      'harnesses.headless.continuationEvidenceMaxBytes': 16 * 1024 * 1024,
      'harnesses.headless.continuationUpdateTimeoutMs': 3000,
      // _plans/agent-run-caps-as-settings.md 1.1: the headless turn caps freeze per change request.
      'harnesses.headless.maxTurns': 1000,
      'harnesses.headless.maxToolCalls': 1000,
      'workflow.autoRetryCap': 2,
      'workflow.designCorrectionEvidenceMaxBytes': 1024 * 1024,
      'workflow.agentStep.maximumAttempts': 1,
      'workflow.panelMember.maximumAttempts': 1,
      'workflow.systemActivity.maximumAttempts': 0,
      'workflow.systemActivity.retryInitialIntervalMs': 2000,
      'workflow.systemActivity.retryMaximumIntervalMs': 60_000,
      'workflow.systemActivity.retryBackoffCoefficient': 2,
      'workflow.askPerson.judgeTries': 3,
      'workflow.askPerson.judgeMaxFallbacks': 2,
      'workflow.askPerson.judgeSlotWaitMs': 3000,
      'review-and-ship.maxCycles': 5,
      'review-and-ship.l1MaxCycles': 2,
      'review-and-ship.verification.maxFailures': 5,
      'review-and-ship.verification.lintTimeoutMs': 3_000_000,
      'review-and-ship.verification.commandTimeoutMs': 300_000,
      'review-and-ship.verification.attemptReserveMs': 600_000,
      'review-and-ship.verification.requiredScriptTimeoutMs': 1_200_000,
      'review-and-ship.verification.baseRunStartToCloseMs': 3_960_000,
      'review-and-ship.git.pushMaxRetries': 3,
      'review-and-ship.git.pushRetryInitialDelayMs': 2000,
      'review-and-ship.git.pushRetryBackoffCoefficient': 2.5,
      'review-and-ship.git.pushRetryMaxDelayMs': 10_000,
      'review-and-ship.git.mergeAttempts': 4,
      'review-and-ship.git.mergeBackoffMs': 1500,
      'review-and-ship.finalReviewMaxCycles': 4,
      'intake.headless.maximumAttempts': 1,
      'run-analysis.activity.maximumAttempts': 12,
      'run-analysis.activity.retryInitialIntervalMs': 30_000,
      'run-analysis.activity.retryBackoffCoefficient': 2,
      'run-analysis.activity.retryMaximumIntervalMs': 600_000,
      'run-analysis.failure.maximumAttempts': 5,
      'dispatcher.maxInterruptResumes': 2,
      'dispatcher.maxRedosPerChangeRequest': 2,
    });
  });
});

describe('the wire schemas', () => {
  it('takes a put body with a scope and any value, refusing a missing value or extra keys', () => {
    expect(putSettingBodySchema.parse({ scope: GLOBAL_SCOPE, value: false })).toEqual({
      scope: GLOBAL_SCOPE,
      value: false,
    });
    expect(putSettingBodySchema.parse({ scope: CUSTOMER, value: 0 }).value).toBe(0);
    expect(putSettingBodySchema.parse({ scope: GLOBAL_SCOPE, value: null }).value).toBeNull();
    expect(putSettingBodySchema.safeParse({ scope: GLOBAL_SCOPE }).success).toBe(false);
    expect(putSettingBodySchema.safeParse({ scope: GLOBAL_SCOPE, value: 1, by: 'x' }).success).toBe(
      false,
    );
    expect(
      putSettingBodySchema.safeParse({ scope: { level: 'global', id: CUSTOMER.id }, value: 1 })
        .success,
    ).toBe(false);
    expect(
      putSettingBodySchema.safeParse({ scope: { level: 'customer', id: null }, value: 1 }).success,
    ).toBe(false);
    expect(
      putSettingBodySchema.safeParse({ scope: { level: 'client', id: CUSTOMER.id }, value: 1 })
        .success,
    ).toBe(false);
  });

  it('reads a scope from a query string; no level is global', () => {
    expect(settingScopeQuerySchema.parse({})).toEqual(GLOBAL_SCOPE);
    expect(settingScopeQuerySchema.parse({ level: 'repository', id: REPOSITORY.id })).toEqual(
      REPOSITORY,
    );
    expect(settingScopeQuerySchema.safeParse({ level: 'customer' }).success).toBe(false);
    expect(settingScopeQuerySchema.safeParse({ level: 'global', id: CUSTOMER.id }).success).toBe(
      false,
    );
    expect(settingScopeQuerySchema.safeParse({ level: 'customer', id: 'not-a-uuid' }).success).toBe(
      false,
    );
  });

  it('bounds the key param', () => {
    expect(settingParamsSchema.safeParse({ key: MAX_DOES_ENTRIES.key }).success).toBe(true);
    expect(settingParamsSchema.safeParse({ key: '' }).success).toBe(false);
    expect(settingParamsSchema.safeParse({ key: 'k'.repeat(201) }).success).toBe(false);
  });

  it('carries a view and a change as the reader will serialize them', () => {
    const view = {
      setting: describeSetting(MAX_DOES_ENTRIES),
      local: { value: 6, changedBy: 'person-1', changedAt: '2026-10-11T00:00:00.000Z' },
      effective: 6,
      source: { from: 'override', scope: CUSTOMER },
    };
    expect(settingsListResponseSchema.parse({ data: [view] })).toEqual({ data: [view] });
    const change = {
      key: MAX_DOES_ENTRIES.key,
      scope: CUSTOMER,
      before: null,
      after: 6,
      changedBy: 'person-1',
      changedAt: '2026-10-11T00:00:00.000Z',
    };
    expect(settingHistoryResponseSchema.parse({ data: [change] })).toEqual({ data: [change] });
  });
});
