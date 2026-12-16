// cr:timing's intake section (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4g): what change request intake spent on the work item a CR came
// from. Since 4c a CR's own rows hold no intake — it arrives with its intake
// result — so its time, requests and cost are the intake's, recorded under
// the feature's owner (`owner_feature = 'cr-intake'`, `owner_id` the intake),
// and reported beside the CR's totals, never inside them: one intake can make
// several CRs.
//
//   pnpm cr:timing <cr>              # the CR, then "Intake 1 of RQ-22, shared by 2 CRs"
//   pnpm cr:timing --intake <id>     # the intake alone
//
// The reads are `PrismaCrTiming`'s; this file makes the numbers and the text.

import { formatDuration } from '@rogo/api-schemas/primitives';

export const CR_INTAKE = 'cr-intake';

export interface IntakeTiming {
  intakeId: string;
  number: number;
  workItemRef: string;
  status: string;
  // The CRs its approve created, by key.
  changeRequests: { key: string; changeRequestId: string | null }[];
  // Each time its session was held, or its headless run.
  sessions: number;
  // First session start → last session end.
  wallMs: number;
  turns: number;
  requests: number;
  tokensInput: number;
  tokensOutput: number;
  // Summed over the sessions; null when any of them was not priced.
  costUsd: number | null;
}

/** What the store read for one intake, owned by `owner_feature = 'cr-intake'`. */
export interface IntakeTimingSource {
  intakeId: string;
  intake: { number: number; workItemRef: string; status: string };
  changeRequests: { key: string; changeRequestId: string | null }[];
  sessions: readonly { startedAt: Date; endedAt: Date | null; apiCostUsd: number | null }[];
  turns: number;
  requests: readonly {
    tokensUncachedInput: number;
    tokensCachedInput: number;
    tokensOutput: number;
  }[];
}

// The intake a CR was made by: its `metadata.origin`, when the feature that
// asked was change request intake. Null for a CR made any other way.
export function intakeIdOfMetadata(metadata: unknown): string | null {
  const origin = (metadata as { origin?: { feature?: unknown; id?: unknown } } | null)?.origin;
  return origin?.feature === CR_INTAKE && typeof origin.id === 'string' ? origin.id : null;
}

export function buildIntakeTiming(source: IntakeTimingSource): IntakeTiming {
  const { intake, sessions, requests } = source;
  const starts = sessions.map((s) => s.startedAt.getTime());
  const ends = sessions.flatMap((s) => (s.endedAt === null ? [] : [s.endedAt.getTime()]));
  const priced = sessions.every((s) => s.apiCostUsd !== null);
  return {
    intakeId: source.intakeId,
    number: intake.number,
    workItemRef: intake.workItemRef,
    status: intake.status,
    changeRequests: source.changeRequests,
    sessions: sessions.length,
    wallMs: starts.length === 0 || ends.length === 0 ? 0 : Math.max(...ends) - Math.min(...starts),
    turns: source.turns,
    requests: requests.length,
    tokensInput: requests.reduce((n, r) => n + r.tokensUncachedInput + r.tokensCachedInput, 0),
    tokensOutput: requests.reduce((n, r) => n + r.tokensOutput, 0),
    costUsd: priced ? sessions.reduce((n, s) => n + (s.apiCostUsd ?? 0), 0) : null,
  };
}

function createdList(timing: IntakeTiming): string {
  return timing.changeRequests.map((c) => `${c.key} ${c.changeRequestId ?? '–'}`).join(', ');
}

export function renderIntakeTiming(timing: IntakeTiming): string {
  const crs = timing.changeRequests.length;
  const shared = crs > 1 ? `, shared by ${String(crs)} CRs` : '';
  const cost = timing.costUsd === null ? 'unpriced' : `$${timing.costUsd.toFixed(4)}`;
  return [
    `INTAKE ${String(timing.number)} of ${timing.workItemRef}${shared} (${timing.status}) — outside the CR's totals`,
    `  sessions ${String(timing.sessions)}  wall ${formatDuration(timing.wallMs, { style: 'seconds' })}  turns ${String(timing.turns)}  requests ${String(timing.requests)}`,
    `  tok_in ${String(timing.tokensInput)}  tok_out ${String(timing.tokensOutput)}  cost ${cost}`,
    ...(crs === 0 ? [] : [`  created: ${createdList(timing)}`]),
  ].join('\n');
}
