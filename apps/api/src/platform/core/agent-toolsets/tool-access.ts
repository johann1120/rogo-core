import { PRODUCT_ACT_INPUTS, PRODUCT_READ_INPUTS } from '@rogo/api-schemas';
// Who may call each Rogo tool, in which scope (_plans/mvp-rework/12-authorize-by-permissions.md, "The
// per-tool permission map"). One table for every way in that is a person — through a conversation's
// model, through their own editor (14) — and, at C2, for the approval page. A tool needs the
// permission of the route it calls: what the person would need to do it by hand.
//
// The catalog (`Toolsets.port.ts`, 11) says what a tool is (`effect`, `card`, `callers`, `editorOnly`); this says
// who may. The per-tool policy of the HTTP interfaces (`change-requests/features/agent-interface/
// policy.ts`, `work-tracking/features/agent-interface/policy.ts`) says how a System acts; it does
// not authorize a personal act. A conversation's act needs its card's approval; the editor asks
// before the call, then runs as the person, immediately approving a shared act's stored request.
//
// Typed over the tool-name unions `@rogo/api-schemas` holds, so a new tool without an entry does not
// compile. `tool-access.coverage.spec.ts` checks the rest: every registered tool and every
// `PolicyToolName` has an entry, every argument naming an id is a subject or listed with why, and
// the catalog's `callers: 'systems'` rows are never offered here.

import type {
  BotToolName,
  CrActToolName,
  CrAnswerToolName,
  CrApprovalToolName,
  CrAssistWorkspaceToolName,
  CrChecksToolName,
  CrDispatchToolName,
  CrDraftToolName,
  CrIntakeReadToolName,
  CrIntakeToolName,
  CrNextActionToolName,
  CrReadToolName,
  CrRecoveryToolName,
  CrSignalToolName,
  CrTicketToolName,
  EDITOR_ADMIN_TOOL_INPUTS,
  EDITOR_WORK_TOOL_INPUTS,
  OpsToolName,
  WorkActToolInputName,
  WorkReadToolName,
  WorkSignalToolName,
} from '@rogo/api-schemas';

import type { ZodObject } from 'zod';
import type { Permission } from '../../../shared/core/domain/permission.js';

import type { ToolsetId } from './Toolsets.port.js';

// Where a tool reaches:
//   cust    it names `customerId`; a conversation with a customer removes the argument from the
//           shape the model sees and fills it with the conversation's.
//   subj    it names subjects (`subjects`): each resolves to a customer that must be the
//           conversation's (`SubjectCustomers`).
//   own     the person's approval rows; their runner checks each stored subject's current grant.
//   rogo    Rogo-wide facts naming no customer's data: any conversation, by a Rogo-wide permission.
//   rogo-x  facts across customers: only with no customer (or the editor), `rogo.view` Rogo-wide.
//   sys     keyed to a System's identity: never offered to a person (decided).
export const SCOPE_KINDS = ['cust', 'subj', 'own', 'rogo', 'rogo-x', 'sys'] as const;
export type ScopeKind = (typeof SCOPE_KINDS)[number];

// A permission read over the call's subject: `intake_approve` starts a CR for a single intake
// (Engineer) and only files drafts for an Epic (Requester), and `continue_as_epic` can change the
// stored kind after the call was offered — so it is read at the call, and again at the click.
export interface SubjectPermission {
  // The argument the fact is read by, and the fact (`SubjectFacts`).
  readonly arg: string;
  readonly fact: SubjectFactName;
  readonly of: (value: string | null) => Permission;
  // What offering the tool needs, before any subject is known: the least the call can need.
  readonly offeredWith: Permission;
}

export const SUBJECT_FACT_NAMES = ['intake.kind', 'ticket.activity'] as const;
export type SubjectFactName = (typeof SUBJECT_FACT_NAMES)[number];

export interface ToolAccess {
  // Null for a `sys` tool: nobody holds a System's identity.
  readonly permission: Permission | SubjectPermission | null;
  readonly scope: readonly ScopeKind[];
  // The argument paths naming subjects (`changeRequestId`, `edge.afterId`, `after[]`); each is
  // resolved by its last name through `SubjectCustomers`.
  readonly subjects?: readonly string[];
  readonly filtered?: true;
  readonly customerWide?: true;
  readonly customerWideWhen?: (args: Readonly<Record<string, unknown>>) => boolean;
  // Why it is never offered to a person, though it is not keyed to a System (decided in 12 or 11).
  readonly notOffered?: string;
}

const CR = ['changeRequestId'] as const;

const oneProject = (projectIds: unknown): boolean =>
  Array.isArray(projectIds) && projectIds.length === 1;

const CR_VIEW: ToolAccess = { permission: 'cr.view', scope: ['subj'], subjects: CR };
const CR_PROCESS: ToolAccess = { permission: 'cr.process', scope: ['subj'], subjects: CR };
const CR_CONTROL: ToolAccess = { permission: 'work.control', scope: ['subj'], subjects: CR };
const CR_CUST_VIEW: ToolAccess = { permission: 'cr.view', scope: ['cust'] };
const SYS: ToolAccess = { permission: null, scope: ['sys'] };
const INTAKE_VIEW: ToolAccess = {
  permission: 'work.view',
  scope: ['cust', 'subj'],
  subjects: ['intakeId'],
};
const INTAKE_ACT: ToolAccess = {
  permission: 'work.edit',
  scope: ['cust', 'subj'],
  subjects: ['intakeId'],
};

type CrToolName =
  | CrAnswerToolName
  | CrChecksToolName
  | CrAssistWorkspaceToolName
  | CrReadToolName
  | CrApprovalToolName
  | CrActToolName
  | CrSignalToolName
  | CrDraftToolName
  | CrDispatchToolName
  | CrIntakeToolName
  | CrIntakeReadToolName
  | CrRecoveryToolName
  | CrTicketToolName
  | CrNextActionToolName;

export const CR_TOOL_ACCESS: Record<CrToolName, ToolAccess> = {
  // Reads (optional `customerId` today; always filled in a conversation with a customer).
  whats_waiting: CR_CUST_VIEW,
  list_crs: CR_CUST_VIEW,
  find_cr: { ...CR_CUST_VIEW, filtered: true },
  explain_cr: CR_VIEW,
  cr_why: CR_VIEW,
  // The answer blocks (model-step-tools 10.1): found by number as `find_cr` is, each read inside
  // checked again for the caller (`catalog-reads.ts`); `answer_env` is the system status's
  // reader's, its Rogo-wide reads offered only to whoever holds them.
  answer_cr_now: { ...CR_CUST_VIEW, filtered: true },
  answer_cr_reviews: { ...CR_CUST_VIEW, filtered: true },
  answer_cr_timing: { ...CR_CUST_VIEW, filtered: true },
  answer_cr_changes: { ...CR_CUST_VIEW, filtered: true },
  answer_cr_errors: { ...CR_CUST_VIEW, filtered: true },
  answer_env: { permission: 'work.view', scope: ['rogo'] },
  answer_waiting: CR_CUST_VIEW,
  cr_checks: CR_VIEW,
  cr_changes: CR_VIEW,
  cr_run_check: CR_VIEW,
  cr_hotfix: CR_PROCESS,
  cr_documents: CR_VIEW,
  cr_events: CR_VIEW,
  cr_transcript: CR_VIEW,
  cr_record: CR_VIEW,
  cr_try_submit: CR_VIEW,
  cr_logs: CR_VIEW,
  cr_audit: CR_VIEW,
  cr_timing: CR_VIEW,
  dispatch_check: CR_VIEW,
  cr_remote: CR_VIEW,
  conflict_status: CR_VIEW,
  // _docs/features/next-actions.md: the subject's owning change request.
  next_actions: { permission: 'cr.view', scope: ['subj'], subjects: ['subject'] },
  act: { permission: 'cr.process', scope: ['subj'], subjects: ['subject'] },
  redo_preview: CR_VIEW,
  dispatch_report: CR_CUST_VIEW,
  list_permissions: CR_CUST_VIEW,
  intake_read: { permission: 'work.view', scope: ['cust', 'subj'], subjects: ['intakeId'] },
  intake_behind: { permission: 'work.view', scope: ['cust', 'subj'], subjects: ['intakeId'] },
  explain_intake: INTAKE_VIEW,
  intake_proposal: INTAKE_VIEW,
  intake_logs: INTAKE_VIEW,
  intake_transcript: INTAKE_VIEW,
  intake_list: { permission: 'work.view', scope: ['cust', 'subj'], subjects: ['workItemId'] },
  // Own approval requests across the person's raw, editor and conversation origins. Systems
  // retain their exact requester id. Conversation cards and their mounted lists stay unchanged.
  pending_approvals: { permission: 'cr.view', scope: ['own'] },
  withdraw_request: { permission: 'cr.view', scope: ['own'] },
  recent_signals: {
    permission: 'cr.view',
    scope: ['cust', 'subj'],
    subjects: CR,
  },
  // Offered to the editor only (`editorOnly` in its catalog row): a conversation's model would hold
  // its turn for the whole wait.
  cr_wait: CR_VIEW,
  // Acts.
  reconcile_cr: CR_PROCESS,
  retry_step: CR_PROCESS,
  resume_cr: CR_CONTROL,
  start_ready_draft: CR_PROCESS,
  // A read or, on a person's approval, an act (_plans/dispatcher-keeps-work-moving.md 4.3): the
  // permission of the act, as `retry_step` / `dismiss`.
  unblock_cr: CR_PROCESS,
  next_to_run: { permission: 'cr.process', scope: ['cust'] },
  // `not_picked_up` restarts the worker for every customer.
  recover_cr: { permission: 'rogo.admin', scope: ['subj'], subjects: CR },
  approve: { permission: 'cr.approve', scope: ['subj'], subjects: ['changeRequestId', 'ticketId'] },
  reject: { permission: 'cr.approve', scope: ['subj'], subjects: ['changeRequestId', 'ticketId'] },
  design_review_verdict: {
    permission: 'cr.approve',
    scope: ['subj'],
    subjects: ['changeRequestId', 'ticketId'],
  },
  answer_ticket: {
    permission: 'cr.process',
    scope: ['subj'],
    subjects: ['changeRequestId', 'ticketId'],
  },
  // The person's answer to the run's question, as the CR page's form takes it.
  answer_ask: { permission: 'cr.answer', scope: ['subj'], subjects: CR },
  cancel_session: {
    permission: 'cr.process',
    scope: ['subj'],
    subjects: ['changeRequestId', 'ticketId'],
  },
  redo_from_step: CR_PROCESS,
  pause_cr: CR_CONTROL,
  cancel_cr: CR_CONTROL,
  restart_cr: CR_PROCESS,
  note_to_run: CR_PROCESS,
  skip_step: CR_PROCESS,
  plan_amend: CR_PROCESS,
  cr_files_refresh: CR_PROCESS,
  resolve_conflict: CR_PROCESS,
  set_areas: { ...CR_PROCESS, permission: 'work.manage' },
  start_cr: CR_PROCESS,
  release_preview_lease: CR_PROCESS,
  // A draft has not started.
  edit_draft: { permission: 'work.edit', scope: ['subj'], subjects: CR },
  delete_draft: { permission: 'work.edit', scope: ['subj'], subjects: CR },
  allow_together: {
    permission: 'cr.process',
    scope: ['cust', 'subj'],
    subjects: ['earlierChangeRequestId', 'laterChangeRequestId'],
  },
  revoke_permission: { permission: 'cr.process', scope: ['cust'] },
  dismiss: { permission: 'cr.process', scope: ['cust'] },
  intake_create: { permission: 'work.edit', scope: ['cust', 'subj'], subjects: ['workItemId'] },
  draft_from_attachment: {
    permission: 'work.edit',
    scope: ['cust', 'subj'],
    subjects: ['workItemId', 'attachmentId'],
  },
  intake_answer: INTAKE_ACT,
  intake_comment: INTAKE_ACT,
  intake_message: INTAKE_ACT,
  intake_skip: INTAKE_ACT,
  intake_continue_as_epic: INTAKE_ACT,
  intake_close: INTAKE_ACT,
  intake_cancel: INTAKE_ACT,
  intake_resume: INTAKE_ACT,
  intake_rerun: INTAKE_ACT,
  intake_decide_shape: INTAKE_ACT,
  // Cancels and starts an intake: what `intake_cancel` and `intake_create` each need.
  intake_restart: INTAKE_ACT,
  // Approving a single intake starts its CR (Engineer); an Epic's only files drafts (Requester).
  intake_approve: {
    permission: {
      arg: 'intakeId',
      fact: 'intake.kind',
      of: (kind) => (kind === 'epic' ? 'work.edit' : 'cr.process'),
      offeredWith: 'work.edit',
    },
    scope: ['cust', 'subj'],
    subjects: ['intakeId'],
  },
};

type WorkToolName = WorkReadToolName | WorkActToolInputName | WorkSignalToolName;

const WORK_VIEW: ToolAccess = { permission: 'work.view', scope: ['cust'] };
const WORK_VIEW_ONE: ToolAccess = {
  permission: 'work.view',
  scope: ['cust', 'subj'],
  subjects: ['id'],
};
const WORK_EDIT_ONE: ToolAccess = {
  permission: 'work.edit',
  scope: ['cust', 'subj'],
  subjects: ['workItemId'],
};
const ORDER_EDGE = [
  'edge.changeRequestId',
  'edge.afterId',
  'edge.workItemId',
  'edge.afterWorkItemId',
] as const;

export const WORK_TOOL_ACCESS: Record<WorkToolName, ToolAccess> = {
  list_work_items: { ...WORK_VIEW, filtered: true },
  whats_blocked: WORK_VIEW,
  ready_to_close: WORK_VIEW,
  stale_work: WORK_VIEW,
  work_chain: { ...WORK_VIEW_ONE, customerWide: true },
  explain_work_item: WORK_VIEW_ONE,
  // A model call per use.
  similar_work: {
    ...WORK_VIEW_ONE,
    subjects: ['id', 'projectIds[]', 'functionalAreas[].repositoryId'],
    customerWide: true,
  },
  recent_work_signals: {
    permission: 'work.view',
    scope: ['cust'],
    subjects: ['workItemId'],
  },
  mark_done: WORK_EDIT_ONE,
  set_status: {
    permission: 'work.edit',
    scope: ['cust', 'subj'],
    subjects: ['workItemId', 'duplicateOfId'],
  },
  edit_work_item: {
    ...WORK_EDIT_ONE,
    subjects: [
      'workItemId',
      'projectIds[]',
      'initiativeId',
      'functionalAreas[].repositoryId',
      'attachmentIds[]',
    ],
    customerWideWhen: ({ projectIds }) => projectIds !== undefined && !oneProject(projectIds),
  },
  convert_to_epic: {
    ...WORK_EDIT_ONE,
    customerWide: true,
    subjects: ['workItemId', 'addProjectIds[]'],
  },
  work_item_delete: WORK_EDIT_ONE,
  work_item_duplicate: {
    ...WORK_EDIT_ONE,
    subjects: ['workItemId', 'edits.initiativeId', 'edits.functionalAreas[].repositoryId'],
  },
  order_after: { permission: 'work.manage', scope: ['cust', 'subj'], subjects: ORDER_EDGE },
  remove_order: { permission: 'work.manage', scope: ['cust', 'subj'], subjects: ORDER_EDGE },
  link_change_request: {
    permission: 'work.edit',
    scope: ['cust', 'subj'],
    subjects: ['workItemId', 'changeRequestId', 'after[]'],
  },
  unlink_change_request: {
    permission: 'work.edit',
    scope: ['cust', 'subj'],
    subjects: ['workItemId', 'changeRequestId'],
  },
  // Starts a change request (`work-tracking/features/agent-interface/act-tools.ts`): Engineer work.
  start_anyway: { permission: 'cr.process', scope: ['cust', 'subj'], subjects: CR },
};

// `rogo`: today the System's customer is implied; in a conversation the conversation's is. Where
// none is implied (the editor, a conversation of no customer) the guard offers an optional
// `customerId` and pins the call by it, as for any `cust` tool.
const BOT_CUST: ToolAccess = { permission: 'cr.view', scope: ['cust'] };
const BOT_CUST_SUBJ = (subject: string): ToolAccess => ({
  permission: 'cr.view',
  scope: ['cust', 'subj'],
  subjects: [subject],
});

export const BOT_TOOL_ACCESS: Record<BotToolName, ToolAccess> = {
  runs_recent: BOT_CUST,
  retro_feed: BOT_CUST,
  run_audit: BOT_CUST_SUBJ('changeRequestId'),
  run_answer: BOT_CUST_SUBJ('analysisId'),
  retro_read: { permission: 'cr.view', scope: ['subj'], subjects: ['retrospectiveId'] },
  work_items_list: { permission: 'work.view', scope: ['cust'] },
  work_item_read: {
    permission: 'work.view',
    scope: ['subj'],
    subjects: ['workItemId'],
  },
  // Editor acts use the person's identity and the permission of the equivalent page action.
  // Systems keep their existing author and customer checks; conversations mount no card-less act.
  run_ask: {
    permission: 'work.edit',
    scope: ['subj'],
    subjects: CR,
  },
  work_item_create: {
    permission: 'work.edit',
    scope: ['cust', 'subj'],
    subjects: [
      ...CR,
      'projectIds[]',
      'initiativeId',
      'functionalAreas[].repositoryId',
      'attachmentIds[]',
    ],
    customerWideWhen: ({ projectIds, changeRequestId }) =>
      projectIds === undefined ? changeRequestId === undefined : !oneProject(projectIds),
  },
  retro_run: { permission: 'work.edit', scope: ['subj'], subjects: CR },
  retro_follow_up: { permission: 'work.edit', scope: ['subj'], subjects: ['retrospectiveId'] },
  finding_propose: { permission: 'work.edit', scope: ['subj'], subjects: ['findingId'] },
  finding_decide: { permission: 'work.edit', scope: ['subj'], subjects: ['findingId'] },
  work_item_propose: {
    permission: 'work.edit',
    scope: ['cust', 'subj'],
    subjects: [...CR, 'attachmentIds[]'],
  },
  work_item_proposals: { permission: 'work.view', scope: ['cust'] },
};

const PROPOSAL_EDIT: ToolAccess = {
  permission: 'work.edit',
  scope: ['cust', 'subj'],
  subjects: ['workProposalId'],
};
const STEP_IN_ACT: ToolAccess = {
  permission: 'cr.process',
  scope: ['subj'],
  subjects: ['stepInId'],
};
const TICKET_ACT: ToolAccess = {
  permission: 'cr.process',
  scope: ['subj'],
  subjects: ['changeRequestId', 'ticketId'],
};

const EDITOR_WORK_ACCESS: Record<keyof typeof EDITOR_WORK_TOOL_INPUTS, ToolAccess> = {
  work_item_proposal_read: { ...PROPOSAL_EDIT, permission: 'work.view' },
  work_item_proposal_accept: { ...PROPOSAL_EDIT, subjects: ['workProposalId', 'projectId'] },
  work_item_proposal_decline: PROPOSAL_EDIT,
  work_item_proposal_file: PROPOSAL_EDIT,
  work_item_proposal_reconsider: PROPOSAL_EDIT,
  forwarded_questions_read: { permission: 'work.view', scope: ['subj'], subjects: ['workItemId'] },
  forwarded_question_send: { permission: 'cr.process', scope: ['subj'], subjects: ['workItemId'] },
  areas_suggest: {
    permission: 'work.edit',
    scope: ['cust', 'subj'],
    subjects: ['id', 'projectIds[]', 'functionalAreas[].repositoryId'],
    customerWide: true,
  },
  step_in_open: CR_PROCESS,
  step_ins_list: { ...CR_VIEW, filtered: true },
  step_in_offer: CR_VIEW,
  step_in_note: STEP_IN_ACT,
  step_in_carry_on: STEP_IN_ACT,
  step_in_close: STEP_IN_ACT,
  step_in_delete: STEP_IN_ACT,
  ticket_session_start: TICKET_ACT,
  ticket_session_read: { ...TICKET_ACT, permission: 'cr.view' },
  ticket_session_submit: TICKET_ACT,
  ticket_workspace_open: TICKET_ACT,
  dispatch_settings_set: { permission: 'cr.process', scope: ['cust'] },
  dispatch_release: {
    permission: 'cr.process',
    scope: ['cust', 'subj'],
    subjects: CR,
    customerWide: true,
  },
  customer_releases_read: { permission: 'cr.view', scope: ['subj'], subjects: ['repositoryId'] },
  customer_release_record: {
    permission: 'cr.process',
    scope: ['subj'],
    subjects: ['repositoryId'],
  },
  known_facts_list: { permission: 'rogo.admin', scope: ['rogo'] },
  known_fact_decide: { permission: 'rogo.admin', scope: ['rogo'] },
  known_fact_retire: { permission: 'rogo.admin', scope: ['rogo'] },
  intake_question_level: { ...INTAKE_ACT, permission: 'cr.process' },
  area_sync_status: { permission: 'work.view', scope: ['cust', 'subj'], subjects: ['productId'] },
  area_sync_retry: { permission: 'work.manage', scope: ['cust', 'subj'], subjects: ['productId'] },
  in_flight_areas: {
    permission: 'work.view',
    scope: ['cust', 'subj'],
    subjects: ['productId', 'repositoryId', 'workItemId'],
    customerWideWhen: ({ of }) => of === 'capability',
  },
  in_flight_history: {
    permission: 'work.view',
    scope: ['cust', 'subj'],
    subjects: ['productId'],
    filtered: true,
  },
  cr_review_evidence: CR_VIEW,
  cr_step_files: CR_VIEW,
  cr_tool_calls: CR_VIEW,
  redo_history: CR_VIEW,
  run_baselines: { permission: 'rogo.admin', scope: ['rogo'] },
};

const ROGO_ADMIN: ToolAccess = { permission: 'rogo.admin', scope: ['rogo'] };
const EDITOR_ADMIN_ACCESS: Record<keyof typeof EDITOR_ADMIN_TOOL_INPUTS, ToolAccess> = {
  setting_set: ROGO_ADMIN,
  setting_clear: ROGO_ADMIN,
  setting_history: ROGO_ADMIN,
  settings_unresolved: ROGO_ADMIN,
  agent_create: ROGO_ADMIN,
  agent_delete: ROGO_ADMIN,
  agent_options: ROGO_ADMIN,
  assignments_apply_defaults: ROGO_ADMIN,
  capabilities_list: ROGO_ADMIN,
  capability_add: ROGO_ADMIN,
  capability_change: ROGO_ADMIN,
  capability_remove: ROGO_ADMIN,
  provider_kinds: ROGO_ADMIN,
  provider_add: ROGO_ADMIN,
  provider_change: ROGO_ADMIN,
  model_entry_add: ROGO_ADMIN,
  model_entry_change: ROGO_ADMIN,
  model_uses_list: ROGO_ADMIN,
  model_use_set: ROGO_ADMIN,
  model_rates_list: ROGO_ADMIN,
  model_rate_set: ROGO_ADMIN,
  model_rate_remove: ROGO_ADMIN,
  subscription_change: ROGO_ADMIN,
  subscription_clear_cooldown: ROGO_ADMIN,
  subscription_release_leases: ROGO_ADMIN,
  subscription_refresh_usage: ROGO_ADMIN,
  subscription_figures: ROGO_ADMIN,
  person_invite: ROGO_ADMIN,
  person_grant: ROGO_ADMIN,
  person_grant_remove: ROGO_ADMIN,
  systems_list: ROGO_ADMIN,
  system_add: ROGO_ADMIN,
  system_change: ROGO_ADMIN,
  hooks_list: ROGO_ADMIN,
  hook_change: ROGO_ADMIN,
  hook_remove: ROGO_ADMIN,
  hook_test: ROGO_ADMIN,
  hook_redeliver: ROGO_ADMIN,
  repositories_list: ROGO_ADMIN,
  repository_register: ROGO_ADMIN,
  repository_edit: ROGO_ADMIN,
  repository_delete: ROGO_ADMIN,
  repository_area_map: ROGO_ADMIN,
  org_edit: ROGO_ADMIN,
  org_delete_preview: ROGO_ADMIN,
  org_delete: ROGO_ADMIN,
  notifications_list: ROGO_ADMIN,
  notifications_mark_read: ROGO_ADMIN,
};

export const OPS_TOOL_ACCESS: Record<OpsToolName, ToolAccess> = {
  ...EDITOR_WORK_ACCESS,
  ...EDITOR_ADMIN_ACCESS,
  // Provider configuration is never returned; `redactForModel` drops it should one appear.
  providers_list: { permission: 'rogo.admin', scope: ['rogo'] },
  provider_models: { permission: 'rogo.admin', scope: ['rogo'] },
  provider_history: { permission: 'rogo.admin', scope: ['rogo'] },
  agent_settings: { permission: 'rogo.admin', scope: ['rogo'] },
  agent_update: { permission: 'rogo.admin', scope: ['rogo'] },
  assignments_list: { permission: 'rogo.admin', scope: ['rogo'] },
  assignment_set: { permission: 'rogo.admin', scope: ['rogo'] },
  assignment_remove: { permission: 'rogo.admin', scope: ['rogo'] },
  agents_list: { permission: 'rogo.view', scope: ['rogo'] },
  assignments_global: { permission: 'rogo.view', scope: ['rogo'] },
  deployed: { permission: 'rogo.view', scope: ['rogo'] },
  deployment: { permission: 'rogo.view', scope: ['rogo'] },
  // The settings registry (model-step-tools 10.2): a repository's values are its customer's; the
  // global ones are any CR viewer's. A change request named is a subject of the same customer.
  settings_read: {
    permission: 'cr.view',
    scope: ['cust', 'subj'],
    subjects: ['repositoryId', 'changeRequestId'],
  },
  // A repository's git settings: its customer's to read; changing them is its customer's admin's.
  repo_git_read: { permission: 'cr.view', scope: ['cust', 'subj'], subjects: ['repositoryId'] },
  repo_git_set: {
    permission: 'customer.admin',
    scope: ['cust', 'subj'],
    subjects: ['repositoryId'],
  },
  // The shell's banner shows it to every person already.
  system_status: { permission: 'work.view', scope: ['rogo'] },
  // Leases name any customer's activity records; costs are summed across customers.
  subscriptions_list: { permission: 'rogo.view', scope: ['rogo-x'] },
  run_costs: { permission: 'rogo.view', scope: ['rogo-x'] },
  // Every customer's retrospective findings, read-only (arch.run-retrospectives #7's exception).
  retro_findings: { permission: 'rogo.view', scope: ['rogo-x'] },
  // The top improvements across every customer's retrospectives, and their history
  // (arch.improvement-suggestions #4): the operator's, as `retro_findings`.
  improvements_suggest: { permission: 'rogo.view', scope: ['rogo-x'] },
  improvements_read: { permission: 'rogo.view', scope: ['rogo-x'] },
  improvements_history: { permission: 'rogo.view', scope: ['rogo-x'] },
  // A person names the assignments customer; a System keeps its existing default and boundary.
  assignments_effective: {
    permission: 'cr.view',
    scope: ['cust', 'subj'],
    subjects: ['repositoryId'],
  },
  // The bench on a non-production stack (post-deploy-bench 3.3): Rogo-wide, no customer's. Its
  // runs make change requests on the rig repo and cost subscription usage, so starting or
  // cancelling one is Rogo admin work; reading one is a Rogo-wide view.
  bench_start: { permission: 'rogo.admin', scope: ['rogo'] },
  org_list: { permission: 'rogo.admin', scope: ['rogo'] },
  site_list: { permission: 'rogo.admin', scope: ['rogo'] },
  site_people: { permission: 'rogo.admin', scope: ['rogo'] },
  client_create: { permission: 'rogo.admin', scope: ['rogo'] },
  customer_create: { permission: 'rogo.admin', scope: ['rogo'] },
  product_create: { permission: 'rogo.admin', scope: ['rogo'] },
  site_register: { permission: 'rogo.admin', scope: ['rogo'] },
  site_remove: { permission: 'rogo.admin', scope: ['rogo'] },
  site_person_invite: { permission: 'rogo.admin', scope: ['rogo'] },
  site_person_remove: { permission: 'rogo.admin', scope: ['rogo'] },
  site_person_email: { permission: 'rogo.admin', scope: ['rogo'] },
  ticket_board_connect: { permission: 'rogo.admin', scope: ['rogo'] },
  ticket_board_show: { permission: 'rogo.admin', scope: ['rogo'] },
  ticket_board_discover: { permission: 'rogo.admin', scope: ['rogo'] },
  ticket_board_map: { permission: 'rogo.admin', scope: ['rogo'] },
  ticket_board_preview: { permission: 'rogo.admin', scope: ['rogo'] },
  ticket_board_run: { permission: 'rogo.admin', scope: ['rogo'] },
  bench_status: { permission: 'rogo.view', scope: ['rogo'] },
  bench_report: { permission: 'rogo.view', scope: ['rogo'] },
  bench_compare: { permission: 'rogo.view', scope: ['rogo'] },
  bench_cancel: { permission: 'rogo.admin', scope: ['rogo'] },
  // These duplicate names stay System-only here; the editor uses the `rogo` copies.
  work_item_propose: SYS,
  work_item_proposals: SYS,
};

const PRODUCT_SUBJECTS = [
  'productId',
  'projectId',
  'featureId',
  'areaId',
  'toAreaId',
  'ideaId',
  'toProductId',
  'toProjectId',
  'toFeatureId',
  'toIdeaId',
  'workItemId',
  'toWorkItemId',
  // A plan's repository (_plans/plans-in-rogo-work-units.md, 4.4): it must be the customer's.
  'repositoryId',
] as const;
const argumentAliases = new Map([
  ['areaIds', 'areaId'],
  ['parentId', 'areaId'],
  ['repositoryIds', 'repositoryId'],
  ['projectIds', 'projectId'],
  ['addProjectIds', 'projectId'],
  ['initiativeId', 'workItemId'],
  ['keepAttachmentIds', 'attachmentIds'],
]);

export function subjectArgument(path: string): string {
  if (path === 'parts[].after[]') return 'projectId';
  const key = path.split('.').at(-1)?.replace(/\[\]$/, '') ?? path;
  return argumentAliases.get(key) ?? key;
}

const productLinks = [
  'areaIds[]',
  'parentId',
  'repositoryIds[]',
  'sourceNoteIds[]',
  'noteId',
  'fileId',
  'fileIds[]',
  'changeRequestId',
  'keepAttachmentIds[]',
  'mapping.repositoryId',
  'newFunctionalArea.repositoryId',
  'parts[].projectId',
  'parts[].after[]',
  'parts[].functionalAreas[].repositoryId',
  'draft.projectIds[]',
  'draft.attachmentIds[]',
  'draft.functionalAreas[].repositoryId',
  'draft.initiativeId',
  'draft.duplicateOfId',
];

function productAccess(schema: ZodObject, permission: Permission): ToolAccess {
  const fields = new Set(Object.keys(schema.shape));
  const subjects = [...PRODUCT_SUBJECTS, ...productLinks].filter((subject) =>
    fields.has(subject.split(/[.[]/)[0] ?? ''),
  );
  return { permission, scope: subjects.length === 0 ? ['cust'] : ['cust', 'subj'], subjects };
}
const productWrites: Record<keyof typeof PRODUCT_ACT_INPUTS, Permission> = {
  plan_file: 'work.manage',
  area_align: 'work.manage',
  area_create: 'work.manage',
  area_rename: 'work.manage',
  area_reparent: 'work.manage',
  area_archive: 'work.manage',
  area_delete: 'work.manage',
  product_repositories_select: 'work.manage',
  product_work_edit: 'work.edit',
  product_work_create: 'work.edit',
  work_item_areas_set: 'work.manage',
  project_create: 'customer.admin',
  project_rename: 'customer.admin',
  idea_capture: 'work.edit',
  idea_edit: 'work.edit',
  idea_delete: 'work.edit',
  idea_convert: 'work.edit',
  description_edit: 'work.edit',
  description_restore: 'work.edit',
  note_add: 'work.edit',
  note_edit: 'work.edit',
  note_delete: 'work.edit',
  note_move: 'work.edit',
  file_upload: 'work.edit',
  file_remove: 'work.edit',
  attachment_add: 'work.edit',
  attachment_remove: 'work.edit',
  site_file_attach: 'work.edit',
  site_file_detach: 'work.edit',
  site_note_add: 'work.edit',
  site_note_remove: 'work.edit',
  site_request_start: 'work.control',
  site_request_hold: 'work.control',
  site_request_resume: 'work.control',
  site_request_cancel: 'work.control',
  site_request_release: 'work.control',
  site_request_close: 'work.control',
  site_proposal_accept: 'work.control',
  site_proposal_decline: 'work.control',
  attachment_move: 'work.edit',
};

export const PRODUCT_TOOL_ACCESS: Readonly<Record<string, ToolAccess>> =
  Object.fromEntries<ToolAccess>([
    ...Object.entries(PRODUCT_READ_INPUTS).map(([name, schema]): [string, ToolAccess] => [
      name,
      productAccess(schema, 'work.view'),
    ]),
    ...Object.entries(PRODUCT_ACT_INPUTS).map(([name, schema]): [string, ToolAccess] => [
      name,
      productAccess(schema, productWrites[name as keyof typeof PRODUCT_ACT_INPUTS]),
    ]),
  ]);

export const TOOL_ACCESS: Record<ToolsetId, Readonly<Record<string, ToolAccess>>> = {
  'rogo-cr': CR_TOOL_ACCESS,
  'rogo-work': WORK_TOOL_ACCESS,
  rogo: BOT_TOOL_ACCESS,
  'rogo-ops': OPS_TOOL_ACCESS,
  product: PRODUCT_TOOL_ACCESS,
};

// The entry of one tool; undefined for a tool the map does not know (never offered, refused).
const ACCESS_BY_TOOLSET: ReadonlyMap<string, ReadonlyMap<string, ToolAccess>> = new Map(
  Object.entries(TOOL_ACCESS).map(([toolset, entries]) => [
    toolset,
    new Map(Object.entries(entries)),
  ]),
);

export function accessOf(toolset: ToolsetId, tool: string): ToolAccess | undefined {
  return ACCESS_BY_TOOLSET.get(toolset)?.get(tool);
}

// Whether a person may ever be offered the tool: not `sys`, not `notOffered`.
export function offerable(access: ToolAccess): boolean {
  return (
    access.permission !== null && !access.scope.includes('sys') && access.notOffered === undefined
  );
}

// The permission offering the tool needs (before any subject is known).
export function offeredPermission(access: ToolAccess): Permission | null {
  const { permission } = access;
  if (permission === null) return null;
  return typeof permission === 'string' ? permission : permission.offeredWith;
}

// The executor names an approval request stores (`tool: z.string()`), back to the entry: C2's
// approval page checks the requested tool's permission. Tool names are unique across the four
// toolsets' act tools (approvals keep one executor per tool name), so a bare name finds one; a
// read name shared by two toolsets (`work_item_propose`) is never an executor a person approves.
export function accessOfExecutor(
  tool: string,
): { toolset: ToolsetId; access: ToolAccess } | undefined {
  for (const toolset of Object.keys(TOOL_ACCESS) as ToolsetId[]) {
    const access = accessOf(toolset, tool);
    if (access !== undefined && access.permission !== null) return { toolset, access };
  }
  return undefined;
}
