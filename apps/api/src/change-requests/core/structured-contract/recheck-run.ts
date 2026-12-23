// The engine's half of a narrowed re-check (obligation-list-review-and-scoped-revision 4.3,
// `review-and-ship.recheckScope: failed`, the default since verified-review-cycle 5.6): the I/O
// around the pure `review-protocol/recheck.ts`. Only for an agent's run of a reviewer built for
// `failed` (`StructuredContract.recheckScope`) — a person reviews as under `all`, and every other
// run passes through untouched.
//
//   before the run   the confirms it carries from earlier rounds of its gate run, with the files
//                    they rest on read now and the parts they rest on read off the delivery it
//                    reviews now (`protocol.gate.reviewed`), put on its gate context
//                    (`withCarriedConfirms`)
//   at its submit    each confirm row stamped with what the next round compares: its answer's
//                    digest, its cited files' digests, read from the worktree as it is now, and its
//                    cited parts' digests, off the delivery it reviewed (its gate context's
//                    `reviewProtocol.reviewed`) — and, for a change request frozen at
//                    `review-and-ship.tickLapse: obligation` (`StructuredContract.tickLapse`,
//                    design-levels-adoption 2.4), its obligation's own digest

import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { amendDelivery, inDeliveryLayout } from '../doer-reviewer/delivery.js';
import type { StructuredOutput } from '../domain/activity-output.js';
import type { AssuranceLevel } from '../domain/assurance-level.js';
import type { UpstreamReads } from '../domain/prior-output.js';
import type { ReviewProtocolAdapter } from '../review-protocol/adapter.js';
import type { ProtocolRunState } from '../review-protocol/history.js';
import type { PartSources } from '../review-protocol/recheck.js';
import {
  carriedConfirmsOf,
  carryCandidatesOf,
  carryReadsOf,
  fileDigestOf,
  recheckReadsOf,
  recheckStampedRows,
  stampedAttestationRowsOf,
  withRecheckStamps,
} from '../review-protocol/recheck.js';
import type { LedgerCapable } from './obligations.js';
import { withCarriedConfirms } from './obligations.js';
import { readWorktreeFiles } from './worktree-read.js';

// The most files read for one run's carried confirms, one submit's stamps or one run's settled
// upstream items. A file past it is not read: its confirm is not carried, its item not settled.
const RECHECK_MAX_FILES = 200;

// What the engine knows of the run.
export interface RecheckRun {
  activityType: string;
  stepKey: string;
  worktreePath: string;
  submittedBy?: 'agent' | 'person';
  // The level the gate told the run (`stepParameters.assuranceLevel`); null or absent: none. A
  // tick bound to its obligation carries at its own level only (2.3).
  assuranceLevel?: AssuranceLevel | null;
  // The run's upstream read by id (plan-review-on-the-shared-doer-reviewer-base 3.2); read by the
  // settled-upstream half (`settled-upstream-run.ts`) to find each upstream gate's accepted round.
  upstream?: UpstreamReads;
}

// The slice of a contract read: its id (every contract has one), its ledger capabilities, its
// re-check marker and its protocol adapter (what its gate context's reviewed delivery is read by).
type RecheckContract<TPayload, TGateCtx> = LedgerCapable<TPayload, TGateCtx> & {
  id: string;
  recheckScope?: 'failed';
  tickLapse?: 'obligation';
  reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx>;
};

/** Whether this run re-checks only what failed: an agent's run of a reviewer built for it. */
export function rechecksFailed<TPayload, TGateCtx>(
  contract: RecheckContract<TPayload, TGateCtx>,
  run: Pick<RecheckRun, 'submittedBy'>,
): boolean {
  return (
    contract.recheckScope === 'failed' &&
    contract.attestsObligations !== undefined &&
    (run.submittedBy ?? 'agent') === 'agent'
  );
}

/**
 * The gate context with the confirms this run carries (`AttestationGateContext.carried`); the
 * context itself when it carries none, when it does not re-check only what failed, or outside a
 * gate whose history was read.
 */
export async function withCarriedOfRun<TPayload, TGateCtx>(
  contract: RecheckContract<TPayload, TGateCtx>,
  run: RecheckRun,
  protocol: ProtocolRunState | null,
  ctx: TGateCtx,
): Promise<TGateCtx> {
  const reviewer = contract.attestsObligations;
  if (reviewer === undefined || !rechecksFailed(contract, run) || protocol?.position == null) {
    return ctx;
  }
  const candidates = carryCandidatesOf({
    ...(protocol.gate.findingProtocol === 2 && { findingProtocol: 2 as const }),
    activityType: run.activityType,
    stepKey: run.stepKey,
    deliveries: protocol.deliveries,
  });
  if (candidates.length === 0) return ctx;
  const digests = await fileDigestsAt(run.worktreePath, carryReadsOf(candidates));
  const sources: PartSources = { reviewed: protocol.gate.reviewed };
  const carried = carriedConfirmsOf(
    candidates,
    reviewer.contextOf(ctx).attestation,
    digests,
    sources,
    { level: run.assuranceLevel ?? null },
  );
  return withCarriedConfirms(contract, ctx, carried);
}

/**
 * The output with each confirm row stamped for the next round (`withRecheckStamps`), its cited
 * files read now; the output itself when the run does not re-check only what failed.
 */
export async function withRecheckStampsOfRun<TPayload, TGateCtx>(
  contract: RecheckContract<TPayload, TGateCtx>,
  run: RecheckRun,
  payload: TPayload,
  ctx: TGateCtx,
  output: StructuredOutput,
): Promise<StructuredOutput> {
  const reviewer = contract.attestsObligations;
  if (reviewer === undefined || !rechecksFailed(contract, run)) return output;
  const attestation = reviewer.contextOf(ctx).attestation;
  const sources = partSourcesOf(contract, ctx);
  const reads = recheckReadsOf(reviewer.attestationsOf(payload), attestation, sources);
  const digests = await fileDigestsAt(run.worktreePath, reads);
  const binding = { tickLapse: contract.tickLapse };
  if (!inDeliveryLayout(output)) {
    return withRecheckStamps(output, attestation, digests, sources, binding);
  }
  // A level's record: its stamped attestation rows, read through the reader, stamped and written
  // back to its `attestations` part through the record's writer — the stamp is this step's to write.
  const rows = stampedAttestationRowsOf(output);
  if (rows === null) return output;
  const stamped = recheckStampedRows(rows, attestation, digests, sources, binding);
  return amendDelivery(
    output,
    { attestations: { upstreamConformance: stamped } },
    { replace: ['attestations.upstreamConformance'] },
  );
}

// The delivery a reviewer's gate context says it reviews (verified-review-cycle 5.2): what its
// confirms' parts are read off. None: every cite is its file.
function partSourcesOf<TPayload, TGateCtx>(
  contract: RecheckContract<TPayload, TGateCtx>,
  ctx: TGateCtx,
): PartSources {
  const reviewed = contract.reviewProtocol?.contextOf(ctx)?.reviewed;
  return reviewed === undefined ? {} : { reviewed };
}

/**
 * Each path's content digest in the worktree now, by the path as given; null for a file not read
 * (past the cap, or unreadable) — what a tick's cited files are compared by, within a gate and
 * across gates (`settled-upstream-run.ts`).
 */
export async function fileDigestsAt(
  worktreePath: string,
  paths: readonly string[],
): Promise<Map<string, string | null>> {
  if (paths.length === 0) return new Map();
  const reads = await readWorktreeFiles(worktreePath, paths, { maxFiles: RECHECK_MAX_FILES });
  const byPath = new Map(reads.map((read) => [read.path, fileDigestOf(read.content)]));
  return new Map(paths.map((path) => [path, byPath.get(normalizeRepoPath(path) ?? path) ?? null]));
}
