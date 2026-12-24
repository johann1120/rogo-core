// The changes of the CR's own records (_plans/one-cr-store.md, 6.3 and 6.4): one per guarded
// write the old table made, each parsed with its real schema on the way in. `changes.ts` lists
// them in the closed `CrChange` union; `apply-records.ts` holds their rules.
//
// Redos (`doc.redos`)
//   redoFiled                 the next request; every older one not applied is superseded with it
//   redoHeadKept              the head before the reset, written once
//   redoStamped               prepareRedo's stamps, and the outcome the api writes on a failed signal
// Step-ins (`doc.stepIns`)
//   stepInRequested           a new step-in; a second open steer of the change request is refused
//   stepInMoved               the outcome moves to `to`, only from one of `from`
//   stepInClaimed             a carried-on steer taken by the run that resumes it, once
//   stepInsSuperseded         a restart ends the live ones (an end already written is kept)
//   stepInRemoved             a request the api could not send is taken back
// Step comments (`doc.comments`)
//   stepCommentFiled          a comment on an attempt
// Merge conflicts (`doc.baseConflicts`)
//   baseConflictOpened        a new open one, every other open one superseded with it
//   baseConflictRecordAdded   another check found the same one
//   baseConflictClaimed       the proposal taken under a lease
//   baseConflictLeaseRenewed  the lease held longer
//   baseConflictProposed      the proposals stored, the lease let go
//   baseConflictProposalFailed
//   baseConflictRequeued      back to `queued`: from its holder's `running`, or from `failed`
//   baseConflictDecided       a person's decision on one conflict
//   baseConflictResolved      its merge written
//   baseConflictsSuperseded   a newer check, a clean one, a redo or a restart replaced them
// Decision actions (`doc.decisionActions`)
//   decisionActionRecorded    what a decision's answer does, before it is done
//   decisionActionSettled     what came of it, once
// Functional area list (`doc.areaListRevisions`)
//   areaListRevised           the next revision

import {
  crFunctionalAreaEntrySchema,
  crViewAreaListRevisionSchema,
  crViewBaseConflictSchema,
  crViewDecisionActionSchema,
  crViewRedoSchema,
  crViewStepCommentSchema,
  crViewStepInSchema,
  droppedFunctionalAreaSchema,
  functionalAreaListChangesSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';

const at = z.iso.datetime();
const id = z.string().min(1);

// ── Redos ──

const redoFiled = z.strictObject({
  kind: z.literal('redoFiled'),
  redo: crViewRedoSchema.extend({
    headBefore: z.null(),
    resetTo: z.null(),
    baseAfter: z.null(),
    conflict: z.null(),
    phasesSupersededAt: z.null(),
    appliedAt: z.null(),
    outcome: z.null(),
    reason: z.null(),
  }),
});
const redoHeadKept = z.strictObject({ kind: z.literal('redoHeadKept'), redoId: id, sha: id });
const redoStamped = z.strictObject({
  kind: z.literal('redoStamped'),
  clear: z
    .strictObject({
      prefixes: z.array(id),
      recordIds: z.array(id),
      phaseIds: z.array(id).optional(),
    })
    .optional(),
  redoId: id,
  stamp: z.strictObject({
    resetTo: z.string().optional(),
    baseAfter: z.string().optional(),
    conflict: z.array(z.string()).optional(),
    phasesSupersededAt: at.optional(),
    appliedAt: at.optional(),
    outcome: z.enum(['applied', 'update_conflicted', 'failed', 'superseded']).optional(),
    reason: z.string().max(600).optional(),
  }),
});

// ── Step-ins ──

const stepInOutcome = crViewStepInSchema.shape.outcome;
const stepInRequested = z.strictObject({
  kind: z.literal('stepInRequested'),
  stepIn: crViewStepInSchema.extend({
    anchor: z.null(),
    stoppedAt: z.null(),
    endedAt: z.null(),
    stopWaitMs: z.null(),
    carryOnMessage: z.null(),
    carriedOnBy: z.null(),
    carriedOnAt: z.null(),
    carryOnRecordId: z.null(),
    carryOnResumed: z.null(),
  }),
});
const stepInMoved = z.strictObject({
  kind: z.literal('stepInMoved'),
  stepInId: id,
  from: z.array(stepInOutcome).min(1),
  to: stepInOutcome,
  patch: crViewStepInSchema
    .pick({
      activityRecordId: true,
      anchor: true,
      stoppedAt: true,
      endedAt: true,
      stopWaitMs: true,
      carryOnMessage: true,
      carriedOnBy: true,
      carriedOnAt: true,
      carryOnRecordId: true,
      carryOnResumed: true,
      conversationId: true,
    })
    .partial(),
});
const stepInClaimed = z.strictObject({
  kind: z.literal('stepInClaimed'),
  stepInId: id,
  recordId: id,
});
const stepInsSuperseded = z.strictObject({
  kind: z.literal('stepInsSuperseded'),
  stepInIds: z.array(id).min(1),
  endedAt: at,
});
const stepInRemoved = z.strictObject({ kind: z.literal('stepInRemoved'), stepInId: id });

// ── Step comments ──

const stepCommentFiled = z.strictObject({
  kind: z.literal('stepCommentFiled'),
  comment: crViewStepCommentSchema.extend({ authorType: z.enum(['agent', 'system', 'user']) }),
});

// ── Merge conflicts ──

const holder = z.string().min(1);
const baseConflictOpened = z.strictObject({
  kind: z.literal('baseConflictOpened'),
  conflict: crViewBaseConflictSchema.extend({
    status: z.literal('open'),
    proposalState: z.literal('queued'),
    proposalError: z.null(),
    leaseHolder: z.null(),
    leaseExpiresAt: z.null(),
    proposedBy: z.null(),
    resolvedBy: z.null(),
    resolvedAt: z.null(),
    mergeSha: z.null(),
  }),
  at,
});
const baseConflictRecordAdded = z.strictObject({
  kind: z.literal('baseConflictRecordAdded'),
  conflictId: id,
  recordId: id,
  at,
});
const baseConflictClaimed = z.strictObject({
  kind: z.literal('baseConflictClaimed'),
  conflictId: id,
  holder,
  leaseExpiresAt: at,
  at,
});
const baseConflictLeaseRenewed = z.strictObject({
  kind: z.literal('baseConflictLeaseRenewed'),
  conflictId: id,
  holder,
  leaseExpiresAt: at,
  at,
});
const baseConflictProposed = z.strictObject({
  kind: z.literal('baseConflictProposed'),
  conflictId: id,
  holder,
  agentId: z.string().nullable(),
  proposals: z.array(
    z.strictObject({
      itemId: id,
      proposal: z.strictObject({
        choice: z.enum(['left', 'right', 'merged']),
        text: z.string().nullable(),
        why: z.array(z.string()),
      }),
    }),
  ),
  at,
});
const baseConflictProposalFailed = z.strictObject({
  kind: z.literal('baseConflictProposalFailed'),
  conflictId: id,
  holder,
  error: z.string().max(2000),
  at,
});
const baseConflictRequeued = z.strictObject({
  kind: z.literal('baseConflictRequeued'),
  conflictIds: z.array(id).min(1),
  // Its holder's `running`; null: a `failed` one, asked again.
  holder: holder.nullable(),
  at,
});
const baseConflictDecided = z.strictObject({
  kind: z.literal('baseConflictDecided'),
  conflictId: id,
  itemId: id,
  decision: z.strictObject({
    outcome: z.enum(['approved', 'edited', 'left', 'right']),
    text: z.string().nullable(),
    by: z.string().min(1),
    at,
  }),
});
const baseConflictResolved = z.strictObject({
  kind: z.literal('baseConflictResolved'),
  conflictId: id,
  mergeSha: z.string().min(1),
  by: z.string().min(1),
  at,
});
const baseConflictsSuperseded = z.strictObject({
  kind: z.literal('baseConflictsSuperseded'),
  conflictIds: z.array(id).min(1),
  at,
});

// ── Decision actions ──

const decisionActionRecorded = z.strictObject({
  kind: z.literal('decisionActionRecorded'),
  action: crViewDecisionActionSchema.extend({
    outcome: z.null(),
    detail: z.null(),
    settledAt: z.null(),
  }),
});
const decisionActionSettled = z.strictObject({
  kind: z.literal('decisionActionSettled'),
  decisionId: id,
  outcome: z.enum(['sent', 'stale', 'failed']),
  detail: z.string().max(500).nullable(),
  at,
});

// ── Functional area list ──

const areaListRevised = z.strictObject({
  kind: z.literal('areaListRevised'),
  revision: crViewAreaListRevisionSchema.extend({
    entries: z.array(crFunctionalAreaEntrySchema),
    dropped: z.array(droppedFunctionalAreaSchema),
    changes: functionalAreaListChangesSchema,
  }),
});

// Spread at the end of `crChangeSchema`'s variants.
export const RECORD_CHANGES = [
  redoFiled,
  redoHeadKept,
  redoStamped,
  stepInRequested,
  stepInMoved,
  stepInClaimed,
  stepInsSuperseded,
  stepInRemoved,
  stepCommentFiled,
  baseConflictOpened,
  baseConflictRecordAdded,
  baseConflictClaimed,
  baseConflictLeaseRenewed,
  baseConflictProposed,
  baseConflictProposalFailed,
  baseConflictRequeued,
  baseConflictDecided,
  baseConflictResolved,
  baseConflictsSuperseded,
  decisionActionRecorded,
  decisionActionSettled,
  areaListRevised,
] as const;

export type RecordChange = z.infer<(typeof RECORD_CHANGES)[number]>;
