// The claim catalogue a submit is judged with (verified-review-cycle 1.4): the claims a `claim:`
// locator may name, handed to the citation reader as data (`CitationSources.claims`), since the
// reader and the obligation ledger may not reach a contract. Two halves, put on at two moments:
//
//   upstream  the claims every earlier delivery of the change request states — its prior outputs,
//             each read through its own contract's adapter (`claimsOf`), keyed
//             `<producer>/<id>`: a downstream doer cites one with its producer
//             (`claim:detailed_design/k3`), a reviewer reads a producer's bare `claim:k3` as that
//             producer's. Put on the gate context once, when it is built (`withUpstreamClaims`).
//   own       the claims this submission states (`claimsOf` on its payload), keyed bare (`k3`) and
//             by its producer, merged at every submit over the upstream half — never an earlier
//             delivery of its own producer, whose claims this one replaces (`withOwnClaims`).
//
// A claim renders in its delivery's document holding the claims section (`CLAIMS_SECTION`): this
// submission's rendered work (`citablePaths`' content), an upstream one's stored `documents` with
// their rendered section map (`renderedDocuments`, by file name). A doer that states no claims
// contributes none; a delivery whose contract is unknown, or whose payload or adapter cannot be
// read, contributes none and is logged — never a denial.
//
// Each claim carries what it is worth as evidence (verified-review-cycle 3.3, `ClaimRef.settled` /
// `admitted`), as data the obligation ledger reads without reaching this domain: `admitted` — its
// kind is one the reading verifier is admitted for (`readingAdmitted`); `settled` — the
// deterministic checks decided it: for this submission's own claims, on the facts its submit read
// (`claimOutcomeOf`; no facts, not known), for an upstream one, on the verdict record its delivery
// carries (`claimVerdicts`, a `deterministic` holds or refuted; no record, not known). A claim
// neither settled nor admitted is the doer's assumption: not a `must`'s evidence. Each also carries
// its verdict where one is known (`verdict`, verified-review-cycle 4.2): an own claim's settled
// outcome, an upstream one's latest recorded verdict — what a table answer's claim cell rests on.

import type { Claim, ClaimVerdictValue, DoerDelivery } from '@rogo/api-schemas';
import { claimVerdictValueSchema } from '@rogo/api-schemas';
import { isRecord, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { getLogger } from '../../../logger.js';
import type {
  ClaimCatalogue,
  ClaimDelivery,
  StatedClaim,
  WrittenFile,
} from '../../../shared/core/domain/citation/index.js';
import { withOwnClaims } from '../../../shared/core/domain/citation/index.js';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import type { ReviewProtocolAdapter } from '../review-protocol/adapter.js';
import { claimsOf } from '../review-protocol/adapter.js';
import type { ProtocolContractLookup } from '../review-protocol/deliveries.js';
import type { ClaimFacts } from './claim-facts.js';
import { claimOutcomeOf } from './claim-facts.js';
import { readingAdmitted } from './completion/claim-reading-admission.js';

type PriorOutputs = Readonly<Record<string, Record<string, unknown>>>;

// The slice of a contract its own claims are read through.
export interface ClaimingContract<TPayload, TGateCtx> {
  activityType?: string;
  reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx>;
}

/**
 * Every prior output's claims, by the producer that stated them (its activity type), each with the
 * documents it rendered — `except` (the run's own activity type) left out. A delivery with no
 * claims is left out.
 */
export function upstreamClaimDeliveries(
  priorOutputs: PriorOutputs,
  lookup: ProtocolContractLookup<ReviewProtocolAdapter<unknown, unknown>>,
  except?: string,
): ClaimDelivery[] {
  return Object.entries(priorOutputs).flatMap(([producer, output]) => {
    if (producer === except) return [];
    const delivery = storedClaimsOf(producer, output, lookup);
    return delivery === null ? [] : [delivery];
  });
}

/**
 * What a submission's own citations resolve against: its own claims (`claimsOf` through its doer
 * adapter), rendered in `written`, over `upstream` (`withOwnClaims`). A contract with no doer
 * adapter, or one that states none: `upstream`'s claims alone. An adapter that throws states none
 * (logged). `facts`: what the submit read for its claims (`claimFactsOf` on the gate context) —
 * each own claim `settled` on them; absent, its `settled` is not known.
 */
export function claimCatalogueFor<TPayload, TGateCtx>(
  contract: ClaimingContract<TPayload, TGateCtx>,
  payload: TPayload,
  written: readonly WrittenFile[],
  upstream: ClaimCatalogue | undefined,
  facts?: ClaimFacts,
): ClaimCatalogue {
  const own = statedClaimsOf(contract, payload);
  return withOwnClaims(
    upstream,
    own.length === 0
      ? null
      : {
          producer: contract.activityType ?? '',
          claims: own.map((claim) =>
            asEvidence(claim, outcomeOnFacts(claim, facts, contract.activityType)),
          ),
          documents: written,
        },
  );
}

// What a claim is worth as evidence (head comment): whether the deterministic checks settled it,
// and its verdict where one is known (verified-review-cycle 4.2 — what a table answer's claim cell
// rests on). Both absent: not known.
interface ClaimStanding {
  settled?: boolean;
  verdict?: ClaimVerdictValue;
}

// A claim with what it is worth as evidence (head comment).
function asEvidence(claim: Claim, standing: ClaimStanding): Claim & StatedClaim {
  return {
    ...claim,
    admitted: readingAdmitted(claim.kind),
    ...(standing.settled !== undefined && { settled: standing.settled }),
    ...(standing.verdict !== undefined && { verdict: standing.verdict }),
  };
}

// Whether the deterministic checks decide `claim` on the submit's facts, and how: settled with its
// verdict (`holds` / `refuted`), or not settled with none — a claim left to reading has no verdict
// at submit. Nothing known with no facts (or a check that threw — logged).
function outcomeOnFacts(
  claim: Claim,
  facts: ClaimFacts | undefined,
  activityType: string | undefined,
): ClaimStanding {
  if (facts === undefined) return {};
  try {
    const { outcome } = claimOutcomeOf(claim, facts);
    return outcome === 'holds' || outcome === 'refuted'
      ? { settled: true, verdict: outcome }
      : { settled: false };
  } catch (error) {
    getLogger().warn(
      { activityType, claimId: claim.id, err: error },
      'submit_gate.claim_settled_unread',
    );
    return {};
  }
}

// What an upstream delivery's verdict record says of `claimId`: settled when its entry is a
// `deterministic` holds or refuted, and that entry's verdict, whatever its method. Nothing known
// when the delivery carries no record (stored before it, or no claims were verified); not settled,
// with no verdict, when the record has no entry for it.
function standingOnRecord(
  claimId: string,
  verdicts: readonly Record<string, unknown>[] | undefined,
): ClaimStanding {
  if (verdicts === undefined) return {};
  const entry = verdicts.find((one) => one['claimId'] === claimId);
  const parsed = claimVerdictValueSchema.safeParse(entry?.['verdict']);
  const verdict = parsed.success ? parsed.data : undefined;
  return {
    settled:
      entry?.['method'] === 'deterministic' && (verdict === 'holds' || verdict === 'refuted'),
    ...(verdict !== undefined && { verdict }),
  };
}

// The verdict record a stored output carries (its `claims` part; `claimVerdicts` in the legacy
// layout), each entry an object; undefined when it carries none — the obligation step stamps the
// part only with one verdict per stated claim, so an empty part is none stamped.
function storedVerdictsOf(delivery: DoerDelivery): readonly Record<string, unknown>[] | undefined {
  const verdicts: readonly unknown[] = delivery.claims;
  return verdicts.length === 0
    ? undefined
    : verdicts.filter((entry): entry is Record<string, unknown> => isRecord(entry));
}

/**
 * The claims the payload states, through the contract's doer adapter; none for a reviewer, a
 * contract without one, and an adapter that throws (logged).
 */
export function statedClaimsOf<TPayload, TGateCtx>(
  contract: ClaimingContract<TPayload, TGateCtx>,
  payload: TPayload,
): readonly Claim[] {
  const adapter = contract.reviewProtocol;
  if (adapter?.side !== 'doer') return [];
  try {
    return claimsOf(adapter, payload);
  } catch (error) {
    getLogger().warn(
      { activityType: contract.activityType, err: error },
      'submit_gate.claims_unread',
    );
    return [];
  }
}

// One stored output's claims: read through its contract (by `contractId`) and that contract's
// doer adapter, with the documents it rendered; null when it states none or cannot be read.
function storedClaimsOf(
  producer: string,
  output: Readonly<Record<string, unknown>>,
  lookup: ProtocolContractLookup<ReviewProtocolAdapter<unknown, unknown>>,
): ClaimDelivery | null {
  const delivery = readDoerDelivery(output);
  const { contractId } = delivery;
  const payload = delivery.read.payloads.stored;
  if (contractId === null || !isRecord(payload)) return null;
  try {
    const contract = lookup(contractId);
    const adapter = contract?.reviewProtocol;
    if (contract == null || adapter?.side !== 'doer') return null;
    const read = contract.readPayload(payload);
    if (read === null) return null;
    const claims = claimsOf(adapter, read);
    if (claims.length === 0) return null;
    const verdicts = storedVerdictsOf(delivery);
    return {
      producer,
      claims: claims.map((claim) => asEvidence(claim, standingOnRecord(claim.id, verdicts))),
      documents: storedDocumentsOf(delivery),
    };
  } catch (error) {
    getLogger().warn({ producer, contractId, err: error }, 'submit_gate.upstream_claims_unread');
    return null;
  }
}

// The documents a stored output rendered (`delivered.documents`), each with its rendered sections
// where the output kept them (the designer's `delivered.renderedDocuments`, by file name — the
// markdown from its first section on).
function storedDocumentsOf(delivery: DoerDelivery): WrittenFile[] {
  const paths: readonly unknown[] = delivery.delivered.documents;
  const kept: unknown = delivery.delivered['renderedDocuments'];
  const rendered = isRecord(kept) ? kept : {};
  return paths.flatMap((raw: unknown): WrittenFile[] => {
    if (typeof raw !== 'string' || raw === '') return [];
    const path = normalizeRepoPath(raw) ?? raw;
    const content = rendered[path.slice(path.lastIndexOf('/') + 1)];
    return [typeof content === 'string' ? { path, content } : { path }];
  });
}
