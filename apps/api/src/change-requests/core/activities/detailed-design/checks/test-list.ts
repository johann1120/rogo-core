// `detailed-design.test-list` — the designed test list names tests
// (designed-tests-decide-merge-gate-runs-check 3.1): a verification entry whose `method` is `test`
// names at least one spec file and at least one case, and each spec is one of the detail's
// `files`. An `analysis`, `inspection` or `demonstration` entry is not read. Whether a spec runs
// is not asked here: the gate runs the repository's `check`.
//
// A revise of a detail delivered before the list named cases is not held to it (`listedBefore`
// false): its entries are recorded `not_checked`, and the change request runs on as it was
// designed.
//
// The findings are the detailed design's gate's, rendered there. Pure.

import { isRecord, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type { Check, CheckResult } from '../../../doer-reviewer/check.js';
import { flag, itemsOf } from '../../../doer-reviewer/check.js';
import type { SubmitDetailedDesignInput } from '../schema.js';

export type TestListDelivery = Pick<SubmitDetailedDesignInput, 'files' | 'verification'>;

export interface TestListContext {
  // Whether the delivery this one revises already named cases; null when it revises none.
  readonly baseNamesCases: boolean | null;
  readonly testsDecidedLater?: boolean;
}

/** Whether a stored detail names a case anywhere in its `verification`. */
export function namesCases(detail: unknown): boolean {
  const verification = isRecord(detail) ? detail['verification'] : undefined;
  return (
    Array.isArray(verification) &&
    verification.some(
      (entry) => isRecord(entry) && Array.isArray(entry['cases']) && entry['cases'].length > 0,
    )
  );
}

export type TestListFinding =
  | { rule: 'test_entry_without_spec'; ids: string[] }
  | { rule: 'test_entry_without_case'; ids: string[] }
  | { rule: 'test_spec_not_in_files'; ids: string[]; entries: string[] };

const samePath = (path: string): string => normalizeRepoPath(path) ?? path;

export const detailedDesignTestListCheck: Check<
  TestListDelivery,
  TestListContext,
  TestListFinding
> = {
  id: 'detailed-design.test-list',
  describe:
    'every verification entry shown by a test names its spec files and its cases, each spec one of the detail’s files',
  mode: 'blocking',
  completion: { source: 'requirement', proof: 'analysis' },
  run: (delivery, ctx) => resultOf(delivery, ctx),
};

function resultOf(delivery: TestListDelivery, ctx: TestListContext): CheckResult<TestListFinding> {
  const tests = delivery.verification.filter((entry) => entry.method === 'test');
  const planned = new Set(delivery.files.map((file) => samePath(file.path)));
  const idsOf = (entries: typeof tests): string[] => [
    ...new Set(entries.map((entry) => entry.requirementId)),
  ];
  if (ctx.testsDecidedLater === true)
    return {
      checkId: detailedDesignTestListCheck.id,
      applicability: 'not_applicable',
      findings: [],
      items: [],
    };
  if (ctx.baseNamesCases === false) {
    const ids = idsOf(tests);
    return {
      checkId: detailedDesignTestListCheck.id,
      findings: [],
      items: itemsOf('part', ids, new Map(), new Set(ids)),
    };
  }
  const unlisted = tests.flatMap((entry) =>
    entry.specs
      .filter((spec) => !planned.has(samePath(spec)))
      .map((spec) => ({ requirementId: entry.requirementId, spec })),
  );
  const candidates: TestListFinding[] = [
    {
      rule: 'test_entry_without_spec',
      ids: idsOf(tests.filter((entry) => entry.specs.length === 0)),
    },
    {
      rule: 'test_entry_without_case',
      ids: idsOf(tests.filter((entry) => (entry.cases ?? []).length === 0)),
    },
    {
      rule: 'test_spec_not_in_files',
      ids: [...new Set(unlisted.map((entry) => entry.requirementId))],
      entries: unlisted.map((entry) => `${entry.requirementId} → ${entry.spec}`),
    },
  ];
  const findings = candidates.filter((finding) => finding.ids.length > 0);
  const flagged = new Map<string, string[]>();
  for (const finding of findings) flag(flagged, finding.ids, finding.rule);
  return {
    checkId: detailedDesignTestListCheck.id,
    findings,
    items: itemsOf('part', idsOf(tests), flagged),
  };
}
