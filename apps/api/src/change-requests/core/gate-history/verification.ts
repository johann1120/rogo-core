// This round's verification, told to the phase gate's reviewer
// (_plans/pipeline-efficiency.md #10). Pure: the reader hands over the
// verifier entries of the round in flight (`roundInFlight`).
//
// Under `verify-before-review` the gate runs its verifiers first and its
// reviewers only on a passed verification, so by the time a reviewer starts
// the verifier's `result.md` for this round is committed. The reviewer is told
// what it says — from cycle 1, where the rest of the gate history has nothing
// to show yet — instead of re-running the suite, or reasoning about whether
// the developer's "tests pass" is true.

import { activityStepId, RESULT_MD, STEPS_DIR } from '../deliverables/layout.js';
import { validatorRoleOf } from '../domain/gate-validator-role.js';

import { digestEntry, reportOf } from './digest.js';
import type { GatePosition } from './gate.js';
import type { TrailEntry } from './trail.js';

export interface RoundVerification {
  cycle: number;
  // One per verifier that delivered in this round, in the gate's order.
  entries: TrailEntry[];
}

// The verifiers whose result this run is told: a reviewer's — never a
// verifier's own — at a gate that has any.
export function verifiersToTell(position: GatePosition): string[] {
  if (position.role !== 'reviewer') return [];
  const config =
    position.validatorRoles === undefined ? {} : { validatorRoles: position.validatorRoles };
  if (validatorRoleOf(config, position.activityType) !== 'reviewer') return [];
  return position.validators.filter((v) => validatorRoleOf(config, v) !== 'reviewer');
}

// A report from before the passing commands were listed names none.
const PASSED_NOTE = {
  listed:
    '  These checks already passed on the worktree you are reviewing. Do not run them again ' +
    'to confirm it; run a check only to establish a finding of your own.',
  unlisted:
    "  The repository's checks already passed on the worktree you are reviewing. Do not run " +
    'them again to confirm it; run a check only to establish a finding of your own.',
};

export function renderRoundVerification(
  verification: RoundVerification,
  position: GatePosition,
  crDocsDirRel: string,
): string {
  const cycle = String(verification.cycle);
  const lines = [
    `### Verification — this round (cycle ${cycle}), run before you (from its result, not from any report)`,
  ];
  let passed = true;
  let listed = false;
  for (const entry of verification.entries) {
    const report = entry.result.kind === 'md' ? reportOf(entry.result.content) : null;
    if (report === null) {
      passed = false;
      const digest = digestEntry(entry, { detail: 'digest', refutedIds: new Set() });
      lines.push(`${entry.activityType}: ${digest.headline}`);
      continue;
    }
    if (!report.passed) passed = false;
    if (report.commands.length > 0) listed = true;
    lines.push(
      `${entry.activityType}: ${report.passed ? 'pass' : 'fail'}`,
      ...report.commands.map((c) => `  ${c}`),
      ...report.browserLines,
    );
  }
  if (passed) {
    lines.push(listed ? PASSED_NOTE.listed : PASSED_NOTE.unlisted);
  } else {
    // Only a history recorded before `verify-before-review` gets here: its
    // reviewers ran beside the verifiers, not after them.
    const where = verification.entries.map(
      (e) =>
        `\`${crDocsDirRel}/${STEPS_DIR}/${activityStepId(position.gateStepId, e.activityType)}/cycle-${cycle}/${RESULT_MD}\``,
    );
    lines.push(
      `  This round goes back to the developer on these results whatever you decide. The full output: ${where.join(', ')}.`,
    );
  }
  return lines.join('\n');
}
