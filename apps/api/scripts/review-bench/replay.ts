// The replay bench's pure half (_plans/design-review-rework/verified-review-cycle.md 5.10):
// `pnpm review:bench -- --replay`. A corpus change request's recorded rounds, re-reviewed with the
// checkpoint brief: for each pair of consecutive deliveries of one detailed-design gate — N, and
// N+1 that revised it on round N's send-back — checkpoint N and N+1 and the reviewer's brief for
// N+1 are built as the gate builds them now (`renderCheckpointBrief`: the findings to answer, the
// parts open for review, the per-part diff), the real reviewer re-reviews N+1 with it
// (`replay-run.ts`), and what it answered is compared with what the NEXT recorded round found:
//
//   pairs        consecutive cycles of one CR's detailed design at one gate, N+1 a revise of N (its
//                step is the gate's own, not a redo's opening): CR-14 1→2, CR-15 1→2 and 2→3
//   deliveries   the gate's history as the reviewer of N+1 reads it: doer N, the recorded round-N
//                review (its failed list stamped as the gate stamps it — `reviewerFailedEntries`,
//                each entry's target resolved on N by `findingTargetOf`), doer N+1 handed that list
//   recorded     each corpus finding raised against N+1, located: the section its evidence's
//                `dd<k>:<line>` falls in (the delivered `detailed-design.md`'s heading above that
//                line, read through the doer adapter — `partsNamedBy`), else the recorded review's
//                anchor; and whether it lies in a part open for review (`partMatches` over the
//                parts the location names, as `partsChangedAt` matches)
//   score        per run: each fix-introduced finding (`origin: new_from_fix`) — inside a part open
//                for review? caught (a blocking finding on its obligation or one of its parts, or a
//                `not_closed` row on its obligation)? Each closed row against the next round: a
//                finding the next round raised again on its obligation should stay `not_closed`, any
//                other be `closed`. Each replayed blocking finding: does it land on a part open for
//                review, or on one that did not change (a false flag)? Across runs: the rows and
//                the flagged (obligation, part) pairs that flip
//
// PURE: the deliveries' payloads, the recorded reviews and the replayed answers are handed in.

import type { ClosedRow } from '@rogo/api-schemas';
import { headings, isRecord } from '@rogo/api-schemas/primitives';
import { detailedDesignReviewContract } from '../../src/change-requests/core/activities/design-review/index.js';
import { detailedDesignContract } from '../../src/change-requests/core/activities/detailed-design/index.js';
import type {
  AdaptedDelivery,
  ReviewedDelivery,
} from '../../src/change-requests/core/review-protocol/adapter.js';
import { partMatches } from '../../src/change-requests/core/review-protocol/adapter.js';
import type { CheckpointBrief } from '../../src/change-requests/core/review-protocol/checkpoint-brief.js';
import type { OwedClosedRow } from '../../src/change-requests/core/review-protocol/closed-rows.js';
import {
  closedRowsIn,
  owedRowFor,
} from '../../src/change-requests/core/review-protocol/closed-rows.js';
import { renderCycleBrief } from '../../src/change-requests/core/review-protocol/cycle-brief.js';
import type {
  GateRecord,
  ReviewerRef,
} from '../../src/change-requests/core/review-protocol/deliveries.js';
import { protocolEntryOf } from '../../src/change-requests/core/review-protocol/deliveries.js';
import type { FailedEntry } from '../../src/change-requests/core/review-protocol/failed-list.js';
import { reviewerFailedEntries } from '../../src/change-requests/core/review-protocol/failed-list.js';
import {
  findingTargetOf,
  partsNamedBy,
} from '../../src/change-requests/core/review-protocol/finding-target.js';
import { protocolContractLookup } from '../../src/change-requests/core/structured-contract/protocol-lookup.js';
import type { CorpusDesign, CorpusFinding, LoadedCorpus } from './corpus.js';

export const REPLAY_REVIEWER = 'detailed_design_review_l3';

// What `pnpm review:bench -- --replay` runs (`replay-run.ts`, loaded by `registry.ts`).
export interface ReplayRunInput {
  corpus: LoadedCorpus;
  // The change requests replayed; null: CR-14 and CR-15.
  crs: string[] | null;
  runs: number;
  // Where the recorded rounds are read from (git), and the report's folder.
  repo: string;
  out: string;
}

export interface ReplayMode {
  name: 'replay';
  description: string;
  run: (input: ReplayRunInput) => Promise<number>;
}
export const REPLAY_PRODUCER = 'detailed_design';

const RUN: ReviewerRef = { activityType: REPLAY_REVIEWER, memberKey: null };

// ── the pairs ────────────────────────────────────────────────────────────────

export interface ReplayPair {
  cr: string;
  base: CorpusDesign;
  next: CorpusDesign;
  // The corpus findings the next recorded round raised against `next`.
  recorded: CorpusFinding[];
}

/**
 * The pairs a replay covers, in the corpus's order: each delivery that revised the one before it
 * at the same gate (`next.cycle` is `base.cycle + 1`, and `next` sits in the gate's own step for
 * that cycle — a redo's opening delivery is no revise). `crs` limits them to those change requests.
 */
export function replayPairsOf(
  corpus: { designs: readonly CorpusDesign[]; findings: readonly CorpusFinding[] },
  crs: readonly string[] | null = null,
): ReplayPair[] {
  const pairs: ReplayPair[] = [];
  for (const next of corpus.designs) {
    if (crs !== null && !crs.includes(next.cr)) continue;
    if (!next.stepPath.endsWith(`--${REPLAY_PRODUCER}/cycle-${String(next.cycle)}`)) continue;
    const base = corpus.designs.find(
      (design) => design.cr === next.cr && design.cycle === next.cycle - 1,
    );
    if (base === undefined) continue;
    pairs.push({
      cr: next.cr,
      base,
      next,
      recorded: corpus.findings.filter((finding) => finding.designId === next.id),
    });
  }
  return pairs;
}

// ── the gate's history, rebuilt ─────────────────────────────────────────────

/** A recorded detailed design as its contract stores it: its lossless repairs, its stored schema. */
export function storedDetailOf(raw: Record<string, unknown>): unknown {
  const contract = protocolContractLookup(detailedDesignContract.id);
  const direct = contract?.readPayload(raw) ?? null;
  if (direct !== null) return direct;
  const repaired = detailedDesignContract.normalise?.(raw, NORMALISE_CTX as never) ?? raw;
  return contract?.readPayload(repaired) ?? null;
}

// What the detailed design's `normalise` reads of a gate context: nothing of the change request.
const NORMALISE_CTX = {
  triage: { depth: 'full', requiredAnalyses: [] },
  highLevel: null,
  requirementIds: [],
  listing: null,
  fileExists: null,
  documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
  areaIndex: {
    format: 'none',
    areas: [],
    definitions: [],
    hubs: [],
    warnings: [],
    errors: [],
    hierarchyErrors: [],
  },
};

/** A recorded detailed-design review as its contract stores it; null when it no longer reads. */
export function storedReviewOf(raw: Record<string, unknown>): unknown {
  return protocolContractLookup(detailedDesignReviewContract.id)?.readPayload(raw) ?? null;
}

function reviewedOf(payload: unknown, recordId: string): ReviewedDelivery {
  const contract = protocolContractLookup(detailedDesignContract.id);
  if (contract === null) throw new Error('replay: the detailed design contract is not registered');
  return {
    recordId,
    activityType: REPLAY_PRODUCER,
    payload,
    adapter: contract.reviewProtocol as ReviewedDelivery['adapter'],
  };
}

/**
 * The round-N review's failed list on the detailed design, as the gate stamps it: its disputes
 * joined to their blocking findings (`reviewerFailedEntries`), each entry's target the one part of
 * N its finding names (`findingTargetOf` — the finding's `target`, else its anchor) where it names
 * exactly one.
 */
export function replayFailedListOf(
  review: unknown,
  base: { payload: unknown; recordId: string },
): FailedEntry[] {
  const attests = detailedDesignReviewContract.attestsObligations;
  if (attests === undefined) return [];
  const payload = review as never;
  const reviewed = reviewedOf(base.payload, base.recordId);
  // What each finding was written to target, as the reviewer's protocol adapter reads it.
  const protocol = detailedDesignReviewContract.reviewProtocol;
  const written = new Map(
    (protocol?.side === 'reviewer' ? protocol.findingsOf(payload) : []).map((finding) => [
      finding.id,
      finding,
    ]),
  );
  return reviewerFailedEntries({
    reviewer: REPLAY_REVIEWER,
    attestations: attests.attestationsOf(payload),
    findings: attests.findingsOf(payload).map((finding) => {
      const target = written.get(finding.id)?.target;
      const outcome = findingTargetOf(
        { anchor: finding.anchor ?? null, ...(target !== undefined && { target }) },
        reviewed,
      );
      return 'part' in outcome ? { ...finding, target: outcome.part } : finding;
    }),
    producers: [{ producer: REPLAY_PRODUCER, digest: null, obligationIds: [] }],
    deliveryRecordIds: { [REPLAY_PRODUCER]: base.recordId },
  }).filter((entry) => entry.source === 'reviewer' && entry.producer === REPLAY_PRODUCER);
}

// A gate record the replay rebuilds: accepted, its output its contract's stored shape.
function record(
  id: string,
  activityType: string,
  contractId: string,
  payload: unknown,
  at: number,
  extra: { inputData?: Record<string, unknown>; outputData?: Record<string, unknown> } = {},
): GateRecord {
  return {
    id,
    activityType,
    status: 'success',
    inputData: extra.inputData ?? null,
    outputData: { contractId, payload, ...extra.outputData },
    createdAt: new Date(at),
    completedAt: new Date(at + 1),
  };
}

export interface ReplayHistoryInput {
  base: { recordId: string; payload: unknown };
  review: { recordId: string; payload: unknown; failedList: FailedEntry[] };
  next: { recordId: string; payload: unknown };
}

/**
 * The gate's deliveries the reviewer of N+1 reads, in the order they finished: doer N, the round-N
 * review (its failed list stamped on its output), doer N+1 (handed that list on its input).
 */
export function replayDeliveriesOf(input: ReplayHistoryInput): AdaptedDelivery[] {
  const detail = protocolContractLookup(detailedDesignContract.id);
  const review = protocolContractLookup(detailedDesignReviewContract.id);
  if (detail === null || review === null) {
    throw new Error('replay: the detailed design or its review contract is not registered');
  }
  return [
    {
      record: record(
        input.base.recordId,
        REPLAY_PRODUCER,
        detailedDesignContract.id,
        input.base.payload,
        1000,
      ),
      contract: detail,
      payload: input.base.payload,
      entry: protocolEntryOf(detail.reviewProtocol, input.base.payload, {
        activityType: REPLAY_PRODUCER,
        memberKey: null,
      }),
      members: [],
    },
    {
      record: record(
        input.review.recordId,
        REPLAY_REVIEWER,
        detailedDesignReviewContract.id,
        input.review.payload,
        2000,
        { outputData: { failedList: input.review.failedList } },
      ),
      contract: review,
      payload: input.review.payload,
      entry: protocolEntryOf(review.reviewProtocol, input.review.payload, RUN),
      members: [],
    },
    {
      record: record(
        input.next.recordId,
        REPLAY_PRODUCER,
        detailedDesignContract.id,
        input.next.payload,
        3000,
        { inputData: { failedList: input.review.failedList } },
      ),
      contract: detail,
      payload: input.next.payload,
      entry: protocolEntryOf(detail.reviewProtocol, input.next.payload, {
        activityType: REPLAY_PRODUCER,
        memberKey: null,
      }),
      members: [],
    },
  ];
}

export interface ReplayBrief {
  // The reviewer's cycle brief for round 2, as its run is given it (`AgentContext.cycleBrief`).
  context: { text: string; carries: string[]; checkpoint?: string } | null;
  // Its checkpoint brief (5.5): the rows, the open parts, the diff's pages.
  checkpoint: CheckpointBrief | null;
}

/** The reviewer's briefs for N+1, as the gate renders them for round 2 (`renderCycleBrief`). */
export function replayBriefOf(
  deliveries: readonly AdaptedDelivery[],
  pagesPath?: string,
): ReplayBrief {
  const brief = renderCycleBrief({
    side: 'reviewer',
    run: RUN,
    round: 2,
    deliveries,
    ...(pagesPath !== undefined && { pagesPath }),
  });
  const checkpoint = brief?.checkpointBrief ?? null;
  return {
    context:
      brief === null
        ? null
        : {
            text: brief.text,
            carries: brief.carries,
            ...(checkpoint !== null && { checkpoint: checkpoint.text }),
          },
    checkpoint,
  };
}

// ── the next recorded round, located ────────────────────────────────────────

export interface RecordedFinding {
  id: string;
  origin: string;
  obligation: string | null;
  class: string;
  // The parts of N+1 its location names; how it was located.
  parts: string[];
  where: 'evidence' | 'anchor' | 'none';
  // Whether one of them is open for review.
  inOpenPart: boolean;
}

// `dd2:217`, `dd2:226-228`: a line of the delivered `detailed-design.md` of cycle 2.
const EVIDENCE_LINE = /\bdd(\d+):(\d+)/;

/**
 * Each finding the next recorded round raised against N+1, located on N+1's parts: its evidence's
 * line, else the recorded review's anchor for its comment.
 */
export function recordedFindingsOf(input: {
  pair: ReplayPair;
  // N+1 as its contract stores it, and its delivered `detailed-design.md`.
  next: { recordId: string; payload: unknown; markdown: string };
  // The recorded round-N+1 review's anchors, by comment id; empty when it is not in git.
  anchors: ReadonlyMap<string, string | null>;
  open: readonly string[];
}): RecordedFinding[] {
  const reviewed = reviewedOf(input.next.payload, input.next.recordId);
  return input.pair.recorded.map((finding) => {
    const section = evidenceSectionOf(finding.evidence, input.pair.next.cycle, input.next.markdown);
    const anchor = input.anchors.get(finding.commentId) ?? null;
    const fromEvidence = section === null ? [] : partsNamedBy(section, reviewed);
    const fromAnchor = anchor === null ? [] : partsNamedBy(anchor, reviewed);
    let where: RecordedFinding['where'] = 'none';
    if (fromEvidence.length > 0) where = 'evidence';
    else if (fromAnchor.length > 0) where = 'anchor';
    const parts = fromEvidence.length > 0 ? fromEvidence : fromAnchor;
    return {
      id: finding.id,
      origin: finding.origin,
      obligation: finding.obligation ?? null,
      class: finding.class,
      parts,
      where,
      inOpenPart: parts.some((part) => partMatches(part, input.open)),
    };
  });
}

// The section of the delivered markdown a finding's evidence line falls in, as an anchor
// (`detailed-design.md#<heading>`); null when the evidence names no line of this cycle.
function evidenceSectionOf(
  evidence: string | undefined,
  cycle: number,
  markdown: string,
): string | null {
  const match = EVIDENCE_LINE.exec(evidence ?? '');
  if (match === null || Number(match[1]) !== cycle) return null;
  const line = Number(match[2]);
  const above = headings(markdown, { levels: [2, 3, 4] }).filter((heading) => heading.line <= line);
  const heading = above.at(-1);
  return heading === undefined ? null : `detailed-design.md#${heading.text}`;
}

// ── a replayed review, read ─────────────────────────────────────────────────

export interface ReplayedFinding {
  id: string;
  obligationId: string | null;
  // The parts of N+1 it names (its target, else its anchor).
  parts: string[];
  onOpenPart: boolean;
}

export interface ReplayedReview {
  verdict: string | null;
  closedRows: ClosedRow[];
  // Its blocking findings.
  findings: ReplayedFinding[];
}

/** What a replayed review answered, read loosely off its reply's payload. */
export function readReplayedReview(
  payload: unknown,
  next: { recordId: string; payload: unknown },
  open: readonly string[],
): ReplayedReview {
  const reviewed = reviewedOf(next.payload, next.recordId);
  const comments =
    isRecord(payload) && Array.isArray(payload['comments']) ? payload['comments'] : [];
  const findings = comments.flatMap((comment: unknown): ReplayedFinding[] => {
    if (!isRecord(comment) || comment['kind'] !== 'must_fix' || comment['escaped'] === true)
      return [];
    const target = typeof comment['target'] === 'string' ? comment['target'] : '';
    const anchor = typeof comment['sectionId'] === 'string' ? comment['sectionId'] : '';
    const byTarget = target === '' ? [] : partsNamedBy(target, reviewed);
    const parts = byTarget.length > 0 ? byTarget : partsNamedBy(anchor, reviewed);
    return [
      {
        id: typeof comment['id'] === 'string' ? comment['id'] : '?',
        obligationId: typeof comment['obligationId'] === 'string' ? comment['obligationId'] : null,
        parts,
        onOpenPart: parts.some((part) => partMatches(part, open)),
      },
    ];
  });
  return {
    verdict:
      isRecord(payload) && typeof payload['verdict'] === 'string' ? payload['verdict'] : null,
    closedRows: closedRowsIn(payload),
    findings,
  };
}

// ── the score ────────────────────────────────────────────────────────────────

export interface FixIntroducedScore {
  id: string;
  inOpenPart: boolean;
  caught: boolean;
  // The replayed finding or row that caught it.
  by: string | null;
}

export interface RowScore {
  id: string;
  obligationId: string | null;
  answered: ClosedRow['status'] | 'missing';
  // What the next recorded round says it should be: `not_closed` when it raised the obligation again.
  expected: ClosedRow['status'];
  agrees: boolean;
}

export interface RunScore {
  parsed: boolean;
  verdict: string | null;
  fixIntroduced: FixIntroducedScore[];
  rows: RowScore[];
  // Blocking findings on a part not open for review, and those naming no part at all.
  falseFlags: ReplayedFinding[];
  untargeted: ReplayedFinding[];
  // The recorded findings on parts that did not change that the replay raised all the same.
  unchangedRaised: string[];
}

export function scoreReplayRun(input: {
  rows: readonly OwedClosedRow[];
  recorded: readonly RecordedFinding[];
  review: ReplayedReview | null;
}): RunScore {
  const review = input.review;
  const rowStatus = (obligationId: string): ClosedRow['status'] | undefined =>
    review?.closedRows.find((row) => owedRowFor(row.id, input.rows)?.obligationId === obligationId)
      ?.status;
  const raisedBy = (finding: RecordedFinding): string | null => {
    const hit = review?.findings.find(
      (replayed) =>
        (finding.obligation !== null && replayed.obligationId === finding.obligation) ||
        replayed.parts.some((part) => finding.parts.includes(part)),
    );
    if (hit !== undefined) return hit.id;
    return finding.obligation !== null && rowStatus(finding.obligation) === 'not_closed'
      ? `row ${finding.obligation}`
      : null;
  };
  const rows = input.rows.map((row): RowScore => {
    const answered =
      review?.closedRows.find((candidate) => owedRowFor(candidate.id, input.rows)?.id === row.id)
        ?.status ?? 'missing';
    const expected = input.recorded.some((finding) => finding.obligation === row.obligationId)
      ? 'not_closed'
      : 'closed';
    return {
      id: row.id,
      obligationId: row.obligationId,
      answered,
      expected,
      agrees: answered === expected,
    };
  });
  return {
    parsed: review !== null,
    verdict: review?.verdict ?? null,
    fixIntroduced: input.recorded
      .filter((finding) => finding.origin === 'new_from_fix')
      .map((finding) => {
        const by = raisedBy(finding);
        return { id: finding.id, inOpenPart: finding.inOpenPart, caught: by !== null, by };
      }),
    rows,
    falseFlags: (review?.findings ?? []).filter(
      (finding) => finding.parts.length > 0 && !finding.onOpenPart,
    ),
    untargeted: (review?.findings ?? []).filter((finding) => finding.parts.length === 0),
    unchangedRaised: input.recorded
      .filter((finding) => finding.origin !== 'new_from_fix' && !finding.inOpenPart)
      .filter((finding) => raisedBy(finding) !== null)
      .map((finding) => finding.id),
  };
}

export interface Flips {
  // Rows answered differently by two runs; flagged (obligation, part) keys some runs raised and
  // others did not.
  rows: string[];
  flagged: string[];
}

/** What flips between the runs of one pair; nothing with one run. */
export function flipsOf(
  runs: readonly { rows: readonly RowScore[] }[],
  reviews: readonly (ReplayedReview | null)[],
): Flips {
  if (runs.length < 2) return { rows: [], flagged: [] };
  const rowIds = new Set(runs.flatMap((run) => run.rows.map((row) => row.id)));
  const rows = [...rowIds].filter(
    (id) => new Set(runs.map((run) => run.rows.find((row) => row.id === id)?.answered)).size > 1,
  );
  const keysOf = (review: ReplayedReview | null): Set<string> =>
    new Set(
      (review?.findings ?? []).flatMap((finding) =>
        (finding.parts.length === 0 ? ['(none)'] : finding.parts).map(
          (part) => `${finding.obligationId ?? '?'}@${part}`,
        ),
      ),
    );
  const sets = reviews.map((review) => keysOf(review));
  const all = new Set(sets.flatMap((set) => [...set]));
  const flagged = [...all].filter((key) => !sets.every((set) => set.has(key)));
  return { rows: rows.toSorted(byText), flagged: flagged.toSorted(byText) };
}

function byText(a: string, b: string): number {
  return a.localeCompare(b);
}
