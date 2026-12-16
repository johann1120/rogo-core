// The common submit loop's repeat stop (stuck-gates-and-ask-code-access 1.4). Identity comes
// from typed findings, never their prose. Only an unchanged item in the revise base counts;
// authored edits and unrelated refusals reset the streak. Draft rejections make it crash-proof.
import type { SubmitRejection } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import { payloadDigest } from '../../../shared/core/domain/content-digest.js';

import { reviseOf } from '../review-protocol/revise-base.js';
import type { DraftStateView } from './contract.js';
import type { GateRefusal } from './obligations.js';

type CarriedItem = NonNullable<SubmitRejection['carriedItems']>[number];

export function carriedRefusalItems(
  refusal: GateRefusal,
  payload: unknown,
  ctx: unknown,
): CarriedItem[] {
  const base = reviseOf(ctx)?.basePayload;
  if (!isRecord(base) || !isRecord(payload)) return [];
  return (refusal.items ?? []).flatMap(({ code, item }) => {
    const before = valueOfItem(base, item);
    const after = valueOfItem(payload, item);
    return before !== undefined &&
      after !== undefined &&
      payloadDigest(before) === payloadDigest(after)
      ? [{ code, ...item }]
      : [];
  });
}

function valueOfItem(
  payload: Record<string, unknown>,
  item: { field: string; key?: string; id: string },
): unknown {
  const list = new Map(Object.entries(payload)).get(item.field);
  if (!Array.isArray(list)) return undefined;
  return list.find((value: unknown) =>
    item.key === undefined
      ? value === item.id
      : isRecord(value) && new Map(Object.entries(value)).get(item.key) === item.id,
  );
}

export function repeatedCarriedRefusal(
  rejections: readonly SubmitRejection[],
  acceptedSubmits?: number,
): CarriedItem | null {
  const last = rejections.slice(-3);
  if (last.length < 3) return null;
  const before = last[2]?.acceptedSubmitsBefore ?? 0;
  if (acceptedSubmits !== undefined && before !== acceptedSubmits) return null;
  if (!last.every((rejection) => (rejection.acceptedSubmitsBefore ?? 0) === before)) return null;
  for (const item of last[2]?.carriedItems ?? []) {
    const id = carriedItemIdentity(item);
    if (
      last.every((rejection) =>
        rejection.carriedItems?.some((candidate) => carriedItemIdentity(candidate) === id),
      )
    ) {
      return item;
    }
  }
  return null;
}

export function acceptedSubmitCount(
  state: Pick<DraftStateView, 'toolCalls'>,
  submitTool: string,
): number {
  return state.toolCalls().filter((call) => call.tool === submitTool).length;
}

export function recordedGateDefect(
  state: Pick<DraftStateView, 'toolCalls' | 'rejections'>,
  submitTool: string,
): CarriedItem | null {
  const rejections = state.rejections();
  // Most runs have no carried repeat. Their call log is irrelevant to this decision.
  if (repeatedCarriedRefusal(rejections) === null) return null;
  return repeatedCarriedRefusal(rejections, acceptedSubmitCount(state, submitTool));
}

function carriedItemIdentity(item: CarriedItem): string {
  return JSON.stringify([item.code, item.field, item.key ?? null, item.id]);
}
