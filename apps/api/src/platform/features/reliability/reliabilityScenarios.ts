// K4 — the reliability scenario library. Unlike the J5 INFRA game-day scenarios
// (which carry only a fault + a runbook for a HUMAN to drive by hand), a K4
// scenario is machine-drivable: it names the WORKLOAD the agent must push through
// the live fault and the OUTCOME that counts as "survived". That triple —
// (fault, workload, expected outcome) — is what makes an autonomous resilience
// test mean something; a scenario without a workload tests nothing.
//
// Pure data (no I/O), so it's importable by the driver and unit-tested.

// What the agent drives against the seeded e2e repo, under the live fault:
//   • 'complete' — create + start a CR and let it run to a terminal status.
//   • 'cancel'   — create + start a CR, then cancel it mid-flight.
export type ReliabilityWorkload = 'complete' | 'cancel';

export interface ReliabilityScenario {
  name: string;
  description: string;
  // The PORT_FAULT_INJECTION policy staged on the disposable e2e api.
  faultPolicy: string;
  // The work driven THROUGH the live fault — the subject under test.
  workload: ReliabilityWorkload;
  // The terminal CR status that means the workload survived the fault.
  expect: 'completed' | 'cancelled';
  // The resilience claim being asserted.
  runbook: string;
}

// A K4 scenario is only meaningful when the broken component is NOT load-bearing —
// something the system is expected to cope with. Faults on the event bus itself
// (EventPublisher) are deliberately EXCLUDED: the event bus is a hard dependency,
// so "the bus is down" means "the system is down", not "does a CR survive?". That
// is an outage to fix, not a resilience property to assert — you can't ask a CR to
// survive the platform being down. As J3's fault surface grows to more non-critical
// ports, add scenarios here; today the one well-posed fault is best-effort worktree
// cleanup, which the cancel path is designed to shrug off.
export const RELIABILITY_SCENARIOS: readonly ReliabilityScenario[] = [
  {
    name: 'worktree-cleanup-fails-on-cancel',
    description:
      'Worktree cleanup errors during cancel — the cancel must still complete (cleanup is best-effort).',
    faultPolicy: JSON.stringify([
      { port: 'GitService', method: 'removeWorktree', mode: 'error', code: 'CHAOS_CLEANUP_FAIL' },
    ]),
    workload: 'cancel',
    expect: 'cancelled',
    runbook:
      'Start a CR, then cancel it with worktree cleanup broken; it must still reach cancelled with no invariant violation.',
  },
];
