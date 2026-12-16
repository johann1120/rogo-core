// The doer/reviewer contract's record — its schemas, generic over each contract's payload, and its
// one pure reader (plan-review-on-the-shared-doer-reviewer-base 2.2, 2.3). The api writes a level
// record through `core/doer-reviewer/delivery.ts` and reads it back through this reader; the web
// and the run audit read it here too, so a record part is picked by key in one place.
//
// - `doerDeliverySchema(payload, extension)` / `reviewerVerdictSchema(payload, extension)`: a
//   record in the delivery layout (`delivery-parts.ts` has the layout), each contract supplying
//   its payload schema and its extension (`delivery-declarations.ts`). Strict at the top level: a
//   key that is no part, no declared extension part and not the record's own is refused.
// - `readDoerDelivery` / `readReviewerVerdict` / `readDelivery`: the typed parts of any record,
//   the delivery layout and every legacy layout alike (`delivery-legacy.ts` moves a legacy one).
//   Never throws, never drops what a reader reads today: a part whose value its schema refuses is
//   given as stored and named in `read.problems`. An absent part reads as its empty value.
// - `parseDoerDelivery` / `parseReviewerVerdict`: the same record through the side's schema,
//   strictly — what a record must be.
// - `flatLegacyView`: the flat legacy layout of a record, for the prompt renderer.
//
// Where today's readers' fallback chains disagree (inventory §7.4). On every captured record
// (`apps/api/test/fixtures/behaviour-baseline/doer-reviewer/records/`) the chains give one answer:
// `structuredVerdict` equals the payload wherever both are there, and `submitted` equals it
// wherever both are there on a delivered record (only a failed member's draft differs, and every
// chain reads its `payload` first). They can disagree only on a record WITHOUT a payload that holds
// both of the others — a hosted reviewer whose finalize never ran. So the reader settles one order
// for `payload` and keeps each other chain's answer by name in `read.payloads`, for the reader that
// reads it that way, rather than changing any reader's answer:
//
//   payload                       doer: payload ?? submitted ?? (code_change) { fileChanges } ?? {}
//                                 reviewer: payload ?? structuredVerdict ?? submitted ?? {}
//                                 (`priorPayload`, the run audit's `obligation-reads.ts`)
//   read.payloads.stored          payload alone (`deliveries.ts`, `passed-down.ts`, the "payload
//                                 only" readers); null without one
//   read.payloads.submittedFirst  payload ?? submitted ?? structuredVerdict (the web's
//                                 `ReviewPanel`, `stepHeadline`)
//   read.payloads.verdictFirst    structuredVerdict ?? payload (`personFailedEntries`,
//                                 `memberPayloadOf`)
//   read.payloads.verdictOnly     structuredVerdict alone (`reviewConditions`, the design-review
//                                 route, decision on-approval, `ReviewPanel`'s verdict); on a
//                                 delivery-layout reviewer record the payload, which is what the
//                                 copy held
//   documentConformance           the stamped rows ?? the payload's (`producerRowsOf`, the web's
//                                 `outputField`); `read.documentConformanceSource` says which
//   attestations.upstreamConformance  the stamped rows ?? the payload's (the web's `outputField`,
//                                 `repeat-record.ts`); `read.upstreamConformanceSource` says which
//
// Pure: zod and the wire schemas only.

import { z } from 'zod';
import type { ClaimVerdict } from '../change-requests/claim-verdicts.js';
import { isRecord } from '../primitives/records.js';
import { type CompletionPart, completionPartSchema } from './completion-assessment.js';
import {
  DEVELOPER_DELIVERY,
  deliveryExtensionOf,
  type StepOutputDeclaration,
} from './delivery-declarations.js';
import {
  type DeliveryLayout,
  type DeliveryProblem,
  deliveryLayoutOf,
  deliverySideOf,
  flattenDeliveryLayout,
  type UnsavedCheckReason,
  unsavedCheckReasonOf,
} from './delivery-legacy.js';
import {
  type AttestationsPart,
  attestationsPartSchema,
  baseExtension,
  type CarriedAnswers,
  carriedAnswersSchema,
  DELIVERED_BASE_SHAPE,
  DELIVERY_RECORD_KEYS,
  type DeliveredConformanceRow,
  type DeliveryExtension,
  type DeliveryExtensionPart,
  type DeliverySide,
  deliveredConformanceRowSchema,
  deliveryClaimsSchema,
  deliveryIdentitySchema,
  deliveryObligationsSchema,
  type ExtensionDeliveredValues,
  type ExtensionPartValues,
  type FailedEntryRecord,
  type ForWorkflow,
  failedEntrySchema,
  forWorkflowSchema,
  type OutOfBoundsPart,
  type RecordedCheckRecord,
  type ReviewedPart,
  type RunPart,
  recordedCheckSchema,
  recordedCheckShapeSchema,
  reviewDecisionValueSchema,
  reviewedPartSchema,
  revisePartSchema,
  runPartSchema,
  type UpstreamRef,
  upstreamRefSchema,
} from './delivery-parts.js';
import { type ObligationLedger, obligationLedgerSchema } from './obligations.js';

export * from './delivery-declarations.js';
export * from './delivery-legacy.js';
export * from './delivery-parts.js';

type Json = Record<string, unknown>;

// ── the record schemas ───────────────────────────────────────────────────────

// Every `ActivityOutputShape`, and the draft's: a legacy record keeps the shape it was written
// with; the writer writes `structured`.
export const DELIVERY_SHAPES = [
  'structured',
  'structured_draft',
  'document',
  'code_change',
  'review_decision',
  'system_result',
  'human_task',
  'human_verdict',
  'auto_approved',
  'raw',
] as const;
export const deliveryShapeSchema = z.enum(DELIVERY_SHAPES);

function optionalShape(fields: Readonly<Record<string, z.ZodType>>): Record<string, z.ZodType> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, schema]) => [key, schema.optional()]),
  );
}

// The record's own keys, beside the delivery: read loosely — they are not its to type.
function recordKeysShape(side: DeliverySide): Record<string, z.ZodType> {
  return {
    ...Object.fromEntries(DELIVERY_RECORD_KEYS.map((key) => [key, z.unknown()])),
    ...(side === 'doer' && { comments: z.string().nullable() }),
  };
}

// Each extension's `delivered` schema, built once: a zod schema is compiled on its first parse, so
// a reader that built one per read paid that on every record.
const DELIVERED_SCHEMAS = new WeakMap<DeliveryExtension, ReturnType<typeof buildDeliveredSchema>>();

function buildDeliveredSchema(extension: DeliveryExtension) {
  return z.strictObject({ ...DELIVERED_BASE_SHAPE, ...optionalShape(extension.delivered) });
}

function deliveredSchemaOf(extension: DeliveryExtension) {
  const known = DELIVERED_SCHEMAS.get(extension);
  if (known !== undefined) return known;
  const schema = buildDeliveredSchema(extension);
  DELIVERED_SCHEMAS.set(extension, schema);
  return schema;
}

// The list schemas the reader checks parts with, built once (as above).
const STAMPED_ROWS_SCHEMA = z.array(deliveredConformanceRowSchema);
const CHECKS_SCHEMA = z.array(recordedCheckSchema);
const UPSTREAM_SCHEMA = z.array(upstreamRefSchema);
const FAILED_LIST_SCHEMA = z.array(failedEntrySchema);

function extensionShape(extension: DeliveryExtension): Record<string, z.ZodType> {
  return optionalShape(
    Object.fromEntries(Object.entries(extension.parts).map(([name, part]) => [name, part.schema])),
  );
}

function sideChecked(
  extension: DeliveryExtension | undefined,
  side: DeliverySide,
): DeliveryExtension {
  const used = extension ?? baseExtension(side);
  if (used.side !== side) {
    throw new Error(`delivery schema: a ${used.side} extension on a ${side} record`);
  }
  return used;
}

/** A doer record in the delivery layout: the base parts, the payload's schema, the extension's. */
export function doerDeliverySchema<P extends z.ZodType>(payload: P, extension?: DeliveryExtension) {
  const used = sideChecked(extension, 'doer');
  return z.strictObject({
    ...optionalShape(recordKeysShape('doer')),
    ...extensionShape(used),
    shape: deliveryShapeSchema,
    summary: z.string().optional(),
    contractId: z.string().min(1).optional(),
    identity: deliveryIdentitySchema.extend({ side: z.literal('doer') }),
    upstream: z.array(upstreamRefSchema).optional(),
    payload,
    completion: completionPartSchema.optional(),
    obligations: deliveryObligationsSchema.optional(),
    documentConformance: z.array(deliveredConformanceRowSchema).optional(),
    carriedAnswers: carriedAnswersSchema.optional(),
    claims: deliveryClaimsSchema.optional(),
    checks: z.array(recordedCheckSchema).optional(),
    delivered: deliveredSchemaOf(used),
    forWorkflow: forWorkflowSchema.optional(),
    run: runPartSchema.optional(),
    revise: revisePartSchema.optional(),
  });
}

/** A reviewer record in the delivery layout: the base parts, the payload's, the extension's. */
export function reviewerVerdictSchema<P extends z.ZodType>(
  payload: P,
  extension?: DeliveryExtension,
) {
  const used = sideChecked(extension, 'reviewer');
  return z.strictObject({
    ...optionalShape(recordKeysShape('reviewer')),
    ...extensionShape(used),
    shape: deliveryShapeSchema,
    summary: z.string().optional(),
    contractId: z.string().min(1).optional(),
    identity: deliveryIdentitySchema.extend({ side: z.literal('reviewer') }),
    reviewed: reviewedPartSchema.optional(),
    payload,
    completion: completionPartSchema.optional(),
    decision: reviewDecisionValueSchema.optional(),
    comments: z.string().nullable().optional(),
    documentConformance: z.array(deliveredConformanceRowSchema).optional(),
    claims: deliveryClaimsSchema.optional(),
    attestations: attestationsPartSchema.optional(),
    failedList: z.array(failedEntrySchema).optional(),
    gateFailedList: z.array(failedEntrySchema).optional(),
    delivered: deliveredSchemaOf(used),
    forWorkflow: forWorkflowSchema.optional(),
    run: runPartSchema.optional(),
  });
}

/**
 * A step output of a contract that is neither doer nor reviewer of a level (design and planning
 * triage, the intakes, the merge resolution): the flat shape it writes today, every hoisted field
 * typed by its declaration, the record's own keys beside it.
 */
export function stepOutputSchema<P extends z.ZodType, F extends z.ZodRawShape>(
  payload: P,
  declaration: StepOutputDeclaration<F>,
) {
  return z.strictObject({
    ...optionalShape(recordKeysShape('doer')),
    ...declaration.fields,
    shape: z.literal('structured'),
    summary: z.string(),
    contractId: z.literal(declaration.contractId),
    payload,
    documents: z.array(z.string()),
    degraded: z.boolean().optional(),
    validation: z.record(z.string(), z.unknown()).optional(),
    validationRecord: z.record(z.string(), z.unknown()).optional(),
  });
}

/** A step output as its declaration types it. */
export type StepOutput<P, F extends z.ZodRawShape> = {
  shape: 'structured';
  summary: string;
  contractId: string;
  payload: P;
  documents: string[];
  degraded?: boolean;
} & z.infer<z.ZodObject<F>>;

/** A doer record as the writer writes it (the delivery layout). */
export interface DoerDeliveryRecord<P = Json> {
  shape: 'structured';
  summary: string;
  contractId: string;
  identity: z.input<typeof deliveryIdentitySchema> & { side: 'doer' };
  upstream?: UpstreamRef[];
  payload: P;
  completion?: CompletionPart;
  obligations?: z.input<typeof deliveryObligationsSchema>;
  documentConformance?: DeliveredConformanceRow[];
  carriedAnswers?: CarriedAnswers;
  claims?: ClaimVerdict[];
  checks?: RecordedCheckRecord[];
  delivered: {
    documents: string[];
    deliveredTree?: string;
    treeExclusion?: string;
    payloadDigest?: string;
    [field: string]: unknown;
  };
  forWorkflow?: ForWorkflow;
  run?: RunPart;
  revise?: { failedList: FailedEntryRecord[] };
  // A declared extension part.
  [extensionPart: string]: unknown;
}

/** A reviewer record as the writer writes it (the delivery layout). */
export interface ReviewerVerdictRecord<P = Json> {
  shape: 'structured';
  summary: string;
  contractId: string;
  identity: z.input<typeof deliveryIdentitySchema> & { side: 'reviewer' };
  reviewed?: ReviewedPart;
  payload: P;
  completion?: CompletionPart;
  decision: 'approved' | 'rejected';
  comments: string;
  documentConformance?: DeliveredConformanceRow[];
  claims?: ClaimVerdict[];
  attestations?: AttestationsPart;
  failedList?: FailedEntryRecord[];
  gateFailedList?: FailedEntryRecord[];
  delivered: { documents: string[]; [field: string]: unknown };
  forWorkflow?: ForWorkflow;
  run?: RunPart;
  // A declared extension part.
  [extensionPart: string]: unknown;
}

// ── the reader's view ────────────────────────────────────────────────────────

/** Who delivered it: the stored identity, the row's facts where it states none, its contract. */
export interface DeliveryIdentity {
  readonly side: DeliverySide;
  readonly contractId: string | null;
  readonly recordId: string | null;
  readonly levelId: string | null;
  readonly activityType: string | null;
  readonly stepKey: string | null;
  readonly phaseId: string | null;
  readonly cycle: number | null;
}

/** Each legacy reader's own payload chain, by name (the header's table). */
export interface DeliveryPayloadReads {
  readonly stored: unknown;
  readonly submittedFirst: unknown;
  readonly verdictFirst: unknown;
  readonly verdictOnly: unknown;
}

/** A person's verdict on the record (`project-verdict.ts`): the record's own keys, typed. */
export interface PersonVerdict {
  readonly outcome: string;
  readonly comments: string | null;
  readonly resolvedAt: string | null;
  readonly resolvedByUserId: string | null;
  readonly ticketId: string | null;
}

/** How the record was read. */
export interface DeliveryRead {
  // Which layout it was stored in.
  readonly layout: 'delivery' | 'legacy';
  readonly problems: readonly DeliveryProblem[];
  readonly payloads: DeliveryPayloadReads;
  // Where `documentConformance` was read from: the stamped rows, the payload's own, or none.
  readonly documentConformanceSource: 'stamped' | 'payload' | 'none';
  // The same for a reviewer's `attestations.upstreamConformance` ('none' on a doer's).
  readonly upstreamConformanceSource: 'stamped' | 'payload' | 'none';
}

interface DeliveryBase<P> {
  readonly shape: string | null;
  readonly summary: string | null;
  readonly contractId: string | null;
  readonly identity: DeliveryIdentity;
  readonly payload: P;
  readonly completion?: CompletionPart | null;
  readonly documentConformance: readonly DeliveredConformanceRow[];
  readonly claims: readonly ClaimVerdict[];
  readonly forWorkflow: ForWorkflow;
  readonly run: RunPart;
  // The record's own keys (draft, ticket, person, hosted session), as stored.
  readonly record: Readonly<Json>;
  readonly person: PersonVerdict | null;
  readonly read: DeliveryRead;
}

type DeliveredOf<E extends DeliveryExtension> = {
  readonly documents: readonly string[];
  readonly deliveredTree: string | null;
  // The exclusion set the tree was taken with (Phase 4); null on a tree taken before the set
  // existed, and with no tree.
  readonly treeExclusion: string | null;
  // The writer's fingerprint of a doer's payload; null on a record written before it (legacy).
  readonly payloadDigest: string | null;
} & ExtensionDeliveredValues<E['delivered']>;

/** What a doer promises its reviewer, read off its record: the base parts and its pair's. */
export type DoerDelivery<
  P = Json,
  E extends DeliveryExtension = DeliveryExtension,
> = DeliveryBase<P> & {
  readonly upstream: readonly UpstreamRef[];
  readonly obligations: {
    // The stamped ledger when it parses (`producersOf`, the web's model); null otherwise.
    readonly ledger: ObligationLedger | null;
    // The ledger as stored, whatever its shape (the run audit's lenient read); null when none. A
    // stored one the schema refuses is named in `read.problems`.
    readonly storedLedger: unknown;
    readonly outOfBounds: readonly OutOfBoundsPart[];
  };
  readonly carriedAnswers: CarriedAnswers | null;
  readonly checks: readonly RecordedCheckRecord[];
  readonly delivered: DeliveredOf<E>;
  readonly revise: { readonly failedList: readonly FailedEntryRecord[] };
} & ExtensionPartValues<E['parts']>;

/** What a reviewer gives back, read off its record: the base parts and its pair's. */
export type ReviewerVerdict<
  P = Json,
  E extends DeliveryExtension = DeliveryExtension,
> = DeliveryBase<P> & {
  readonly reviewed: ReviewedPart | null;
  readonly decision: 'approved' | 'rejected' | null;
  readonly comments: string | null;
  readonly attestations: {
    readonly upstreamConformance: NonNullable<AttestationsPart['upstreamConformance']>;
    readonly attestedLedgers: Readonly<Record<string, string>>;
    readonly claimsNotDelivered: NonNullable<AttestationsPart['claimsNotDelivered']>;
    readonly carriedConfirms: NonNullable<AttestationsPart['carriedConfirms']>;
  };
  // Null: not stamped — an absent list and an empty one are told apart (`failedListOfRound`).
  readonly failedList: readonly FailedEntryRecord[] | null;
  readonly gateFailedList: readonly FailedEntryRecord[] | null;
  readonly delivered: DeliveredOf<E>;
} & ExtensionPartValues<E['parts']>;

export interface DeliveryReadOptions<E extends DeliveryExtension = DeliveryExtension> {
  // The contract's extension; absent: the one its `contractId` registered.
  readonly extension?: E;
  // The side the declaration gives (`reviewProtocol.side`); a delivery-layout record's own wins.
  readonly side?: DeliverySide;
  // The row's facts, for what the stored identity does not state (a legacy record states none).
  readonly identity?: Partial<Omit<DeliveryIdentity, 'side' | 'contractId'>>;
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function present(value: unknown): unknown {
  return value ?? undefined;
}

function part(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// A record's own key, read without reaching its prototype.
function fieldOf(record: Json, key: string): unknown {
  return Object.getOwnPropertyDescriptor(record, key)?.value as unknown;
}

// The value as stored, named in `problems` when its schema refuses it.
function checked(
  name: string,
  schema: z.ZodType,
  value: unknown,
  problems: DeliveryProblem[],
): unknown {
  if (value === undefined) return undefined;
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    problems.push({ part: name, message: z.prettifyError(parsed.error) });
  }
  return value;
}

function extensionFor(
  output: unknown,
  options?: DeliveryReadOptions,
): DeliveryExtension | undefined {
  if (options?.extension !== undefined) return options.extension;
  const record = isRecord(output) ? output : {};
  const registered = deliveryExtensionOf(record['contractId']);
  if (registered !== undefined) return registered;
  // The prose developer's records (`shape: 'code_change'`) carry no contract id: they are its.
  return record['shape'] === 'code_change' ? DEVELOPER_DELIVERY : undefined;
}

function sideFor(output: unknown, options?: DeliveryReadOptions): DeliverySide {
  return deliverySideOf(output, options?.side ?? extensionFor(output, options)?.side);
}

function payloadReadsOf(output: Json, read: DeliveryLayout): DeliveryPayloadReads {
  if (!read.legacy) {
    const payload = present(read.layout['payload']) ?? null;
    return {
      stored: payload,
      submittedFirst: payload,
      verdictFirst: payload,
      verdictOnly: read.side === 'reviewer' ? payload : null,
    };
  }
  const payload = present(output['payload']);
  const submitted = present(output['submitted']);
  const verdict = present(output['structuredVerdict']);
  return {
    stored: payload ?? null,
    submittedFirst: payload ?? submitted ?? verdict ?? null,
    verdictFirst: verdict ?? payload ?? null,
    verdictOnly: verdict ?? null,
  };
}

function personOf(output: Json): PersonVerdict | null {
  const outcome = output['outcome'];
  if (typeof outcome !== 'string') return null;
  return {
    outcome,
    comments: text(output['comments']),
    resolvedAt: text(output['resolvedAt']),
    resolvedByUserId: text(output['resolvedByUserId']),
    ticketId: text(output['ticketId']),
  };
}

function identityOf(
  layout: Json,
  side: DeliverySide,
  options?: DeliveryReadOptions,
): DeliveryIdentity {
  const stored = part(layout['identity']);
  const row: Json = { ...options?.identity };
  const fact = (key: string): unknown =>
    present(fieldOf(stored, key)) ?? present(fieldOf(row, key));
  const cycle = fact('cycle');
  return {
    side,
    contractId: text(layout['contractId']),
    recordId: text(fact('recordId')),
    levelId: text(fact('levelId')),
    activityType: text(fact('activityType')),
    stepKey: text(fact('stepKey')),
    phaseId: text(fact('phaseId')),
    cycle: typeof cycle === 'number' ? cycle : null,
  };
}

const RECORD_KEY_SET: ReadonlySet<string> = new Set(DELIVERY_RECORD_KEYS);

function recordKeysOf(layout: Json, side: DeliverySide): Json {
  return Object.fromEntries(
    Object.entries(layout).filter(
      ([key]) => RECORD_KEY_SET.has(key) || (side === 'doer' && key === 'comments'),
    ),
  );
}

// Rows as stored, else the payload's own (`producerRowsOf`, the web's `outputField`), else none.
function rowsOf(
  stamped: unknown,
  payload: Json,
  key: string,
): { rows: unknown[]; source: DeliveryRead['documentConformanceSource'] } {
  if (Array.isArray(stamped)) return { rows: stamped, source: 'stamped' };
  const own = fieldOf(payload, key);
  if (Array.isArray(own)) return { rows: own, source: 'payload' };
  return { rows: [], source: 'none' };
}

interface Common {
  base: DeliveryBase<Json>;
  layout: Json;
  payload: Json;
  extension: DeliveryExtension;
  problems: DeliveryProblem[];
}

// The record as the reader reads it as a side: in the delivery layout, with the extension used.
function layoutFor(
  output: unknown,
  side: DeliverySide,
  options?: DeliveryReadOptions,
): { source: Json; extension: DeliveryExtension; read: DeliveryLayout } {
  const source: Json = isRecord(output) ? output : {};
  const registered = extensionFor(output, options);
  // A declaration of the other side reads nothing of its parts here.
  const extension = registered?.side === side ? registered : baseExtension(side);
  return { source, extension, read: deliveryLayoutOf(source, { side, extension }) };
}

/**
 * A record's payload reads and its own keys alone — the `read.payloads` and `record` a whole read
 * as `side` gives (`readDoerDelivery` / `readReviewerVerdict`), the same values — with no other
 * part read or checked: for a reader that wants only the payload (`priorPayload`), at a fraction
 * of a whole read's cost.
 */
export function readDeliveryPayloads(
  output: unknown,
  side: DeliverySide,
  options?: DeliveryReadOptions,
): { readonly payloads: DeliveryPayloadReads; readonly record: Readonly<Json> } {
  const { source, read } = layoutFor(output, side, options);
  return { payloads: payloadReadsOf(source, read), record: recordKeysOf(read.layout, side) };
}

/**
 * A record's `run` part alone — the system state of the run that delivered it (panel, validation,
 * budget continuation, …) — the value a whole read of its side gives (`readDoerDelivery(…).run`,
 * `readReviewerVerdict(…).run`): the delivery layout's `run`, a legacy record's top-level run keys
 * moved into it. Read as its stored side, else the declared one, else the side a legacy record
 * infers — the part is the same on either. No other part is read or checked.
 */
export function readDeliveryRunPart(output: unknown, options?: DeliveryReadOptions): RunPart {
  const { read } = layoutFor(output, sideFor(output, options), options);
  return part(read.layout['run']);
}

function commonOf(output: unknown, side: DeliverySide, options?: DeliveryReadOptions): Common {
  const { source, extension, read } = layoutFor(output, side, options);
  const problems: DeliveryProblem[] = [...read.problems];
  if (read.side !== side) {
    problems.push({ part: 'identity', message: `a ${read.side} record read as a ${side}'s` });
  }
  const { layout } = read;
  const rawPayload = layout['payload'];
  const payload = isRecord(rawPayload) ? rawPayload : {};
  if (!isRecord(rawPayload))
    problems.push({ part: 'payload', message: 'the payload is no record' });
  const stamped = checked(
    'documentConformance',
    STAMPED_ROWS_SCHEMA,
    layout['documentConformance'],
    problems,
  );
  const conformance = rowsOf(stamped, payload, 'documentConformance');
  checked('identity', deliveryIdentitySchema, layout['identity'], problems);
  const forWorkflow = checked('forWorkflow', forWorkflowSchema, layout['forWorkflow'], problems);
  const run = checked('run', runPartSchema, layout['run'], problems);
  const claims = checked('claims', deliveryClaimsSchema, layout['claims'], problems);
  const completion =
    layout['completion'] === undefined
      ? undefined
      : completionPartSchema.safeParse(layout['completion']);
  if (completion !== undefined && !completion.success)
    problems.push({ part: 'completion', message: z.prettifyError(completion.error) });
  return {
    base: {
      shape: text(layout['shape']),
      summary: text(layout['summary']),
      contractId: text(layout['contractId']),
      identity: identityOf(layout, side, options),
      payload,
      ...(completion !== undefined && {
        completion: completion.success ? completion.data : null,
      }),
      documentConformance: conformance.rows as DeliveredConformanceRow[],
      claims: list(claims) as ClaimVerdict[],
      forWorkflow: part(forWorkflow),
      run: part(run),
      record: recordKeysOf(layout, side),
      person: personOf(source),
      read: {
        layout: read.legacy ? 'legacy' : 'delivery',
        problems,
        payloads: payloadReadsOf(source, read),
        documentConformanceSource: conformance.source,
        upstreamConformanceSource: 'none',
      },
    },
    layout,
    payload,
    extension,
    problems,
  };
}

function extensionValuesOf(
  layout: Json,
  extension: DeliveryExtension,
  problems: DeliveryProblem[],
): Json {
  return Object.fromEntries(
    Object.entries(extension.parts).map(([name, declared]) => {
      checked(name, declared.schema, fieldOf(layout, name), problems);
      return [name, extensionValueOf(layout, name, declared)];
    }),
  );
}

// An extension part as the reader gives it: as stored, else its declared empty value, else null.
function extensionValueOf(layout: Json, name: string, declared: DeliveryExtensionPart): unknown {
  return fieldOf(layout, name) ?? declared.empty ?? null;
}

/**
 * A record's extension parts alone — the values a whole read as `side` gives them, by its pair's
 * extension (`options.extension`, else the one its contract registered) — with no other part read
 * or checked: for a reader that wants only those, at a fraction of a whole read's cost.
 */
export function readDeliveryExtensionParts<E extends DeliveryExtension = DeliveryExtension>(
  output: unknown,
  side: DeliverySide,
  options?: DeliveryReadOptions<E>,
): ExtensionPartValues<E['parts']> {
  const { extension, read } = layoutFor(output, side, options);
  return Object.fromEntries(
    Object.entries(extension.parts).map(([name, declared]) => [
      name,
      extensionValueOf(read.layout, name, declared),
    ]),
  ) as ExtensionPartValues<E['parts']>;
}

function deliveredOf(
  layout: Json,
  extension: DeliveryExtension,
  problems: DeliveryProblem[],
): Json {
  const delivered = part(layout['delivered']);
  checked('delivered', deliveredSchemaOf(extension), layout['delivered'], problems);
  const fields = Object.keys(extension.delivered).flatMap((name) => {
    const value = fieldOf(delivered, name);
    return value === undefined ? [] : [[name, value] as const];
  });
  return {
    ...Object.fromEntries(fields),
    documents: list(delivered['documents']),
    deliveredTree: text(delivered['deliveredTree']),
    treeExclusion: text(delivered['treeExclusion']),
    payloadDigest: text(delivered['payloadDigest']),
  };
}

/**
 * A doer's delivery, read off its record in any layout: the base parts, typed, and its pair's
 * extension parts (`options.extension`, else the one its contract registered). Never throws.
 */
export function readDoerDelivery<E extends DeliveryExtension = DeliveryExtension>(
  output: unknown,
  options?: DeliveryReadOptions<E>,
): DoerDelivery<Json, E> {
  const { base, layout, extension, problems } = commonOf(output, 'doer', options);
  const beforeObligations = problems.length;
  const obligations = part(
    checked('obligations', deliveryObligationsSchema, layout['obligations'], problems),
  );
  const storedLedger = obligations['ledger'];
  // The ledger when it parses. The obligations part's schema already parsed it when that part
  // held, so it is parsed again only when the part was refused; an absent one is never parsed (a
  // refused parse builds its error, and most records hold none) — the ledger's object schema
  // refuses it all the same.
  const ledgerHeld =
    storedLedger !== undefined &&
    storedLedger !== null &&
    (problems.length === beforeObligations ||
      obligationLedgerSchema.safeParse(storedLedger).success);
  const ledger = ledgerHeld ? (storedLedger as ObligationLedger) : null;
  // The entries `recordedChecksIn` keeps; each the full schema refuses is named. When the full
  // schema holds for the list, it holds for each entry, and the looser shape `recordedChecksIn`
  // tests does too: every entry is kept.
  const beforeChecks = problems.length;
  checked('checks', CHECKS_SCHEMA, layout['checks'], problems);
  const storedChecks = list(layout['checks']);
  const checks = (
    problems.length === beforeChecks
      ? [...storedChecks]
      : storedChecks.filter((entry) => recordedCheckShapeSchema.safeParse(entry).success)
  ) as RecordedCheckRecord[];
  const revise = part(checked('revise', revisePartSchema, layout['revise'], problems));
  const carried = checked(
    'carriedAnswers',
    carriedAnswersSchema,
    layout['carriedAnswers'],
    problems,
  );
  const upstream = checked('upstream', UPSTREAM_SCHEMA, layout['upstream'], problems);
  return {
    ...base,
    ...extensionValuesOf(layout, extension, problems),
    upstream: list(upstream),
    obligations: {
      ledger,
      storedLedger: storedLedger ?? null,
      outOfBounds: list(obligations['outOfBounds']),
    },
    carriedAnswers: isRecord(carried) ? carried : null,
    checks,
    delivered: deliveredOf(layout, extension, problems),
    revise: { failedList: list(revise['failedList']) },
  } as unknown as DoerDelivery<Json, E>;
}

function decisionOf(value: unknown): 'approved' | 'rejected' | null {
  return value === 'approved' || value === 'rejected' ? value : null;
}

function listOrNull(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}

/**
 * A reviewer's verdict, read off its record in any layout: the base parts, typed, and its pair's
 * extension parts. Never throws.
 */
export function readReviewerVerdict<E extends DeliveryExtension = DeliveryExtension>(
  output: unknown,
  options?: DeliveryReadOptions<E>,
): ReviewerVerdict<Json, E> {
  const { base, layout, payload, extension, problems } = commonOf(output, 'reviewer', options);
  const attestations = part(
    checked('attestations', attestationsPartSchema, layout['attestations'], problems),
  );
  const attested = rowsOf(attestations['upstreamConformance'], payload, 'upstreamConformance');
  const decision = checked('decision', reviewDecisionValueSchema, layout['decision'], problems);
  const entries = FAILED_LIST_SCHEMA;
  const failedList = checked('failedList', entries, layout['failedList'], problems);
  const gateFailedList = checked('gateFailedList', entries, layout['gateFailedList'], problems);
  const reviewed = checked('reviewed', reviewedPartSchema, layout['reviewed'], problems);
  return {
    ...base,
    read: { ...base.read, upstreamConformanceSource: attested.source },
    ...extensionValuesOf(layout, extension, problems),
    reviewed: isRecord(reviewed) ? reviewed : null,
    decision: decisionOf(decision),
    comments: text(layout['comments']),
    attestations: {
      upstreamConformance: attested.rows,
      attestedLedgers: part(attestations['attestedLedgers']),
      claimsNotDelivered: list(attestations['claimsNotDelivered']),
      carriedConfirms: list(attestations['carriedConfirms']),
    },
    failedList: listOrNull(failedList),
    gateFailedList: listOrNull(gateFailedList),
    delivered: deliveredOf(layout, extension, problems),
  } as unknown as ReviewerVerdict<Json, E>;
}

/**
 * One check's saved result on a doer's delivery (plan-review-on-the-shared-doer-reviewer-base 4.1):
 * `saved` when the record keeps its full result — every item and its findings — as the doer's gate
 * computed it; `not_checked`, with why, when it does not (a legacy record, `unsavedCheckReasonOf`).
 * A reviewer reads this, never a second run of the check.
 */
export type SavedCheck =
  | {
      readonly outcome: 'saved';
      readonly check: RecordedCheckRecord & { readonly findings: readonly unknown[] };
    }
  | {
      readonly outcome: 'not_checked';
      readonly checkId: string;
      readonly reason: UnsavedCheckReason;
    };

/** The saved result of `checkId` among a delivery's checks (`readDoerDelivery(…).checks`). */
export function savedCheckOf(delivery: Pick<DoerDelivery, 'checks'>, checkId: string): SavedCheck {
  const entry = delivery.checks.find((check) => check.checkId === checkId);
  const reason = unsavedCheckReasonOf(entry);
  if (entry === undefined || reason !== null) {
    return { outcome: 'not_checked', checkId, reason: reason ?? 'no_saved_result' };
  }
  return {
    outcome: 'saved',
    check: entry as RecordedCheckRecord & { readonly findings: readonly unknown[] },
  };
}

/** Any level record read as its side: the declaration's, its identity's, or inferred. */
export function readDelivery(
  output: unknown,
  options?: DeliveryReadOptions,
): ({ readonly side: 'doer' } & DoerDelivery) | ({ readonly side: 'reviewer' } & ReviewerVerdict) {
  return sideFor(output, options) === 'doer'
    ? { side: 'doer', ...readDoerDelivery(output, options) }
    : { side: 'reviewer', ...readReviewerVerdict(output, options) };
}

export interface DeliveryParseOptions<P extends z.ZodType> {
  // The contract's payload schema (`storedSchema ?? schema`).
  readonly payload: P;
  readonly extension?: DeliveryExtension;
}

/** A doer record, in any layout, through the doer's schema: what it must be. */
export function parseDoerDelivery<P extends z.ZodType>(
  output: unknown,
  options: DeliveryParseOptions<P>,
) {
  const extension = options.extension ?? extensionFor(output);
  const used = extension?.side === 'doer' ? extension : baseExtension('doer');
  const { layout } = deliveryLayoutOf(output, { side: 'doer', extension: used });
  return doerDeliverySchema(options.payload, used).safeParse(layout);
}

/** A reviewer record, in any layout, through the reviewer's schema: what it must be. */
export function parseReviewerVerdict<P extends z.ZodType>(
  output: unknown,
  options: DeliveryParseOptions<P>,
) {
  const extension = options.extension ?? extensionFor(output);
  const used = extension?.side === 'reviewer' ? extension : baseExtension('reviewer');
  const { layout } = deliveryLayoutOf(output, { side: 'reviewer', extension: used });
  return reviewerVerdictSchema(options.payload, used).safeParse(layout);
}

/**
 * The flat legacy layout of a record — what the prompt renderer shows, byte for byte as before the
 * delivery layout (`delivery-legacy.ts`): a legacy record as it is; a delivery-layout one spread
 * back in its contract's `toOutput` order (`extension`, else the one its contract registered).
 */
export function flatLegacyView(output: Json, extension?: DeliveryExtension): Json {
  return flattenDeliveryLayout(output, extension ?? extensionFor(output));
}
