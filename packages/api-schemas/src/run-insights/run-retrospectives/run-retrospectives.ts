// The Run Retrospective Service's routes (_plans/cr-retro/run-retrospective-service.md, "Routes"):
// a CR's retrospectives page, running a type, follow-up questions, deciding on a finding, and the
// bots' feed, read, ask and propose.

import { z } from 'zod';

import { proposalProposerSchema } from '../../shared/proposal-proposer.js';
import { usageSummarySchema } from '../../shared/usage-summary.js';

import { runAnalysisStateSchema } from '../run-analysis/run-analysis.js';

// ── params and bodies ──

export const retrospectivesCrParamSchema = z.object({ id: z.uuid() });
export const retrospectiveOfCrParamSchema = z.object({ id: z.uuid(), retroId: z.uuid() });
export const retrospectiveParamSchema = z.object({ retroId: z.uuid() });
export const runFindingParamSchema = z.object({ findingId: z.uuid() });

export const runRetrospectiveBodySchema = z
  .object({
    typeId: z.string().min(1).max(80),
    // A note added to the question (R11).
    note: z.string().trim().max(2000).optional(),
    // Picked from the offer on a failed or cancelled CR, rather than run by hand.
    offered: z.boolean().default(false),
  })
  .strict();
export type RunRetrospectiveBody = z.infer<typeof runRetrospectiveBodySchema>;

// A System runs a type on a CR of its customer (_plans/cr-retro/improvement-bot.md, 3.1): on a
// completed CR whose type runs by itself, the automatic retrospective (200), otherwise a new one
// (201).
export const systemRetrospectiveBodySchema = z
  .object({
    customerId: z.uuid(),
    changeRequestId: z.uuid(),
    typeId: z.string().min(1).max(80),
  })
  .strict();
export type SystemRetrospectiveBody = z.infer<typeof systemRetrospectiveBodySchema>;

export const retrospectiveFollowUpBodySchema = z
  .object({
    // A System names its own customer, as on every route it may call.
    customerId: z.uuid().optional(),
    question: z.string().trim().min(1).max(4000),
  })
  .strict();
export type RetrospectiveFollowUpBody = z.infer<typeof retrospectiveFollowUpBodySchema>;

// `fixed`: a person says the finding was fixed, naming where (`fixedIn`); it files nothing, and is
// the one decision allowed after an accept (arch.run-retrospectives #4).
export const findingDecisionSchema = z.enum(['accepted', 'not_now', 'fixed']);

// Where a finding was fixed: a commit SHA, short or full, or a change request (`CR-23`).
export const findingFixedInSchema = z.string().trim().min(4).max(80);

// `fixedIn` is required with `fixed` and refused with any other decision.
export const fixedInMatchesDecision = (body: {
  decision: string;
  fixedIn?: string | undefined;
}): boolean => (body.decision === 'fixed') === (body.fixedIn !== undefined);
export const FIXED_IN_ISSUE = {
  message: '`fixedIn` names the commit or change request with `fixed`, and only with it.',
  path: ['fixedIn'],
};

export const findingDecisionBodySchema = z
  .object({
    decision: findingDecisionSchema,
    fixedIn: findingFixedInSchema.optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine(fixedInMatchesDecision, FIXED_IN_ISSUE);
export type FindingDecisionBody = z.infer<typeof findingDecisionBodySchema>;

// A person's decision a System was told (_plans/cr-retro/improvement-bot.md, 3.3;
// rule.bot-files-only-on-approval): who approved it, and for an accept the work item the System
// filed in the finding's customer.
export const systemFindingDecisionBodySchema = z
  .object({
    customerId: z.uuid(),
    // A System tells an accept or a "not now"; `fixed` is a person's (retro-findings-tool 2.6).
    decision: z.enum(['accepted', 'not_now']),
    approvedBy: z.string().trim().min(1).max(200),
    workItemId: z.uuid().optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((body) => body.decision !== 'accepted' || body.workItemId !== undefined, {
    message: 'An accept names the work item filed for it.',
    path: ['workItemId'],
  });
export type SystemFindingDecisionBody = z.infer<typeof systemFindingDecisionBodySchema>;

export const findingProposalDraftSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(20_000).optional(),
    cost: z.string().trim().max(4000).optional(),
    proposedFix: z.string().trim().max(20_000).optional(),
    functionalArea: z.string().trim().max(120).optional(),
  })
  .strict();

export const findingProposalBodySchema = z
  .object({
    customerId: z.uuid().optional(),
    rationale: z.string().trim().min(1).max(4000),
    draft: findingProposalDraftSchema.default({}),
  })
  .strict();
export type FindingProposalBody = z.infer<typeof findingProposalBodySchema>;

export const retrospectiveFeedQuerySchema = z.object({
  customerId: z.uuid(),
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type RetrospectiveFeedQuery = z.infer<typeof retrospectiveFeedQuerySchema>;

// ── what comes back ──

export const runRetrospectiveStateSchema = z.enum(['queued', 'running', 'finished', 'failed']);
export const retrospectiveTriggerSchema = z.enum(['auto', 'offered', 'manual']);
export const requesterSchema = z.object({
  kind: z.enum(['person', 'system', 'service']),
  id: z.string(),
});

export const runFindingWireSchema = z.object({
  id: z.string(),
  fingerprint: z.string(),
  category: z.string(),
  target: z.string(),
  severity: z.enum(['info', 'minor', 'major', 'critical']),
  step: z.string().nullable(),
  key: z.string().nullable(),
  title: z.string(),
  suggestion: z.string().nullable(),
  evidence: z.array(z.unknown()),
  // This finding's latest decision.
  decision: findingDecisionSchema.nullable(),
  // Whether it was accepted, whatever its latest decision (an accept stays after a `fixed`).
  accepted: z.boolean(),
  // Where it was fixed, when its latest decision is `fixed`.
  fixedIn: z.string().nullable(),
  decidedAt: z.string().nullable(),
  decidedBy: z.string().nullable(),
  decisionNote: z.string().nullable(),
  workItemId: z.string().nullable(),
  // Its display number (`TD-12`), what a link to it names.
  workItemRef: z.string().nullable(),
  // filed: this accept filed it; linked: the item already accepted for it; pending: filing;
  // did_not_finish: an accept with no work item after two minutes.
  filing: z.enum(['filed', 'linked', 'pending', 'did_not_finish']).nullable(),
  // Why the accept's filing failed, while it has no work item (failures-always-visible 2.6).
  filingError: z.string().nullable(),
  // Its history in its scope: how many CRs, the latest decision there, the accepted item.
  seenInCrs: z.number(),
  scopeDecision: findingDecisionSchema.nullable(),
  scopeDecisionAt: z.string().nullable(),
  scopeWorkItemId: z.string().nullable(),
  scopeWorkItemRef: z.string().nullable(),
  // The scope's latest `fixed` decision: where and when.
  scopeFixedIn: z.string().nullable(),
  scopeFixedAt: z.string().nullable(),
  // The run started after its scope was decided `fixed`: the fix did not hold.
  raisedAfterFix: z.boolean(),
  // Whether a person may accept it here: a `rogo_*` finding where Rogo has no repository may not,
  // and the draft is shown to copy instead.
  canAccept: z.boolean(),
  proposals: z.array(
    z.object({
      id: z.string(),
      proposer: proposalProposerSchema,
      rationale: z.string(),
      draft: findingProposalDraftSchema,
      createdAt: z.string(),
    }),
  ),
});
export type RunFindingWire = z.infer<typeof runFindingWireSchema>;

export const retrospectiveFollowUpWireSchema = z.object({
  seq: z.number(),
  askedBy: requesterSchema,
  analysisId: z.string(),
  conversationId: z.string().nullable(),
  question: z.string().nullable(),
  state: z.union([runAnalysisStateSchema, z.literal('missing')]),
  answer: z.string().nullable(),
  citationsChecked: z.boolean(),
  error: z.string().nullable(),
  createdAt: z.string(),
  endedAt: z.string().nullable(),
});
export type RetrospectiveFollowUpWire = z.infer<typeof retrospectiveFollowUpWireSchema>;

export const runRetrospectiveWireSchema = z.object({
  id: z.string(),
  changeRequestId: z.string(),
  typeId: z.string(),
  title: z.string(),
  trigger: retrospectiveTriggerSchema,
  requestedBy: requesterSchema,
  note: z.string().nullable(),
  onSnapshot: z.boolean(),
  recordId: z.string(),
  state: runRetrospectiveStateSchema,
  synopsis: z.string().nullable(),
  failure: z.string().nullable(),
  cost: z
    .object({
      costUsd: z.number().nullable(),
      tokensInput: z.number().nullable(),
      tokensOutput: z.number().nullable(),
      durationMs: z.number().nullable(),
      model: z.string().nullable(),
      harness: z.string().nullable(),
      // The tokens and split behind costUsd (tokens-and-cost-everywhere 5.2). Absent when the
      // analysis recorded no usage, or on a reply from before it: read as "tokens not recorded".
      usage: usageSummarySchema.optional(),
    })
    .nullable(),
  analysisId: z.string().nullable(),
  createdAt: z.string(),
  endedAt: z.string().nullable(),
  findings: z.array(runFindingWireSchema),
  followUps: z.array(retrospectiveFollowUpWireSchema),
  // The Rogo builds the run ran on, oldest first (`retro_read` only; the page leaves it out).
  rogoShas: z.array(z.string()).optional(),
});
export type RunRetrospectiveWire = z.infer<typeof runRetrospectiveWireSchema>;

export const runRetrospectivesPageSchema = z.object({
  changeRequestId: z.string(),
  crStatus: z.string(),
  record: z.enum(['final', 'snapshot', 'none']),
  types: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      purpose: z.string(),
      trigger: retrospectiveTriggerSchema,
    }),
  ),
  offer: z.array(z.string()),
  retrospectives: z.array(runRetrospectiveWireSchema),
});
export type RunRetrospectivesPageWire = z.infer<typeof runRetrospectivesPageSchema>;

export const retrospectiveFollowUpRefSchema = z.object({
  retrospectiveId: z.string(),
  seq: z.number(),
  analysisId: z.string(),
  // A person's question is told in a conversation: its session key streams the answer.
  conversationId: z.string().nullable(),
  sessionKey: z.string().nullable(),
});
export type RetrospectiveFollowUpRefWire = z.infer<typeof retrospectiveFollowUpRefSchema>;

export const retrospectiveChangeSchema = z.object({
  seq: z.number(),
  retrospectiveId: z.string(),
  changeRequestId: z.string().nullable(),
  findingId: z.string().nullable(),
  change: z.enum(['finished', 'answered', 'proposed', 'decided']),
  createdAt: z.string(),
});
export type RetrospectiveChangeWire = z.infer<typeof retrospectiveChangeSchema>;

export const retrospectiveFeedSchema = z.object({
  changes: z.array(retrospectiveChangeSchema),
  // The cursor to pass as `after` next; the same as given when nothing is new.
  next: z.number(),
});
export type RetrospectiveFeedWire = z.infer<typeof retrospectiveFeedSchema>;

export const findingDecidedSchema = z.object({
  findingId: z.string(),
  decision: findingDecisionSchema,
  decidedBy: z.string(),
  decidedAt: z.string(),
  // Where it was fixed, for a `fixed` decision.
  fixedIn: z.string().nullable(),
  workItemId: z.string().nullable(),
  workItemRef: z.string().nullable(),
  // True: this accept filed it; false: it linked the item already accepted; null otherwise.
  filed: z.boolean().nullable(),
  // Why the filing did not finish, when it did not: the page offers File it.
  filingError: z.string().nullable(),
});
export type FindingDecidedWire = z.infer<typeof findingDecidedSchema>;
