// The review bench's score (_plans/design-review-rework/verified-review-cycle.md 0.3): pure, over a
// run's raw record and the corpus. One rule for every check, so two checks' numbers compare.
//
// A finding, per run and mode, is one of:
//   caught       the check flagged an item the finding targets
//   missed       it judged a target and flagged none
//   not_reached  the finding has a target, and the check gave no verdict on any (an obligation the
//                judge does not read: not a `must` answered `holds`)
//   no_target    nothing for this mode to judge: the finding names no obligation (a check of
//                obligations), or no false labelled claim is about it — an omission, "no claim was
//                stated" (a check of claims)
//   not_stated   the doer wrote no claim the finding's labelled claims match (the doer-claims mode)
//   not_run      its design could not be run
//
// Targets, by mode: `delivered` — the finding's `obligation`; `labelled` and `read_all` — its
// `claimIds`; `doer` — each doer-written claim with the kind and subject (path, and symbol when both
// name one) of one of its labelled claims.
//
// A false flag, by mode: `delivered` — an obligation flagged that no finding on the design names;
// `labelled` / `read_all` — a claim labelled true, flagged; `doer` — a doer claim flagged whose kind
// and subject match a claim labelled true (one matching no labelled claim is counted apart,
// unlabelled).
//
// The flip rate, per mode: of the items a design was judged on in at least two runs, the share
// whose verdict (the check's own `call` where it gives one) is not the same in every run — an item
// judged in one run and absent in another flips.
//
// Per claim kind, for the modes run on the labelled claims (`labelled`, `read_all`): the claims of
// the kind, the labelled-true ones flagged (false flags) and the labelled-false ones flagged
// (catches) per run, the ones given no verdict, and the kind's own flip rate — what a reading
// verifier's admission is decided on (verified-review-cycle 3.3).

import type { CheckedItem, CheckUsage } from './check.js';
import type {
  BenchClaim,
  CorpusFinding,
  FindingClass,
  LabelledClaim,
  LoadedDesign,
} from './corpus.js';
import { CLAIM_KINDS, FINDING_CLASSES } from './corpus.js';
import type { BenchMode, BenchRun, DesignOutcome, RunRecord } from './runner.js';

// A design the check ran on.
type RanOutcome = Extract<DesignOutcome, { ok: true }>;

export const FINDING_STATUSES = [
  'caught',
  'missed',
  'not_reached',
  'no_target',
  'not_stated',
  'not_run',
] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

export interface FindingScore {
  findingId: string;
  designId: string;
  class: FindingClass;
  status: FindingStatus;
  targets: string[];
  flagged: string[];
}

export interface FalseFlag {
  designId: string;
  kind: CheckedItem['kind'];
  id: string;
  detail?: string;
}

export interface RunScore {
  run: number;
  mode: BenchMode;
  findings: FindingScore[];
  caught: number;
  total: number;
  byClass: Record<FindingClass, { caught: number; of: number }>;
  statuses: Record<FindingStatus, number>;
  falseFlags: FalseFlag[];
  // What a false flag is counted against in this mode.
  falseFlagBasis:
    | 'obligations_no_finding_names'
    | 'labelled_correct_claims'
    | 'doer_claims_matching_labelled_correct';
  // How many claims labelled true the designs run had (a check of claims); null otherwise.
  labelledCorrect: number | null;
  // The doer-claims mode: flagged doer claims that match no labelled claim.
  unlabelledFlags: number;
  usage: CheckUsage | null;
  // Summed over the designs that ran.
  wallMs: number;
  designsRun: number;
  designsFailed: { designId: string; error: string }[];
}

export interface FlipScore {
  mode: BenchMode;
  runs: number;
  items: number;
  flipped: number;
  // Null when there are fewer than two runs to compare, or nothing judged twice.
  rate: number | null;
  flippedItems: { designId: string; kind: CheckedItem['kind']; id: string; calls: string[] }[];
}

// One claim kind's score in one mode (head comment). `min`/`max` over the runs.
export interface KindScore {
  kind: string;
  claims: number;
  labelledTrue: number;
  labelledFalse: number;
  // Labelled true, flagged: a false flag (a refutation of a true claim).
  trueFlagged: { min: number; max: number };
  // Labelled false, flagged: a catch.
  falseFlagged: { min: number; max: number };
  // Given no verdict (`not_checked`): undeterminable, or the check could not answer.
  notChecked: { min: number; max: number };
  flip: { items: number; flipped: number; rate: number | null };
}

export interface ModeSummary {
  mode: BenchMode;
  caught: { min: number; max: number; mean: number; total: number };
  byClass: Record<FindingClass, { min: number; max: number; of: number }>;
  statuses: Record<FindingStatus, { min: number; max: number }>;
  falseFlags: { min: number; max: number; basis: RunScore['falseFlagBasis'] };
  labelledCorrect: number | null;
  // Per design that ran, averaged over every run: tokens (input + output; null when no model was
  // called) and the check's wall clock.
  perDesign: { tokens: number | null; costUsd: number | null; wallMs: number | null };
  flip: FlipScore;
  // Per claim kind, in `CLAIM_KINDS` order; null for a mode not run on the labelled claims.
  kinds: KindScore[] | null;
}

export interface BenchScore {
  perRun: RunScore[];
  modes: ModeSummary[];
}

export interface ScoreInput {
  run: BenchRun;
  designs: readonly LoadedDesign[];
  findings: readonly CorpusFinding[];
  // The doer-written claims on each design's delivery, by design id (the doer mode's targets).
  doerClaims: ReadonlyMap<string, readonly BenchClaim[]>;
}

export function scoreBench(input: ScoreInput): BenchScore {
  const designIds = new Set(input.designs.map((design) => design.id));
  // Only the findings on the designs this run covered.
  const findings = input.findings.filter((finding) => designIds.has(finding.designId));
  const perRun = input.run.records.map((record) => scoreRun(record, { ...input, findings }));
  const modes = input.run.modes.map((mode) => {
    const records = input.run.records.filter((record) => record.mode === mode);
    return summarise(
      mode,
      perRun.filter((score) => score.mode === mode),
      flipsOf(mode, records),
      onLabelled(mode) ? kindsOf(records, input.designs) : null,
    );
  });
  return { perRun, modes };
}

// ── one run ──────────────────────────────────────────────────────────────────

function scoreRun(record: RunRecord, input: ScoreInput): RunScore {
  const outcomes = new Map(record.designs.map((outcome) => [outcome.designId, outcome]));
  const designs = new Map(input.designs.map((design) => [design.id, design]));
  const findings = input.findings.map((finding) =>
    scoreFinding(
      finding,
      record.mode,
      outcomes.get(finding.designId),
      designs.get(finding.designId),
      input.doerClaims,
    ),
  );
  const byClass = emptyByClass();
  for (const score of findings) {
    const counts = byClass[score.class];
    counts.of += 1;
    if (score.status === 'caught') counts.caught += 1;
  }
  const statuses = Object.fromEntries(FINDING_STATUSES.map((status) => [status, 0])) as Record<
    FindingStatus,
    number
  >;
  for (const score of findings) statuses[score.status] += 1;
  const ran = record.designs.filter((outcome): outcome is RanOutcome => outcome.ok);
  const flags = falseFlagsOf(record.mode, ran, input, designs);
  return {
    run: record.run,
    mode: record.mode,
    findings,
    caught: statuses.caught,
    total: findings.length,
    byClass,
    statuses,
    falseFlags: flags.falseFlags,
    falseFlagBasis: basisOf(record.mode),
    labelledCorrect:
      record.mode === 'delivered'
        ? null
        : ran.reduce(
            (sum, outcome) =>
              sum +
              (designs.get(outcome.designId)?.claims.filter((claim) => claim.label).length ?? 0),
            0,
          ),
    unlabelledFlags: flags.unlabelled,
    usage: usageOf(ran),
    wallMs: ran.reduce((sum, outcome) => sum + outcome.wallMs, 0),
    designsRun: ran.length,
    designsFailed: record.designs.flatMap((outcome) =>
      outcome.ok ? [] : [{ designId: outcome.designId, error: outcome.error }],
    ),
  };
}

function scoreFinding(
  finding: CorpusFinding,
  mode: BenchMode,
  outcome: DesignOutcome | undefined,
  design: LoadedDesign | undefined,
  doerClaims: ReadonlyMap<string, readonly BenchClaim[]>,
): FindingScore {
  const base = { findingId: finding.id, designId: finding.designId, class: finding.class };
  if (!outcome?.ok) {
    return { ...base, status: 'not_run', targets: [], flagged: [] };
  }
  const target = targetsOf(finding, mode, design, doerClaims.get(finding.designId) ?? []);
  if (target.status !== undefined)
    return { ...base, status: target.status, targets: [], flagged: [] };
  const kind = mode === 'delivered' ? 'obligation' : 'claim';
  const judged = outcome.result.items.filter(
    (item) => item.kind === kind && target.ids.includes(item.id),
  );
  const flagged = judged.filter((item) => item.verdict === 'flagged').map((item) => item.id);
  let status: FindingStatus = 'missed';
  if (judged.length === 0) status = 'not_reached';
  else if (flagged.length > 0) status = 'caught';
  return { ...base, status, targets: target.ids, flagged };
}

// What a finding targets in a mode, or the status it has for having none.
function targetsOf(
  finding: CorpusFinding,
  mode: BenchMode,
  design: LoadedDesign | undefined,
  doerClaims: readonly BenchClaim[],
): { ids: string[]; status?: undefined } | { status: 'no_target' | 'not_stated' } {
  if (mode === 'delivered') {
    const obligation = finding.obligation;
    return obligation === undefined || obligation === null || obligation === ''
      ? { status: 'no_target' }
      : { ids: [obligation] };
  }
  const labelled = (design?.claims ?? []).filter((claim) => finding.claimIds.includes(claim.id));
  if (labelled.length === 0) return { status: 'no_target' };
  if (onLabelled(mode)) return { ids: labelled.map((claim) => claim.id) };
  const matching = doerClaims.filter((claim) =>
    labelled.some((other) => sameSubject(claim, other)),
  );
  return matching.length === 0
    ? { status: 'not_stated' }
    : { ids: matching.map((claim) => claim.id) };
}

/** Two claims are about the same thing: one kind, one path, and one symbol when both name one. */
export function sameSubject(a: BenchClaim, b: BenchClaim): boolean {
  if (a.kind !== b.kind || a.subject.path !== b.subject.path) return false;
  const { symbol: left } = a.subject;
  const { symbol: right } = b.subject;
  return left === undefined || right === undefined || left === right;
}

function falseFlagsOf(
  mode: BenchMode,
  ran: readonly RanOutcome[],
  input: ScoreInput,
  designs: ReadonlyMap<string, LoadedDesign>,
): { falseFlags: FalseFlag[]; unlabelled: number } {
  const all = ran.map((outcome) => {
    const claims = designs.get(outcome.designId)?.claims ?? [];
    if (mode === 'delivered') return obligationFalseFlags(outcome, input.findings);
    if (onLabelled(mode)) return labelledFalseFlags(outcome, claims);
    return doerFalseFlags(outcome, claims, input.doerClaims.get(outcome.designId) ?? []);
  });
  return {
    falseFlags: all.flatMap((entry) => entry.falseFlags),
    unlabelled: all.reduce((sum, entry) => sum + entry.unlabelled, 0),
  };
}

function flaggedOf(outcome: RanOutcome, kind: CheckedItem['kind']): CheckedItem[] {
  return outcome.result.items.filter((item) => item.kind === kind && item.verdict === 'flagged');
}

function falseFlagOf(outcome: RanOutcome, item: CheckedItem): FalseFlag {
  return {
    designId: outcome.designId,
    kind: item.kind,
    id: item.id,
    ...(item.detail !== undefined && { detail: item.detail }),
  };
}

// An obligation flagged that no finding on the design names.
function obligationFalseFlags(
  outcome: RanOutcome,
  findings: readonly CorpusFinding[],
): { falseFlags: FalseFlag[]; unlabelled: number } {
  const named = new Set(
    findings
      .filter((finding) => finding.designId === outcome.designId)
      .flatMap((finding) => (finding.obligation == null ? [] : [finding.obligation])),
  );
  return {
    falseFlags: flaggedOf(outcome, 'obligation')
      .filter((item) => !named.has(item.id))
      .map((item) => falseFlagOf(outcome, item)),
    unlabelled: 0,
  };
}

// A claim labelled true, flagged.
function labelledFalseFlags(
  outcome: RanOutcome,
  claims: readonly LabelledClaim[],
): { falseFlags: FalseFlag[]; unlabelled: number } {
  const correct = new Set(claims.filter((claim) => claim.label).map((claim) => claim.id));
  return {
    falseFlags: flaggedOf(outcome, 'claim')
      .filter((item) => correct.has(item.id))
      .map((item) => falseFlagOf(outcome, item)),
    unlabelled: 0,
  };
}

// A doer claim flagged that matches a claim labelled true; one matching none is unlabelled.
function doerFalseFlags(
  outcome: RanOutcome,
  claims: readonly LabelledClaim[],
  doerClaims: readonly BenchClaim[],
): { falseFlags: FalseFlag[]; unlabelled: number } {
  const doer = new Map(doerClaims.map((claim) => [claim.id, claim]));
  const falseFlags: FalseFlag[] = [];
  let unlabelled = 0;
  for (const item of flaggedOf(outcome, 'claim')) {
    const claim = doer.get(item.id);
    if (claim === undefined) continue;
    const matches = claims.filter((other) => sameSubject(claim, other));
    if (matches.length === 0) unlabelled += 1;
    else if (matches.some((other) => other.label)) falseFlags.push(falseFlagOf(outcome, item));
  }
  return { falseFlags, unlabelled };
}

function basisOf(mode: BenchMode): RunScore['falseFlagBasis'] {
  if (mode === 'delivered') return 'obligations_no_finding_names';
  return onLabelled(mode) ? 'labelled_correct_claims' : 'doer_claims_matching_labelled_correct';
}

// A mode run on the labelled claims of 0.2.
function onLabelled(mode: BenchMode): boolean {
  return mode === 'labelled' || mode === 'read_all';
}

function usageOf(ran: readonly RanOutcome[]): CheckUsage | null {
  const usages = ran.flatMap((outcome) =>
    outcome.result.usage === null ? [] : [outcome.result.usage],
  );
  if (usages.length === 0) return null;
  const costs = usages.flatMap((usage) => (usage.costUsd === null ? [] : [usage.costUsd]));
  return {
    inputTokens: usages.reduce((sum, usage) => sum + usage.inputTokens, 0),
    outputTokens: usages.reduce((sum, usage) => sum + usage.outputTokens, 0),
    costUsd: costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0),
    calls: usages.reduce((sum, usage) => sum + usage.calls, 0),
  };
}

function emptyByClass(): Record<FindingClass, { caught: number; of: number }> {
  return Object.fromEntries(
    FINDING_CLASSES.map((findingClass) => [findingClass, { caught: 0, of: 0 }]),
  ) as Record<FindingClass, { caught: number; of: number }>;
}

// ── across runs ──────────────────────────────────────────────────────────────

// Every item a design was judged on in at least two runs, with its call in each run.
interface ComparedItem {
  designId: string;
  kind: CheckedItem['kind'];
  id: string;
  calls: string[];
}

function comparedItems(records: readonly RunRecord[]): ComparedItem[] {
  const byDesign = new Map<string, Map<string, CheckedItem>[]>();
  for (const record of records) {
    for (const outcome of record.designs) {
      if (!outcome.ok) continue;
      const items = new Map(
        outcome.result.items.map((item) => [`${item.kind}\u0000${item.id}`, item]),
      );
      byDesign.set(outcome.designId, [...(byDesign.get(outcome.designId) ?? []), items]);
    }
  }
  const compared: ComparedItem[] = [];
  for (const [designId, runs] of byDesign) {
    if (runs.length < 2) continue;
    const keys = new Set(runs.flatMap((run) => [...run.keys()]));
    for (const key of keys) {
      const calls = runs.map((run) => {
        const item = run.get(key);
        return item === undefined ? 'absent' : (item.call ?? item.verdict);
      });
      const [kind, id] = key.split('\u0000') as [CheckedItem['kind'], string];
      compared.push({ designId, kind, id, calls });
    }
  }
  return compared;
}

const flipped = (item: ComparedItem): boolean => new Set(item.calls).size > 1;

/** The flip rate of one mode's runs (see the head comment). */
export function flipsOf(mode: BenchMode, records: readonly RunRecord[]): FlipScore {
  const compared = comparedItems(records);
  const flippedItems = compared.filter((item) => flipped(item));
  return {
    mode,
    runs: records.length,
    items: compared.length,
    flipped: flippedItems.length,
    rate: compared.length === 0 ? null : flippedItems.length / compared.length,
    flippedItems,
  };
}

interface KindCounts {
  trueFlagged: number;
  falseFlagged: number;
  notChecked: number;
}

// One run's flagged and unjudged labelled claims, by kind.
function kindCountsOf(
  record: RunRecord,
  claimOf: ReadonlyMap<string, LabelledClaim>,
): Map<string, KindCounts> {
  const counts = new Map<string, KindCounts>();
  const judged = record.designs
    .filter((outcome): outcome is RanOutcome => outcome.ok)
    .flatMap((outcome) =>
      outcome.result.items.flatMap((item) => {
        const claim =
          item.kind === 'claim' ? claimOf.get(`${outcome.designId}\u0000${item.id}`) : undefined;
        return claim === undefined ? [] : [{ claim, verdict: item.verdict }];
      }),
    );
  for (const { claim, verdict } of judged) {
    const count = counts.get(claim.kind) ?? { trueFlagged: 0, falseFlagged: 0, notChecked: 0 };
    countVerdict(count, claim.label, verdict);
    counts.set(claim.kind, count);
  }
  return counts;
}

function countVerdict(count: KindCounts, label: boolean, verdict: CheckedItem['verdict']): void {
  if (verdict === 'not_checked') count.notChecked += 1;
  else if (verdict === 'flagged' && label) count.trueFlagged += 1;
  else if (verdict === 'flagged') count.falseFlagged += 1;
}

/** Each claim kind's score over one labelled mode's runs (see the head comment). */
export function kindsOf(
  records: readonly RunRecord[],
  designs: readonly LoadedDesign[],
): KindScore[] {
  const claimOf = new Map(
    designs.flatMap((design) =>
      design.claims.map((claim) => [`${design.id}\u0000${claim.id}`, claim] as const),
    ),
  );
  const ran = new Set(
    records.flatMap((record) =>
      record.designs.flatMap((outcome) => (outcome.ok ? [outcome.designId] : [])),
    ),
  );
  const claims = designs.filter((design) => ran.has(design.id)).flatMap((design) => design.claims);
  const perRun = records.map((record) => kindCountsOf(record, claimOf));
  const compared = comparedItems(records).flatMap((item) => {
    const claim =
      item.kind === 'claim' ? claimOf.get(`${item.designId}\u0000${item.id}`) : undefined;
    return claim === undefined ? [] : [{ kind: claim.kind, flipped: flipped(item) }];
  });
  return CLAIM_KINDS.flatMap((kind): KindScore[] => {
    const ofKind = claims.filter((claim) => claim.kind === kind);
    if (ofKind.length === 0) return [];
    const runs = perRun.map((counts) => counts.get(kind));
    const judged = compared.filter((item) => item.kind === kind);
    const flips = judged.filter((item) => item.flipped).length;
    return [
      {
        kind,
        claims: ofKind.length,
        labelledTrue: ofKind.filter((claim) => claim.label).length,
        labelledFalse: ofKind.filter((claim) => !claim.label).length,
        trueFlagged: range(runs.map((count) => count?.trueFlagged ?? 0)),
        falseFlagged: range(runs.map((count) => count?.falseFlagged ?? 0)),
        notChecked: range(runs.map((count) => count?.notChecked ?? 0)),
        flip: {
          items: judged.length,
          flipped: flips,
          rate: judged.length === 0 ? null : flips / judged.length,
        },
      },
    ];
  });
}

function range(values: readonly number[]): { min: number; max: number } {
  return {
    min: values.length === 0 ? 0 : Math.min(...values),
    max: values.length === 0 ? 0 : Math.max(...values),
  };
}

function summarise(
  mode: BenchMode,
  runs: readonly RunScore[],
  flip: FlipScore,
  kinds: KindScore[] | null,
): ModeSummary {
  const caught = runs.map((run) => run.caught);
  const byClass = Object.fromEntries(
    FINDING_CLASSES.map((findingClass) => [
      findingClass,
      {
        // eslint-disable-next-line security/detect-object-injection -- a key of the closed FINDING_CLASSES list
        ...range(runs.map((run) => run.byClass[findingClass].caught)),
        // eslint-disable-next-line security/detect-object-injection -- a key of the closed FINDING_CLASSES list
        of: runs[0]?.byClass[findingClass].of ?? 0,
      },
    ]),
  ) as ModeSummary['byClass'];
  const statuses = Object.fromEntries(
    // eslint-disable-next-line security/detect-object-injection -- a key of the closed FINDING_STATUSES list
    FINDING_STATUSES.map((status) => [status, range(runs.map((run) => run.statuses[status]))]),
  ) as ModeSummary['statuses'];
  const designRuns = runs.reduce((sum, run) => sum + run.designsRun, 0);
  const usages = runs.flatMap((run) => (run.usage === null ? [] : [run.usage]));
  const tokens = usages.reduce((sum, usage) => sum + usage.inputTokens + usage.outputTokens, 0);
  const costs = usages.flatMap((usage) => (usage.costUsd === null ? [] : [usage.costUsd]));
  return {
    mode,
    caught: {
      ...range(caught),
      mean: caught.length === 0 ? 0 : caught.reduce((sum, value) => sum + value, 0) / caught.length,
      total: runs[0]?.total ?? 0,
    },
    byClass,
    statuses,
    falseFlags: {
      ...range(runs.map((run) => run.falseFlags.length)),
      basis: basisOf(mode),
    },
    labelledCorrect: runs[0]?.labelledCorrect ?? null,
    perDesign: {
      tokens: usages.length === 0 || designRuns === 0 ? null : tokens / designRuns,
      costUsd:
        costs.length === 0 || designRuns === 0
          ? null
          : costs.reduce((sum, cost) => sum + cost, 0) / designRuns,
      wallMs: designRuns === 0 ? null : runs.reduce((sum, run) => sum + run.wallMs, 0) / designRuns,
    },
    flip,
    kinds,
  };
}
