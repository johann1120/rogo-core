// `fixes.bad@1` (`audit@10`, verified-review-cycle 0.5): the bad-fix rate — of the parts a revise
// changed, how many the next round found a new blocking finding on (`findings.origin@1`'s
// `fix_introduced`). An edit is one changed part, as the doer's contract names its parts
// (`ReviewProtocolReads.changedParts`): the revise envelope's edits are merged onto the base and
// not kept, and a whole-payload revise has none, so the changed parts are what both have.
//
// Information only — it never fails and files no finding. Its rows are numbers per gate round from
// round 2 on (`run_insights.numbers`, scope `gate_round`, key `<producer>@<step>#<round>`) and per
// gate (scope `gate`): `edits`, `bad_fixes` and, where there was an edit, `bad_fix_rate`. A
// revise whose changes the contracts could not read is counted apart (`revisesUnknown`) and left
// out of the rate.

import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { ReviewProtocolReads } from '../ports/ReviewProtocolReads.port.js';
import type { AuditCheck } from './audit-check.js';
import { type CycleRound, reviewCycleOf } from './review-cycle.js';

interface Tally {
  edits: number;
  badFixes: number;
}

// The blocking findings a round found on a part the revise before it changed.
function badFixesIn(round: CycleRound): number {
  return round.findings.filter((f) => f.origin === 'fix_introduced').length;
}

function rowsOf(scope: string, key: string, tally: Tally): CheckRow[] {
  return [
    { scope, key, metric: 'edits', value: tally.edits },
    { scope, key, metric: 'bad_fixes', value: tally.badFixes },
    ...(tally.edits > 0
      ? [{ scope, key, metric: 'bad_fix_rate', value: tally.badFixes / tally.edits }]
      : []),
  ];
}

export function fixesBadOf(reads: ReviewProtocolReads): AuditCheck {
  return {
    id: 'fixes.bad@1',
    title: 'Bad fixes: the parts a revise changed that the next round found a new problem on',
    severity: 'advisory',
    run(view) {
      const run: Tally = { edits: 0, badFixes: 0 };
      let revises = 0;
      let unknown = 0;
      const rows: CheckRow[] = reviewCycleOf(view, reads).flatMap((gate) => {
        const ofGate: Tally = { edits: 0, badFixes: 0 };
        const roundRows = gate.rounds.slice(1).flatMap((round): CheckRow[] => {
          revises += 1;
          if (round.changed === null) {
            unknown += 1;
            return [];
          }
          const tally = {
            edits: round.changed.length,
            badFixes: badFixesIn(round),
          };
          ofGate.edits += tally.edits;
          ofGate.badFixes += tally.badFixes;
          return rowsOf('gate_round', `${gate.key}#${String(round.round)}`, tally);
        });
        if (gate.rounds.length < 2) return [];
        run.edits += ofGate.edits;
        run.badFixes += ofGate.badFixes;
        return [...roundRows, ...rowsOf('gate', gate.key, ofGate)];
      });
      return {
        status: revises === 0 ? 'not_applicable' : 'pass',
        findings: [],
        metrics: {
          revises,
          revisesUnknown: unknown,
          edits: run.edits,
          badFixes: run.badFixes,
          ...(run.edits > 0 && { badFixRate: run.badFixes / run.edits }),
        },
        rows,
      };
    },
  };
}
