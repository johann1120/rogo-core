// K4 — the PURE decision core of the continuous reliability agent. No I/O: the
// driver (scripts/reliability-agent.ts) stages faults on the disposable e2e stack
// and gathers probe results; these functions decide what's safe, what healed, and
// what to file. Kept pure so the whole judgement is unit-tested with no docker.
//
// The single most important guarantee lives here: assertE2eTarget refuses to run
// against anything but shard 1 of the isolated e2e stacks (`rogo-e2e-1`) — that structural blast-
// radius-zero property is what makes it safe to let this agent act autonomously.

import type { InvariantViolation } from '../../core/domain/invariants.js';

// The disposable e2e api's port (docker-compose.e2e.yml) on shard 1, `rogo-e2e-1`; shard n
// publishes it at 4600 + (n−1)×100 (scripts/e2e-stack.sh), which this guard refuses. The dev
// stack is 4500; prod is elsewhere. The port is the strongest signal the agent has that it is
// pointed at throwaway infra — so it is the hard gate.
const E2E_API_PORT = '4600';

export class UnsafeTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeTargetError';
  }
}

/**
 * Refuse to run against anything but shard 1 of the isolated e2e stacks (`rogo-e2e-1`). Throws
 * (fail-loud, no override) unless the URL is an http(s) endpoint on the e2e api
 * port. This is the reliability agent's blast-radius-zero guarantee — it injects
 * real faults, so it must NEVER touch the dev DB or a real environment.
 */
export function assertE2eTarget(rawUrl?: string): URL {
  if (!rawUrl) {
    throw new UnsafeTargetError('reliability agent requires an explicit e2e API URL (none given).');
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UnsafeTargetError(`reliability agent: "${rawUrl}" is not a valid URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeTargetError(`reliability agent: refusing non-http target "${rawUrl}".`);
  }
  // The e2e api listens on E2E_API_PORT. Anything else — 4500 (dev), 80/443
  // (prod), a bare host — is refused. This is the whole safety story.
  if (url.port !== E2E_API_PORT) {
    throw new UnsafeTargetError(
      `reliability agent: refusing to run against "${rawUrl}" — only shard 1 of the disposable e2e stacks (rogo-e2e-1, port ${E2E_API_PORT}) is permitted. Blast radius must be zero.`,
    );
  }
  return url;
}

// The raw result of driving one workload through one staged fault. The subject
// under test is the CR the agent DROVE (`drivenCrId`) — `observedStatus` is where
// that CR landed, `expectedStatus` is where the scenario said it must land. A
// probe with no driven CR tested NOTHING and is inconclusive (never a pass).
export interface ReliabilityProbeResult {
  scenario: string;
  faultPolicy: string;
  runbook: string;
  // The CR driven through the fault, and its outcome. Undefined = nothing driven.
  drivenCrId?: string;
  expectedStatus?: string;
  observedStatus?: string;
  invariantsByCr: { crId: string; violations: InvariantViolation[] }[];
  // Set only if the probe itself could not run (create/start/poll failed).
  error?: string;
}

// A probe either proved resilience (healed), proved a break (failed), or tested
// nothing meaningful (inconclusive). Inconclusive is NOT a pass — the old code's
// bug was treating "checked 0 CRs" as healed.
export type ProbeOutcome = 'healed' | 'failed' | 'inconclusive';

export interface ReliabilityVerdict {
  scenario: string;
  faultPolicy: string;
  outcome: ProbeOutcome;
  // Convenience: true ONLY for a genuine pass (outcome === 'healed').
  healed: boolean;
  violationCount: number;
  violations: InvariantViolation[];
  note: string;
}

function verdict(
  result: ReliabilityProbeResult,
  outcome: ProbeOutcome,
  violations: InvariantViolation[],
  note: string,
): ReliabilityVerdict {
  return {
    scenario: result.scenario,
    faultPolicy: result.faultPolicy,
    outcome,
    healed: outcome === 'healed',
    violationCount: violations.length,
    violations,
    note,
  };
}

/**
 * Judge one driven-workload probe. Healed iff the workload was actually driven
 * AND landed on the expected status AND no invariant violation surfaced. A probe that drove nothing is INCONCLUSIVE (not a pass); a probe
 * error is a failure (fail-safe — the driver files it, never silently greens).
 */
export function evaluateProbe(result: ReliabilityProbeResult): ReliabilityVerdict {
  const violations = result.invariantsByCr.flatMap((c) => c.violations);

  if (result.error !== undefined) {
    return verdict(result, 'failed', violations, `probe could not complete: ${result.error}`);
  }

  // The core fix: no workload was driven → nothing was tested. Never a pass.
  if (result.observedStatus === undefined) {
    return verdict(
      result,
      'inconclusive',
      violations,
      'no workload was driven through the fault — nothing was tested (inconclusive, not a pass).',
    );
  }

  if (result.expectedStatus !== undefined && result.observedStatus !== result.expectedStatus) {
    return verdict(
      result,
      'failed',
      violations,
      `driven CR reached "${result.observedStatus}" but the scenario required "${result.expectedStatus}" under the fault: ${result.runbook}`,
    );
  }

  if (violations.length > 0) {
    return verdict(
      result,
      'failed',
      violations,
      `${String(violations.length)} invariant violation(s) on the driven CR under the fault: ${result.runbook}`,
    );
  }

  return verdict(
    result,
    'healed',
    violations,
    `driven CR reached "${result.observedStatus}" with no invariant violation under the fault.`,
  );
}

export interface ReliabilityRunSummary {
  total: number;
  healed: number;
  failed: number;
  inconclusive: number;
  // Green ONLY when every scenario genuinely healed — an inconclusive run (drove
  // nothing) is not green, closing the "checked 0 CRs → pass" hole.
  allHealed: boolean;
  // Everything that wasn't a clean pass (failed OR inconclusive) — what the driver
  // surfaces / files.
  notHealed: ReliabilityVerdict[];
}

/** Roll up a run's verdicts. allHealed requires EVERY scenario to have healed. */
export function summarizeRun(verdicts: readonly ReliabilityVerdict[]): ReliabilityRunSummary {
  const healed = verdicts.filter((v) => v.outcome === 'healed');
  const failed = verdicts.filter((v) => v.outcome === 'failed');
  const inconclusive = verdicts.filter((v) => v.outcome === 'inconclusive');
  return {
    total: verdicts.length,
    healed: healed.length,
    failed: failed.length,
    inconclusive: inconclusive.length,
    allHealed: verdicts.length > 0 && healed.length === verdicts.length,
    notHealed: verdicts.filter((v) => v.outcome !== 'healed'),
  };
}
