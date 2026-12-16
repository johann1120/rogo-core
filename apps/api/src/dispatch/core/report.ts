import { shadowComparisonSchema } from '@rogo/api-schemas';
import { allowanceOf, degreeOf } from './decide/decide.js';
import { candidatesOf, codeWindowOf, runningOf } from './place/window.js';
// The Dispatcher's report for one customer (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 7c). Pure: every finding is decided again from the facts on each read and clears itself when
// its facts change; a dismissed one is hidden until its key (which names its facts) changes.
// The hold (`hold.ts`) is read by Next (a held draft, what it waits for) and by the overlaps (who
// may run together, who should pause). Next is never dismissed, so neither is a held draft.

import type { Acted, DispatchReport } from '@rogo/api-schemas';

import type { DispatchChangeRequest, DispatchFacts } from './facts/facts.js';
import { implementingWork } from './overlap/work.js';
import { type Held, next } from './rules/next.js';
import { outOfDate } from './rules/out-of-date.js';
import { overlaps } from './rules/overlaps.js';

export interface ReportInput {
  facts: DispatchFacts;
  acts: boolean;
  acted: Acted[];
  // A work item's display number ("E-3"); null for none.
  workItemDisplayOf: (workItemId: string | null) => string | null;
  // An Epic's display number, for a rework; null when the work item is not one.
  epicDisplayOf: (workItemId: string | null) => string | null;
  repositoryNameOf: (repositoryId: string) => string;
  held: (cr: DispatchChangeRequest) => Held | null;
  // Whether the Dispatcher pauses the later-started of two running change requests that came
  // to overlap itself (switched on, with its pause wired). When it does not, the overlap
  // suggests the pause to a person. Absent: it does not.
  pausesItself?: boolean;
}

export function reportOf(input: ReportInput): DispatchReport {
  const { facts } = input;
  const shadow = shadowComparisons(input.acted);
  const allOutOfDate = outOfDate(facts, input.epicDisplayOf);
  const allOverlaps = overlaps(facts, input.workItemDisplayOf, input.repositoryNameOf, {
    suggestPause: input.pausesItself !== true,
  });
  const shown = <T extends { key: string }>(findings: T[]): T[] =>
    findings.filter((finding) => !facts.dismissed.has(finding.key));
  const visibleOutOfDate = shown(allOutOfDate).toSorted((a, b) =>
    sinceOf(a).localeCompare(sinceOf(b)),
  );
  const visibleOverlaps = shown(allOverlaps);
  return {
    customerId: facts.customerId,
    acts: input.acts,
    evaluatedAt: facts.now.toISOString(),
    next: next(facts, allOutOfDate, allOverlaps, input.held),
    outOfDate: visibleOutOfDate,
    overlaps: visibleOverlaps,
    dismissed:
      allOutOfDate.length - visibleOutOfDate.length + (allOverlaps.length - visibleOverlaps.length),
    acted: input.acted,
    judged: facts.judged,
    // Each candidate's conflict with what is in flight, worked out in sync (`decide.ts`).
    scoring: {
      candidates: candidatesOf(facts).map((candidate) => {
        const pair = degreeOf(candidate, codeWindowOf(facts), facts);
        return {
          changeRequestId: candidate.ref.id,
          degree: pair.degree,
          allowance: allowanceOf(runningOf(facts, candidate.ref.repositoryId).length),
          reason: pair.reason,
        };
      }),
    },
    ...(shadow.length > 0 && { shadow }),
    overImplementingCap: overCap(facts, input.repositoryNameOf),
  };
}

// The repositories that implement more change requests than `dispatcher.maxImplementing` lets the
// Dispatcher release (_plans/mvp-rework/10-cr-orchestration.md): a person's release is not capped.
function overCap(
  facts: DispatchFacts,
  repositoryNameOf: (repositoryId: string) => string,
): NonNullable<DispatchReport['overImplementingCap']> {
  const counts = new Map<string, number>();
  for (const work of implementingWork(facts)) {
    counts.set(work.repositoryId, (counts.get(work.repositoryId) ?? 0) + 1);
  }
  return [...counts].flatMap(([repositoryId, implementing]) => {
    const settings = facts.repositorySettings.get(repositoryId);
    if (settings === undefined || settings.stopAfter === 'none') return [];
    const max = settings.maxImplementing;
    const active =
      settings.decision === 'degree' ? runningOf(facts, repositoryId).length : implementing;
    return max > 0 && active > max
      ? [
          {
            repositoryId,
            repositoryName: repositoryNameOf(repositoryId),
            implementing: active,
            max,
          },
        ]
      : [];
  });
}

// Longest first: the oldest landed commit, else nothing to order by.
function sinceOf(finding: DispatchReport['outOfDate'][number]): string {
  return finding.kind === 'landed' ? (finding.landed[0]?.at ?? '') : '';
}

function shadowComparisons(acted: readonly Acted[]): NonNullable<DispatchReport['shadow']> {
  return acted.flatMap((action) => {
    if (action.kind !== 'shadow_comparison' || action.reason === null) return [];
    try {
      const parsed = shadowComparisonSchema.safeParse(JSON.parse(action.reason));
      return parsed.success ? [parsed.data] : [];
    } catch {
      // silent-catch-ok: a reason that is not a comparison's JSON is not a shadow comparison
      return [];
    }
  });
}
