// A model entry's request settings and the headers, as the forms edit them (plan 5b.8): what a
// kind declares on a wire, narrowed by the model (gateway fields never); each field typed and
// ranged in the api's words; a list one item per line with escapes; a stored setting the model
// no longer takes kept as stored; headers as rows, the credential's refused; and what counts as
// a change.

import type { ProviderKindInfo, SettingDeclaration } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  chainSupported,
  declaredSettings,
  EMPTY_SETTINGS,
  headerRowsOf,
  keptProblems,
  readHeaders,
  readSetting,
  readSettings,
  type SettingsDraft,
  sameSettings,
  settingHint,
  settingsDraftOf,
  settingTextOf,
  takenSettings,
  withHeaderRow,
} from './modelSettings';

function setting(
  key: string,
  type: SettingDeclaration['type'],
  range: { min?: number; max?: number; gateway?: boolean } = {},
): SettingDeclaration {
  return {
    key,
    type,
    min: range.min ?? null,
    max: range.max ?? null,
    gateway: range.gateway ?? false,
  };
}

const TEMPERATURE = setting('temperature', 'number', { min: 0, max: 2 });
const TOP_K = setting('top_k', 'integer', { min: -1 });
const STOP = setting('stop', 'string_list');
const PARALLEL = setting('parallel_tool_calls', 'boolean');
const PROVIDER = setting('provider', 'object', { gateway: true });
const DECLARED = [TEMPERATURE, TOP_K, STOP, PARALLEL, PROVIDER];

const KIND: ProviderKindInfo = {
  kind: 'openrouter',
  displayName: 'OpenRouter',
  defaultWire: 'chat_completions',
  presets: true,
  accountFields: [],
  formats: [{ wire: 'chat_completions', settings: DECLARED }],
  decisionWires: ['system_one'],
};

function draft(over: Partial<SettingsDraft> = {}): SettingsDraft {
  return { ...EMPTY_SETTINGS, ...over };
}

describe('what a model takes', () => {
  it('reads the kind’s declaration for the wire, none for a wire it does not list', () => {
    expect(declaredSettings(KIND, 'chat_completions')).toEqual(DECLARED);
    expect(declaredSettings(KIND, 'responses')).toEqual([]);
    expect(declaredSettings(undefined, 'chat_completions')).toEqual([]);
  });

  it('narrows to what the provider lists, never a gateway field; all when it lists none', () => {
    expect(takenSettings(DECLARED, null)).toEqual(DECLARED);
    expect(takenSettings(DECLARED, ['temperature', 'tools']).map((s) => s.key)).toEqual([
      'temperature',
      'provider',
    ]);
    expect(takenSettings(DECLARED, []).map((s) => s.key)).toEqual(['provider']);
  });

  it('gives a chain what every model whose list is known takes', () => {
    expect(chainSupported([['a', 'b', 'c'], null, ['b', 'c', 'd']])).toEqual(['b', 'c']);
    expect(chainSupported([null, null])).toBeNull();
    expect(chainSupported([])).toBeNull();
  });

  it('says each type and range', () => {
    expect(settingHint(TEMPERATURE)).toBe('A number from 0 to 2.');
    expect(settingHint(TOP_K)).toBe('A whole number, at least -1.');
    expect(settingHint(setting('seed', 'integer'))).toBe('A whole number.');
    expect(settingHint(setting('x', 'number', { max: 5 }))).toBe('A number, at most 5.');
    expect(settingHint(PARALLEL)).toBe('True or false.');
    expect(settingHint(STOP)).toBe(String.raw`One per line; \n for a newline.`);
    expect(settingHint(PROVIDER)).toMatch(/every model takes it/);
  });
});

describe('readSetting', () => {
  it('reads blank as not sent, whatever the type', () => {
    for (const declared of DECLARED) {
      expect(readSetting(declared, '  ')).toEqual({ ok: true, value: undefined });
    }
  });

  it('reads a number within its range, in the api’s words when it is not', () => {
    expect(readSetting(TEMPERATURE, ' 0.7 ')).toEqual({ ok: true, value: 0.7 });
    expect(readSetting(TEMPERATURE, '2.5')).toEqual({
      ok: false,
      problem: "'temperature' is at most 2.",
    });
    expect(readSetting(TEMPERATURE, '-1')).toEqual({
      ok: false,
      problem: "'temperature' is at least 0.",
    });
    expect(readSetting(TEMPERATURE, '0,7')).toEqual({
      ok: false,
      problem: "'temperature' is a number.",
    });
    expect(readSetting(TOP_K, '-1')).toEqual({ ok: true, value: -1 });
    expect(readSetting(TOP_K, '2.5')).toEqual({ ok: false, problem: "'top_k' is a whole number." });
  });

  it('reads true or false', () => {
    expect(readSetting(PARALLEL, 'true')).toEqual({ ok: true, value: true });
    expect(readSetting(PARALLEL, 'false')).toEqual({ ok: true, value: false });
    expect(readSetting(PARALLEL, 'yes')).toEqual({
      ok: false,
      problem: "'parallel_tool_calls' is true or false.",
    });
  });

  it('reads a list one item per line, blank lines none, escapes undone', () => {
    expect(readSetting(STOP, 'END\r\n\n  \n</s>\\n\\t\\\\n')).toEqual({
      ok: true,
      value: ['END', '</s>\n\t\\n'],
    });
  });

  it('reads an object as JSON, an empty one as not sent', () => {
    expect(readSetting(PROVIDER, '{ "order": ["deepinfra"] }')).toEqual({
      ok: true,
      value: { order: ['deepinfra'] },
    });
    expect(readSetting(PROVIDER, '{}')).toEqual({ ok: true, value: undefined });
    expect(readSetting(PROVIDER, '[1]')).toEqual({
      ok: false,
      problem: "'provider' is an object.",
    });
    const notJson = readSetting(PROVIDER, '{ order: 1 }');
    expect(notJson.ok).toBe(false);
    if (!notJson.ok) expect(notJson.problem).toMatch(/^Not JSON/);
  });

  it('shows a stored value as its field reads it back', () => {
    const cases: [SettingDeclaration, Parameters<typeof settingTextOf>[0]][] = [
      [TEMPERATURE, 0.95],
      [TOP_K, -1],
      [PARALLEL, false],
      [STOP, ['a\nb', String.raw`c\n`, 'tab\there', '\\']],
      [PROVIDER, { order: ['deepinfra'], allow_fallbacks: false }],
    ];
    for (const [declared, value] of cases) {
      expect(readSetting(declared, settingTextOf(value))).toEqual({ ok: true, value });
    }
    expect(settingTextOf(['a\nb', 'c'])).toBe('a\\nb\nc');
  });
});

describe('readHeaders', () => {
  it('reads the rows, a blank one none', () => {
    const rows = withHeaderRow(headerRowsOf({ 'X-Title': 'Rogo' }));
    expect(rows).toEqual([
      { id: 0, name: 'X-Title', value: 'Rogo' },
      { id: 1, name: '', value: '' },
    ]);
    expect(readHeaders(rows)).toEqual({ ok: true, headers: { 'X-Title': 'Rogo' } });
    expect(readHeaders([])).toEqual({ ok: true, headers: {} });
  });

  it('asks for both halves, and each name once in any case', () => {
    expect(readHeaders([{ id: 0, name: '', value: 'x' }])).toEqual({
      ok: false,
      problem: 'Name each header, or remove its row.',
    });
    expect(readHeaders([{ id: 0, name: 'X-Title', value: ' ' }])).toEqual({
      ok: false,
      problem: "Give 'X-Title' a value, or remove its row.",
    });
    expect(
      readHeaders([
        { id: 0, name: 'X-Title', value: 'a' },
        { id: 1, name: 'x-title', value: 'b' },
      ]),
    ).toEqual({ ok: false, problem: "'x-title' is listed twice." });
  });

  it('refuses the credential’s header in the api’s words', () => {
    const read = readHeaders([{ id: 0, name: 'AUTHORIZATION', value: 'Bearer x' }]);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.problem).toContain("'AUTHORIZATION' carries the provider's key");
  });
});

describe('an entry’s settings', () => {
  const STORED = {
    body: { temperature: 0.5, min_p: 0.1, stop: ['END'] },
    headers: { 'X-Title': 'Rogo' },
  };

  it('splits stored settings into fields and the ones the model no longer takes', () => {
    const taken = takenSettings(DECLARED, ['temperature', 'stop']);
    const opened = settingsDraftOf(STORED, taken);
    expect(opened.body).toEqual(
      new Map([
        ['temperature', '0.5'],
        ['stop', 'END'],
      ]),
    );
    expect(opened.kept).toEqual(new Map([['min_p', 0.1]]));
    expect(opened.headers).toEqual([{ id: 0, name: 'X-Title', value: 'Rogo' }]);
    // Read back unchanged: the kept one as stored.
    const read = readSettings(opened, taken);
    expect(read.ok && sameSettings(read.settings, STORED)).toBe(true);
    expect(keptProblems(opened)).toEqual({
      'body.min_p': "This model no longer takes 'min_p': remove it to save.",
    });
  });

  it('reads only the fields the model takes, and nothing set as {}', () => {
    expect(readSettings(EMPTY_SETTINGS, DECLARED)).toEqual({ ok: true, settings: {} });
    const typed = draft({
      body: new Map([
        ['temperature', '1'],
        ['top_k', '20'],
      ]),
    });
    // top_k typed for a model picked before, which took it: not offered now, not sent.
    expect(readSettings(typed, [TEMPERATURE])).toEqual({
      ok: true,
      settings: { body: { temperature: 1 } },
    });
  });

  it('says each problem under its field', () => {
    const read = readSettings(
      draft({
        body: new Map([
          ['temperature', '9'],
          ['provider', 'x'],
        ]),
        headers: [{ id: 0, name: 'Authorization', value: 'x' }],
      }),
      DECLARED,
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.problems['body.temperature']).toBe("'temperature' is at most 2.");
    expect(read.problems['body.provider']).toMatch(/^Not JSON/);
    expect(read.problems.headers).toContain("'Authorization' carries the provider's key");
  });

  it('counts an empty object as none, and key order as no change', () => {
    expect(sameSettings({}, { body: {}, headers: {} })).toBe(true);
    expect(sameSettings({ body: { a: 1, b: 2 } }, { body: { b: 2, a: 1 } })).toBe(true);
    expect(sameSettings({ body: { a: 1 } }, { body: { a: 2 } })).toBe(false);
  });
});
