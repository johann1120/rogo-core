// The legacy layouts of a level record, read here and only here (plan-review-on-the-shared-doer-
// reviewer-base 2.3). A record written before the delivery layout is flat: the contract's
// `toOutput` keys, the obligation step's, the engine's and the executor's side by side
// (inventory §1). `deliveryLayoutOf` moves such a record into the delivery layout, part by part;
// `flatLegacyView` moves a delivery-layout record back, for the one reader that renders the flat
// layout byte for byte (the prompt renderer, inventory §5.8).
//
// The moves, by legacy key (inventory §2–§4):
//
//   payload ?? submitted ?? (code_change: { fileChanges }) ?? {}   → payload (a doer)
//   payload ?? structuredVerdict ?? submitted ?? {}                → payload (a reviewer); the
//                                                                    `structuredVerdict` copy goes
//   documents, deliveredTree, a pair's delivered fields            → delivered
//   assuranceLevel, assuranceLevelPinned, oneWayDoor, depth,
//     needsDesignChange, toldParameters; `phases.length`           → forWorkflow (plannerPhaseCount)
//   degraded, panel, validation, validationRecord, budget
//     continuation (+ checkpoint, baseline)                        → run
//   obligationLedger, outOfBounds                                  → obligations
//   claimVerdicts                                                  → claims
//   reviseFailedList                                               → revise.failedList
//   upstreamConformance, attestedLedgers, claimsNotDelivered,
//     carriedConfirms                                              → attestations
//   a pair's extension part (`escapedFindings` → `escapes`)        → its part
//   a payload field the layout copied up (`fileChanges`)           → dropped (the payload has it)
//   the record's own keys (draft, ticket, person, hosted)          → passed through
//
// The shapes before the structured contract: `code_change` (the prose developer: top-level
// `fileChanges`, `touchedAreas`, `assuranceLevel`), `human_verdict` (a person's verdict, its keys
// the record's), `human_task` (the placeholder while a person works), `review_decision`,
// `auto_approved`, `raw` — each read by the same moves; what has no part stays the record's.
//
// Pure.

import { isRecord, jsonEqual } from '../primitives/records.js';
import {
  ATTESTATION_FIELDS,
  DELIVERY_ENVELOPE_KEYS,
  DELIVERY_RECORD_KEYS,
  type DeliveryExtension,
  type DeliverySide,
  DOER_ONLY_RECORD_KEYS,
  FOR_WORKFLOW_FIELDS,
  RUN_FIELDS,
} from './delivery-parts.js';

type Json = Record<string, unknown>;

/**
 * The legacy flat layout's key order after a contract's own `toOutput` keys: what
 * `withRecordedChecks`, the obligation step (`outputOf`), the engine (`runCrActivity`) and the
 * executor append, in that order (inventory §1).
 */
export const LEGACY_ENGINE_ORDER = [
  'shape',
  'summary',
  'contractId',
  'payload',
  'documents',
  'checks',
  'completion',
  'outOfBounds',
  'carriedAnswers',
  'obligationLedger',
  'attestedLedgers',
  'failedList',
  'gateFailedList',
  'carriedConfirms',
  'escapedFindings',
  'claimVerdicts',
  'claimChallenges',
  'validation',
  'panel',
  'validationRecord',
  'budgetContinuation',
  'degraded',
  'reviseFailedList',
  'structuredVerdict',
  'deliveredTree',
  'committed',
  'sha',
  'branch',
  'functionalAreaCheck',
  'budgetContinuationCheckpoint',
  'budgetContinuationBaseline',
] as const;

/** One thing the reader could not read as its part, by the part (or key) it is about. */
export interface DeliveryProblem {
  readonly part: string;
  readonly message: string;
}

/** A record in the delivery layout, and whether it was read from a legacy one. */
export interface DeliveryLayout {
  readonly layout: Json;
  readonly legacy: boolean;
  readonly side: DeliverySide;
  readonly problems: readonly DeliveryProblem[];
}

function has(output: Json, key: string): boolean {
  return Object.hasOwn(output, key) && Reflect.get(output, key) !== undefined;
}

function field(output: Json, key: string): unknown {
  return Object.hasOwn(output, key) ? Reflect.get(output, key) : undefined;
}

// `a ?? b` over a record's keys: the first that is neither absent nor null.
function firstOf(output: Json, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = field(output, key);
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

/** Whether an output is in the delivery layout: it carries the framework's `identity.side`. */
export function isDeliveryLayout(output: unknown): output is Json {
  if (!isRecord(output)) return false;
  const identity = field(output, 'identity');
  if (!isRecord(identity)) return false;
  const side = field(identity, 'side');
  return side === 'doer' || side === 'reviewer';
}

/**
 * The side of a record written before the delivery layout, told from what only a reviewer writes:
 * the verdict copy, a verdict, attestation rows, attested digests, a failed list, or a person's or
 * a prose reviewer's verdict shape. Anything else is a doer's. A caller that knows the side — the
 * contract's `reviewProtocol.side`, the level declaration — passes it instead.
 */
export function inferLegacySide(output: unknown): DeliverySide {
  if (!isRecord(output)) return 'doer';
  const shape = field(output, 'shape');
  if (shape === 'human_verdict' || shape === 'review_decision' || shape === 'auto_approved') {
    return 'reviewer';
  }
  if (shape === 'code_change') return 'doer';
  const decision = field(output, 'decision');
  if (has(output, 'structuredVerdict') || decision === 'approved' || decision === 'rejected') {
    return 'reviewer';
  }
  if (Array.isArray(field(output, 'upstreamConformance')) || has(output, 'attestedLedgers')) {
    return 'reviewer';
  }
  return has(output, 'failedList') || has(output, 'gateFailedList') ? 'reviewer' : 'doer';
}

/** The side of any record: its identity's, else the caller's, else inferred from a legacy one. */
export function deliverySideOf(output: unknown, declared?: DeliverySide): DeliverySide {
  if (isDeliveryLayout(output))
    return field(field(output, 'identity') as Json, 'side') as DeliverySide;
  return declared ?? inferLegacySide(output);
}

// What a doer record's payload is, read the way every doer reader reads it.
function legacyDoerPayload(output: Json): unknown {
  const payload = firstOf(output, ['payload', 'submitted']);
  if (payload !== undefined) return payload;
  const fileChanges = field(output, 'fileChanges');
  if (field(output, 'shape') === 'code_change' && Array.isArray(fileChanges)) {
    return { fileChanges };
  }
  return {};
}

function legacyReviewerPayload(output: Json): unknown {
  return firstOf(output, ['payload', 'structuredVerdict', 'submitted']) ?? {};
}

function payloadField(payload: unknown, key: string): unknown {
  return isRecord(payload) ? field(payload, key) : undefined;
}

// The record's own keys, by side: what `rest` passes through unnamed.
const OWN_RECORD_KEYS: Readonly<Record<DeliverySide, ReadonlySet<string>>> = {
  doer: new Set<string>([...DELIVERY_RECORD_KEYS, ...DOER_ONLY_RECORD_KEYS]),
  reviewer: new Set<string>(DELIVERY_RECORD_KEYS),
};

// One legacy record being moved into the delivery layout: each key read once, by the part that
// owns it; what no part read is left for the record's own keys or named as a problem.
class LegacyMove {
  readonly layout = new Map<string, unknown>();
  readonly problems: DeliveryProblem[] = [];
  private readonly read = new Set<string>();

  constructor(
    private readonly source: Json,
    readonly side: DeliverySide,
    private readonly extension: DeliveryExtension | undefined,
  ) {}

  take(key: string): unknown {
    this.read.add(key);
    return field(this.source, key);
  }

  // The keys of the source named in `fields`, the ones it has; undefined for none.
  takeAll(fields: readonly string[]): Json | undefined {
    const entries = fields.map((key) => [key, this.take(key)] as const);
    const held = entries.filter(([, value]) => value !== undefined);
    return held.length === 0 ? undefined : Object.fromEntries(held);
  }

  put(key: string, value: unknown): void {
    if (value !== undefined) this.layout.set(key, value);
  }

  problem(part: string, message: string): void {
    this.problems.push({ part, message });
  }

  payload(): unknown {
    const payload =
      this.side === 'doer' ? legacyDoerPayload(this.source) : legacyReviewerPayload(this.source);
    this.read.add('payload');
    this.layout.set('payload', payload);
    if (this.side === 'reviewer') {
      const copy = this.take('structuredVerdict');
      if (copy !== undefined && copy !== null && !jsonEqual(copy, payload)) {
        this.problem('payload', 'structuredVerdict differs from the payload');
      }
    }
    // A payload field the legacy layout copied up: the payload has it; a copy that says otherwise
    // is named, and the payload's is the part.
    const copies = new Set(this.extension?.flatCopies);
    if (field(this.source, 'shape') === 'code_change') copies.add('fileChanges');
    for (const key of copies) {
      const copy = this.take(key);
      if (copy !== undefined && !jsonEqual(copy, payloadField(payload, key))) {
        this.problem('payload', `${key} differs from the payload's`);
      }
    }
    return payload;
  }

  doerParts(): void {
    this.put('completion', this.take('completion'));
    const ledger = this.take('obligationLedger');
    const outOfBounds = this.take('outOfBounds');
    if (ledger !== undefined || outOfBounds !== undefined) {
      this.put('obligations', {
        ...(ledger !== undefined && { ledger }),
        ...(outOfBounds !== undefined && { outOfBounds }),
      });
    }
    this.put('documentConformance', this.take('documentConformance'));
    this.put('carriedAnswers', this.take('carriedAnswers'));
    this.put('claims', this.take('claimVerdicts'));
    this.put('checks', this.take('checks'));
    // A draft written since the delivery layout keeps its revise input under the part's own key.
    const failedList = this.take('reviseFailedList');
    if (failedList === undefined) this.put('revise', this.take('revise'));
    else this.put('revise', { failedList });
  }

  reviewerParts(): void {
    this.put('completion', this.take('completion'));
    this.put('decision', this.take('decision'));
    this.put('comments', this.take('comments'));
    this.put('documentConformance', this.take('documentConformance'));
    this.put('claims', this.take('claimVerdicts'));
    this.put('attestations', this.takeAll(ATTESTATION_FIELDS));
    this.put('failedList', this.take('failedList'));
    this.put('gateFailedList', this.take('gateFailedList'));
  }

  delivered(): void {
    const documents = this.take('documents');
    if (documents !== undefined && !Array.isArray(documents)) {
      this.problem('delivered', 'documents is not a list');
    }
    // A flat record's `deliveredTree` was taken before the delivery-only exclusion set existed: it
    // moves without a `treeExclusion`, so no reader compares it with a tree under review.
    this.layout.set('delivered', {
      documents: Array.isArray(documents) ? documents : [],
      ...this.takeAll(['deliveredTree', ...Object.keys(this.extension?.delivered ?? {})]),
    });
  }

  // The routing facts; the planner's count from a legacy `phases` array (what `retainResult` read).
  forWorkflow(): void {
    const facts = this.takeAll(FOR_WORKFLOW_FIELDS) ?? {};
    const phases = field(this.source, 'phases');
    if (Array.isArray(phases) && !has(facts, 'plannerPhaseCount')) {
      this.put('forWorkflow', { ...facts, plannerPhaseCount: phases.length });
    } else if (Object.keys(facts).length > 0) {
      this.put('forWorkflow', facts);
    }
  }

  extensionParts(): void {
    const parts = this.extension?.parts ?? {};
    for (const [name, part] of Object.entries(parts))
      this.put(name, this.take(part.legacyKey ?? name));
    // `phases` is the planner's extension part and the count's source: on any other record it is
    // kept where it was, and named.
    if (!Object.hasOwn(parts, 'phases') && has(this.source, 'phases')) {
      this.problem('phases', 'phases on a record whose contract declares none');
      this.put('phases', this.take('phases'));
    }
  }

  // What no part read: the record's own keys pass through; anything else is kept, and named.
  rest(): void {
    const own = OWN_RECORD_KEYS[this.side];
    for (const [key, value] of Object.entries(this.source)) {
      // `submitted` is a payload source and the draft's own key: it stays the record's too.
      if (this.read.has(key) && key !== 'submitted') continue;
      if (!own.has(key)) this.problem(key, `'${key}' is no part of a ${this.side} record`);
      this.layout.set(key, value);
    }
  }
}

/**
 * A record in the delivery layout. One already in it is returned as it is; a legacy one is moved
 * part by part (the header's table). A key that is no part, no extension part and not the
 * record's own is kept where it was and named in `problems` — the side's schema then refuses it,
 * and nothing is lost.
 */
export function deliveryLayoutOf(
  output: unknown,
  options: { side?: DeliverySide; extension?: DeliveryExtension } = {},
): DeliveryLayout {
  if (isDeliveryLayout(output)) {
    return { layout: output, legacy: false, side: deliverySideOf(output), problems: [] };
  }
  const source: Json = isRecord(output) ? output : {};
  const move = new LegacyMove(source, options.side ?? inferLegacySide(source), options.extension);
  for (const key of DELIVERY_ENVELOPE_KEYS) move.put(key, move.take(key));
  move.put('identity', { side: move.side });
  move.payload();
  if (move.side === 'doer') move.doerParts();
  else move.reviewerParts();
  move.delivered();
  move.forWorkflow();
  move.put('run', move.takeAll(RUN_FIELDS));
  move.extensionParts();
  move.rest();
  return {
    layout: Object.fromEntries(move.layout),
    legacy: true,
    side: move.side,
    problems: move.problems,
  };
}

// The parts only the delivery layout has, or that the flat layout spells otherwise.
const LAYOUT_PART_KEYS: ReadonlySet<string> = new Set([
  ...DELIVERY_ENVELOPE_KEYS,
  'identity',
  'upstream',
  'reviewed',
  'payload',
  'obligations',
  'documentConformance',
  'carriedAnswers',
  'claims',
  'checks',
  'completion',
  'delivered',
  'forWorkflow',
  'run',
  'revise',
  'attestations',
  'decision',
  'comments',
  'failedList',
  'gateFailedList',
]);

// The same-named keys the flat layout holds as they are.
const AS_THEY_ARE = [
  ...DELIVERY_ENVELOPE_KEYS,
  'payload',
  'documentConformance',
  'carriedAnswers',
  'checks',
  'completion',
  'decision',
  'comments',
  'failedList',
  'gateFailedList',
] as const;

// A part's fields spread to the top level, each under its own name.
function spread(entries: Map<string, unknown>, value: unknown, skip: readonly string[] = []): void {
  if (!isRecord(value)) return;
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined && !skip.includes(key)) entries.set(key, item);
  }
}

// A delivery-layout record's legacy keys, before ordering.
function legacyEntriesOf(
  record: Json,
  extension: DeliveryExtension | undefined,
): Map<string, unknown> {
  const entries = new Map<string, unknown>();
  const set = (key: string, value: unknown): void => {
    if (value !== undefined) entries.set(key, value);
  };
  for (const key of AS_THEY_ARE) set(key, field(record, key));
  const payload = field(record, 'payload');
  // The payload fingerprint and the tree's exclusion set are the delivery layout's alone: no flat
  // record had either (a flat `deliveredTree` is a tree taken without the set).
  spread(entries, field(record, 'delivered'), ['payloadDigest', 'treeExclusion']);
  // The count is the delivery layout's; the flat layout derived it from `phases`.
  spread(entries, field(record, 'forWorkflow'), ['plannerPhaseCount']);
  spread(entries, field(record, 'run'));
  spread(entries, field(record, 'attestations'));
  const obligations = field(record, 'obligations');
  if (isRecord(obligations)) {
    set('obligationLedger', field(obligations, 'ledger'));
    set('outOfBounds', field(obligations, 'outOfBounds'));
  }
  set('claimVerdicts', field(record, 'claims'));
  const revise = field(record, 'revise');
  if (isRecord(revise)) set('reviseFailedList', field(revise, 'failedList'));
  const parts = extension?.parts ?? {};
  for (const [name, part] of Object.entries(parts))
    set(part.legacyKey ?? name, field(record, name));
  for (const key of extension?.flatCopies ?? []) set(key, payloadField(payload, key));
  if (deliverySideOf(record) === 'reviewer') set('structuredVerdict', payload);
  // The record's own keys, and anything else it holds that no part names.
  for (const [key, value] of Object.entries(record)) {
    if (!LAYOUT_PART_KEYS.has(key) && !Object.hasOwn(parts, key)) set(key, value);
  }
  return entries;
}

/**
 * The flat layout of a record, as the legacy readers and the pinned prompts see it: a legacy
 * record as it is (the same object); a delivery-layout one with every part spread back to its
 * legacy keys — the payload's copied fields restored, a reviewer's `structuredVerdict` copy
 * restored, the parts only the new layout has (`identity`, `upstream`, `reviewed`, the count
 * `plannerPhaseCount`) left out — in its contract's `toOutput` order (`flatOrder`), then the
 * engine's (`LEGACY_ENGINE_ORDER`), then the record's own keys as stored.
 */
export function flattenDeliveryLayout(output: Json, extension?: DeliveryExtension): Json {
  if (!isDeliveryLayout(output)) return output;
  const entries = legacyEntriesOf(output, extension);
  const ordered: [string, unknown][] = [];
  const emit = (key: string): void => {
    if (!entries.has(key)) return;
    ordered.push([key, entries.get(key)]);
    entries.delete(key);
  };
  for (const key of extension?.flatOrder ?? []) emit(key);
  for (const key of LEGACY_ENGINE_ORDER) emit(key);
  for (const key of entries.keys()) emit(key);
  return Object.fromEntries(ordered);
}

// ── a saved check's legacy standing ──────────────────────────────────────────

/**
 * Why a level record's saved check is not its full result (plan-review-on-the-shared-doer-reviewer-
 * base 4.1): a record written before every check's full result was kept saved only the advisory
 * checks that found something, as codes and the items they did not find clear, without the
 * findings. Its silence is therefore no "clear", and what it did save cannot be judged by — both
 * read `not_checked`, never clear:
 *
 *   no_saved_result         the record saved no result for the check (a legacy record whose check
 *                           found nothing, never ran, or a record of a level that does not run it)
 *   saved_without_findings  the record saved the check's codes and items, not its findings
 */
export type UnsavedCheckReason = 'no_saved_result' | 'saved_without_findings';

/** The legacy standing of a record's saved entry for one check; null: its full result is saved. */
export function unsavedCheckReasonOf(
  entry: { readonly findings?: unknown } | undefined,
): UnsavedCheckReason | null {
  if (entry === undefined) return 'no_saved_result';
  return Array.isArray(entry.findings) ? null : 'saved_without_findings';
}
