// Plurals in the web, as each named copy answers today (Phase 0, step 0.1 of
// _plans/one-citation-reader-and-shared-helpers.md; how a row works and how it changes later:
// ./baseline.ts). Phase 5.6 moved them onto `@rogo/api-schemas/primitives` `countOf` ("1 file",
// "3 files"); a deleted copy's row calls `countOf` with that site's noun and plural.
//
// The cases: 0, 1, 2 and many; the boundaries a count never should be but a caller can pass (-1, a
// fraction, a million); an irregular plural, a noun ending in `s`, an empty noun, a capitalised one
// and a non-ASCII one. How each row reads a case: a copy that takes the plural as an optional
// argument gets it only where the case names one; a copy that requires it gets `${one}s` where the
// case names none; a copy that only adds `s` ignores it; a copy with its noun built in reads `n`
// alone; `FilterMenu`'s `plural` pluralises a label and reads `one` alone.
//
// Not rows here: the ~140 inline `n === 1 ? … : …` inside components and words functions (the
// sweep's "inline" count; Phase 5.6 rewrites them where it touches their function), and
// `capabilitiesModel.ts:underWords` ("the one under it" / "the N under it"), a phrase rather than
// a count of a noun.

import { countOf } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';

import { baseline, type Cases, cut, type Site, site } from './baseline';

interface CountCase {
  readonly n: number;
  readonly one: string;
  readonly many?: string;
}

const COUNTS: Cases<CountCase> = {
  zero: { n: 0, one: 'file' },
  one: { n: 1, one: 'file' },
  two: { n: 2, one: 'file' },
  many: { n: 21, one: 'file' },
  negativeOne: { n: -1, one: 'file' },
  fraction: { n: 1.5, one: 'file' },
  large: { n: 1_000_000, one: 'file' },
  irregularOne: { n: 1, one: 'repository', many: 'repositories' },
  irregularMany: { n: 3, one: 'repository', many: 'repositories' },
  endsInS: { n: 2, one: 'status' },
  emptyNoun: { n: 2, one: '' },
  capitalised: { n: 2, one: 'Type' },
  nonAscii: { n: 2, one: 'Риск' },
};

const APP = 'apps/web/app/(authed)';
const SRC = 'apps/web/src';

// Phase 5.6 deleted every copy below but two, and each row now calls `countOf` as its site does.

// A copy whose plural was an optional argument: its callers pass one only where it is irregular.
function optional(id: string): Site {
  return site(id, COUNTS, (c) =>
    c.many === undefined ? countOf(c.n, c.one) : countOf(c.n, c.one, c.many),
  );
}

// A copy whose callers always passed the plural.
function required(id: string): Site {
  return site(id, COUNTS, (c) => countOf(c.n, c.one, c.many ?? `${c.one}s`));
}

// A copy that added `s` to the noun it was given.
function addsS(id: string): Site {
  return site(id, COUNTS, (c) => countOf(c.n, c.one));
}

// A copy with its noun built in: its callers now name that noun.
function fixed(id: string, one: string, many?: string): Site {
  return site(id, COUNTS, (c) =>
    many === undefined ? countOf(c.n, one) : countOf(c.n, one, many),
  );
}

const FOLLOW_UPS =
  'apps/web/src/change-requests/components/cr-detail/ActivityDetailPanel.tsx:followUpsLabel';
const followUpsLabel = cut<(checks: readonly string[]) => string>(FOLLOW_UPS, { countOf });
const FILTER_LABEL = 'apps/web/src/shared/components/data/FilterMenu.tsx:plural';
const filterPlural = cut<(label: string) => string>(FILTER_LABEL);

const table = baseline('plural', [
  fixed(`${APP}/(admin)/(models)/providers/ProvidersView.tsx:agentsWord`, 'agent'),
  // "1 agent runs" / "N agents run".
  fixed(
    `${APP}/(admin)/(models)/providers/ModelEntryDialog.tsx:agentsRun`,
    'agent runs',
    'agents run',
  ),
  fixed(`${SRC}/work-tracking/components/target-chat/ProposalCard.tsx:fieldsText`, 'field'),
  required(`${SRC}/work-tracking/features/work-items/WorkItemList.tsx:plural`),
  required(`${SRC}/work-tracking/features/work-items/paneIntakes.ts:plural`),
  fixed(`${SRC}/governance/components/functional-areas/ChangedAreas.tsx:files`, 'file'),
  optional(`${SRC}/run-insights/components/run-audit/RunAuditPanel.tsx:plural`),
  optional(`${APP}/(dispatch)/capabilities/capabilitiesModel.ts:plural`),
  optional(`${SRC}/dispatch/components/dispatchWords.ts:plural`),
  addsS(`${SRC}/dispatch/features/in-flight/areasModel.ts:plural`),
  fixed(`${SRC}/dispatch/features/in-flight/AreaAnswer.tsx:files`, 'file'),
  optional(`${SRC}/dispatch/features/in-flight/GroupRow.tsx:plural`),
  fixed(`${SRC}/dispatch/features/in-flight/FlightCard.tsx:files`, 'file'),
  optional(`${SRC}/dispatch/features/in-flight/AreasView.tsx:plural`),
  optional(`${SRC}/dispatch/features/in-flight/attentionWords.ts:plural`),
  fixed(`${SRC}/dispatch/components/in-flight/AreaTouches.tsx:files`, 'file'),
  optional(`${SRC}/change-requests/components/RedoPreview.tsx:plural`),
  // A filter's label made plural ("3 types"): `es` after an `s`. Kept: it makes a noun's plural,
  // which `countOf` does not; `defaultFilterSummary` counts with it through `countOf`.
  site(FILTER_LABEL, COUNTS, (c) => filterPlural(c.one)),
  addsS(`${SRC}/change-requests/components/cr-detail/RevisedParts.tsx:plural`),
  required(`${SRC}/change-requests/components/cr-detail/ValidationTimeline.tsx:plural`),
  required(`${SRC}/change-requests/components/cr-detail/PanelSection.tsx:plural`),
  optional(`${SRC}/change-requests/components/cr-detail/stepHeadline.ts:count`),
  // "2 follow-ups: a, b": the count is the list's length, so it reads `n` as that many checks
  // (a fraction or a negative as none) — a million is cut to 21 to keep the fixture small. Kept,
  // counting through `countOf`.
  site(FOLLOW_UPS, COUNTS, (c) =>
    followUpsLabel(
      Array.from({ length: Math.min(21, Math.max(0, Math.trunc(c.n))) }, (_, i) => `c${String(i)}`),
    ),
  ),
  fixed(
    `${SRC}/change-requests/features/plan-progress/evidence/beyondCode.ts:groupTitle`,
    'beyond-code item',
  ),
  fixed(
    `${SRC}/change-requests/features/plan-progress/evidence/requirements.ts:groupTitle`,
    'requirement',
  ),
  fixed(`${SRC}/change-requests/features/plan-progress/evidence/files.ts:groupTitle`, 'file'),
  optional(`${SRC}/change-requests/components/cr-detail/RedoHistory.tsx:plural`),
  optional(`${SRC}/change-requests/components/cr-detail/GateCycleView.tsx:plural`),
  addsS(`${SRC}/change-requests/features/cr-intake/intake-words.ts:plural`),
  optional(`${SRC}/change-requests/components/cr-detail/base-conflict/baseConflictWords.ts:plural`),
]);

describe('plural: every copy as it answers today', () => {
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
