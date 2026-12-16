// The engine's half of reading the upstream verdict record (verified-review-cycle 7.1): the I/O
// around the pure `review-protocol/settled-upstream.ts`. Only for an agent's run of a reviewer
// that reads it (`readsSettledUpstream`, plan-review-on-the-shared-doer-reviewer-base 3.5): told
// its upstream by id, every reviewer whose level builds on another — the detailed design's, the
// plan's, code review; told none, a contract that declares `readsUpstreamVerdicts` (the plan
// review) — every other run passes through untouched.
//
//   before the run   the items the upstream gates settled, with the files they rest on read now
//                    from the worktree, put on its gate context: carried on its attestation
//                    context (owed no row) and named on its protocol context (`settledUpstream`,
//                    what the dispute rule refuses by)
//   in its prompt    the same items, named (`settledUpstreamSection`, the context gatherer's)

import { isRecord } from '@rogo/api-schemas/primitives';

import type { AttestationGateContext } from '../../../governance/core/obligation-ledger/attestation-rule.js';
import type { AssuranceLevel } from '../domain/assurance-level.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import type { UpstreamReads } from '../domain/prior-output.js';
import type { ReviewProtocolAdapter } from '../review-protocol/adapter.js';
import type { GateRecord } from '../review-protocol/deliveries.js';
import type { SettledUpstreamItem } from '../review-protocol/settled-upstream.js';
import {
  readsSettledUpstream,
  renderSettledUpstream,
  settledAsCarried,
  settledCandidatesOf,
  settledReadsOf,
  settledUpstreamOf,
} from '../review-protocol/settled-upstream.js';
import type { LedgerCapable } from './obligations.js';
import { withCarriedConfirms } from './obligations.js';
import { protocolContractLookup } from './protocol-lookup.js';
import { fileDigestsAt } from './recheck-run.js';

export interface SettledRun {
  activityType: string;
  stepKey: string;
  worktreePath: string;
  submittedBy?: 'agent' | 'person';
  // The level the gate told the run; an upstream tick bound to its obligation settles an item
  // only at its own level or below (design-levels-adoption 2.3). Null or absent: none told.
  assuranceLevel?: AssuranceLevel | null;
  // The run's upstream read by id (plan-review-on-the-shared-doer-reviewer-base 3.2): an upstream
  // gate's approving round is the one that delivered the accepted record. Absent: none told.
  upstream?: UpstreamReads;
}

// The slice of a contract read.
type SettledContract<TPayload, TGateCtx> = LedgerCapable<TPayload, TGateCtx> & {
  readsUpstreamVerdicts?: true;
  reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx>;
};

/**
 * Whether this run reads the upstream gates' verdict record: an agent's run of a reviewer that
 * reads it (`readsSettledUpstream`) — `readsUpstreamVerdicts`, its contract's declaration, the
 * answer for a run told no upstream. What a caller checks before it reads the history.
 */
export function runReadsSettledUpstream(
  readsUpstreamVerdicts: boolean,
  run: Pick<SettledRun, 'activityType' | 'stepKey' | 'submittedBy' | 'upstream'>,
  definition: DefinitionSnapshot | null | undefined,
): boolean {
  if ((run.submittedBy ?? 'agent') !== 'agent') return false;
  return readsSettledUpstream({
    stepKey: run.stepKey,
    activityType: run.activityType,
    ...(definition !== undefined && { definition }),
    toldUpstream: run.upstream !== undefined,
    declared: readsUpstreamVerdicts,
  });
}

/**
 * The items the upstream gates settled for this run, as its attestation context owes them; `[]`
 * for a run that does not read them (`runReadsSettledUpstream`), a person's, or a history that
 * could not be read. `readsUpstreamVerdicts`: the contract's declaration.
 */
export async function settledUpstreamOfRun(input: {
  readsUpstreamVerdicts: boolean;
  run: SettledRun;
  records: readonly GateRecord[] | null;
  definition: DefinitionSnapshot | null | undefined;
  attestation: AttestationGateContext;
}): Promise<SettledUpstreamItem[]> {
  const { run } = input;
  if (!runReadsSettledUpstream(input.readsUpstreamVerdicts, run, input.definition)) return [];
  if (input.records === null) return [];
  const candidates = settledCandidatesOf({
    stepKey: run.stepKey,
    activityType: run.activityType,
    ...(input.definition !== undefined && { definition: input.definition }),
    records: input.records,
    lookup: protocolContractLookup,
    producers: input.attestation.producers,
    ...(run.upstream !== undefined && { accepted: acceptedIdsOf(run.upstream) }),
  });
  if (candidates.upstream.length === 0) return [];
  const digests = await fileDigestsAt(run.worktreePath, settledReadsOf(candidates));
  return settledUpstreamOf(candidates, input.attestation, digests, run.assuranceLevel ?? null);
}

// Each producer's accepted record id, as the run's upstream names it.
function acceptedIdsOf(upstream: UpstreamReads): ReadonlyMap<string, string> {
  return new Map(
    [...upstream.deliveries].map(([producer, delivery]) => [producer, delivery.recordId]),
  );
}

/**
 * The gate context with the items the upstream gates settled: carried beside the confirms the run
 * already carries, and named on its protocol context. The context itself when none is settled,
 * or when the contract's sides do not read exactly those fields.
 */
export async function withSettledUpstreamOfRun<TPayload, TGateCtx>(
  contract: SettledContract<TPayload, TGateCtx>,
  run: SettledRun,
  records: readonly GateRecord[] | null,
  definition: DefinitionSnapshot | null | undefined,
  ctx: TGateCtx,
): Promise<TGateCtx> {
  const reviewer = contract.attestsObligations;
  const adapter = contract.reviewProtocol;
  if (reviewer === undefined || adapter?.side !== 'reviewer') return ctx;
  const attestation = reviewer.contextOf(ctx).attestation;
  const settled = await settledUpstreamOfRun({
    readsUpstreamVerdicts: contract.readsUpstreamVerdicts === true,
    run,
    records,
    definition,
    attestation,
  });
  if (settled.length === 0) return ctx;
  const protocol = adapter.contextOf(ctx);
  if (protocol === undefined || !isRecord(ctx) || ctx['reviewProtocol'] !== protocol) return ctx;
  const carried = withCarriedConfirms(contract, ctx, [
    ...(attestation.carried ?? []),
    ...settledAsCarried(settled),
  ]);
  return { ...carried, reviewProtocol: { ...protocol, settledUpstream: settled } };
}

/** The reviewer's prompt section naming the settled items, or null when none is settled. */
export async function settledUpstreamSection(input: {
  readsUpstreamVerdicts: boolean;
  run: SettledRun;
  records: readonly GateRecord[] | null;
  definition: DefinitionSnapshot | null | undefined;
  attestation: AttestationGateContext;
}): Promise<string | null> {
  return renderSettledUpstream(await settledUpstreamOfRun(input));
}
