// A doer's revise run (obligation-list-review-and-scoped-revision 3.1, 3.2): whether this run
// fixes a failed review round on top of its previous delivery, and that delivery — the base its
// edits merge onto (`ReviseBase`, `revise-base.ts`). Read the same way by the engine (the gate
// context's `revise`) and by the context gatherer (the doer's "Your previous work" section), so
// the base the prompt names is the base the merge holds the envelope to.
//
// A run is a revise when its own record carries a failed list (`inputData.failedList`, Phase 2)
// AND the gate holds a previous accepted delivery of this doer: the latest one, in finish order
// (`gateDeliveriesOf` — a superseded record and the run itself are left out). The first run of a
// gate, a redo's first run and a run with no prior delivery are not revises. At a
// change-request-scope gate whose deliveries hold none of this doer yet — the final review's
// developer (final-review-sends-fixes-to-developer 2.2) — the base is its latest accepted delivery
// of any phase on the change request, `basePhaseId` kept: the caller hands those in
// (`ProtocolRunState.reviseDeliveries`, `history.ts`).
//
// PURE: the records and deliveries are handed in. Reads only the thread-free delivery reader
// (`deliveries.ts`).

import type { Claim, ClaimVerdict, DocumentConformance } from '@rogo/api-schemas';
import { isRecord, oneLine } from '@rogo/api-schemas/primitives';
import { payloadDigest } from '../../../shared/core/domain/content-digest.js';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import { withChallengeVerdicts } from '../structured-contract/claim-challenges.js';
import {
  deliveredClaimVerdicts,
  parseValidationRecord,
} from '../structured-contract/validation-record.js';
import type { DoerProtocolAdapter } from './adapter.js';
import { partMatches } from './adapter.js';
import type { GateDelivery, GateRecord } from './deliveries.js';
import type { FailedEntry } from './failed-list.js';
import { failedEntryIds } from './failed-list.js';
import type { ReviseBase } from './revise-base.js';
import type { ReviseDirection } from './revise-direction.js';

export interface ReviseRunInput {
  // The run's activity type — the doer whose previous delivery is the base.
  activityType: string;
  // The run's own record id: its failed list is read off it when `failedList` is not handed in.
  activityRecordId: string | null;
  // The change request's records, the run's own among them.
  records: readonly (Pick<GateRecord, 'id' | 'inputData'> &
    Partial<Pick<GateRecord, 'outputData'>>)[];
  // What the base is read from, in finish order: `ProtocolRunState.reviseDeliveries` — the gate's
  // deliveries before this run (`gateDeliveriesOf`), or at a change-request-scope gate that holds
  // none of this doer, the change request's (`doerDeliveriesOf`).
  deliveries: readonly Pick<GateDelivery, 'record' | 'payload' | 'entry'>[];
  // The failed list when the caller already holds it (the execute input's); else the record's.
  failedList?: readonly FailedEntry[];
}

/** The run's revise base, or undefined when it is not a revise. */
export function reviseBaseOf(input: ReviseRunInput): ReviseBase | undefined {
  const failedList = input.failedList ?? failedListOfRecord(input.records, input.activityRecordId);
  if (failedList.length === 0) return undefined;
  const at = input.deliveries.findLastIndex(
    (delivery) =>
      delivery.entry.side === 'doer' && delivery.record.activityType === input.activityType,
  );
  const base = input.deliveries.at(at);
  if (at === -1 || base === undefined) return undefined;
  const revise = reviseBaseFromDelivery(base.record, base.payload, failedList);
  return withReviewersChallenges(revise, input.activityType, input.deliveries.slice(at + 1));
}

// The base's validation record with what its reviewers' claim challenges moved (verified-review-
// cycle 3.5, `withChallengeVerdicts`): a claim a reviewer's challenge refuted is the claim's
// standing verdict for the revise, which is told it as it is told any refuted claim.
function withReviewersChallenges(
  revise: ReviseBase,
  producer: string,
  after: readonly Pick<GateDelivery, 'record' | 'entry'>[],
): ReviseBase {
  if (revise.baseValidationRecord === undefined) return revise;
  const reviews = after
    .filter((delivery) => delivery.entry.side === 'reviewer')
    .map((delivery) => ({
      recordId: delivery.record.id,
      outputData: delivery.record.outputData ?? null,
      at: isoOf(delivery.record.completedAt ?? delivery.record.createdAt),
    }));
  if (reviews.length === 0) return revise;
  const folded = withChallengeVerdicts(revise.baseValidationRecord, producer, reviews);
  return folded === revise.baseValidationRecord
    ? revise
    : { ...revise, baseValidationRecord: folded };
}

function isoOf(when: Date | string | null | undefined): string {
  if (when instanceof Date) return when.toISOString();
  return typeof when === 'string' ? when : new Date(0).toISOString();
}

/** Build one base from an already validated exact delivery; shared by ordinary and correction runs. */
export function reviseBaseFromDelivery(
  record: GateRecord,
  payload: unknown,
  failedList: readonly FailedEntry[],
): ReviseBase {
  const delivery = readDoerDelivery(record.outputData ?? {});
  // As stored: a legacy record may hold it as null.
  const validation: unknown = delivery.run.validationRecord;
  const tree = delivery.delivered.deliveredTree;
  const parameters = baseParametersOf(record.inputData, delivery.forWorkflow.toldParameters);
  return {
    baseRecordId: record.id,
    ...(record.phaseId !== undefined && { basePhaseId: record.phaseId }),
    // Saved compared with saved (plan-review-on-the-shared-doer-reviewer-base 3.3): the doer's own
    // fingerprint of its payload, computed from the payload only for a record written before it.
    baseDigest: delivery.delivered.payloadDigest ?? payloadDigest(payload),
    basePayload: payload,
    failedList: [...failedList],
    ...(validation !== undefined && validation !== null && { baseValidationRecord: validation }),
    ...(tree !== null && { baseTree: tree }),
    ...(parameters !== null && { baseParameters: parameters }),
  };
}

// The parameters the base was told: its record's own (the gate's `cycle` left out — it is the
// base's round, not this run's), under what its output stamped as told. Null when neither holds
// any.
function baseParametersOf(
  inputData: Readonly<Record<string, unknown>> | null,
  told: unknown,
): Record<string, unknown> | null {
  const recorded = objectOf(inputData === null ? undefined : fieldOf(inputData, 'parameters'));
  const stamped = objectOf(told);
  const merged = Object.fromEntries(
    Object.entries({ ...recorded, ...stamped }).filter(([key]) => key !== 'cycle'),
  );
  return Object.keys(merged).length === 0 ? null : merged;
}

function objectOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function fieldOf(record: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.getOwnPropertyDescriptor(record, key)?.value as unknown;
}

/** The failed list a run's own record carries (`inputData.failedList`); `[]` when none. */
export function failedListOfRecord(
  records: readonly Pick<GateRecord, 'id' | 'inputData'>[],
  activityRecordId: string | null,
): FailedEntry[] {
  if (activityRecordId === null) return [];
  const own = records.find((record) => record.id === activityRecordId);
  return failedListIn(own?.inputData ?? null);
}

/** The failed list an `inputData` carries; `[]` when none. */
export function failedListIn(inputData: Readonly<Record<string, unknown>> | null): FailedEntry[] {
  const list = inputData?.['failedList'];
  if (!Array.isArray(list)) return [];
  return list.filter(
    (entry): entry is FailedEntry =>
      typeof entry === 'object' &&
      entry !== null &&
      (['reviewer', 'verifier', 'person'].includes(
        String((entry as { source?: unknown }).source),
      ) ||
        isPlanFailure(entry)),
  );
}

function isPlanFailure(value: unknown): value is Extract<FailedEntry, { source: 'plan' }> {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  const fields = new Map(Object.entries(entry));
  return (
    entry['source'] === 'plan' &&
    ['phaseId', 'stepId', 'deliveryRecordId', 'reason'].every(
      (key) => typeof fields.get(key) === 'string' && fields.get(key) !== '',
    ) &&
    Array.isArray(entry['files']) &&
    entry['files'].every((file) => typeof file === 'string')
  );
}

function code(text: string): string {
  return `\`${text}\``;
}

function codes(texts: readonly string[]): string {
  return texts.map((text) => code(text)).join(', ');
}

// ── the parts a failed list names ────────────────────────────────────────────

// What a failed list bounds a revise to: the part patterns its entries name (`work`, in the
// adapter's `whatChanged` vocabulary, a trailing `*` a prefix — `partMatches`), and the
// obligations a reviewer disputed, whose answers the revise may change (`obligations`).
export interface FailedBounds {
  work: string[];
  obligations: Set<string>;
}

/**
 * What the failed entries permit a revise to change — the ONE reading of a failed list's bounds,
 * for the scope rule (`revise-scope-rule.ts`) and the revise prompt (`partsInBounds`) alike: a
 * reviewer's finding's target part, a reviewer's or a person's anchor and the locator of the
 * doer's own base answer to a disputed obligation, through the adapter's `partsAt` (against the
 * base the anchors were written on), and a verifier's files. `work` is `[]` when no entry carries
 * a bound.
 */
export function failedBoundsOf<TPayload>(
  adapter: Pick<DoerProtocolAdapter<TPayload, unknown>, 'partsAt' | 'plannedStepParts'>,
  failedList: readonly FailedEntry[],
  base: TPayload,
  baseAnswers: readonly DocumentConformance[],
): FailedBounds {
  const at = (anchor: string | null): string[] =>
    anchor === null || anchor.trim() === '' ? [] : (adapter.partsAt?.(anchor, base) ?? []);
  const obligations = new Set<string>();
  const work = failedList.flatMap((entry): string[] => {
    switch (entry.source) {
      case 'plan': {
        return [...entry.files, ...(adapter.plannedStepParts?.(entry.stepId, base) ?? [])];
      }
      case 'reviewer': {
        if (entry.obligationId !== null) obligations.add(entry.obligationId);
        // The part its finding targets (verified-review-cycle 5.2) is already in the doer's part
        // vocabulary; the anchor and the answer's locator are read through `partsAt`.
        return [
          ...(entry.target === undefined ? [] : [entry.target]),
          ...at(entry.anchor),
          ...(entry.origin?.protocol === 2 ? (entry.files ?? []).flatMap((file) => at(file)) : []),
          ...(entry.obligationId === null
            ? []
            : at(answerLocatorOf(baseAnswers, entry.obligationId))),
        ];
      }
      case 'verifier': {
        return [...entry.files];
      }
      case 'person': {
        return at(entry.anchor);
      }
      default: {
        return entry satisfies never;
      }
    }
  });
  return { work: [...new Set(work)], obligations };
}

/**
 * The base's parts the failed entries name (`failedBoundsOf`), each pattern expanded against the
 * base's parts (`component *` → every component): what the revise prompt lists as in bounds;
 * `[]` when no entry carries a bound.
 */
export function partsInBounds<TPayload>(
  adapter: Pick<DoerProtocolAdapter<TPayload, unknown>, 'partsAt' | 'partsOf' | 'plannedStepParts'>,
  revise: Pick<ReviseBase, 'basePayload' | 'failedList'>,
  answersOf?: (payload: TPayload) => readonly DocumentConformance[],
): string[] {
  const base = revise.basePayload as TPayload;
  const { work } = failedBoundsOf(adapter, revise.failedList, base, answersOf?.(base) ?? []);
  const parts = adapter.partsOf?.(base) ?? [];
  const expanded = work.flatMap((pattern) =>
    pattern.endsWith('*') ? parts.filter((part) => partMatches(part, [pattern])) : [pattern],
  );
  return [...new Set(expanded)];
}

// The locator of the doer's own answer to an obligation (`<documentId>#<n>`): the item's, else
// its row's; null when it gave none.
function answerLocatorOf(
  answers: readonly DocumentConformance[],
  obligationId: string,
): string | null {
  const cut = obligationId.lastIndexOf('#');
  const document = cut === -1 ? obligationId : obligationId.slice(0, cut);
  const n = cut === -1 ? Number.NaN : Number.parseInt(obligationId.slice(cut + 1), 10);
  const row = answers.find((candidate) => candidate.documentId === document);
  if (row === undefined) return null;
  const item = (row.items ?? []).find((candidate) => candidate.n === n);
  const locator = item?.locator ?? row.locator;
  return locator === undefined || locator.trim() === '' ? null : locator;
}

// ── the doer's prompt section ────────────────────────────────────────────────

export interface ReviseBriefInput<TPayload> {
  revise: ReviseBase;
  adapter: Pick<
    DoerProtocolAdapter<TPayload, unknown>,
    | 'partsAt'
    | 'partsOf'
    | 'apply'
    | 'partValue'
    | 'plannedStepParts'
    | 'claimsOf'
    | 'reviseDirection'
    | 'workFromTree'
  >;
  // The submit tool by the name the model calls it.
  submitTool: string;
  // The base delivery's documents, as its record stamped them (repo-relative paths).
  documents: readonly string[];
  answersOf?: (payload: TPayload) => readonly DocumentConformance[];
}

// The most characters the in-bounds parts' current values take in the section.
const CURRENT_VALUES_MAX_CHARS = 24_000;

/**
 * The doer's "Your previous work" section on a revise (3.1): checkpoint N — the delivery the last
 * round judged (verified-review-cycle 5.3) — where it is, that the revise fixes the failed list on
 * top of it and does not redesign, and — for a doer whose adapter can `apply` edits — how to
 * submit the edits: the base, the parts, the failed entry ids, the parts in bounds, the claims it
 * states with their standing verdicts, and the in-bounds parts' current values. With the failed
 * list (each finding's target and `toHold`), that is all the revise is told of the rounds before
 * (`reviseRunHistory`). A doer that cannot yet submit edits is told to resubmit its whole payload,
 * changing only what the failed list names.
 */
export function renderReviseBrief<TPayload>(input: ReviseBriefInput<TPayload>): string {
  const { revise, adapter } = input;
  const base = revise.basePayload as TPayload;
  const ids = failedEntryIds(revise.failedList);
  const inBounds = partsInBounds(adapter, revise, input.answersOf);
  const answersFindings = revise.failedList.some(
    (entry) => entry.source === 'reviewer' && entry.origin?.protocol === 2,
  );
  const direction = adapter.reviseDirection;
  const lines = [
    answersFindings
      ? '## Your previous work (base for your responses)'
      : '## Your previous work (fix on top of it)',
    '',
    `This run revises your previous delivery — record \`${revise.baseRecordId}\`, the checkpoint the last review round judged — which that round sent back on the entries under "Failed list". ` +
      baseAsk(answersFindings, direction),
  ];
  if (input.documents.length > 0) {
    lines.push(
      '',
      'Its documents are on this branch, as you delivered them:',
      ...input.documents.map((doc) => `- ${code(doc)}`),
    );
  }
  if (!answersFindings) lines.push('', `Failed entry ids, in the list's order: ${codes(ids)}.`);
  if (adapter.workFromTree === true) {
    lines.push(...treeReviseLines(input, answersFindings, inBounds));
    return lines.join('\n');
  }
  if (answersFindings) {
    lines.push(
      '',
      'Answer every open reviewer finding exactly once in `responses` using its exact id. Use `fixed` with changed `parts`, matching `fixes` links and proof; `disputed` with counterevidence in `proof`; or `blocked` with the specific missing decision, dependency or access in `proof`. Only the reviewer can close findings. For a no-edit answer send the same base with `edits: []` and `fixes: []`. Do not invent a change.',
    );
  }
  if (revise.failedList.some((entry) => entry.source === 'plan'))
    lines.push(
      '',
      'Complete the blocked planned steps within their declared files. Report every planned step’s final status in the envelope’s `steps` field; a `step <id>` scope bound is not an `edits` part. Every planned step is still required, including unchanged steps.',
    );
  const parts = adapter.partsOf?.(base) ?? [];
  const claims = claimVerdictLines(adapter, revise);
  if (adapter.apply === undefined || (parts.length === 0 && !answersFindings)) {
    lines.push(
      '',
      `Submit with \`${input.submitTool}\` as before — the whole payload — changing only what the failed entries need.`,
      ...claims,
    );
    return lines.join('\n');
  }
  lines.push(
    '',
    `Submit the revise as \`${input.submitTool}\` with:`,
    `- \`base\`: \`${JSON.stringify({ recordId: revise.baseRecordId, digest: revise.baseDigest })}\` — exactly this; a stale base is refused.`,
    '- `edits`: each part you change, by its name below — `replace` (its whole new value), `insert` (a new part, `after` an existing one), `delete`, or `order` (a list’s parts in their new order). A value has the shape that part has in the full payload schema.',
    '- `fixes`: one row for EVERY part you change, in bounds or not — `{ part, entries: [<failed entry ids>], reason }`: the failed entries that change fixes and why. A change with no row naming a failed entry is refused.',
    '- your answers: only the rows you change; every other answer carries over from your previous work.',
    'Every submit in this run carries every edit you make: each one is merged onto this same base, never onto your last submit.',
  );
  if (inBounds.length > 0) {
    lines.push(
      '',
      direction === undefined
        ? `Parts the failed entries name (in bounds): ${codes(inBounds)}. ` +
            'A part outside them changes only when a fix needs it, and its `fixes` row says why — it is then marked changed and shown to your reviewer, who reviews it, and the obligations citing it are owed again.'
        : `Parts the failed entries cite: ${codes(inBounds)}. ${direction.citedLocations} ` +
            'A part you change outside them has its `fixes` row like any other — it is marked changed and shown to your reviewer, who reviews it, and the obligations citing it are owed again.',
    );
  }
  lines.push('', `Parts of your previous work: ${codes(parts)}.`);
  // A bound on a part the base does not hold (a final-review fix bounded by a file an earlier
  // phase delivered — final-review-sends-fixes-to-developer 2.2): it is added, not replaced.
  const absent = inBounds.filter((part) => !parts.includes(part) && !part.startsWith('step '));
  if (absent.length > 0) {
    lines.push(
      '',
      `In bounds but not a part of that delivery: ${codes(absent)}. Add each one you change as a new part with \`insert\` — its current content is in the work tree.`,
    );
  }
  lines.push(...claims);
  const values = currentValues(
    adapter,
    base,
    inBounds.filter((part) => parts.includes(part)),
  );
  if (values.length > 0) lines.push('', '### The parts in bounds, as they are now', '', ...values);
  return lines.join('\n');
}

// How a doer whose work is read from the tree submits its revise: answers, never edits.
function treeReviseLines<TPayload>(
  input: ReviseBriefInput<TPayload>,
  answersFindings: boolean,
  inBounds: readonly string[],
): string[] {
  const { revise, adapter } = input;
  const lines: string[] = [];
  if (answersFindings) {
    lines.push(
      '',
      'Answer every open reviewer finding exactly once in `responses` using its exact id: `fixed` with proof — what you changed and how it resolves the finding — `disputed` with counterevidence, or `blocked` with the specific missing decision, dependency or access. One fix may answer several findings. Only the reviewer can close findings. Do not invent a change.',
    );
  }
  if (revise.failedList.some((entry) => entry.source === 'plan'))
    lines.push(
      '',
      'Complete the blocked planned steps within their declared files. Send `steps` only for a step whose status changes; the statuses you delivered carry over.',
    );
  lines.push(
    '',
    `Fix the code in the work tree, then submit \`${input.submitTool}\` with:`,
    `- \`base\`: \`${JSON.stringify({ recordId: revise.baseRecordId, digest: revise.baseDigest })}\` — exactly this; a stale base is refused.`,
    ...(answersFindings ? ['- `responses`: one answer per open finding.'] : []),
    '- your report: only what changes — a step whose status changes, the answer rows you change, `summary` when what the phase does changed.',
    'Your changes are read from the work tree against this delivery: send no file list and no per-file reasons. Every submit in this run is merged onto this same base, never onto your last submit.',
  );
  if (inBounds.length > 0) {
    lines.push(
      '',
      `Locations the failed entries cite: ${codes(inBounds)}. ${adapter.reviseDirection?.citedLocations ?? ''} ` +
        'A file you change outside them is shown to your reviewer as changed, and the obligations citing it are owed again.',
    );
  }
  lines.push(...claimVerdictLines(adapter, revise));
  return lines;
}

// What a revise is asked to do with its base: the doer's own direction where it declares one.
function baseAsk(answersFindings: boolean, direction: ReviseDirection | undefined): string {
  if (direction !== undefined) {
    return answersFindings
      ? `Answer every finding on top of that delivery. ${direction.direction} ${direction.answers}`
      : `It is your work: fix every failed entry on top of it. ${direction.direction}`;
  }
  return answersFindings
    ? 'Answer every finding on top of that delivery. Preserve what is not in scope.'
    : 'It is your work: fix every failed entry on top of it. Do not redesign — what the failed list does not name stands as it is.';
}

// The most characters one claim's statement or verdict reason takes on its line, and the most
// evidence spans a refutation shows.
const CLAIM_TEXT_MAX = 200;
const REFUTATION_SPANS_SHOWN = 2;

// Checkpoint N's claims (verified-review-cycle 5.3): each claim the base states, with its standing
// verdict — the verifier's, or the one a reviewer's challenge moved it to (`withReviewersChallenges`)
// — read off the base's validation record as the delivery stamps it (`deliveredClaimVerdicts`: a
// claim no verdict stands on is `undeterminable`). `[]` for a doer that states no claim.
function claimVerdictLines<TPayload>(
  adapter: Pick<DoerProtocolAdapter<TPayload, unknown>, 'claimsOf'>,
  revise: Pick<ReviseBase, 'basePayload' | 'baseValidationRecord'>,
): string[] {
  const claims = adapter.claimsOf?.(revise.basePayload as TPayload) ?? [];
  if (claims.length === 0) return [];
  const verdicts = new Map(
    deliveredClaimVerdicts(parseValidationRecord(revise.baseValidationRecord), claims).map(
      (verdict) => [verdict.claimId, verdict],
    ),
  );
  return [
    '',
    '### The claims of your previous work, with their verdicts',
    '',
    'A `holds` claim stands. A `refuted` one is wrong as stated: fix the claim or the text resting on it. An `undeterminable` one was not settled.',
    '',
    ...claims.flatMap((claim) => claimLines(claim, verdicts.get(claim.id))),
  ];
}

// One claim's line — its id, kind and subject, its verdict and why, its statement — and, for a
// refutation, the evidence it rests on.
function claimLines(claim: Claim, verdict: ClaimVerdict | undefined): string[] {
  const value = verdict?.verdict ?? 'undeterminable';
  const subject =
    claim.subject.symbol === undefined
      ? code(claim.subject.path)
      : `${code(claim.subject.path)} ${code(claim.subject.symbol)}`;
  const why =
    verdict?.reason === undefined || value === 'holds'
      ? ''
      : ` — ${oneLine(verdict.reason, CLAIM_TEXT_MAX)}`;
  const line = `- ${code(claim.id)} (${claim.kind}, ${subject}): **${value}**${why} — ${oneLine(claim.statement, CLAIM_TEXT_MAX)}`;
  if (value !== 'refuted') return [line];
  return [
    line,
    ...(verdict?.evidence ?? []).slice(0, REFUTATION_SPANS_SHOWN).map((span) => {
      const at = span.line === undefined ? span.path : `${span.path}:${String(span.line)}`;
      const found = span.found ?? span.text;
      return found === undefined
        ? `  - ${code(at)}`
        : `  - ${code(at)}: ${oneLine(found, CLAIM_TEXT_MAX)}`;
    }),
  ];
}

// ── what a revise is told of the rounds before ───────────────────────────────

// The history section of a revise run (verified-review-cycle 5.3, principle 3): in place of the
// gate's round-by-round history, which the revise is not given.
export const REVISE_HISTORY_TEXT =
  '## CR history\n\n' +
  'This run is a revise. What it is given of the rounds before is the checkpoint the last round ' +
  'judged — your previous work, under "Your previous work" — and the findings that round sent ' +
  'back on it, under "Failed list". The earlier rounds are settled: they are not shown, and they ' +
  'are not the ask.';

// The tag the gate puts on every review comment it hands a doer: `[cycle <n>][<validator>] …`.
const COMMENT_CYCLE_TAG = /^\[cycle (\d{1,6})\]/;

/**
 * What a revise run is told of the gate's history (verified-review-cycle 5.3): the gate history's
 * earlier rounds give way to `REVISE_HISTORY_TEXT`; its "Now" blocks (`now`, the gate history's
 * `renderNowBlocks` — checkpoint N's tree, read from git: the files uncommitted in the phase, the
 * producer's documents since its last delivery) stay after it, since they are the work the revise
 * edits. Of the review comments only the latest round's stay (`reviewCommentsFromCycle`: the
 * newest cycle a comment is tagged with; null when none is tagged, and then every comment stays)
 * — those are checkpoint N's findings, beside its failed list. The comments themselves are left
 * whole on the context: a person's ticket reads them.
 */
export function reviseRunHistory(
  reviewComments: readonly string[],
  now?: string,
): {
  history: string;
  reviewCommentsFromCycle: number | null;
} {
  const cycles = reviewComments.flatMap((line) => {
    const cycle = COMMENT_CYCLE_TAG.exec(line)?.[1];
    return cycle === undefined ? [] : [Number.parseInt(cycle, 10)];
  });
  return {
    history:
      now === undefined || now.trim() === ''
        ? REVISE_HISTORY_TEXT
        : `${REVISE_HISTORY_TEXT}\n\n${now}`,
    reviewCommentsFromCycle: cycles.length === 0 ? null : Math.max(...cycles),
  };
}

/** A panel member proposes a complete member result; only its consolidator owns the scoped merge. */
export function renderCorrectionMemberBrief<TPayload>(input: ReviseBriefInput<TPayload>): string {
  const parts = partsInBounds(input.adapter, input.revise, input.answersOf);
  return [
    '## Design correction (panel member context)',
    '',
    `The accepted consolidated base is record ${code(input.revise.baseRecordId)}, digest ${code(input.revise.baseDigest)}.`,
    'Address the target findings below while preserving the rest of the accepted design. Submit your complete member proposal with the normal member contract; the consolidator alone submits a scoped revise envelope against this base.',
    '',
    '### Target findings',
    '',
    JSON.stringify(input.revise.failedList, null, 2),
    '',
    `Parts named by the findings: ${codes(parts)}.`,
    ...currentValues(input.adapter, input.revise.basePayload as TPayload, parts),
  ].join('\n');
}

// Each in-bounds part's value in the base, as the adapter reads it (`partValue`), within the
// section's size.
function currentValues<TPayload>(
  adapter: Pick<DoerProtocolAdapter<TPayload, unknown>, 'partValue'>,
  base: TPayload,
  parts: readonly string[],
): string[] {
  const read = adapter.partValue;
  if (read === undefined) return [];
  const out: string[] = [];
  let budget = CURRENT_VALUES_MAX_CHARS;
  for (const part of parts) {
    const value = read(base, part);
    if (value === undefined) continue;
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    if (text.length > budget) {
      out.push(`\`${part}\`: not shown here (too long) — read it in the documents above.`, '');
      continue;
    }
    budget -= text.length;
    // Four backticks: a value may hold a fenced block of its own.
    out.push(
      `\`${part}\`:`,
      '',
      typeof value === 'string' ? '````markdown' : '````json',
      text,
      '````',
      '',
    );
  }
  return out;
}
