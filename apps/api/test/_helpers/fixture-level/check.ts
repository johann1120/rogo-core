// `fixture.trace` — the fixture level's one check (design-levels-adoption 1.4): every item traces
// to an id its parent level has. ADVISORY (principle 9): it never refuses the submit; what it finds
// is recorded on the delivery and shown to the reviewer, who judges with it.

import type { Check } from '../../../src/change-requests/core/doer-reviewer/check.js';
import { flag, itemsOf } from '../../../src/change-requests/core/doer-reviewer/check.js';

export interface FixtureItem {
  id: string;
  text: string;
  // The parent id this item realises.
  traces: string;
}

export interface FixtureTraceContext {
  // The parent level's ids.
  parentIds: readonly string[];
}

export interface FixtureTraceFinding {
  rule: 'fixture_untraced';
  ids: string[];
}

export const fixtureTraceCheck: Check<
  { items: readonly FixtureItem[] },
  FixtureTraceContext,
  FixtureTraceFinding
> = {
  id: 'fixture.trace',
  describe: 'every item traces to an id its parent level has',
  mode: 'advisory',
  run: (delivery, context) => {
    const known = new Set(context.parentIds);
    const untraced = delivery.items.filter((item) => !known.has(item.traces)).map((i) => i.id);
    const findings: FixtureTraceFinding[] =
      untraced.length === 0 ? [] : [{ rule: 'fixture_untraced', ids: untraced }];
    return {
      checkId: 'fixture.trace',
      findings,
      items: itemsOf(
        'part',
        delivery.items.map((item) => item.id),
        flag(new Map(), untraced, 'fixture_untraced'),
      ),
    };
  },
};
