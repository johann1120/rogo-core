// "Is this a plain record" in the web, as each copy answers one fixed set of values today (Phase 0,
// step 0.1 of _plans/one-citation-reader-and-shared-helpers.md; how a row works and how it changes
// later: ./baseline.ts). Phase 6.2 moves them onto `@rogo/api-schemas/primitives` `isRecord`; a
// deleted copy's row then calls `isRecord(v) ? v : null` (or its list or JSON form).
//
// The values: objects plain, empty and null-prototyped, arrays, null, undefined, strings, a number,
// a boolean, and objects that are not plain records — a Date, a Map, a class instance, an Error, a
// boxed string, a function. A row's output is the copy's answer: `true`/`false`, or `kept` when it
// hands the value back and null when it does not.
//
// Not rows here: `ActivityDetailPanel.tsx:agentNameFor` / `steppableRun`, `DevToolsThemeSync.tsx`
// and `app/devtools-theme/route.ts` (an inline object check inside a reader of one known shape),
// `apiClient.ts:isEnvelope` and the `isBridgeMessage`/`isOrder`-style guards (a check of a specific
// shape, not of "a record").
//
// 6.2: `ProviderHistoryDialog.tsx:isRecord` is deleted and its row runs the shared `isRecord`; the
// other copies the table showed byte-identical to `isRecord(v) ? v : null` are rebuilt on it and
// cut out with `isRecord` handed in. `startRefusal.ts:record` and `rework-words.ts:records` keep an
// array, so they keep their own test.

import { isRecord } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';

import { baseline, type Cases, cut, type Site, site } from './baseline';

const VALUES: Cases<unknown> = {
  object: { a: 1 },
  emptyObject: {},
  nullPrototype: Object.create(null) as unknown,
  array: [],
  arrayOfOne: [1],
  null: null,
  undefined: undefined,
  string: 'text',
  emptyString: '',
  number: 0,
  boolean: true,
  date: new Date(0),
  map: new Map([['a', 1]]),
  classInstance: new (class Thing {
    readonly x = 1;
  })(),
  error: new Error('an error'),
  boxedString: new Object('boxed'),
  function: () => 1,
};

const APP = 'apps/web/app/(authed)';
const SRC = 'apps/web/src';

// What a copy answered, against the value it was given.
function answered(out: unknown, value: unknown): unknown {
  if (typeof out === 'boolean' || out === null) return out;
  return out === value ? 'kept' : { other: out };
}

// A copy that answers the value itself or null (or a boolean); one rebuilt on `isRecord` (6.2) has
// it handed in.
function check(id: string): Site {
  const fn = cut<(value: unknown) => unknown>(id, { isRecord });
  return site(id, VALUES, (value) => answered(fn(value), value));
}

// A deleted copy (6.2): its site now calls the shared `isRecord`.
function shared(id: string): Site {
  return site(id, VALUES, (value) => answered(isRecord(value), value));
}

// A copy that keeps the records of a list: the value as a one-item list.
function filter(id: string, run: (list: readonly unknown[]) => readonly unknown[]): Site {
  return site(id, VALUES, (value) => {
    const kept = run([value]);
    return kept.length === 0 ? null : answered(kept[0], value);
  });
}

const PARAMETERS = `${APP}/(admin)/(models)/providers/preset.ts:parametersOf`;
const parametersOf = cut<(text: string) => unknown>(PARAMETERS, { isRecord });
const DETAILED_LIST = `${SRC}/change-requests/components/cr-detail/DetailedDesignPanel.tsx:list`;
const detailedList = cut<(value: unknown) => readonly unknown[]>(DETAILED_LIST, { isRecord });
const REWORK_RECORDS = `${SRC}/change-requests/features/cr-intake/rework-words.ts:records`;
const reworkRecords =
  cut<(plan: Record<string, unknown> | undefined, field: string) => readonly unknown[]>(
    REWORK_RECORDS,
  );

// A preset's parameters, typed as JSON: only an object is taken.
const PARAMETER_TEXTS: Cases<string> = {
  empty: '',
  blank: '  \n ',
  object: '{"temperature":0.2}',
  paddedObject: '  {"temperature": 0.2}\r\n',
  emptyObject: '{}',
  array: '[]',
  arrayOfObject: '[{"a":1}]',
  null: 'null',
  string: '"text"',
  number: '1',
  boolean: 'true',
  notJson: 'temperature: 0.2',
  nonAscii: '{"Риски":"日本"}',
};

const table = baseline('is-record', [
  shared(`${APP}/(admin)/(models)/providers/ProviderHistoryDialog.tsx:isRecord`),
  check(`${SRC}/change-requests/lib/validationRecord.ts:obj`),
  check(`${SRC}/change-requests/lib/panel.ts:asObject`),
  // Deleted (doer/reviewer base 2.6: the payload is read through the delivery reader): its row
  // calls `isRecord(v) ? v : null`, what it was.
  site(`${SRC}/change-requests/lib/reviseStamps.ts:objectOf`, VALUES, (value) =>
    answered(isRecord(value) ? value : null, value),
  ),
  // No array check: an array is kept.
  check(`${SRC}/dispatch/components/startRefusal.ts:record`),
  check(`${SRC}/change-requests/lib/recordOutcome.ts:rec`),
  check(`${SRC}/change-requests/components/high-level-design/view-model.ts:rec`),
  check(`${SRC}/change-requests/components/cr-detail/ReviewPanel.tsx:rec`),
  check(`${SRC}/change-requests/components/cr-detail/stepPanelKit.tsx:asRecord`),
  check(`${SRC}/change-requests/components/cr-detail/design/SolutionDesignPanel.tsx:rec`),
  check(`${SRC}/change-requests/components/cr-detail/design/DesignTriagePanel.tsx:rec`),
  check(`${SRC}/change-requests/components/cr-detail/planning/PlanningTriagePanel.tsx:rec`),
  filter(DETAILED_LIST, (list) => detailedList(list)),
  // No array check: an array row is kept.
  filter(REWORK_RECORDS, (list) => reworkRecords({ rows: list }, 'rows')),
  site(PARAMETERS, PARAMETER_TEXTS, (text) => parametersOf(text)),
]);

describe('is-record: every copy as it answers today', () => {
  it('stores exactly the sites of the table, each once', () => {
    expect(table.storedIds()).toEqual(table.ids());
  });

  for (const row of table.sites) {
    it(row.id, async () => {
      const { now, stored } = await table.outputs(row);
      expect(now).toEqual(stored);
    });
  }
});
