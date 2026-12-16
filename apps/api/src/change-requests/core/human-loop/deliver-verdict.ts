// The scribe: a UI action (Approve / Reject / Submit) delivers the step's result
// file into Rogo's store and the worktree's step folder — never a commit
// (_plans/cr-lands-as-one-commit.md 1.1). Nothing here resolves a ticket or
// signals a workflow — the stored revision is the event, and the reconciler
// (`core/reconcile`) derives the rest from it; the caller tells it who acted.
//
//   verdict step     → result.md  (VERDICT: <outcome> + comments)
//   structured step  → result.json (the contract payload — from the session's
//                      accepted draft, or handed in by a structured UI route).
//                      Always the BARE submission: a delivery-shaped payload
//                      handed in is unwrapped to its `payload` before it is
//                      written, so the step folder never holds the delivery.

import type {
  InteractiveTicketRow,
  TicketOutcome,
} from '../../../agent-execution/core/domain/interactive-ticket.js';
import { getLogger } from '../../../logger.js';
import {
  bareSubmission,
  type DeliverableSpec,
  deliverStepFiles,
  getDeliverableSpec,
  markerFileName,
  renderMarker,
  renderVerdict,
  type StepDelivery,
} from '../deliverables/index.js';
import { readDelivery } from '../doer-reviewer/delivery.js';
import { getArtifactPersister } from '../ports/ArtifactPersister.port.js';
import { getStructuredContract } from '../structured-contract/index.js';

export interface HumanVerdictInput {
  outcome: TicketOutcome;
  comments?: string;
  // Structured steps only: the payload to write as result.json. When absent
  // for a structured step, the session's accepted draft (`submitted`) is used.
  payload?: Record<string, unknown>;
  // Repo-relative paths produced alongside the result (rendered documents),
  // written out with it.
  extraPaths?: string[];
}

export class NoDeliverablePayloadError extends Error {
  constructor(ticketId: string) {
    super(`ticket ${ticketId}: structured step has no submitted payload to deliver`);
    this.name = 'NoDeliverablePayloadError';
  }
}

export class InvalidDeliverableError extends Error {
  constructor(
    ticketId: string,
    readonly reasons: string[],
  ) {
    super(`ticket ${ticketId}: result rejected by its deliverable spec — ${reasons.join('; ')}`);
    this.name = 'InvalidDeliverableError';
  }
}

// Deliver the result. Validates through the SAME spec the reconciler will
// apply, so an invalid verdict is refused here (fast feedback) rather than
// stored and left `delivered-invalid`. `by`: the acting user, null for Rogo or
// an anonymous actor (the abandoned marker names it).
export async function deliverHumanVerdict(
  ticket: InteractiveTicketRow,
  verdict: HumanVerdictInput,
  by: string | null,
): Promise<StepDelivery> {
  if (ticket.stepKey === null) {
    throw new Error(`ticket ${ticket.id} has no stepKey — cannot locate its step folder`);
  }
  const spec = getDeliverableSpec(ticket.activityType);
  // Abandoning is the same for every kind: an explicit end marker, not a
  // result. The reconciler resolves the ticket `abandoned` from it.
  if (verdict.outcome === 'abandoned') {
    return deliverStepFiles({
      changeRequestId: ticket.changeRequestId,
      // The ticket's attempt: what the reconciler reads (`byRecord`).
      activityRecordId: ticket.activityRecordId,
      worktreePath: ticket.worktreePath,
      crNumber: ticket.crNumber,
      crSlug: ticket.crSlug,
      stepKey: ticket.stepKey,
      files: [
        {
          file: markerFileName('abandoned'),
          content: renderMarker({
            status: 'abandoned',
            at: new Date().toISOString(),
            by: by ?? 'Rogo',
            reason: verdict.comments ?? '',
          }),
        },
      ],
    });
  }
  let content: string;
  if (spec.kind === 'structured') {
    const payload =
      verdict.payload ??
      (await draftPayload(ticket.activityRecordId)) ??
      oneClickPayload(spec, verdict);
    if (payload === undefined) throw new NoDeliverablePayloadError(ticket.id);
    content = `${JSON.stringify(bareSubmission(payload), null, 2)}\n`;
  } else {
    content = renderVerdict({
      outcome: verdict.outcome,
      ...(verdict.comments !== undefined && { comments: verdict.comments }),
    });
  }
  const validation = spec.validate(content);
  if (!validation.ok) throw new InvalidDeliverableError(ticket.id, validation.reasons);

  const delivered = await deliverStepFiles({
    changeRequestId: ticket.changeRequestId,
    activityRecordId: ticket.activityRecordId,
    worktreePath: ticket.worktreePath,
    crNumber: ticket.crNumber,
    crSlug: ticket.crSlug,
    stepKey: ticket.stepKey,
    files: [{ file: spec.resultFile, content }],
    ...(verdict.extraPaths !== undefined && { extraPaths: verdict.extraPaths }),
  });
  getLogger().info(
    {
      ticketId: ticket.id,
      activityType: ticket.activityType,
      revisions: delivered.revisions,
      by,
    },
    'human_verdict.delivered',
  );
  return delivered;
}

// A one-click verdict on a structured step, for the contracts that declare
// what such a click amounts to (`StructuredContract.humanPayload` — today the
// merge gate). Undefined for the rest, which keeps the existing answer: the
// person delivers `result.json` from their editor, or through a structured
// route that hands the payload in. Never reached for `abandoned`, which
// returns above as a marker.
function oneClickPayload(
  spec: DeliverableSpec,
  verdict: HumanVerdictInput,
): Record<string, unknown> | undefined {
  if (spec.contractId === undefined) return undefined;
  if (verdict.outcome !== 'approved' && verdict.outcome !== 'rejected') return undefined;
  const built = getStructuredContract(spec.contractId).humanPayload?.({
    outcome: verdict.outcome,
    comments: verdict.comments ?? null,
  });
  return built === undefined ? undefined : (built as Record<string, unknown>);
}

// The session mirrors its accepted submit payload into the record's
// outputData under `submitted` (`structured-contract/draft-state.ts`).
async function draftPayload(
  activityRecordId: string,
): Promise<Record<string, unknown> | undefined> {
  const persisted = await getArtifactPersister().readOutputData(activityRecordId);
  const delivery = readDelivery(persisted);
  if (delivery.read.problems.some((problem) => problem.part === 'completion'))
    throw new Error('The saved completion assessment is unreadable');
  // A retained accepted delivery is the exact saved candidate. Re-opening its hosted session
  // does not manufacture another submit; the finalizer will revalidate its completion once.
  const submitted =
    persisted?.['submitted'] ??
    (delivery.completion?.handoff === undefined ? undefined : delivery.payload);
  return typeof submitted === 'object' && !Array.isArray(submitted)
    ? (submitted as Record<string, unknown>)
    : undefined;
}
