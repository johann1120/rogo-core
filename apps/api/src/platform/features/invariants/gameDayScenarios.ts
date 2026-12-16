// J5 — the INFRA game-day scenario library (pure data, src-side so both the sim
// suite and the `pnpm gameday` driver import it). Each carries a validated
// PORT_FAULT_INJECTION policy (the exact value the driver sets on shard 1 of the
// isolated e2e stacks, rogo-e2e-1) + the resilience claim the operator asserts. Adding a
// scenario is a one-line append — that's the "standing program".

export interface InfraGameDayScenario {
  name: string;
  description: string;
  // The PORT_FAULT_INJECTION policy string the driver stages on the e2e api.
  faultPolicy: string;
  // The resilience claim under test (what must survive the fault).
  runbook: string;
}

export const INFRA_GAME_DAY_SCENARIOS: readonly InfraGameDayScenario[] = [
  {
    name: 'redis-publish-drop',
    description:
      'Every event publish fails — the durable snapshot read model must still recover the UI.',
    faultPolicy: JSON.stringify([
      { port: 'EventPublisher', method: 'publish', mode: 'error', code: 'CHAOS_REDIS_DOWN' },
    ]),
    runbook:
      'Drive a CR; confirm GET /:id/snapshot still reflects true state and the CR is not wedged ' +
      '(J4 status-parity green via GET /api/debug/invariants/:crId).',
  },
  {
    name: 'redis-publish-latency',
    description:
      'Event publishes lag 90s (Redis brownout) — realtime degrades but the CR still advances.',
    faultPolicy: JSON.stringify([
      { port: 'EventPublisher', method: 'publish', mode: 'latency', latencyMs: 90_000 },
    ]),
    runbook:
      'Confirm the workflow still makes progress (publish is best-effort); no invariant breaks.',
  },
  {
    name: 'worktree-cleanup-fails-on-cancel',
    description:
      'Worktree cleanup errors during cancel — the cancel must still complete (cleanup is best-effort).',
    faultPolicy: JSON.stringify([
      { port: 'GitService', method: 'removeWorktree', mode: 'error', code: 'CHAOS_CLEANUP_FAIL' },
    ]),
    runbook:
      'Cancel a CR; confirm it reaches cancelled despite the cleanup error (J4 terminal-parity green).',
  },
  {
    name: 'duplicate-event-delivery',
    description: 'Every event is delivered twice — the projection/read model must be idempotent.',
    faultPolicy: JSON.stringify([{ port: 'EventPublisher', method: 'publish', mode: 'duplicate' }]),
    runbook: 'Drive a CR; confirm the snapshot read model shows no double-counting.',
  },
];
