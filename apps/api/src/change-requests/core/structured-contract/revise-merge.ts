// The revise merge (obligation-list-review-and-scoped-revision 3.2): ONE place where a doer's
// revise envelope becomes the whole payload, for every path a submission takes — the submit tool
// (`build-config.ts`, before the parse) and the engine (before the stored-schema parse: the Null
// host, finalize, file mode and a person's or `user_session` `result.json`). Keyed on the doer
// side of the `reviewProtocol` capability with `apply`, never on an activity type.
//
//   whole     a submission with no `edits` passes through unchanged — a person or a file-mode
//             author may hand in a whole payload, and a run that is not a revise always does
//   merged    the envelope's edits applied onto the gate context's base (`revise`, never the
//             session's draft: a repeat submit in the ready turn merges onto the same base), its
//             protocol fields on top — answers by document and obligation number, the rest
//             replaced — and its `fixes` kept on the payload for the scope rule: checkpoint N+1
//             is N plus these edits, each naming the findings it fixes (verified-review-cycle
//             5.4, `revise-scope-rule.ts`)
//   refused   a stale base, an edit that cannot apply, an envelope on a run that is no revise
//   invalid   an envelope that fails its own shape
//
// Beside it: the revise variant of a doer contract (`reviseVariantOf`) — its advertised tool
// schema, file schema and submit tool take the envelope. The answers a revise carried from its
// base unchanged are `revise-carry.ts`. PURE.

import { findingRevisionShape, reviseEnvelopeShape } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { ZodObject, ZodRawShape } from 'zod';
import { z } from 'zod';
import type { $ZodIssue as ZodIssue } from 'zod/v4/core';

import type { ReviewProtocolAdapter } from '../review-protocol/adapter.js';
import type { ReviseBase } from '../review-protocol/revise-base.js';
import { reviseOf } from '../review-protocol/revise-base.js';
import { advertisedSubmitShape } from './advertised-shape.js';
import type { StructuredContract } from './contract.js';

export const REVISE_STALE_BASE = 'revise_stale_base';
export const REVISE_NOT_APPLIED = 'revise_not_applied';
export const REVISE_WITHOUT_BASE = 'revise_without_base';

// The envelope's own keys; every other key it carries is a protocol field of the whole submit.
const ENVELOPE_KEYS = new Set(['base', 'edits', 'fixes']);

// What each delivery says for itself, never carried from the base: the ready turn's answers, the
// past replies to the retired review threads, its weakest points and answers, a revise's own
// `fixes`.
const PER_DELIVERY_FIELDS: ReadonlySet<string> = new Set([
  'readyCheck',
  'replies',
  'weakestPoints',
  'answers',
  'fixes',
  'responses',
  'responseBase',
]);

const envelopeSchema = z.object({
  base: reviseEnvelopeShape.base,
  edits: reviseEnvelopeShape.edits.default([]),
  fixes: reviseEnvelopeShape.fixes,
});

const responseEnvelope = envelopeSchema.extend(findingRevisionShape);

export type ReviseMerge =
  | { kind: 'whole'; payload: unknown }
  | { kind: 'merged'; payload: Record<string, unknown>; base: ReviseBase }
  | { kind: 'refused'; code: string; reason: string }
  | { kind: 'invalid'; issues: ZodIssue[] };

// The slice of a contract the merge reads.
export interface ReviseMergeContract<TPayload, TGateCtx> {
  submitTool: string;
  reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx>;
}

/** Whether a submission is a revise envelope: an object carrying `edits`. */
export function isReviseEnvelope(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) && 'edits' in raw;
}

/**
 * Whether a submission to this contract is a revise envelope: one carrying `edits`, or — for a
 * doer whose work is read from the tree — one naming its `base`.
 */
export function isReviseSubmission<TPayload, TGateCtx>(
  contract: ReviseMergeContract<TPayload, TGateCtx>,
  raw: unknown,
): raw is Record<string, unknown> {
  if (isReviseEnvelope(raw)) return true;
  const adapter = contract.reviewProtocol;
  return (
    adapter?.side === 'doer' && adapter.workFromTree === true && isRecord(raw) && 'base' in raw
  );
}

/**
 * A submission as the gate judges it: a whole payload unchanged, or an envelope merged onto the
 * gate context's base — or why it cannot be.
 */
export function mergeRevise<TPayload, TGateCtx>(
  contract: ReviseMergeContract<TPayload, TGateCtx>,
  ctx: TGateCtx,
  raw: unknown,
): ReviseMerge {
  const adapter = contract.reviewProtocol;
  // Only a doer that can apply edits takes an envelope; any other contract's payload is its own.
  if (
    !isReviseSubmission(contract, raw) ||
    adapter?.side !== 'doer' ||
    adapter.apply === undefined
  ) {
    return { kind: 'whole', payload: raw };
  }
  const revise = reviseOf(ctx);
  if (revise === undefined) {
    return {
      kind: 'refused',
      code: REVISE_WITHOUT_BASE,
      reason:
        `This run is not a revise — there is no previous delivery to edit. Call ` +
        `\`${contract.submitTool}\` with the whole payload, without \`base\`, \`edits\` or \`fixes\`.`,
    };
  }
  const versioned = adapter.contextOf(ctx)?.findingProtocol === 2;
  const parsed = (versioned ? responseEnvelope : envelopeSchema).safeParse(raw);
  if (!parsed.success) return { kind: 'invalid', issues: parsed.error.issues };
  const { base, edits, fixes } = parsed.data;
  if (base.recordId !== revise.baseRecordId || base.digest !== revise.baseDigest) {
    return {
      kind: 'refused',
      code: REVISE_STALE_BASE,
      reason:
        `The base is stale: this revise edits record \`${revise.baseRecordId}\` (digest ` +
        `\`${revise.baseDigest}\`), and the envelope names \`${base.recordId}\` (\`${base.digest}\`). ` +
        `Send \`base: ${JSON.stringify({ recordId: revise.baseRecordId, digest: revise.baseDigest })}\` ` +
        'with every edit, all of them again — the edits merge onto that base.',
    };
  }
  const applied = adapter.apply(revise.basePayload as TPayload, edits);
  if ('error' in applied) {
    return {
      kind: 'refused',
      code: REVISE_NOT_APPLIED,
      reason: `An edit could not be applied to your previous work — ${applied.error} Fix it and send every edit again.`,
    };
  }
  return {
    kind: 'merged',
    payload: {
      ...withProtocolFields(withoutPerDelivery(applied.payload), raw, fixes),
      ...(versioned && { responseBase: base }),
    },
    base: revise,
  };
}

function withoutPerDelivery(payload: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(payload).filter(([key]) => !PER_DELIVERY_FIELDS.has(key)),
  );
}

// The envelope's other fields on the merged payload: answers merged by document and obligation
// number, any other field replaced; the `fixes` rows when there are any.
function withProtocolFields(
  mergedPayload: Record<string, unknown>,
  raw: Record<string, unknown>,
  fixes: readonly unknown[],
): Record<string, unknown> {
  const sent = Object.entries(raw)
    .filter(([key, value]) => !ENVELOPE_KEYS.has(key) && value !== undefined)
    .map(([key, value]): [string, unknown] => [
      key,
      key === 'documentConformance'
        ? answersMerged(mergedPayload['documentConformance'], value)
        : value,
    ]);
  return {
    ...mergedPayload,
    ...Object.fromEntries(sent),
    ...(fixes.length > 0 && { fixes: [...fixes] }),
  };
}

// The sent answers merged onto the base's, when both are lists; the sent ones as they are else.
function answersMerged(base: unknown, sent: unknown): unknown {
  return Array.isArray(base) && Array.isArray(sent) ? mergeAnswers(base, sent) : sent;
}

/**
 * The base's answer rows with the sent ones merged in: a sent row's own fields over its base
 * row's, its items replacing the base's by `n`; a row or an item not sent carries unchanged, a
 * new one is appended. Rows that are not objects are kept as sent, for the schema to refuse.
 */
export function mergeAnswers(base: readonly unknown[], sent: readonly unknown[]): unknown[] {
  const rows = [...base];
  for (const row of sent) {
    const at = isRecord(row) ? indexBy(rows, 'documentId', row['documentId']) : -1;
    const before = at === -1 ? undefined : rows.at(at);
    if (!isRecord(before) || !isRecord(row)) {
      rows.push(row);
      continue;
    }
    const items =
      Array.isArray(before['items']) || Array.isArray(row['items'])
        ? { items: mergeItems(arrayOf(before['items']), arrayOf(row['items'])) }
        : {};
    rows.splice(at, 1, { ...before, ...row, ...items });
  }
  return rows;
}

function mergeItems(base: readonly unknown[], sent: readonly unknown[]): unknown[] {
  const items = [...base];
  for (const item of sent) {
    const at = isRecord(item) ? indexBy(items, 'n', item['n']) : -1;
    if (at === -1) items.push(item);
    else items.splice(at, 1, item);
  }
  return items;
}

// The index of the first object whose `key` field equals `value`; -1 when none (or no value).
function indexBy(list: readonly unknown[], key: 'documentId' | 'n', value: unknown): number {
  if (value === undefined) return -1;
  return list.findIndex(
    (candidate) =>
      isRecord(candidate) && Object.getOwnPropertyDescriptor(candidate, key)?.value === value,
  );
}

// ── the revise variant ────────────────────────────────────────────────────────

/**
 * A doer contract as a revise run takes it: its advertised tool schema and file schema are the
 * revise envelope, its submit tool advertises the envelope with the revise told first in its
 * description, and it carries the whole submit's schemas (`revise`) for the schema section.
 * Everything that judges, stores or renders — `schema`, `storedSchema`, the gate, `toOutput` — is
 * the contract's own: the merge hands them the whole payload.
 */
export function reviseVariantOf<TPayload, TGateCtx>(
  contract: StructuredContract<TPayload, TGateCtx>,
  envelope: ZodObject<ZodRawShape>,
  note = REVISE_TOOL_NOTE,
): StructuredContract<TPayload, TGateCtx> {
  const whole = contract.revise ?? {
    wholeAdvertisedSchema: contract.advertisedSchema ?? contract.schema,
    wholeFileSchema: contract.fileSchema ?? contract.schema,
  };
  return {
    ...contract,
    advertisedSchema: envelope,
    fileSchema: envelope,
    revise: whole,
    buildTools: (input) => {
      const config = contract.buildTools(input);
      return {
        ...config,
        sessionTools: {
          ...config.sessionTools,
          tools: config.sessionTools.tools.map((tool) =>
            tool.name === contract.submitTool
              ? {
                  ...tool,
                  description: `${note}\n\n${tool.description}`,
                  inputSchema: advertisedSubmitShape(envelope.shape),
                }
              : tool,
          ),
        },
      };
    },
  };
}

const REVISE_TOOL_NOTE = [
  'THIS RUN IS A REVISE: submit your edits to your previous work, not the whole payload — `base` exactly as "Your previous work" names it, `edits` by part, a `fixes` row naming the failed entries it fixes for every part you change, and only the answer rows you change.',
  'Rogo merges the edits onto your previous work and judges the whole result with the rules below. Every submit carries every edit: each is merged onto the same base.',
].join('\n');

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
