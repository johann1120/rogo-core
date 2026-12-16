// `findings.origin@1` (`audit@10`, verified-review-cycle 0.5): where each gate round's blocking
// findings came from. A round-1 finding is the gate's first (`initial`); from round 2 on each is
// classified (`review-cycle.ts`, `FINDING_ORIGINS`):
//
//   repeat          the round before disputed the obligation it names
//   fix_introduced  its anchor names a part the revise before it changed (the doer's contract
//                   says which parts changed and which an anchor names: `ReviewProtocolReads`)
//   missed          on work the revise left alone, or anchored nowhere — there to find before
//   unknown         the contracts could not say (counted, never guessed)
//
// Information only — it never fails and files no finding. Its rows are numbers per gate round
// (`run_insights.numbers`, scope `gate_round`, key `<producer>@<step>#<round>`): `blocking_findings`
// in every round, a 0-finding round included; `initial` in round 1; `repeat`, `fix_introduced`,
// `missed` and `origin_unknown` from round 2 on. Its metrics sum them over the run.

import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { ReviewProtocolReads } from '../ports/ReviewProtocolReads.port.js';
import type { AuditCheck } from './audit-check.js';
import { type CycleRound, type FindingOrigin, reviewCycleOf } from './review-cycle.js';

// Each origin and the metric its count is kept under.
const ORIGIN_METRICS: readonly (readonly [FindingOrigin, string])[] = [
  ['repeat', 'repeat'],
  ['fix_introduced', 'fix_introduced'],
  ['missed', 'missed'],
  ['unknown', 'origin_unknown'],
];

// One gate round's rows: its blocking findings, then `initial` in round 1, or each origin's
// count from round 2 on — added to `totals` as it goes.
function gateRoundRows(
  gateKey: string,
  round: CycleRound,
  totals: Map<FindingOrigin, number>,
): CheckRow[] {
  const key = `${gateKey}#${String(round.round)}`;
  const row = (metric: string, value: number): CheckRow => ({
    scope: 'gate_round',
    key,
    metric,
    value,
  });
  const out = [row('blocking_findings', round.findings.length)];
  if (round.round === 1) return [...out, row('initial', round.findings.length)];
  for (const [origin, metric] of ORIGIN_METRICS) {
    const n = round.findings.filter((f) => f.origin === origin).length;
    totals.set(origin, (totals.get(origin) ?? 0) + n);
    out.push(row(metric, n));
  }
  return out;
}

export function findingsOriginOf(reads: ReviewProtocolReads): AuditCheck {
  return {
    id: 'findings.origin@1',
    title: 'Where each review round’s blocking findings came from: a repeat, the fix, or missed',
    severity: 'advisory',
    run(view) {
      const gates = reviewCycleOf(view, reads);
      let initial = 0;
      const totals = new Map<FindingOrigin, number>();
      const rows: CheckRow[] = gates.flatMap((gate) =>
        gate.rounds.flatMap((round): CheckRow[] => {
          if (round.round === 1) initial += round.findings.length;
          return gateRoundRows(gate.key, round, totals);
        }),
      );
      const total = (origin: FindingOrigin): number => totals.get(origin) ?? 0;
      const later = [...totals.values()].reduce((sum, n) => sum + n, 0);
      return {
        status: gates.length === 0 ? 'not_applicable' : 'pass',
        findings: [],
        metrics: {
          gates: gates.length,
          laterRounds: gates.reduce((sum, gate) => sum + Math.max(0, gate.rounds.length - 1), 0),
          initial,
          laterFindings: later,
          repeat: total('repeat'),
          fixIntroduced: total('fix_introduced'),
          missed: total('missed'),
          unknown: total('unknown'),
        },
        rows,
      };
    },
  };
}
