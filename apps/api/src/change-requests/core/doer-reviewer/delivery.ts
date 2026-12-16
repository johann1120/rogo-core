// The one writer of a level record (plan-review-on-the-shared-doer-reviewer-base 2.3), and the
// reader re-exported beside it. Nothing else assembles a record's parts or picks one out by key.
//
// Every part has one writer (contract rule 5). A level's contract hands its OWN parts — its
// payload, its verdict (a reviewer's `decision` and `comments`), its `forWorkflow` facts and the
// extension parts and delivered fields it computes; the framework hands the rest — the identity,
// the upstream, the obligation step's parts, the recorded checks, the documents written and the
// delivered tree, the run state. `writeDoerDelivery` / `writeReviewerVerdict` assemble them in
// the delivery layout (`@rogo/api-schemas` `delivery-parts.ts`) and validate the record against
// the contract's declaration (`contract.ts`): its payload schema and its extension. A key that is
// no part, an extension part the contract did not declare, a part handed twice, or a value its
// schema refuses throws `DeliveryWriteError` — a record is written whole or not at all.
//
// The payload is stored exactly as handed, never as the schema parsed it, and the same holds for
// every part: the writer validates and keeps the caller's value. Beside it a doer's record carries
// the writer's fingerprint of its payload, `delivered.payloadDigest` (plan-review-on-the-shared-
// doer-reviewer-base 3.3) — the digest of the payload as its schema parsed it, which is what a
// reader that reads the payload through its stored schema digests — so a reader compares saved
// with saved (`exact-design-delivery.ts`, `revise-run.ts`, `checkpoint.ts`) and never re-derives
// it from a payload a later schema reads differently.
//
// Pure: no I/O, no clock.

import type {
  CarriedAnswers,
  ClaimVerdict,
  CompletionPart,
  DeliveredConformanceRow,
  DeliveryExtension,
  DeliveryIdentityRecord,
  DeliveryReadOptions,
  DoerDelivery,
  DoerDeliveryRecord,
  FailedEntryRecord,
  ForWorkflow,
  ObligationLedger,
  OutOfBoundsPart,
  ReviewedPart,
  ReviewerVerdict,
  ReviewerVerdictRecord,
  RunPart,
  UpstreamRef,
} from '@rogo/api-schemas';
import {
  attestationsPartSchema,
  baseExtension,
  carriedAnswersSchema,
  completionPartSchema,
  DELIVERED_BASE_SHAPE,
  deliveredConformanceRowSchema,
  deliveryClaimsSchema,
  deliveryExtensionOf,
  deliveryIdentitySchema,
  deliveryObligationsSchema,
  deliverySideOf,
  doerDeliverySchema,
  failedEntrySchema,
  isDeliveryLayout,
  readDelivery,
  readDoerDelivery,
  readReviewerVerdict,
  recordedCheckSchema,
  reviewedPartSchema,
  reviewerVerdictSchema,
  revisePartSchema,
  runPartSchema,
  stepOutputSchema,
  upstreamRefSchema,
} from '@rogo/api-schemas';
import { prettifyError, type ZodType, z } from 'zod';

import { payloadDigest } from '../../../shared/core/domain/content-digest.js';
import { DELIVERY_TREE_EXCLUSION } from '../domain/delivery-only-paths.js';
import type { DeliveryContract, RecordedCheckInput, StepOutputContract } from './contract.js';

export {
  deliveryLayoutOf,
  deliverySideOf,
  flatLegacyView,
  isDeliveryLayout,
  parseDoerDelivery,
  parseReviewerVerdict,
  readDelivery,
  readDeliveryRunPart,
  readDoerDelivery,
  readReviewerVerdict,
} from '@rogo/api-schemas';

/**
 * Whether an output is a level's record in the delivery layout (it carries the framework's
 * `identity.side`) — as a plain answer, for code that holds the output under a wider type.
 */
export function inDeliveryLayout(output: unknown): boolean {
  return isDeliveryLayout(output);
}

/** A record the writer refused: what was wrong with it. */
export class DeliveryWriteError extends Error {
  constructor(
    readonly contractId: string,
    message: string,
  ) {
    super(`${contractId}: ${message}`);
    this.name = 'DeliveryWriteError';
  }
}

type ExtensionInput<E extends DeliveryExtension> = {
  readonly [K in keyof E['parts']]?: unknown;
};

type DeliveredInput<E extends DeliveryExtension> = {
  readonly [K in keyof E['delivered']]?: unknown;
};

/** What a doer's contract hands the writer: its own work. */
export interface DoerOwnParts<P, E extends DeliveryExtension = DeliveryExtension> {
  readonly summary: string;
  readonly payload: P;
  readonly forWorkflow?: ForWorkflow;
  // The fields its pair adds under `delivered` that it computes (the designer's rendered sections).
  readonly delivered?: DeliveredInput<E>;
  readonly extensions?: ExtensionInput<E>;
}

/** What the framework hands the writer for a doer's record. */
export interface DoerFrameworkParts<E extends DeliveryExtension = DeliveryExtension> {
  readonly identity: Omit<DeliveryIdentityRecord, 'side'>;
  readonly completion?: CompletionPart;
  readonly upstream?: readonly UpstreamRef[];
  readonly obligations?: {
    readonly ledger?: ObligationLedger;
    readonly outOfBounds?: readonly OutOfBoundsPart[];
  };
  readonly documentConformance?: readonly DeliveredConformanceRow[];
  readonly carriedAnswers?: CarriedAnswers;
  readonly claims?: readonly ClaimVerdict[];
  readonly checks?: readonly RecordedCheckInput[];
  readonly delivered?: {
    readonly documents?: readonly string[];
    readonly deliveredTree?: string;
    // The exclusion set the tree was taken with (`DELIVERY_TREE_EXCLUSION`), handed with it.
    readonly treeExclusion?: string;
  } & DeliveredInput<E>;
  readonly run?: RunPart;
  readonly revise?: { readonly failedList: readonly FailedEntryRecord[] };
  // The extension parts the obligation step writes (a design review's escapes, its challenges).
  readonly extensions?: ExtensionInput<E>;
}

/** What a reviewer's contract hands the writer: its verdict. */
export interface ReviewerOwnParts<P, E extends DeliveryExtension = DeliveryExtension> {
  readonly summary: string;
  readonly payload: P;
  readonly decision: 'approved' | 'rejected';
  readonly comments: string;
  readonly forWorkflow?: ForWorkflow;
  readonly delivered?: DeliveredInput<E>;
  readonly extensions?: ExtensionInput<E>;
}

/** What the framework hands the writer for a reviewer's record. */
export interface ReviewerFrameworkParts<E extends DeliveryExtension = DeliveryExtension> {
  readonly identity: Omit<DeliveryIdentityRecord, 'side'>;
  readonly completion?: CompletionPart;
  readonly reviewed?: ReviewedPart;
  readonly documentConformance?: readonly DeliveredConformanceRow[];
  readonly claims?: readonly ClaimVerdict[];
  readonly attestations?: {
    readonly upstreamConformance?: readonly unknown[];
    readonly attestedLedgers?: Readonly<Record<string, string>>;
    readonly claimsNotDelivered?: readonly unknown[];
    readonly carriedConfirms?: readonly unknown[];
  };
  // Present means stamped: an agent reviewer's list, `[]` on an approval; absent for a person.
  readonly failedList?: readonly FailedEntryRecord[];
  readonly gateFailedList?: readonly FailedEntryRecord[];
  readonly delivered?: { readonly documents?: readonly string[] } & DeliveredInput<E>;
  readonly run?: RunPart;
  readonly extensions?: ExtensionInput<E>;
}

const DOER_OWN = new Set(['summary', 'payload', 'forWorkflow', 'delivered', 'extensions']);
const DOER_FRAMEWORK = new Set([
  'identity',
  'completion',
  'upstream',
  'obligations',
  'documentConformance',
  'carriedAnswers',
  'claims',
  'checks',
  'delivered',
  'run',
  'revise',
  'extensions',
]);
const REVIEWER_OWN = new Set([
  'summary',
  'payload',
  'decision',
  'comments',
  'forWorkflow',
  'delivered',
  'extensions',
]);
const REVIEWER_FRAMEWORK = new Set([
  'identity',
  'completion',
  'reviewed',
  'documentConformance',
  'claims',
  'attestations',
  'failedList',
  'gateFailedList',
  'delivered',
  'run',
  'extensions',
]);
const BASE_DELIVERED = new Set(['documents', 'deliveredTree', 'treeExclusion', 'payloadDigest']);

// A key its writer does not hand is a loose key: refused, never dropped.
function refuseLooseKeys(
  contractId: string,
  who: string,
  parts: object,
  allowed: Set<string>,
): void {
  for (const key of Object.keys(parts)) {
    if (!allowed.has(key))
      throw new DeliveryWriteError(contractId, `${who} hands no part '${key}'`);
  }
}

// The entries of two hands of one part, each name from one writer only.
function merged(
  contractId: string,
  what: string,
  own: object | undefined,
  framework: object | undefined,
): Map<string, unknown> {
  const entries = new Map<string, unknown>();
  for (const hand of [own, framework]) {
    for (const [key, value] of Object.entries(hand ?? {})) {
      if (value === undefined) continue;
      if (entries.has(key)) {
        throw new DeliveryWriteError(contractId, `${what} '${key}' is handed by two writers`);
      }
      entries.set(key, value);
    }
  }
  return entries;
}

function extensionEntries(
  contract: DeliveryContract<unknown>,
  own: object | undefined,
  framework: object | undefined,
): [string, unknown][] {
  const entries = merged(contract.contractId, 'extension part', own, framework);
  const declared = new Set(Object.keys(contract.extension.parts));
  for (const name of entries.keys()) {
    if (!declared.has(name)) {
      throw new DeliveryWriteError(contract.contractId, `no extension part '${name}' is declared`);
    }
  }
  // In the declaration's order.
  return Object.keys(contract.extension.parts)
    .filter((name) => entries.has(name))
    .map((name) => [name, entries.get(name)]);
}

function deliveredOf(
  contract: DeliveryContract<unknown>,
  own: object | undefined,
  framework: object | undefined,
): Record<string, unknown> {
  for (const key of Object.keys(own ?? {})) {
    if (BASE_DELIVERED.has(key)) {
      throw new DeliveryWriteError(contract.contractId, `'${key}' is the framework's to deliver`);
    }
  }
  if (framework !== undefined && 'payloadDigest' in framework) {
    throw new DeliveryWriteError(contract.contractId, "'payloadDigest' is the writer's own");
  }
  const entries = merged(contract.contractId, 'delivered field', own, framework);
  const documents = entries.get('documents');
  entries.delete('documents');
  return {
    documents: Array.isArray(documents) ? [...(documents as unknown[])] : [],
    ...Object.fromEntries(entries),
  };
}

// The level the contract declared, for the record's identity.
function levelOf(contract: DeliveryContract<unknown>): { levelId?: string } {
  return contract.levelId === undefined ? {} : { levelId: contract.levelId };
}

// The record without the keys left out, in the order given.
function compact(entries: [string, unknown][]): Record<string, unknown> {
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
}

function copied<T>(value: readonly T[] | undefined): T[] | undefined {
  return value === undefined ? undefined : [...value];
}

// The record schema of each declaration, built once per payload schema and extension (a contract's
// per-run variant builds a new declaration over the same two): `doerDeliverySchema` and
// `reviewerVerdictSchema` assemble a new object schema on every call.
const RECORD_SCHEMAS = new WeakMap<ZodType, WeakMap<DeliveryExtension, ZodType>>();

function recordSchemaOf(contract: DeliveryContract<unknown>): ZodType {
  const byExtension =
    RECORD_SCHEMAS.get(contract.payloadSchema) ?? new WeakMap<DeliveryExtension, ZodType>();
  RECORD_SCHEMAS.set(contract.payloadSchema, byExtension);
  const known = byExtension.get(contract.extension);
  if (known !== undefined) return known;
  const schema =
    contract.side === 'doer'
      ? doerDeliverySchema(contract.payloadSchema, contract.extension)
      : reviewerVerdictSchema(contract.payloadSchema, contract.extension);
  byExtension.set(contract.extension, schema);
  return schema;
}

// The record as handed, once its schema accepts it, and the payload as that schema parsed it.
function validated<R>(
  contract: DeliveryContract<unknown>,
  record: R,
): { record: R; parsedPayload: unknown } {
  const parsed = recordSchemaOf(contract).safeParse(record);
  if (!parsed.success) {
    throw new DeliveryWriteError(contract.contractId, prettifyError(parsed.error));
  }
  // The caller's values, as handed: the schema checks them and changes nothing.
  return { record, parsedPayload: (parsed.data as { payload?: unknown }).payload };
}

/**
 * A doer delivery's saved payload fingerprint (`delivered.payloadDigest`), read through the
 * reader; null on a record written before the writer saved one — its reader computes it from the
 * payload, as before.
 */
export function savedPayloadDigestOf(output: unknown): string | null {
  return readDoerDelivery(output, { side: 'doer' }).delivered.payloadDigest;
}

/**
 * A doer's record, assembled from its contract's own parts and the framework's, in the delivery
 * layout, and validated against the contract's declaration. Throws `DeliveryWriteError`.
 */
export function writeDoerDelivery<P, E extends DeliveryExtension>(
  contract: DeliveryContract<P, 'doer', E>,
  own: DoerOwnParts<P, E>,
  framework: DoerFrameworkParts<E>,
): DoerDeliveryRecord<P> {
  const { contractId } = contract;
  refuseLooseKeys(contractId, 'the contract', own, DOER_OWN);
  refuseLooseKeys(contractId, 'the framework', framework, DOER_FRAMEWORK);
  const obligations =
    framework.obligations === undefined
      ? undefined
      : compact([
          ['ledger', framework.obligations.ledger],
          ['outOfBounds', copied(framework.obligations.outOfBounds)],
        ]);
  const record = compact([
    ['shape', 'structured'],
    ['summary', own.summary],
    ['contractId', contractId],
    ['identity', { side: 'doer', ...levelOf(contract), ...framework.identity }],
    ['upstream', copied(framework.upstream)],
    ['payload', own.payload],
    ['completion', framework.completion],
    ['obligations', obligations],
    ['documentConformance', copied(framework.documentConformance)],
    ['carriedAnswers', framework.carriedAnswers],
    ['claims', copied(framework.claims)],
    ['checks', copied(framework.checks)],
    ['delivered', deliveredOf(contract, own.delivered, framework.delivered)],
    ['forWorkflow', own.forWorkflow],
    ['run', framework.run],
    [
      'revise',
      framework.revise === undefined ? undefined : { failedList: [...framework.revise.failedList] },
    ],
    ...extensionEntries(contract, own.extensions, framework.extensions),
  ]) as unknown as DoerDeliveryRecord<P>;
  const checked = validated(contract, record);
  // The fingerprint of the payload as its schema read it — what every reader digests.
  return {
    ...checked.record,
    delivered: { ...checked.record.delivered, payloadDigest: payloadDigest(checked.parsedPayload) },
  };
}

/**
 * A reviewer's record, assembled from its contract's verdict and the framework's parts, in the
 * delivery layout, and validated against the contract's declaration. Throws `DeliveryWriteError`.
 */
export function writeReviewerVerdict<P, E extends DeliveryExtension>(
  contract: DeliveryContract<P, 'reviewer', E>,
  own: ReviewerOwnParts<P, E>,
  framework: ReviewerFrameworkParts<E>,
): ReviewerVerdictRecord<P> {
  const { contractId } = contract;
  refuseLooseKeys(contractId, 'the contract', own, REVIEWER_OWN);
  refuseLooseKeys(contractId, 'the framework', framework, REVIEWER_FRAMEWORK);
  const attestations =
    framework.attestations === undefined
      ? undefined
      : compact([
          ['upstreamConformance', copied(framework.attestations.upstreamConformance)],
          ['attestedLedgers', framework.attestations.attestedLedgers],
          ['claimsNotDelivered', copied(framework.attestations.claimsNotDelivered)],
          ['carriedConfirms', copied(framework.attestations.carriedConfirms)],
        ]);
  const record = compact([
    ['shape', 'structured'],
    ['summary', own.summary],
    ['contractId', contractId],
    ['identity', { side: 'reviewer', ...levelOf(contract), ...framework.identity }],
    ['reviewed', framework.reviewed],
    ['payload', own.payload],
    ['completion', framework.completion],
    ['decision', own.decision],
    ['comments', own.comments],
    ['documentConformance', copied(framework.documentConformance)],
    ['claims', copied(framework.claims)],
    ['attestations', attestations],
    ['failedList', copied(framework.failedList)],
    ['gateFailedList', copied(framework.gateFailedList)],
    ['delivered', deliveredOf(contract, own.delivered, framework.delivered)],
    ['forWorkflow', own.forWorkflow],
    ['run', framework.run],
    ...extensionEntries(contract, own.extensions, framework.extensions),
  ]) as unknown as ReviewerVerdictRecord<P>;
  return validated(contract, record).record;
}

// The step-output schema of each non-level contract's declaration, built once.
const STEP_OUTPUT_SCHEMAS = new WeakMap<StepOutputContract<unknown>, ZodType>();

function stepOutputSchemaOf(contract: StepOutputContract<unknown>): ZodType {
  const known = STEP_OUTPUT_SCHEMAS.get(contract);
  if (known !== undefined) return known;
  const schema = stepOutputSchema(contract.payloadSchema, contract.declaration);
  STEP_OUTPUT_SCHEMAS.set(contract, schema);
  return schema;
}

/**
 * A step output of a contract that is no level's doer or reviewer (the triages, the intakes, the
 * merge resolution), as its contract's `toOutput` builds it: the flat step-output shape, validated
 * against the contract's step-output declaration (`stepOutputContract`) — its payload schema and
 * every hoisted field it declares. Stored exactly as handed. Throws `DeliveryWriteError`.
 */
export function writeStepOutput<O extends Record<string, unknown>, P>(
  contract: StepOutputContract<P>,
  output: O,
): O {
  const parsed = stepOutputSchemaOf(contract).safeParse(output);
  if (!parsed.success) {
    throw new DeliveryWriteError(contract.contractId, prettifyError(parsed.error));
  }
  return output;
}

// ── the framework's later parts ──────────────────────────────────────────────

/**
 * The parts the framework adds to a record its contract's writer already assembled, each as the
 * stage that owns it delivers it (inventory §1): the obligation step's, the re-check's stamps, the
 * panel's, the engine's documents and run state, the executor's delivered tree and a final fix's
 * commit. A part of the other side is refused.
 */
export interface DeliveryAmendment {
  readonly completion?: CompletionPart | undefined;
  // The parts as their stages hold them; each is validated as its part's schema reads it. An
  // absent value — or a field part whose fields are all absent — adds nothing.
  readonly identity?: Omit<DeliveryIdentityRecord, 'side'> | undefined;
  readonly upstream?: readonly UpstreamRef[] | undefined;
  readonly reviewed?: ReviewedPart | undefined;
  readonly obligations?:
    | {
        readonly ledger?: ObligationLedger | undefined;
        readonly outOfBounds?: readonly object[] | undefined;
      }
    | undefined;
  readonly documentConformance?: readonly object[] | undefined;
  readonly carriedAnswers?: object | undefined;
  readonly claims?: readonly object[] | undefined;
  readonly checks?: readonly RecordedCheckInput[] | undefined;
  readonly attestations?:
    | {
        readonly upstreamConformance?: readonly unknown[] | undefined;
        readonly attestedLedgers?: Readonly<Record<string, string>> | undefined;
        readonly claimsNotDelivered?: readonly unknown[] | undefined;
        readonly carriedConfirms?: readonly unknown[] | undefined;
      }
    | undefined;
  readonly failedList?: readonly object[] | undefined;
  readonly gateFailedList?: readonly object[] | undefined;
  readonly delivered?:
    | {
        readonly documents?: readonly string[];
        readonly deliveredTree?: string;
        readonly treeExclusion?: string;
      }
    | undefined;
  readonly run?: RunPart | undefined;
  readonly revise?: { readonly failedList: readonly object[] } | undefined;
  readonly extensions?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * What an amendment may write again: a field its stage owns outright — a re-check's stamped
 * `attestations.upstreamConformance` rows over the rows it stamps.
 */
export type DeliveryReplacement = 'attestations.upstreamConformance' | 'completion';

// The parts made of fields, each field with one writer: an amendment adds fields to them.
const FIELD_PARTS = new Set(['identity', 'obligations', 'attestations', 'delivered', 'run']);
const DOER_ONLY = new Set(['upstream', 'obligations', 'carriedAnswers', 'checks', 'revise']);
const REVIEWER_ONLY = new Set(['reviewed', 'attestations', 'failedList', 'gateFailedList']);

// Each base part's schema, as the record's schema holds it (`doerDeliverySchema`,
// `reviewerVerdictSchema`): what an amended part is validated with. `delivered` is the
// extension's (`deliveredPartSchemaOf`).
const PART_SCHEMAS: ReadonlyMap<string, ZodType> = new Map<string, ZodType>([
  ['identity', deliveryIdentitySchema],
  ['completion', completionPartSchema],
  ['upstream', z.array(upstreamRefSchema)],
  ['reviewed', reviewedPartSchema],
  ['obligations', deliveryObligationsSchema],
  ['documentConformance', z.array(deliveredConformanceRowSchema)],
  ['carriedAnswers', carriedAnswersSchema],
  ['claims', deliveryClaimsSchema],
  ['checks', z.array(recordedCheckSchema)],
  ['attestations', attestationsPartSchema],
  ['failedList', z.array(failedEntrySchema)],
  ['gateFailedList', z.array(failedEntrySchema)],
  ['run', runPartSchema],
  ['revise', revisePartSchema],
]);

// The `delivered` part's schema of an extension: the base fields and the pair's own, built once.
const DELIVERED_SCHEMAS = new WeakMap<DeliveryExtension, ZodType>();

function deliveredPartSchemaOf(extension: DeliveryExtension): ZodType {
  const known = DELIVERED_SCHEMAS.get(extension);
  if (known !== undefined) return known;
  const own = Object.fromEntries(
    Object.entries(extension.delivered).map(([name, schema]) => [name, schema.optional()]),
  );
  const schema = z.strictObject({ ...DELIVERED_BASE_SHAPE, ...own });
  DELIVERED_SCHEMAS.set(extension, schema);
  return schema;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function storedField(record: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(record, key)?.value as unknown;
}

function listCopy(value: unknown): unknown {
  return Array.isArray(value) ? [...(value as unknown[])] : value;
}

// The fields of a field part (or the extension parts) an amendment hands, the absent left out.
function handedFields(value: unknown): [string, unknown][] {
  return Object.entries(recordOf(value)).filter(([, field]) => field !== undefined);
}

// Whether a field part's field may be written over: one the amendment replaces, or the empty
// `documents` the contract's writer leaves for the engine to stamp with what was written.
function writable(part: string, field: string, current: unknown, replace: ReadonlySet<string>) {
  if (current === undefined || replace.has(`${part}.${field}`)) return true;
  return part === 'delivered' && field === 'documents' && Array.isArray(current)
    ? current.length === 0
    : false;
}

interface Amending {
  readonly contractId: string;
  readonly record: Record<string, unknown>;
  readonly extension: DeliveryExtension;
  readonly replace: ReadonlySet<string>;
  // The parts the amendment writes, each as it will be stored.
  readonly written: Map<string, unknown>;
}

// A part as written, validated with its own schema — the rest of the record was validated by the
// writer that assembled it and is not read again.
function write(at: Amending, name: string, value: unknown, schema: ZodType | undefined): void {
  const parsed = schema?.safeParse(value);
  if (parsed !== undefined && !parsed.success) {
    throw new DeliveryWriteError(at.contractId, `${name}: ${prettifyError(parsed.error)}`);
  }
  at.written.set(name, value);
}

function amendField(at: Amending, name: string, fields: [string, unknown][]): void {
  const current = recordOf(storedField(at.record, name));
  const next = new Map(Object.entries(current));
  for (const [field, value] of fields) {
    if (!writable(name, field, storedField(current, field), at.replace)) {
      throw new DeliveryWriteError(at.contractId, `${name} '${field}' is already written`);
    }
    next.set(field, listCopy(value));
  }
  const schema =
    name === 'delivered' ? deliveredPartSchemaOf(at.extension) : PART_SCHEMAS.get(name);
  write(at, name, Object.fromEntries(next), schema);
}

function amendExtensions(at: Amending, parts: [string, unknown][]): void {
  const declared = new Map(Object.entries(at.extension.parts));
  for (const [part, value] of parts) {
    const declaration = declared.get(part);
    if (declaration === undefined) {
      throw new DeliveryWriteError(at.contractId, `no extension part '${part}' is declared`);
    }
    if (storedField(at.record, part) !== undefined) {
      throw new DeliveryWriteError(at.contractId, `extension part '${part}' is already written`);
    }
    write(at, part, listCopy(value), declaration.schema);
  }
}

function amendPart(at: Amending, name: string, value: unknown): void {
  const completionOwner = name === 'completion' && at.replace.has('completion');
  if (storedField(at.record, name) !== undefined && !completionOwner) {
    throw new DeliveryWriteError(at.contractId, `part '${name}' is already written`);
  }
  write(at, name, listCopy(value), PART_SCHEMAS.get(name));
}

// The `checks` part, one writer per check (plan-review-on-the-shared-doer-reviewer-base 4.1): the
// doer's gate records its own checks through the contract's writer, the obligation step adds the
// engine's (`obligation-ledger`, `claims`) after them. A check already recorded is refused.
function amendChecks(at: Amending, value: unknown): void {
  const stored = storedField(at.record, 'checks');
  const current: unknown[] = Array.isArray(stored) ? [...(stored as unknown[])] : [];
  const recorded = new Set(current.map((entry) => checkIdOf(entry)));
  const added = Array.isArray(value) ? (value as unknown[]) : [value];
  for (const entry of added) {
    const checkId = checkIdOf(entry);
    if (recorded.has(checkId)) {
      throw new DeliveryWriteError(at.contractId, `check '${String(checkId)}' is already recorded`);
    }
    recorded.add(checkId);
  }
  write(at, 'checks', [...current, ...added], PART_SCHEMAS.get('checks'));
}

function checkIdOf(entry: unknown): unknown {
  return entry !== null && typeof entry === 'object' ? storedField(entry, 'checkId') : undefined;
}

/**
 * A delivery-layout record with the framework's later parts added — each through this writer, so a
 * part is never a loose key. Each part it writes is validated with that part's schema (its
 * extension's for an extension part and `delivered`); the rest of the record, its payload among it,
 * was validated whole by the writer that assembled it (`writeDoerDelivery`,
 * `writeReviewerVerdict`) and is not parsed again. A part, or a field of a field part, already
 * written is refused unless the amendment replaces it — the `checks` part takes the entries of
 * checks not yet recorded, one writer per check; a part of the other side, or an undeclared
 * extension part, is refused. Throws `DeliveryWriteError`.
 */
export function amendDelivery<R extends Record<string, unknown>>(
  record: R,
  amendment: DeliveryAmendment,
  options: { contract?: DeliveryContract<unknown>; replace?: readonly DeliveryReplacement[] } = {},
): R {
  const stored = storedField(record, 'contractId');
  const contractId = typeof stored === 'string' ? stored : 'unknown';
  if (!inDeliveryLayout(record)) {
    throw new DeliveryWriteError(contractId, 'only a record in the delivery layout is amended');
  }
  const side = deliverySideOf(record);
  const at: Amending = {
    contractId,
    record,
    extension:
      options.contract?.extension ?? deliveryExtensionOf(contractId) ?? baseExtension(side),
    replace: new Set(options.replace),
    written: new Map(),
  };
  const otherSide = side === 'doer' ? REVIEWER_ONLY : DOER_ONLY;
  for (const [name, value] of Object.entries(amendment)) {
    const fields = name === 'extensions' || FIELD_PARTS.has(name) ? handedFields(value) : null;
    if (value === undefined || fields?.length === 0) continue;
    if (otherSide.has(name)) {
      throw new DeliveryWriteError(contractId, `a ${side} record has no part '${name}'`);
    }
    if (name === 'extensions') amendExtensions(at, fields ?? []);
    else if (name === 'checks') amendChecks(at, value);
    else if (fields === null) amendPart(at, name, value);
    else amendField(at, name, fields);
  }
  return { ...record, ...Object.fromEntries(at.written) };
}

/** The completion writer retains assessment history while replacing only the active handoff. */
export function recordCompletion<R extends Record<string, unknown>>(
  record: R,
  next: CompletionPart,
): R {
  const current = readDelivery(record).completion;
  if (current === null)
    throw new DeliveryWriteError('completion', 'the saved completion part is unreadable');
  const completion = advanceCompletionPart(current, next);
  if (!inDeliveryLayout(record)) {
    if (storedField(record, 'shape') !== 'system_result')
      throw new DeliveryWriteError(
        'completion',
        'only a delivery or system result may carry an assessment',
      );
    return { ...record, completion: completionPartSchema.parse(completion) };
  }
  return amendDelivery(record, { completion }, { replace: ['completion'] });
}

/** The one part writer also serves a crash-proof draft's current source receipts. */
export function advanceCompletionPart(
  current: CompletionPart | undefined,
  next: CompletionPart,
): CompletionPart {
  const assessments = new Map(
    [...next.assessments, ...(current?.assessments ?? [])].map((assessment) => [
      assessment.inputDigest,
      assessment,
    ]),
  );
  const currentDigest = next.handoff?.assessment.inputDigest ?? next.current ?? current?.current;
  const sources = new Map(
    [...(current?.sourceAssessments ?? []), ...(next.sourceAssessments ?? [])].map((entry) => [
      entry.source,
      entry,
    ]),
  );
  const external = new Map(
    [...(current?.externalSourceAssessments ?? []), ...(next.externalSourceAssessments ?? [])].map(
      (pointer) => [pointer.source, pointer],
    ),
  );
  return completionPartSchema.parse({
    assessments: [...assessments.values()],
    ...(next.handoff !== undefined && { handoff: next.handoff }),
    ...(currentDigest === undefined ? {} : { current: currentDigest }),
    ...(external.size === 0 ? {} : { externalSourceAssessments: [...external.values()] }),
    ...(sources.size === 0 ? {} : { sourceAssessments: [...sources.values()] }),
  });
}

/** The references a run was handed, as the engine holds them when its record is closed. */
export interface RunReferences {
  // The ancestor deliveries by id it was told (3.2); absent: none.
  readonly upstream?: readonly UpstreamRef[] | undefined;
  // A reviewer's `reviewed` part (4.3); absent: it judged none (a run outside a gate).
  readonly reviewed?: ReviewedPart | undefined;
}

/**
 * The reference parts a run's record still lacks, as an amendment (`amendDelivery`): a doer's
 * `upstream` — the ancestors by id it was built on (plan-review-on-the-shared-doer-reviewer-base
 * 3.2), `[]` for a run told none — and a reviewer's `reviewed` — the delivery it judged (4.3), by
 * record and digest, nulls where it judged none, with the upstream it was handed. A part the
 * record already holds (its contract's writer or an earlier stage wrote it) is left alone: each part
 * has one writer.
 */
export function runReferencesAmendment(
  record: Record<string, unknown>,
  run: RunReferences,
): Pick<DeliveryAmendment, 'upstream' | 'reviewed'> {
  const upstream = [...(run.upstream ?? [])];
  if (deliverySideOf(record) === 'doer') {
    return storedField(record, 'upstream') === undefined ? { upstream } : {};
  }
  if (storedField(record, 'reviewed') !== undefined) return {};
  return { reviewed: run.reviewed ?? { recordId: null, delivered: null, upstream } };
}

/**
 * The parts an amendment writes, each as `amendDelivery` stores it: the merge patch that brings a
 * record already persisted up to the amended one (`mergeOutputData`) — the parts the amendment
 * names, an extension part by its own name. Throws `DeliveryWriteError` as `amendDelivery` does.
 */
export function deliveryAmendmentPatch(
  record: Record<string, unknown>,
  amendment: DeliveryAmendment,
  options: { contract?: DeliveryContract<unknown>; replace?: readonly DeliveryReplacement[] } = {},
): Record<string, unknown> {
  const amended = amendDelivery(record, amendment, options);
  const names = Object.entries(amendment).flatMap(([name, value]): string[] => {
    if (value === undefined) return [];
    return name === 'extensions' ? Object.keys(recordOf(value)) : [name];
  });
  return Object.fromEntries(names.map((name) => [name, storedField(amended, name)]));
}

/** What the engine's run adds to a step output (`amendStepOutput`). */
export interface StepOutputRunKeys {
  readonly written: string[];
  readonly degraded: boolean;
  // A planned revise's failed list; empty: none.
  readonly revised: readonly object[];
  // A reviewer's payload; absent: the run is no reviewer's.
  readonly reviewerPayload?: unknown;
}

/**
 * A step output — a contract that is no level's doer or reviewer, or a record written before the
 * delivery layout — with the engine's run keys, in the flat layout as it always held them: the
 * documents written, `degraded`, a planned revise's failed list (`reviseFailedList`), and a
 * reviewer's payload copied under `structuredVerdict` where its contract wrote no copy.
 */
export function amendStepOutput(
  output: Record<string, unknown>,
  run: StepOutputRunKeys,
): Record<string, unknown> {
  const amended: Record<string, unknown> = {
    ...output,
    documents: run.written,
    degraded: run.degraded,
  };
  if (run.revised.length > 0) amended['reviseFailedList'] = run.revised;
  if (run.reviewerPayload !== undefined && storedField(amended, 'structuredVerdict') === undefined)
    amended['structuredVerdict'] = run.reviewerPayload;
  return amended;
}

/**
 * A doer's delivery read through its contract's declaration, its payload typed: null when the
 * stored payload does not parse with the contract's schema (the untyped reader,
 * `readDoerDelivery`, still reads it).
 */
export function readDoerDeliveryOf<P, E extends DeliveryExtension>(
  contract: DeliveryContract<P, 'doer', E>,
  output: unknown,
  identity?: DeliveryReadOptions['identity'],
): DoerDelivery<P, E> | null {
  const read = readDoerDelivery(output, {
    extension: contract.extension,
    side: 'doer',
    ...(identity !== undefined && { identity }),
  });
  const payload = contract.payloadSchema.safeParse(read.payload);
  return payload.success ? { ...read, payload: payload.data } : null;
}

/** A reviewer's verdict read through its contract's declaration, its payload typed; null as above. */
export function readReviewerVerdictOf<P, E extends DeliveryExtension>(
  contract: DeliveryContract<P, 'reviewer', E>,
  output: unknown,
  identity?: DeliveryReadOptions['identity'],
): ReviewerVerdict<P, E> | null {
  const read = readReviewerVerdict(output, {
    extension: contract.extension,
    side: 'reviewer',
    ...(identity !== undefined && { identity }),
  });
  const payload = contract.payloadSchema.safeParse(read.payload);
  return payload.success ? { ...read, payload: payload.data } : null;
}

// ── staleness: is a verdict on the delivery under review (plan-review-on-the-shared-doer-reviewer-
// base 4.3, contract rule 3) ───────────────────────────────────────────────────────────────────

/** What a doer's delivery delivered, as a verdict names it and the staleness rule compares it. */
export interface DeliveredIdentity {
  // Its `delivered` digest: a worktree-writing doer's tree (`deliveredTree`), else the writer's
  // payload fingerprint (`payloadDigest`); null on a record that saved neither.
  readonly digest: string | null;
  // A worktree-writing doer's tree and the exclusion set it was taken with; null without.
  readonly tree: string | null;
  readonly treeExclusion: string | null;
}

/** A doer's record's `DeliveredIdentity`, read through the reader. */
export function deliveredIdentityOf(output: unknown): DeliveredIdentity {
  const { delivered } = readDoerDelivery(output, { side: 'doer' });
  return {
    digest: delivered.deliveredTree ?? delivered.payloadDigest,
    tree: delivered.deliveredTree,
    treeExclusion: delivered.deliveredTree === null ? null : delivered.treeExclusion,
  };
}

/** A doer delivery, named as a verdict names it. */
export interface JudgedDelivery {
  readonly recordId: string;
  readonly activityType: string;
  readonly delivered: DeliveredIdentity;
}

/** A verdict's `reviewed` part: the delivery it judged, by record and digest, and its upstream. */
export function reviewedPartOf(
  judged: JudgedDelivery | null,
  upstream: readonly UpstreamRef[],
  // An aggregating reviewer's whole-CR tree identity (5.5): the tree it was dispatched on.
  tree?: string,
): ReviewedPart {
  return {
    recordId: judged?.recordId ?? null,
    delivered: judged?.delivered.digest ?? null,
    upstream: [...upstream],
    ...(tree !== undefined && { tree }),
  };
}

/**
 * The tree a reviewer was dispatched on: the worktree as a tree id, taken with an exclusion set
 * (`exclusion`, its marker) — or why it could not be taken. Null: none was taken (no tree to
 * compare it with).
 */
export type TreeUnderReview =
  | { readonly tree: string; readonly exclusion: string }
  | { readonly unreadable: string }
  | null;

export type ReviewStaleness =
  | { readonly status: 'current' }
  // The record is the one under review, and its tree could not be compared: a tree taken before
  // the exclusion set existed, or a tree under review that could not be taken. Never stale.
  | { readonly status: 'not_checked'; readonly reason: string }
  | { readonly status: 'stale'; readonly message: string };

export interface ReviewStalenessInput {
  // The delivery the verdict judged: the one the reviewer was dispatched on.
  readonly judged: JudgedDelivery;
  // The delivery under review now (the gate's latest delivery of the producer); null: not known.
  readonly underReview: JudgedDelivery | null;
  readonly treeUnderReview: TreeUnderReview;
}

/**
 * The Staleness service (the plan's common services): whether a verdict is on the delivery under
 * review. Stale when the delivery under review is another record, or the same record delivered
 * again, or — for a worktree-writing doer whose tree was taken with the exclusion set now named —
 * when the tree the reviewer was dispatched on is not its delivered tree. A tree taken without the
 * set (a legacy record), or one under review that could not be taken, is `not_checked`. Pure.
 */
export function reviewStalenessOf(input: ReviewStalenessInput): ReviewStaleness {
  const { judged, underReview } = input;
  const named = `${judged.activityType} record ${judged.recordId}`;
  if (underReview !== null && underReview.recordId !== judged.recordId) {
    return {
      status: 'stale',
      message:
        `stale review: the verdict judged ${named}, but the delivery under review is ` +
        `${underReview.activityType} record ${underReview.recordId}`,
    };
  }
  const was = judged.delivered.digest;
  const now = underReview?.delivered.digest ?? null;
  if (was !== null && now !== null && was !== now) {
    return {
      status: 'stale',
      message: `stale review: ${named} delivered again (${now}) after the verdict judged its delivery ${was}`,
    };
  }
  return treeStalenessOf(judged, named, input.treeUnderReview);
}

function treeStalenessOf(
  judged: JudgedDelivery,
  named: string,
  under: TreeUnderReview,
): ReviewStaleness {
  return completionTreeStalenessOf(
    judged.delivered.tree,
    judged.delivered.treeExclusion,
    under,
    named,
  );
}

/** Shared comparison for a producer delivery or an aggregate's captured whole tree. */
export function completionTreeStalenessOf(
  tree: string | null,
  treeExclusion: string | null,
  under: TreeUnderReview,
  named: string,
): ReviewStaleness {
  if (tree === null) return { status: 'current' };
  if (treeExclusion !== DELIVERY_TREE_EXCLUSION) {
    return {
      status: 'not_checked',
      reason: `${named}'s delivered tree ${tree} was taken without the delivery-only exclusion set`,
    };
  }
  if (under === null) return { status: 'not_checked', reason: 'no tree under review was taken' };
  if ('unreadable' in under) {
    return { status: 'not_checked', reason: `the tree under review: ${under.unreadable}` };
  }
  if (under.exclusion !== treeExclusion) {
    return {
      status: 'not_checked',
      reason: `the tree under review was taken with ${under.exclusion}, ${named}'s with ${treeExclusion}`,
    };
  }
  if (under.tree === tree) return { status: 'current' };
  return {
    status: 'stale',
    message: `stale review: the tree under review ${under.tree} is not ${named}'s delivered tree ${tree}`,
  };
}
