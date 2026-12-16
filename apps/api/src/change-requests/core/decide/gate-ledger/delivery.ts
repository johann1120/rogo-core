// The producer's current delivery, as the ledger judges an item against it
// (_plans/jev/jev-pilots-implementation.md 5.1): its structured payload (or the file it
// delivered), and beside it the design and plan gates' documents as `docsNow` reads them, or the
// phase gate's diff — the uncommitted files, and the diff of each file an item cites.
//
// Round N's reviewers review the producer's revise turn filed under round N. The gate trail
// excludes the round in flight, so the delivery is read through the trail of rounds 1..N
// (`buildGateTrail` one round further): the same reader the outcome label uses afterwards, so
// both name one delivery, and a folder left over from an earlier run of the gate is none.
//
// Pure: the reads are the caller's.

import { failureEvidence } from '../../../../shared/core/domain/failure-evidence.js';
import { type DocsNow, renderDocsNow } from '../../gate-history/docs-now.js';
import type { GatePosition } from '../../gate-history/gate.js';
import { type GateNow, renderGateNow } from '../../gate-history/now.js';
import type { GateTrail, TrailEntry } from '../../gate-history/trail.js';
import type { DecisionState } from '../types.js';

export interface LedgerDelivery {
  readonly round: number;
  readonly entry: TrailEntry;
  // The commit that delivered it: with the gate, phase and round, its identity.
  readonly commit: string;
}

// The delivery round `round`'s reviewers review, from the trail through that round. Null when the
// producer has not delivered in it, ended it without a result, or its commit is not known.
export function deliveryOf(trail: GateTrail, round: number): LedgerDelivery | null {
  const producer = trail.rounds.find((r) => r.cycle === round)?.producer ?? null;
  if (producer?.deliveredSha == null) return null;
  if (producer.result.kind === 'marker' || producer.result.kind === 'refused') return null;
  return { round, entry: producer, commit: producer.deliveredSha };
}

export interface CitedDiff {
  readonly path: string;
  readonly diff: string;
}

export interface DeliveryReads {
  // The design and plan gates: the producer's documents, changed or not since its delivery before.
  readonly docsNow: DocsNow | null;
  // The phase gate: every file the phase changed and has not committed.
  readonly now: GateNow | null;
  // The phase gate: each file an item cites, its diff as it stands now.
  readonly diffs: readonly CitedDiff[];
}

export const NO_READS: DeliveryReads = { docsNow: null, now: null, diffs: [] };

// A cited file's diff is cut to this; the request's caps cut the rest. The ledger's own bound: the
// obligation judge's excerpt has its one bound, `OBLIGATION_EXCERPT_MAX_CHARS`
// (developer-loop-speed-and-judge-convergence 3.1).
export const CITED_DIFF_CHARS = 4000;

function deliveredText(entry: TrailEntry): string {
  switch (entry.result.kind) {
    case 'json': {
      return JSON.stringify(entry.result.payload);
    }
    case 'md':
    case 'marker':
    case 'refused': {
      return entry.result.content;
    }
  }
}

// The state every item's question reads: the gate, the delivery, and what the reads found.
export function deliveryState(
  position: GatePosition,
  delivery: LedgerDelivery,
  reads: DeliveryReads,
): DecisionState {
  const label = position.label ?? 'A review gate';
  const fields: [string, string][] = [
    [
      'gate',
      `${label}, cycle ${String(delivery.round)}: ${position.producer} revised its work after the ` +
        'reviewers of the earlier cycles rejected it, and its reviewers are reviewing the revision now.',
    ],
    [
      'delivery',
      `What ${position.producer} delivered for cycle ${String(delivery.round)}:\n${deliveredText(delivery.entry)}`,
    ],
  ];
  if (reads.docsNow !== null) fields.push(['delivery_documents', renderDocsNow(reads.docsNow)]);
  const changes = [
    ...(reads.now === null ? [] : [renderGateNow(reads.now)]),
    ...reads.diffs.map(
      (d) => `### Diff now: ${d.path}\n${failureEvidence(d.diff, CITED_DIFF_CHARS) ?? ''}`,
    ),
  ];
  if (changes.length > 0) fields.push(['delivery_changes', changes.join('\n\n')]);
  return Object.fromEntries(fields);
}
