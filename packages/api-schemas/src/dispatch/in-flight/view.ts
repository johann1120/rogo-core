import { z } from 'zod';
import { crStatusSchema } from '../../change-requests/change-request.js';
import { crViewMergeOrderSchema } from '../../change-requests/cr-view.js';
import { plannedDatabaseTargetSchema } from '../../change-requests/design/solution-design.js';
import { failureClassSchema } from '../../change-requests/failure-class.js';
import {
  stopPointExplanationSchema,
  stopPointSourceSchema,
} from '../../change-requests/stop-point.js';
import { unreadableChangeRequestSchema } from '../../change-requests/unreadable.js';
import { actionOfferSchema } from '../../shared/next-actions.js';
import {
  endedPredecessorSchema,
  predecessorRefSchema,
} from '../../work-tracking/work-items/order.js';
import {
  severitySchema,
  workItemKindSchema,
  workItemStatusSchema,
} from '../../work-tracking/work-items/work-item.js';
import { inFlightStateSchema } from './state.js';
import { stationIdSchema } from './stations.js';

// What `GET /api/in-flight` answers: every change request in flight for one
// customer, and every open intake, placed on the line of stations
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a and 6c). The api
// sends facts; the web turns them into words (`attentionWords.ts`). One read
// feeds the whole page — the line, the header's counts, the column, the
// filters' counts and the nav badge — so none of them can disagree.

// What a person does about an attention is not here: every attention's actions are its subject's
// offers (`offers` on the item, _plans/next-actions.md 8.1) — its park's, ticket's, ask's, pause's
// or the change request's own.

const ticketAttentionSchema = z.object({
  // `review`: a reviewer's step; `task`: any other person's step;
  // `session`: a hosted session (auto_session); `editor`: the person's own
  // editor (user_session); `ask`: a run asked the person (05-asking-the-person).
  kind: z.enum(['ticket_review', 'ticket_task', 'ticket_session', 'ticket_editor', 'ticket_ask']),
  ticketId: z.uuid(),
  activityType: z.string(),
  href: z.string(),
  editorHref: z.string().nullable(),
});

// For yours and stuck: its kind and its facts. Every other state has none.
export const attentionSchema = z.union([
  ticketAttentionSchema,
  // A queued change request whose turn has come (set by the composition from
  // work items' readiness, never by PipelineView).
  z.object({ kind: z.literal('draft_ready') }),
  // The gate ran out of cycles: Override clears it.
  z.object({
    kind: z.literal('gate_parked'),
    reason: z.string().nullable(),
    gateLabel: z.string(),
    // Why the gate parked (_plans/next-actions.md 4.3): out of rounds, a phase completion's blocked
    // steps, or the person's call — a gate that is not converging asks whether to revise again,
    // override or redo. Absent on a producer from before it: out of rounds.
    parkedBecause: z.enum(['exhausted', 'closer', 'person']).optional(),
    // The step a redo of what the gate reviews starts from (the design, the plan): its producer.
    producer: z.string(),
  }),
  z.object({
    kind: z.literal('step_failed'),
    reason: z.string().nullable(),
    // The failed attempt's record and its typed failure classification
    // (_plans/change-request-agent-interface.md, 3.2): what `retry_step` is bound to. Null when
    // no record of the step carries the failure (the park's reason alone); `failureClass` null
    // on a record failed before the column existed. Optional so a producer that predates it
    // stays valid.
    failedRecord: z
      .object({
        id: z.string(),
        attemptNumber: z.number().int(),
        failureClass: failureClassSchema.nullable(),
      })
      .nullable()
      .optional(),
  }),
  z.object({
    kind: z.literal('session_capped'),
    reason: z.string(),
  }),
  // A merge conflict with the target branch parked it
  // (_plans/merge-conflict-with-main.md 3.4): deciding every conflict and
  // merging clears it. `reason` from "Merge conflict with" on — the final
  // review's gate prefix left off.
  z.object({
    kind: z.literal('base_conflict'),
    reason: z.string(),
  }),
  // No model turn or tool call for this long. The web adds the Logs link for
  // the correlation id (its Grafana URL is the web's).
  z.object({
    kind: z.literal('quiet'),
    quietForMs: z.number().int().nonnegative(),
    correlationId: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('not_picked_up'),
    waitingForMs: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal('cannot_replay'),
    reason: z.string().nullable(),
  }),
  // One it comes after failed or was cancelled (set by the composition).
  z.object({
    kind: z.literal('after_ended'),
    ended: z.array(endedPredecessorSchema).min(1),
  }),
  z.object({
    kind: z.literal('owner_hold'),
    heldAt: z.string(),
  }),
  z.object({
    kind: z.literal('paused_long'),
    pausedForMs: z.number().int().nonnegative(),
  }),
  // A person stepped into a running step and has not carried on
  // (_plans/mvp-rework/04-join-any-session.md): theirs. `by` is their `sub`; the conversation is the
  // run's thread they chat in.
  z.object({
    kind: z.literal('stepped_in'),
    stepInId: z.string(),
    by: z.string(),
    since: z.string(),
    conversationId: z.string().nullable(),
  }),
  // …for longer than the overdue wait: a forgotten one, listed under Stuck.
  z.object({
    kind: z.literal('stepped_in_long'),
    stepInId: z.string(),
    by: z.string(),
    steppedInForMs: z.number().int().nonnegative(),
    conversationId: z.string().nullable(),
  }),
]);
export type Attention = z.infer<typeof attentionSchema>;
export type AttentionKind = Attention['kind'];

// Where a change request is and what it waits on: PipelineView's one
// derivation (6a), read by the Dashboard, the Work Items chips and the CR page.
// The files a change request's work touches, as far as they are known
// (_plans/dispatcher-keeps-work-moving.md, 6.2): what the Dispatcher's overlap hold compares when
// two pieces of work meet on a functional area. Present once a detailed design exists; absent,
// the files are unknown.
//
// `paths`, repository-root-relative, each once, sorted: every file its latest detailed design
// names — `existing`, `new` and `removed` alike (a deletion touches the file) — and every code file
// its committed phases changed, a rename by its former path and its new one. A non-path artifact
// of the design (a migration, a dependency, a setting, …) is one token per kind,
// `<artifact:KIND>`: every artifact of a kind lands in one shared place (the schema, the manifests,
// the settings registry, …), so two designs naming the same kind share it.
//
// `incomplete`: why `paths` may not be all of it; empty when it is. An incomplete set never lets
// two pieces of work through: it holds as if unknown.
// - `no_file_list`: the design's file list is missing, empty or malformed (a design stored before
//   the list, or a hoist that cannot be read);
// - `not_a_path`: a listed path is absolute, climbs out (`..`) or is a pattern (`*`, `?`, `[`);
// - `unlisted_artifact`: an artifact of kind `other`, which names no place;
// - `rename_unrecorded`: a committed rename whose former path was not recorded (captured before
//   the change capture kept it);
// - `changes_unrecorded`: a committed phase whose changed files were not captured, or not readable;
// - `over_cap`: more than `WORK_FILES_MAX` paths — `paths` is then empty, to keep the view bounded.
export const WORK_FILES_MAX = 300;

export const workFilesIncompleteSchema = z.enum([
  'no_file_list',
  'not_a_path',
  'unlisted_artifact',
  'rename_unrecorded',
  'changes_unrecorded',
  'over_cap',
]);
export type WorkFilesIncomplete = z.infer<typeof workFilesIncompleteSchema>;

export const workFilesSchema = z.object({
  paths: z.array(z.string()).max(WORK_FILES_MAX),
  incomplete: z.array(workFilesIncompleteSchema),
});
export type WorkFiles = z.infer<typeof workFilesSchema>;

export const inFlightChangeRequestSchema = z.object({
  projection: z.object({
    generation: z.number().int().nonnegative(),
    seq: z.number().int().nonnegative(),
    updatedAt: z.iso.datetime(),
  }),
  id: z.uuid(),
  number: z.number().int().positive(),
  displayNumber: z.string(),
  repositoryId: z.uuid(),
  title: z.string(),
  status: crStatusSchema,
  // A draft whose start has claimed it (`started_by` set, the workflow not asked yet): it counts
  // as started work for the overlap hold (_plans/functional-areas/functional-area-hierarchy.md,
  // 1.13). Present only when true.
  claimed: z.literal(true).optional(),
  stepped: z.literal(true).optional(),
  mergeOrders: z.array(crViewMergeOrderSchema).optional(),
  // Immutable source references only; document bodies never enter the in-flight view.
  overlapSources: z
    .object({
      version: z.string(),
      brief: z.object({ contentHash: z.string() }).nullable(),
      accepted: z.array(
        z.object({ recordId: z.string(), activityType: z.string(), digest: z.string() }),
      ),
      documents: z.array(
        z.object({
          id: z.string(),
          path: z.string(),
          contentHash: z.string(),
          sourceContentHash: z.string(),
          activityRecordId: z.string().nullable(),
          sequence: z.number(),
          kind: z.enum(['brief', 'delivery', 'accepted_output']),
        }),
      ),
    })
    .nullable()
    .optional(),
  overlapIdentity: z
    .object({
      changeRequestId: z.string(),
      designVersion: z.string(),
      sourceVersion: z.string().optional(),
      snapshotId: z.string().optional(),
      headSha: z.string().nullable(),
      baseSha: z.string().nullable(),
    })
    .optional(),
  plannedDatabaseTargets: z.array(plannedDatabaseTargetSchema).optional(),
  // Its frozen definition has no detailed design step: started before the design split
  // (_plans/mvp-rework/07-design-split.md). A redo of its design is of its one design step,
  // `solution_architect` (_plans/mvp-rework/10-cr-orchestration.md, step 2). Present only when true.
  preDesignSplit: z.literal(true).optional(),
  // Its frozen definition skips the detailed design at the depth its triage recorded (a `minimal`
  // triage, design-levels-adoption 9.1): as `preDesignSplit`, its design is the high-level one, and
  // a redo of its design is of `solution_architect` (9.4). Present only when true.
  detailedDesignSkipped: z.literal(true).optional(),
  // Its stop point (_plans/mvp-rework/10-cr-orchestration.md): the stop its start was given, when
  // its run reached it (null while designing, and after it left), and its release into
  // implementation (null until released). Present only on a change request started with a stop.
  // Designing — a stop and no release — it holds nothing and is held by nothing.
  stop: z
    .object({
      after: z.enum(['solution_architect', 'detailed_design', 'release_planner']),
      source: stopPointSourceSchema.optional(),
      explanation: stopPointExplanationSchema.optional(),
      predecessorsOverridden: z.literal(true).optional(),
      stoppedAt: z.string().nullable(),
      releasedAt: z.string().nullable(),
    })
    .optional(),
  station: stationIdSchema,
  step: z.object({
    activityType: z.string().nullable(),
    label: z.string(),
    // `phaseNumber` of the phases not superseded.
    phase: z
      .object({ number: z.number().int().positive(), of: z.number().int().positive() })
      .optional(),
    // A gate's round, of its effective budget.
    cycle: z
      .object({ number: z.number().int().positive(), of: z.number().int().positive() })
      .optional(),
  }),
  state: inFlightStateSchema,
  attention: attentionSchema.nullable(),
  // What the subject its attention waits on offers, keep-first (_plans/next-actions.md 6.1): its
  // park's, ticket's or ask's — what the Dashboard's buttons are. Empty when it waits on nothing a
  // subject answers (or on a view read before offers were).
  offers: z.array(actionOfferSchema).optional(),
  // When it entered this state at this step.
  since: z.string(),
  // When its first step started (a draft: when it was created).
  enteredAt: z.string(),
  lastProgressAt: z.string().nullable(),
  // Over the step's typical time; null when not, or without enough history.
  slow: z.object({ typicalMs: z.number().int().positive() }).nullable(),
  // The steps of the station it is at, in order, the current one `now`; for
  // Build, the phase's steps. Empty at Queued and Done.
  stationSteps: z.array(
    z.object({
      label: z.string(),
      activityType: z.string().nullable(),
      state: z.enum(['done', 'now', 'ahead']),
    }),
  ),
  // Where the time went, in order.
  history: z.array(z.object({ station: stationIdSchema, ms: z.number().int().nonnegative() })),
  holder: z.object({ kind: z.enum(['agent', 'person', 'system']), label: z.string() }).nullable(),
  // Finished steps only; null when any is unpriced.
  costUsd: z.number().nullable(),
  prUrl: z.string().nullable().optional(),
  outcome: z.enum(['merged', 'completed_unmerged']).optional(),
  // Set when completed: merged as the closer recorded it, with its merge
  // commit (null when it did not merge).
  done: z
    .object({
      merged: z.boolean(),
      prUrl: z.string().nullable(),
      mergeSha: z.string().nullable(),
      mergedAt: z.string().nullable().optional(),
      at: z.string(),
    })
    .nullable(),
  areas: z.object({
    // `metadata.areas`, `unmapped` left out.
    declared: z.array(z.string()),
    // Files of its committed phases, placed with today's code map. `undeclared`
    // when neither the area nor one above it was declared: a fact, not a finding.
    // `viaHubsOnly` when every file that reached the functional area is on the
    // central list's hub list (decision 1.9): such a change is report-only, it
    // never holds other work. Present only when true.
    changed: z.array(
      z.object({
        areaId: z.string(),
        files: z.number().int().positive(),
        undeclared: z.boolean(),
        viaHubsOnly: z.literal(true).optional(),
      }),
    ),
    // Changed files no area claims.
    unclaimed: z.number().int().nonnegative(),
    // The functional areas its latest detailed design lands in (_plans/mvp-rework/
    // 10-cr-orchestration.md, "Designed areas"), as they are now: a new id the code map does not
    // have yet read as its parent from the high-level design's map proposal; a new root area as
    // itself. Present once a detailed design exists; they hold like declared ones.
    designed: z.array(z.string()).optional(),
    // The files its work touches (`workFilesSchema`): present with `designed`, once a detailed
    // design exists; absent, unknown.
    files: workFilesSchema.optional(),
  }),
  // What it was written against (_plans/initiatives-and-epics/detailed-design-stage4.md,
  // 7b): the commit its brief was written against (the intake's pin) and the
  // one its branch is built on; each null when not recorded. A draft with
  // neither is judged from when it was created.
  basis: z.object({
    briefSha: z.string().nullable(),
    baseSha: z.string().nullable(),
    createdAt: z.string(),
    startedAt: z.string().nullable(),
  }),
});
export type InFlightChangeRequest = z.infer<typeof inFlightChangeRequestSchema>;

export const intakeInFlightStatusSchema = z.enum([
  'reading',
  'drafting',
  'asking',
  'submitted',
  'approving',
]);
export type IntakeInFlightStatus = z.infer<typeof intakeInFlightStatusSchema>;

export const inFlightChangeRequestItemSchema = inFlightChangeRequestSchema.extend({
  type: z.literal('change_request'),
  // Null for a change request made before stage 2: "No work item".
  workItemId: z.uuid().nullable(),
  // Its place in its work item (the link's position); null with no work item.
  position: z.number().int().positive().nullable(),
  // The CRs it comes after, in any work item (stage 4, 7a).
  after: z.array(z.uuid()),
  // Queued: what it still waits for, named: a change request, or a work item with none yet.
  waitsOn: z.array(predecessorRefSchema),
});
export type InFlightChangeRequestItem = z.infer<typeof inFlightChangeRequestItemSchema>;

export const inFlightIntakeItemSchema = z.object({
  type: z.literal('intake'),
  id: z.uuid(),
  workItemId: z.uuid(),
  number: z.number().int().positive(),
  station: z.literal('intake'),
  // `asking` and `submitted` wait for the person; the rest are moving.
  state: z.enum(['yours', 'moving']),
  status: intakeInFlightStatusSchema,
  since: z.string(),
  enteredAt: z.string(),
  // `asking`: the open batch's size.
  questionsWaiting: z.number().int().nonnegative(),
  // `submitted`: the proposal's change requests.
  proposes: z.number().int().nonnegative().nullable(),
  href: z.string(),
});
export type InFlightIntakeItem = z.infer<typeof inFlightIntakeItemSchema>;

export const inFlightLiveItemSchema = z.discriminatedUnion('type', [
  inFlightChangeRequestItemSchema,
  inFlightIntakeItemSchema,
]);
export type InFlightLiveItem = z.infer<typeof inFlightLiveItemSchema>;
export const inFlightReadyWorkItemSchema = z.object({
  type: z.literal('work_item_ready'),
  id: z.uuid(),
  number: z.number().int().positive(),
  displayNumber: z.string(),
  title: z.string(),
  state: z.literal('yours'),
  workItemId: z.uuid(),
  since: z.string(),
  href: z.string(),
});
export type InFlightReadyWorkItem = z.infer<typeof inFlightReadyWorkItemSchema>;
export const inFlightItemSchema = z.discriminatedUnion('type', [
  ...inFlightLiveItemSchema.options,
  inFlightReadyWorkItemSchema,
]);
export type InFlightItem = z.infer<typeof inFlightItemSchema>;

// A work item the Dashboard groups by: its header, and an Epic's plan in brief.
export const inFlightWorkItemHeaderSchema = z.object({
  id: z.uuid(),
  displayNumber: z.string(),
  kind: workItemKindSchema,
  title: z.string(),
  status: workItemStatusSchema,
  severity: severitySchema.nullable(),
  // Its projects and the areas it targets, for the Project and Functional
  // area filters: they reach its intakes and the work that only targets.
  projectIds: z.array(z.uuid()),
  targets: z.array(z.object({ repositoryId: z.uuid(), functionalAreaId: z.string() })),
  plan: z
    .object({
      waves: z.number().int().nonnegative(),
      changeRequests: z.number().int().nonnegative(),
    })
    .nullable(),
});
export type InFlightWorkItemHeader = z.infer<typeof inFlightWorkItemHeaderSchema>;

// Trouble that hits everything, said once (decision 7). `holding`: no worker
// polls the queue or Temporal is unreachable, and running work is held. A
// blocking check that holds nothing (`assignments.global`) only means nothing
// new can start.
export const inFlightOutageSchema = z.object({
  checkId: z.string(),
  title: z.string(),
  detail: z.string().nullable(),
  fix: z.object({ label: z.string(), href: z.string() }).nullable(),
  // When this api first saw it failing.
  since: z.string(),
  holding: z.boolean(),
  // A few words for the rows it holds: "Held: no worker".
  label: z.string(),
});
export type InFlightOutage = z.infer<typeof inFlightOutageSchema>;

export const inFlightViewSchema = z.object({
  customerId: z.uuid(),
  // Set when the view is one product's (_plans/customer-product-picker.md,
  // Phase 5): its repositories' change requests, the intakes of its projects'
  // work items, its projects. Absent: the whole customer's.
  productId: z.uuid().optional(),
  generatedAt: z.string(),
  // The period finished work was asked for; null: open work only.
  done: z.enum(['today', '7d', '30d']).nullable(),
  outage: inFlightOutageSchema.nullable(),
  // Change requests in scope that cannot be read: shown as errors, never dropped.
  unreadable: z.array(unreadableChangeRequestSchema),
  items: z.array(inFlightItemSchema),
  workItems: z.record(z.string(), inFlightWorkItemHeaderSchema),
  repositories: z.record(
    z.string(),
    z.object({
      id: z.uuid(),
      name: z.string(),
      projectId: z.uuid(),
      hasCodeMap: z.boolean(),
    }),
  ),
  projects: z.record(z.string(), z.object({ id: z.uuid(), name: z.string() })),
  // Per activity type, the typical time in ms, for the flight card.
  typical: z.record(z.string(), z.number()),
  // Env thresholds the web colours ages by.
  thresholds: z.object({ waitLateMs: z.number(), waitOverdueMs: z.number() }),
});
export type InFlightView = z.infer<typeof inFlightViewSchema>;
// The Dispatcher continues to read only live CR/intake facts through WorkInFlight.
export type InFlightLiveView = Omit<InFlightView, 'items'> & { items: InFlightLiveItem[] };
export const inFlightHistoryItemSchema = inFlightChangeRequestItemSchema
  .pick({
    id: true,
    number: true,
    displayNumber: true,
    repositoryId: true,
    title: true,
    status: true,
    workItemId: true,
  })
  .extend({
    type: z.literal('change_request'),
    state: inFlightStateSchema.nullable(),
    outcome: z.enum(['merged', 'completed_unmerged', 'failed', 'cancelled']),
    workItem: z
      .object({ id: z.uuid(), displayNumber: z.string(), title: z.string() })
      .nullable()
      .optional(),
    terminalAt: z.string(),
    prUrl: z.string().nullable(),
    mergeSha: z.string().nullable(),
    mergedAt: z.string().nullable(),
  });
export type InFlightHistoryItem = z.infer<typeof inFlightHistoryItemSchema>;
export const inFlightHistoryPageSchema = z.object({
  items: z.array(inFlightHistoryItemSchema),
  nextCursor: z.string().nullable(),
});
export type InFlightHistoryPage = z.infer<typeof inFlightHistoryPageSchema>;
export const inFlightHistoryQuerySchema = z.object({
  customerId: z.uuid(),
  productId: z.uuid().optional(),
  cursor: z.uuid().optional(),
});

// ── `GET /api/in-flight?customerId=&done=` ──────────────────────────────────

export const inFlightDoneSchema = z.enum(['today', '7d', '30d']);
export type InFlightDone = z.infer<typeof inFlightDoneSchema>;

export const inFlightQuerySchema = z.object({
  customerId: z.uuid(),
  // One of the customer's products: only its work. `count` takes none — the
  // nav badge stays the customer's.
  productId: z.uuid().optional(),
  done: inFlightDoneSchema.optional(),
});
export type InFlightQuery = z.infer<typeof inFlightQuerySchema>;

// ── `GET /api/in-flight/count?customerId=` ──────────────────────────────────

export const inFlightCountQuerySchema = z.object({ customerId: z.uuid() });
// Split by the tab you act on them in: change requests (yours, stuck) on Delivery; intakes
// waiting for you and work items ready to close on Work.
export const inFlightCountSchema = z.object({
  yours: z.number().int().nonnegative(),
  intakes: z.number().int().nonnegative(),
  stuck: z.number().int().nonnegative(),
  readyToClose: z.number().int().nonnegative(),
});
export type InFlightCount = z.infer<typeof inFlightCountSchema>;

// ── the customer's room ─────────────────────────────────────────────────────

// `in-flight.changed`, small on purpose: the page re-reads.
// `dispatch` (stage 4, 7c): the Dispatcher's judgements, dismissals, actions or switch changed;
// its id is the customer. The Dispatcher's own consumer skips it, so it never wakes itself.
export const inFlightSubjectSchema = z.object({
  type: z.enum(['change_request', 'intake', 'work_item', 'dispatch']),
  id: z.string(),
});
export type InFlightSubject = z.infer<typeof inFlightSubjectSchema>;

export const inFlightChangedEventSchema = z.object({ subject: inFlightSubjectSchema });
export type InFlightChangedEvent = z.infer<typeof inFlightChangedEventSchema>;
