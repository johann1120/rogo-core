// The schema-reference scanner (_plans/mvp-rework/13-schemas-by-domain.md, "Test seam: the
// schema-reference scanner", step 1). Every SQL string the repository sends to Postgres, read where
// it is written, and every table, view and function each one names:
//
//   - tagged templates after `$queryRaw` / `$executeRaw` / `Prisma.sql`;
//   - the string argument of `$queryRawUnsafe` / `$executeRawUnsafe` (and of the call form of
//     `$queryRaw` / `$executeRaw`, `Prisma.raw`), an identifier resolved to a string constant of
//     the same file;
//   - the argument of the test helpers `psql`, `psqlExec`, `psqlQuery`, `psqlText`,
//     `psqlFirstLine`, `dbQuery`;
//   - `psql … -c "…"` in any `.ts` string or `.sh` line, and `inflight_psql "…"` (`_rogo/deploy.sh`);
//   - the `input` (stdin) of an `execSync` / `spawnSync` call that runs `psql`;
//   - `rawSql` and a templating variable's `query` in `docker/grafana/**/*.json|yaml`.
//
// It knows today's objects from `schema.prisma` (`@@schema` + `@@map`, with each table's columns)
// plus the declared views and functions below, which the catalog spec
// (`test/e2e/platform/schema-layout.prisma.e2e.spec.ts`) proves equal to the database. The rules
// (`schema-references.spec.ts` turns each on from its step of 13):
//
//   A  every `schema.object[.column]` in a SQL context resolves;
//   B  no bare table name after FROM | JOIN | INTO | UPDATE | TRUNCATE | TABLE | USING;
//   C  no retired `schema.object` in comments, Markdown or YAML outside history;
//   C' no retired schema name followed by `.` inside a SQL string, `${…}` included;
//   D  every `@@schema` is a snake_cased level-1 functional area, and `datasource.schemas` is the
//      set used plus `public`;
//   D' (until the move) every model not among the 113 of `c89b6044` has a domain `@@schema`.
//
// `pnpm --filter @rogo/api schema:refs` prints the inventory, per file and call site; with
// `--check` it holds the repository to the rules instead (`checkRepository`) and exits 1 on any
// problem — `pnpm check`'s `schema:refs` stage. The scanner's own cases, on fixtures, are its spec.
// Imported by its spec, as `grafana-role.ts` is.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { errorMessage, isRecord } from '@rogo/api-schemas/primitives';
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// ─── What the database holds besides the Prisma models ───────────────────────────────────────

export interface DeclaredView {
  readonly schema: string;
  readonly name: string;
  // Granted SELECT to `grafana_rogo_ro` (`_rogo/rules/grafana-reads-run-audit-only.md`).
  readonly grafana: boolean;
}

const RUN_AUDIT_VIEWS = [
  'v_latest_audits',
  'v_check_results',
  'v_run_audit_findings',
  'v_numbers',
  'v_document_ledger',
  'v_attempts',
  'v_audit_overdue',
  'v_capture_gaps',
  'v_obligation_ledger',
  'v_obligation_stats',
  'v_coverage',
  'v_review_threads',
  'v_review_thread_stats',
  'v_attestation_quality',
  'v_attestation_reviewer_stats',
  'v_doer_claims',
  'v_doer_claim_stats',
  'v_ready_check_items',
  'v_ready_check_stats',
  // 04-join-any-session's run audit.
  'v_step_ins',
  'v_step_in_stats',
  // Every final record's audit, a redone CR's earlier runs included (one-redo-always-available 1.8).
  'v_record_audits',
  'v_submission_refusals',
  'v_submission_refusal_stats',
  'v_park_stats',
  'v_step_cost_stats',
  // A plan's month: its sessions' API-equivalent $, tokens and cache, by model
  // (tokens-and-cost-everywhere 6.3–6.5); the subscriptions page reads it too.
  'v_plan_month',
] as const;

// Every view a migration creates, all in `run_insights` since 13 (D2; the two `v_findings` took
// their feature's name). The catalog spec fails when this and the database disagree.
export const DECLARED_VIEWS: readonly DeclaredView[] = [
  ...RUN_AUDIT_VIEWS.map((name) => ({ schema: 'run_insights', name, grafana: true })),
  { schema: 'run_insights', name: 'v_run_retrospective_findings', grafana: false },
  { schema: 'run_insights', name: 'v_finding_scopes', grafana: false },
  { schema: 'run_insights', name: 'v_fingerprints', grafana: false },
];

// Every function a migration creates (extension functions, pgvector's in `public`, are not ours).
export const DECLARED_FUNCTIONS: readonly string[] = [
  'run_insights.refuse_change',
  'run_insights.refuse_truncate',
  'run_insights.keep_final_capture',
  'run_insights.purge',
  'run_insights.note_cr_deleted',
  'change_requests.remove_cr_blob_content',
  'shared.sync_legacy_sweep_cursor',
  'run_insights.keep_ended',
  'work_tracking.items_set_reopened_at',
];

// Objects a test creates and drops itself: they resolve for rule A and are never part of the
// persistent catalog. `*` is any schema.
export const TEST_CREATED: readonly { readonly schema: string; readonly name: string }[] = [
  // dispatch-acts-migration.prisma.e2e.spec.ts recreates the table the migration under test drops.
  { schema: 'dispatch', name: 'settings' },
  // run-audit-store.contract.e2e.spec.ts: a table made after the grants, which Grafana must not read.
  { schema: '*', name: 'grants_probe' },
  // Storage backfill tests keep legacy layouts transaction-local.
  { schema: 'pg_temp', name: 'legacy_produced_documents' },
  { schema: 'pg_temp', name: 'legacy_produced_document_revisions' },
  { schema: 'pg_temp', name: 'legacy_cr_evidence' },
  { schema: 'pg_temp', name: 'legacy_event_log' },
  { schema: 'pg_temp', name: 'legacy_event_log_streams' },
];

// Rule B's allow-listed bare names. The deploy recipe runs from the new SHA against a database
// that may still be in the old layout, so it reads `change_requests` through `PGOPTIONS`' search
// path instead of naming a schema (13, "Raw SQL rules").
export const BARE_ALLOWED: readonly { readonly file: string; readonly name: string }[] = [
  { file: '_rogo/deploy.sh', name: 'change_requests' },
  // Temporal's own tables, in its databases (not Rogo's): the copy of an instance's runs reads its
  // shard count and renames and clears what the source box left in them.
  { file: 'scripts/prod-copy/to-local.sh', name: 'shards' },
  { file: 'scripts/prod-copy/to-local.sh', name: 'schema_version' },
  { file: 'scripts/prod-copy/to-local.sh', name: 'cluster_membership' },
];

// The 113 models of `schema.prisma` at `c89b6044`, when 13 was designed. Rule D': a model not in
// this list lands in a domain schema, never in a feature schema 13 would have to move.
export const MODELS_AT_DESIGN: readonly string[] = [
  'Client',
  'Customer',
  'Product',
  'Project',
  'Repository',
  'Agent',
  'Provider',
  'ModelEntry',
  'ModelUse',
  'SettingOverride',
  'Subscription',
  'SubscriptionLease',
  'Activity',
  'ActivityAgent',
  'ActivityAgentPanelMember',
  'ChangeRequest',
  'ImplementationPhase',
  'PhaseChanges',
  'ProducedDocument',
  'ActivityRecord',
  'RedoRequest',
  'BaseConflict',
  'ReviewThread',
  'PreviewLease',
  'BaseConflictItem',
  'StepComment',
  'AgentSession',
  'AgentTurn',
  'ModelRequest',
  'Notification',
  'InteractiveTicket',
  'AgentSessionEvent',
  'HostedSession',
  'EventLog',
  'CrSimilarityIndex',
  'DevUnixAccount',
  'ModelAsk',
  'ModelDecision',
  'DecisionLabel',
  'WorkItem',
  'WorkItemProject',
  'WorkItemFunctionalArea',
  'WorkItemInitiative',
  'WorkItemEpic',
  'WorkItemRequest',
  'WorkItemBug',
  'WorkItemTechDebt',
  'WorkItemCounter',
  'WorkItemChangeRequest',
  'EpicPlan',
  'ChangeRequestOrder',
  'WorkItemOrder',
  'WorkItemProposal',
  'Intake',
  'IntakeProposal',
  'IntakeQuestion',
  'IntakeDecision',
  'IntakeComment',
  'IntakeChangeRequest',
  'DispatchJudgement',
  'DispatchDismissal',
  'DispatchAction',
  'DispatchPermission',
  'DispatchMergeSeen',
  'DispatchPause',
  'System',
  'Capability',
  'CapabilityMember',
  'RunRecordPart',
  'RunRecordAttemptCapture',
  'RunRecord',
  'RunRecordPartRef',
  'RunRecordPurge',
  'RunRecordSealedOutbox',
  'RunRecordCrIdentity',
  'RunRecordSetting',
  'RunAnalysis',
  'RunAnalysisFinding',
  'RunAnalysisConversation',
  'RunRetrospective',
  'RunRetrospectiveFollowUp',
  'RunRetrospectiveProposal',
  'RunRetrospectiveDecision',
  'RunRetrospectiveDecisionWorkItem',
  'RunRetrospectiveChange',
  'RunRetrospectiveSetting',
  'RunAuditClaim',
  'RunAudit',
  'RunAuditCheckResult',
  'RunAuditNumber',
  'RunAuditLedgerRow',
  'RunAuditObligationRow',
  'RunAuditCoverageRow',
  'RunAuditReviewThreadRow',
  'RunAuditAttestationRow',
  'RunAuditDoerClaimRow',
  'RunAuditReadyCheckRow',
  'RunAuditAttempt',
  'RunAuditSetting',
  'BotHookSubscription',
  'BotHookDelivery',
  'BotHookSetting',
  'AgentActionRequest',
  'AgentApprovalLease',
  'AttachmentFile',
  'AttachmentLink',
  'AttachmentSetting',
  'TargetChatConversation',
  'TargetChatProposal',
  'TargetChatDecision',
  'TargetChatSetting',
  'AgentSignal',
  'AgentInterfaceLease',
];

// What 13's move retired (migration `20261019235000_schemas_by_domain`), built from the catalog
// of a database migrated to the head before it: each `schema.object` that no longer exists → where
// it lives now (106 tables, 22 views, 7 functions; the `public` ones included, since `public` keeps
// only `_prisma_migrations`). Rules C and C' read it; history (migrations, plans) keeps the old names.
export const MOVED_BY_13: ReadonlyMap<string, string> = new Map([
  ['agent_approvals.agent_action_requests', 'platform.agent_action_requests'],
  ['agent_approvals.leases', 'platform.leases'],
  ['agent_interface.agent_signal_outbox', 'platform.agent_signal_outbox'],
  ['agent_interface.leases', 'work_tracking.leases'],
  ['attachments.files', 'work_tracking.files'],
  ['attachments.links', 'work_tracking.links'],
  ['attachments.settings', 'work_tracking.attachment_settings'],
  ['bot_hooks.deliveries', 'run_insights.deliveries'],
  ['bot_hooks.settings', 'run_insights.bot_hook_settings'],
  ['bot_hooks.subscriptions', 'run_insights.subscriptions'],
  ['capabilities.capabilities', 'dispatch.capabilities'],
  ['capabilities.members', 'dispatch.members'],
  ['cr_intake.comments', 'change_requests.comments'],
  ['cr_intake.created_change_requests', 'change_requests.created_change_requests'],
  ['cr_intake.decisions', 'change_requests.decisions'],
  ['cr_intake.intakes', 'change_requests.intakes'],
  ['cr_intake.proposals', 'change_requests.proposals'],
  ['cr_intake.questions', 'change_requests.questions'],
  ['decisions.decision_labels', 'change_requests.decision_labels'],
  ['decisions.model_decisions', 'change_requests.model_decisions'],
  ['identity.systems', 'organization.systems'],
  ['public.activities', 'change_requests.activities'],
  ['public.activity_agent_panel_members', 'agent_execution.activity_agent_panel_members'],
  ['public.activity_agents', 'agent_execution.activity_agents'],
  ['public.activity_records', 'change_requests.activity_records'],
  ['public.agent_session_events', 'agent_execution.agent_session_events'],
  ['public.agent_sessions', 'agent_execution.agent_sessions'],
  ['public.agent_turns', 'agent_execution.agent_turns'],
  ['public.agents', 'agent_execution.agents'],
  ['public.base_conflict_items', 'change_requests.base_conflict_items'],
  ['public.base_conflicts', 'change_requests.base_conflicts'],
  ['public.change_requests', 'change_requests.change_requests'],
  ['public.clients', 'organization.clients'],
  ['public.cr_similarity_index', 'platform.cr_similarity_index'],
  ['public.customers', 'organization.customers'],
  ['public.dev_unix_account', 'agent_execution.dev_unix_account'],
  ['public.event_log', 'shared.event_log'],
  ['public.hosted_sessions', 'agent_execution.hosted_sessions'],
  ['public.implementation_phases', 'change_requests.implementation_phases'],
  ['public.interactive_tickets', 'agent_execution.interactive_tickets'],
  ['public.model_asks', 'models.model_asks'],
  ['public.model_entries', 'models.model_entries'],
  ['public.model_requests', 'agent_execution.model_requests'],
  ['public.model_uses', 'models.model_uses'],
  ['public.notifications', 'platform.notifications'],
  ['public.phase_changes', 'change_requests.phase_changes'],
  ['public.preview_leases', 'change_requests.preview_leases'],
  ['public.produced_documents', 'change_requests.produced_documents'],
  ['public.products', 'organization.products'],
  ['public.projects', 'organization.projects'],
  ['public.providers', 'models.providers'],
  ['public.redo_requests', 'change_requests.redo_requests'],
  ['public.repositories', 'organization.repositories'],
  ['public.review_threads', 'change_requests.review_threads'],
  ['public.setting_overrides', 'platform.setting_overrides'],
  ['public.step_comments', 'change_requests.step_comments'],
  ['public.subscription_leases', 'models.subscription_leases'],
  ['public.subscriptions', 'models.subscriptions'],
  ['run_analysis.analyses', 'run_insights.analyses'],
  ['run_analysis.conversations', 'run_insights.conversations'],
  ['run_analysis.findings', 'run_insights.findings'],
  ['run_analysis.keep_ended', 'run_insights.keep_ended'],
  ['run_audit.attempts', 'run_insights.attempts'],
  ['run_audit.attestation_quality', 'run_insights.attestation_quality'],
  ['run_audit.audits', 'run_insights.audits'],
  ['run_audit.check_results', 'run_insights.check_results'],
  ['run_audit.claims', 'run_insights.claims'],
  ['run_audit.coverage', 'run_insights.coverage'],
  ['run_audit.document_ledger', 'run_insights.document_ledger'],
  ['run_audit.doer_claims', 'run_insights.doer_claims'],
  ['run_audit.numbers', 'run_insights.numbers'],
  ['run_audit.obligation_ledger', 'run_insights.obligation_ledger'],
  ['run_audit.ready_check_items', 'run_insights.ready_check_items'],
  ['run_audit.review_threads', 'run_insights.review_threads'],
  ['run_audit.settings', 'run_insights.run_audit_settings'],
  ['run_audit.v_attempts', 'run_insights.v_attempts'],
  ['run_audit.v_attestation_quality', 'run_insights.v_attestation_quality'],
  ['run_audit.v_attestation_reviewer_stats', 'run_insights.v_attestation_reviewer_stats'],
  ['run_audit.v_audit_overdue', 'run_insights.v_audit_overdue'],
  ['run_audit.v_capture_gaps', 'run_insights.v_capture_gaps'],
  ['run_audit.v_check_results', 'run_insights.v_check_results'],
  ['run_audit.v_coverage', 'run_insights.v_coverage'],
  ['run_audit.v_document_ledger', 'run_insights.v_document_ledger'],
  ['run_audit.v_doer_claim_stats', 'run_insights.v_doer_claim_stats'],
  ['run_audit.v_doer_claims', 'run_insights.v_doer_claims'],
  ['run_audit.v_findings', 'run_insights.v_run_audit_findings'],
  ['run_audit.v_latest_audits', 'run_insights.v_latest_audits'],
  ['run_audit.v_numbers', 'run_insights.v_numbers'],
  ['run_audit.v_obligation_ledger', 'run_insights.v_obligation_ledger'],
  ['run_audit.v_obligation_stats', 'run_insights.v_obligation_stats'],
  ['run_audit.v_ready_check_items', 'run_insights.v_ready_check_items'],
  ['run_audit.v_ready_check_stats', 'run_insights.v_ready_check_stats'],
  ['run_audit.v_review_thread_stats', 'run_insights.v_review_thread_stats'],
  ['run_audit.v_review_threads', 'run_insights.v_review_threads'],
  ['run_records.attempt_captures', 'run_insights.attempt_captures'],
  ['run_records.cr_identities', 'run_insights.cr_identities'],
  ['run_records.keep_final_capture', 'run_insights.keep_final_capture'],
  ['run_records.note_cr_deleted', 'run_insights.note_cr_deleted'],
  ['run_records.parts', 'run_insights.parts'],
  ['run_records.purge', 'run_insights.purge'],
  ['run_records.purges', 'run_insights.purges'],
  ['run_records.record_parts', 'run_insights.record_parts'],
  ['run_records.records', 'run_insights.records'],
  ['run_records.refuse_change', 'run_insights.refuse_change'],
  ['run_records.refuse_truncate', 'run_insights.refuse_truncate'],
  ['run_records.sealed_outbox', 'run_insights.sealed_outbox'],
  ['run_records.settings', 'run_insights.run_record_settings'],
  ['run_retrospectives.changes', 'run_insights.changes'],
  ['run_retrospectives.decision_work_items', 'run_insights.decision_work_items'],
  ['run_retrospectives.decisions', 'run_insights.decisions'],
  ['run_retrospectives.follow_ups', 'run_insights.follow_ups'],
  ['run_retrospectives.proposals', 'run_insights.proposals'],
  ['run_retrospectives.retrospectives', 'run_insights.retrospectives'],
  ['run_retrospectives.settings', 'run_insights.run_retrospective_settings'],
  ['run_retrospectives.v_finding_scopes', 'run_insights.v_finding_scopes'],
  ['run_retrospectives.v_findings', 'run_insights.v_run_retrospective_findings'],
  ['run_retrospectives.v_fingerprints', 'run_insights.v_fingerprints'],
  ['target_chat.decisions', 'work_tracking.decisions'],
  ['target_chat.proposals', 'work_tracking.target_chat_proposals'],
  ['target_chat.settings', 'work_tracking.target_chat_settings'],
  ['work_items.bugs', 'work_tracking.bugs'],
  ['work_items.change_request_links', 'work_tracking.change_request_links'],
  ['work_items.change_request_order', 'work_tracking.change_request_order'],
  ['work_items.counters', 'work_tracking.counters'],
  ['work_items.epic_plans', 'work_tracking.epic_plans'],
  ['work_items.epics', 'work_tracking.epics'],
  ['work_items.functional_areas', 'work_tracking.functional_areas'],
  ['work_items.initiatives', 'work_tracking.initiatives'],
  ['work_items.items', 'work_tracking.items'],
  ['work_items.items_set_reopened_at', 'work_tracking.items_set_reopened_at'],
  ['work_items.projects', 'work_tracking.projects'],
  ['work_items.proposals', 'work_tracking.work_item_proposals'],
  ['work_items.requests', 'work_tracking.requests'],
  ['work_items.tech_debt', 'work_tracking.tech_debt'],
  ['work_items.work_item_order', 'work_tracking.work_item_order'],
]);

// The 14 feature schemas the move dropped (rule C'). `public` and `dispatch` stay.
export const RETIRED_SCHEMAS: readonly string[] = [
  'work_items',
  'cr_intake',
  'identity',
  'capabilities',
  'run_records',
  'run_analysis',
  'run_retrospectives',
  'run_audit',
  'bot_hooks',
  'attachments',
  'target_chat',
  'decisions',
  'agent_approvals',
  'agent_interface',
];
export const RETIRED_OBJECTS: ReadonlySet<string> = new Set(MOVED_BY_13.keys());

// ─── schema.prisma ───────────────────────────────────────────────────────────────────────────

export interface PrismaModel {
  readonly name: string;
  readonly schema: string | null;
  readonly table: string;
  readonly columns: readonly string[];
}

export interface PrismaLayout {
  readonly schemas: readonly string[];
  readonly models: readonly PrismaModel[];
}

const SCALAR_TYPES = new Set([
  'String',
  'Int',
  'BigInt',
  'Float',
  'Decimal',
  'Boolean',
  'DateTime',
  'Json',
  'Bytes',
]);

function blocksOf(text: string, keyword: string): { name: string; body: string }[] {
  const out: { name: string; body: string }[] = [];
  // eslint-disable-next-line security/detect-non-literal-regexp -- `keyword` is one of this file's literals
  const re = new RegExp(String.raw`^${keyword}\s+(\w+)\s*\{([\s\S]*?)^\}`, 'gm');
  for (const match of text.matchAll(re)) out.push({ name: match[1] ?? '', body: match[2] ?? '' });
  return out;
}

function columnOf(line: string, enums: ReadonlySet<string>): string | null {
  const [name = '', typeRaw = ''] = line.split(/\s+/, 2);
  const type = /^\w+/.exec(typeRaw)?.[0] ?? '';
  const scalar = SCALAR_TYPES.has(type) || type === 'Unsupported' || enums.has(type);
  if (!/^\w+$/.test(name) || !scalar) return null;
  return /@map\("([^"]+)"\)/.exec(line)?.[1] ?? name;
}

function modelOf(name: string, body: string, enums: ReadonlySet<string>): PrismaModel {
  const columns: string[] = [];
  let schema: string | null = null;
  let table = name;
  for (const raw of body.split('\n')) {
    const cut = raw.indexOf('//');
    const line = (cut === -1 ? raw : raw.slice(0, cut)).trim();
    if (line === '') continue;
    if (line.startsWith('@@')) {
      schema = /^@@schema\("([^"]+)"\)/.exec(line)?.[1] ?? schema;
      table = /^@@map\("([^"]+)"\)/.exec(line)?.[1] ?? table;
      continue;
    }
    const column = columnOf(line, enums);
    if (column !== null) columns.push(column);
  }
  return { name, schema, table, columns };
}

export function parsePrismaSchema(text: string): PrismaLayout {
  const enums = new Set(blocksOf(text, 'enum').map((b) => b.name));
  const datasource = blocksOf(text, 'datasource')[0]?.body ?? '';
  const listLine = datasource.split('\n').find((l) => l.trim().startsWith('schemas')) ?? '';
  const list = listLine.slice(listLine.indexOf('[') + 1, listLine.lastIndexOf(']'));
  const schemas = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? '');
  const models = blocksOf(text, 'model').map((b) => modelOf(b.name, b.body, enums));
  return { schemas, models };
}

// ─── The catalog the rules resolve against ───────────────────────────────────────────────────

export interface Catalog {
  readonly schemas: ReadonlySet<string>;
  // `schema.table` → its columns.
  readonly tables: ReadonlyMap<string, ReadonlySet<string>>;
  readonly views: ReadonlySet<string>;
  readonly functions: ReadonlySet<string>;
}

export function buildCatalog(layout: PrismaLayout): Catalog {
  const tables = new Map<string, ReadonlySet<string>>();
  for (const model of layout.models) {
    tables.set(`${model.schema ?? 'public'}.${model.table}`, new Set(model.columns));
  }
  return {
    schemas: new Set(layout.schemas),
    tables,
    views: new Set(DECLARED_VIEWS.map((v) => `${v.schema}.${v.name}`)),
    functions: new Set(DECLARED_FUNCTIONS),
  };
}

// ─── SQL lexing ──────────────────────────────────────────────────────────────────────────────

// Stands for text the scanner cannot see: a `${…}` substitution, a shell variable, a Grafana
// variable. Never a character SQL itself contains.
export const HOLE = '\u0000';

export type TokenKind = 'ident' | 'hole' | 'param' | 'string' | 'number' | 'punct';

export interface Token {
  readonly kind: TokenKind;
  // Identifiers: lower-cased unless quoted (Postgres folds unquoted names).
  readonly value: string;
}

const PUNCT2 = new Set(['::', '->', '>=', '<=', '<>', '!=', '||']);

function endOfQuoted(sql: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < sql.length) {
    if (sql.charAt(i) === quote) {
      if (sql.charAt(i + 1) === quote) i += 2;
      else return i + 1;
    } else i += 1;
  }
  return sql.length;
}

function endOfComment(sql: string, start: number): number {
  if (sql.startsWith('--', start)) {
    const nl = sql.indexOf('\n', start);
    return nl === -1 ? sql.length : nl;
  }
  const close = sql.indexOf('*/', start + 2);
  return close === -1 ? sql.length : close + 2;
}

// `$tag$…$tag$` (tag possibly empty); null when `$` starts no dollar quote.
function endOfDollarQuote(sql: string, start: number): number | null {
  // A digit after `$` is a parameter, read before this is called.
  const tag = /^\$\w*\$/.exec(sql.slice(start, start + 64))?.[0];
  if (tag === undefined) return null;
  const close = sql.indexOf(tag, start + tag.length);
  return close === -1 ? sql.length : close + tag.length;
}

const IDENT_START = /[A-Za-z_\u0080-\uFFFF]/;
const IDENT_PART = /[\w$\u0080-\uFFFF]/;

function readWhile(sql: string, start: number, re: RegExp): number {
  let i = start;
  while (i < sql.length && re.test(sql.charAt(i))) i += 1;
  return i;
}

interface Lexed {
  token: Token | null;
  end: number;
}

function lexDollar(sql: string, i: number): Lexed {
  if (/\d/.test(sql.charAt(i + 1))) {
    return { token: { kind: 'param', value: '' }, end: readWhile(sql, i + 1, /\d/) };
  }
  const end = endOfDollarQuote(sql, i);
  if (end !== null) return { token: { kind: 'string', value: sql.slice(i, end) }, end };
  return { token: { kind: 'punct', value: '$' }, end: i + 1 };
}

function lexOne(sql: string, i: number): Lexed {
  const c = sql.charAt(i);
  if (/\s/.test(c)) return { token: null, end: i + 1 };
  if (sql.startsWith('--', i) || sql.startsWith('/*', i)) {
    return { token: null, end: endOfComment(sql, i) };
  }
  if (c === HOLE) return { token: { kind: 'hole', value: '' }, end: i + 1 };
  if (c === "'") {
    const end = endOfQuoted(sql, i, "'");
    return { token: { kind: 'string', value: sql.slice(i + 1, end - 1) }, end };
  }
  if (c === '"') {
    const end = endOfQuoted(sql, i, '"');
    return {
      token: { kind: 'ident', value: sql.slice(i + 1, end - 1).replaceAll('""', '"') },
      end,
    };
  }
  if (c === '$') return lexDollar(sql, i);
  if (IDENT_START.test(c)) {
    const end = readWhile(sql, i, IDENT_PART);
    return { token: { kind: 'ident', value: sql.slice(i, end).toLowerCase() }, end };
  }
  if (/\d/.test(c))
    return { token: { kind: 'number', value: '' }, end: readWhile(sql, i, /[\d.]/) };
  const two = sql.slice(i, i + 2);
  if (PUNCT2.has(two)) return { token: { kind: 'punct', value: two }, end: i + 2 };
  return { token: { kind: 'punct', value: c }, end: i + 1 };
}

export function lexSql(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const lexed = lexOne(sql, i);
    if (lexed.token !== null) tokens.push(lexed.token);
    i = lexed.end;
  }
  return tokens;
}

// ─── SQL analysis ────────────────────────────────────────────────────────────────────────────

export interface SqlRef {
  // The dotted chain as written; null for a part the scanner cannot see (`${…}`), `*` for a star.
  readonly parts: readonly (string | null)[];
  // After FROM | JOIN | INTO | UPDATE | TRUNCATE | TABLE | USING.
  readonly tablePosition: boolean;
  // Followed by `(`.
  readonly call: boolean;
  // The first part is a relation or alias of the same statement (`change_requests.id`).
  readonly qualifierIsAlias: boolean;
}

export interface SqlAnalysis {
  // Every dotted chain (two parts or more) outside a `::` type.
  readonly qualified: readonly SqlRef[];
  // Every one-part name in a table position that is no CTE, function or `LATERAL` item.
  readonly bare: readonly string[];
  // A table position the scanner cannot read (`FROM ${table}`).
  readonly dynamicTables: number;
}

const TABLE_KEYWORDS = new Set(['from', 'join', 'into', 'update', 'truncate', 'table', 'using']);
const LIST_KEYWORDS = new Set(['from', 'truncate', 'using']);
const FUNCTION_POSITIONS = new Set(['from', 'join', 'using']);
const NOISE_BEFORE_TABLE = new Set(['only', 'table', 'if', 'not', 'exists']);
// FROM inside these calls is an argument, not a table: `extract(epoch FROM x)`.
const FROM_ARGUMENT_CALLS = new Set(['extract', 'substring', 'trim', 'overlay', 'position']);
// What can follow a table reference and is not its alias.
const NOT_AN_ALIAS = new Set([
  'where',
  'on',
  'join',
  'left',
  'right',
  'inner',
  'outer',
  'cross',
  'full',
  'natural',
  'using',
  'set',
  'group',
  'order',
  'limit',
  'offset',
  'returning',
  'values',
  'select',
  'union',
  'except',
  'intersect',
  'window',
  'having',
  'for',
  'default',
  'do',
  'cascade',
  'restrict',
  'with',
  'when',
  'then',
  'else',
  'end',
  'and',
  'or',
  'overriding',
  'tablesample',
  'partition',
  'add',
  'drop',
  'alter',
  'rename',
  'owner',
  'enable',
  'disable',
  'to',
  'from',
  'in',
  'is',
  'not',
  'null',
  'into',
  'lateral',
  'fetch',
  'as',
  'continue',
  'identity',
  'nowait',
  'skip',
  'of',
  'like',
  'inherit',
  'no',
  'force',
]);

// `at(tokens, i)`, undefined outside the list (never the last token for -1, as `.at(-1)` is).
function at(tokens: readonly Token[], i: number): Token | undefined {
  return i < 0 ? undefined : tokens.at(i);
}

function isPunct(token: Token | undefined, value: string): boolean {
  return token?.kind === 'punct' && token.value === value;
}

function isIdent(token: Token | undefined, value?: string): boolean {
  return token?.kind === 'ident' && (value === undefined || token.value === value);
}

function matchingParen(tokens: readonly Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i += 1) {
    if (isPunct(at(tokens, i), '(')) depth += 1;
    else if (isPunct(at(tokens, i), ')')) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return tokens.length - 1;
}

function splitStatements(tokens: readonly Token[]): Token[][] {
  const out: Token[][] = [[]];
  for (const token of tokens) {
    if (isPunct(token, ';')) out.push([]);
    else out.at(-1)?.push(token);
  }
  return out.filter((s) => s.length > 0);
}

interface Chain {
  parts: (string | null)[];
  end: number; // index after the chain
}

function partOf(token: Token | undefined): string | null | undefined {
  if (token?.kind === 'ident') return token.value;
  if (token?.kind === 'hole') return null;
  if (isPunct(token, '*')) return '*';
  return undefined;
}

function chainAt(tokens: readonly Token[], start: number): Chain {
  const first = partOf(at(tokens, start));
  const parts: (string | null)[] = [first ?? null];
  let i = start + 1;
  while (isPunct(at(tokens, i), '.')) {
    const next = partOf(at(tokens, i + 1));
    if (next === undefined) break;
    parts.push(next);
    i += 2;
  }
  return { parts, end: i };
}

// `WITH name [(cols)] AS [NOT] [MATERIALIZED] (` — preceded by WITH, RECURSIVE or a comma.
function cteNamesOf(tokens: readonly Token[]): Set<string> {
  const names = new Set<string>();
  tokens.forEach((token, i) => {
    const before = at(tokens, i - 1);
    const opens = isIdent(before, 'with') || isIdent(before, 'recursive') || isPunct(before, ',');
    if (token.kind !== 'ident' || !opens) return;
    let j = i + 1;
    if (isPunct(at(tokens, j), '(')) j = matchingParen(tokens, j) + 1;
    if (!isIdent(at(tokens, j), 'as')) return;
    j += 1;
    while (isIdent(at(tokens, j), 'not') || isIdent(at(tokens, j), 'materialized')) j += 1;
    if (isPunct(at(tokens, j), '(')) names.add(token.value);
  });
  return names;
}

// The name of the call each token sits inside, innermost first ('' for a bare parenthesis).
function enclosingCalls(tokens: readonly Token[]): string[] {
  const stack: string[] = [];
  return tokens.map((token, i) => {
    const inside = stack.at(-1) ?? '';
    if (isPunct(token, '(')) {
      const before = at(tokens, i - 1);
      stack.push(before?.kind === 'ident' ? before.value : '');
    } else if (isPunct(token, ')')) stack.pop();
    return inside;
  });
}

function isTablePosition(tokens: readonly Token[], i: number, insideCall: string): boolean {
  const keyword = at(tokens, i)?.value ?? '';
  const before = at(tokens, i - 1);
  switch (keyword) {
    case 'from': {
      return !isIdent(before, 'distinct') && !FROM_ARGUMENT_CALLS.has(insideCall);
    }
    case 'update': {
      // A statement's own UPDATE, not `DO UPDATE`, `FOR UPDATE` or `ON UPDATE`.
      return before === undefined || isPunct(before, '(') || isPunct(before, ')');
    }
    case 'using': {
      return !isPunct(at(tokens, i + 1), '(');
    }
    default: {
      return TABLE_KEYWORDS.has(keyword);
    }
  }
}

interface StatementScan {
  refs: SqlRef[];
  bare: string[];
  dynamicTables: number;
  consumed: Set<number>;
  aliases: Set<string>;
}

// After a table reference: `[AS] alias [(cols)]`. Returns the index after it.
function skipAlias(tokens: readonly Token[], start: number, aliases: Set<string>): number {
  let i = start;
  if (isIdent(at(tokens, i), 'as')) i += 1;
  const token = at(tokens, i);
  if (token?.kind !== 'ident' || NOT_AN_ALIAS.has(token.value)) return i;
  aliases.add(token.value);
  i += 1;
  return isPunct(at(tokens, i), '(') ? matchingParen(tokens, i) + 1 : i;
}

// One item of a FROM list (or the target of JOIN, INTO, …). Returns the index after it, or null
// when the list cannot be followed further (`LATERAL`, end of statement).
function tableItem(
  tokens: readonly Token[],
  start: number,
  keyword: string,
  scan: StatementScan,
): number | null {
  let i = start;
  while (isIdent(at(tokens, i)) && NOISE_BEFORE_TABLE.has(at(tokens, i)?.value ?? '')) i += 1;
  const token = at(tokens, i);
  if (token === undefined || isIdent(token, 'lateral')) return null;
  if (isPunct(token, '(')) return skipAlias(tokens, matchingParen(tokens, i) + 1, scan.aliases);
  if (token.kind === 'hole') {
    scan.dynamicTables += 1;
    return skipAlias(tokens, i + 1, scan.aliases);
  }
  if (token.kind !== 'ident') return null;
  const chain = chainAt(tokens, i);
  // `INTO t (cols)` and `TABLE t (cols)` name a column list; `FROM f(…)` calls a function, whose
  // chain the second pass checks as a call.
  if (isPunct(at(tokens, chain.end), '(') && FUNCTION_POSITIONS.has(keyword)) {
    return skipAlias(tokens, matchingParen(tokens, chain.end) + 1, scan.aliases);
  }
  for (let k = i; k < chain.end; k += 1) scan.consumed.add(k);
  const last = chain.parts.at(-1);
  if (typeof last === 'string') scan.aliases.add(last);
  if (chain.parts.length === 1) scan.bare.push(token.value);
  else
    scan.refs.push({
      parts: chain.parts,
      tablePosition: true,
      call: false,
      qualifierIsAlias: false,
    });
  return skipAlias(tokens, chain.end, scan.aliases);
}

function scanTablePositions(tokens: readonly Token[], scan: StatementScan): void {
  const calls = enclosingCalls(tokens);
  const revoke = isIdent(at(tokens, 0), 'revoke');
  // `IMPORT FOREIGN SCHEMA remote [LIMIT TO (…)] FROM SERVER s INTO local`: its FROM names a
  // foreign server, its INTO a local schema and its LIMIT TO the remote side's tables — no table
  // of this database is in a table position.
  const importForeign =
    isIdent(at(tokens, 0), 'import') &&
    isIdent(at(tokens, 1), 'foreign') &&
    isIdent(at(tokens, 2), 'schema');
  tokens.forEach((token, i) => {
    if (token.kind !== 'ident' || !TABLE_KEYWORDS.has(token.value) || scan.consumed.has(i)) return;
    if (revoke || importForeign || !isTablePosition(tokens, i, calls.at(i) ?? '')) return;
    let next = tableItem(tokens, i + 1, token.value, scan);
    while (next !== null && LIST_KEYWORDS.has(token.value) && isPunct(at(tokens, next), ',')) {
      next = tableItem(tokens, next + 1, token.value, scan);
    }
  });
}

function scanOtherChains(tokens: readonly Token[], scan: StatementScan): void {
  let i = 0;
  while (i < tokens.length) {
    const before = at(tokens, i - 1);
    const startsChain =
      at(tokens, i)?.kind === 'ident' &&
      isPunct(at(tokens, i + 1), '.') &&
      !isPunct(before, '.') &&
      !isPunct(before, '::') &&
      !scan.consumed.has(i);
    if (!startsChain) {
      i += 1;
      continue;
    }
    const chain = chainAt(tokens, i);
    if (chain.parts.length >= 2) {
      const first = chain.parts[0];
      scan.refs.push({
        parts: chain.parts,
        tablePosition: false,
        call: isPunct(at(tokens, chain.end), '('),
        qualifierIsAlias: typeof first === 'string' && scan.aliases.has(first),
      });
    }
    i = chain.end;
  }
}

function analyzeStatement(tokens: readonly Token[]): StatementScan {
  const scan: StatementScan = {
    refs: [],
    bare: [],
    dynamicTables: 0,
    consumed: new Set(),
    aliases: new Set(),
  };
  scanTablePositions(tokens, scan);
  // The `AS x` of a select list or a function in FROM qualifies columns as a table alias does.
  tokens.forEach((token, i) => {
    const next = at(tokens, i + 1);
    if (isIdent(token, 'as') && next?.kind === 'ident') scan.aliases.add(next.value);
  });
  const ctes = cteNamesOf(tokens);
  for (const name of ctes) scan.aliases.add(name);
  scan.bare = scan.bare.filter((name) => !ctes.has(name));
  scanOtherChains(tokens, scan);
  return scan;
}

export function analyzeSql(sql: string): SqlAnalysis {
  const qualified: SqlRef[] = [];
  const bare: string[] = [];
  let dynamicTables = 0;
  for (const statement of splitStatements(lexSql(sql))) {
    const scan = analyzeStatement(statement);
    qualified.push(...scan.refs);
    bare.push(...scan.bare);
    dynamicTables += scan.dynamicTables;
  }
  return { qualified, bare, dynamicTables };
}

// ─── SQL sites in the repository ─────────────────────────────────────────────────────────────

export type SqlContext =
  | '$queryRaw'
  | '$executeRaw'
  | '$queryRawUnsafe'
  | '$executeRawUnsafe'
  | 'Prisma.sql'
  | 'Prisma.raw'
  | 'helper'
  | 'stdin'
  | 'psql -c'
  | 'inflight_psql'
  | 'grafana';

export interface SqlSite {
  // Repo-relative, `/`-separated.
  readonly file: string;
  readonly line: number;
  readonly context: SqlContext;
  // The SQL with HOLE for what cannot be seen; null when the argument cannot be read at all
  // (a parameter passed through, a file read at run time).
  readonly sql: string | null;
}

const RAW_TAGS = new Set(['$queryRaw', '$executeRaw']);
const RAW_CALLS = new Set(['$queryRaw', '$executeRaw', '$queryRawUnsafe', '$executeRawUnsafe']);
export const SQL_HELPERS = new Set([
  'psql',
  'psqlExec',
  'psqlQuery',
  'psqlText',
  'psqlFirstLine',
  'dbQuery',
]);
const EXEC_CALLS = new Set(['execSync', 'spawnSync', 'execFileSync']);
const PSQL_C = /\bpsql\b[^\n]*?\s-[A-Za-z]*c\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/g;
const INFLIGHT = /\binflight_psql\s+"((?:[^"\\]|\\.)*)"/g;

function calleeName(expression: ts.Expression): string | null {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return null;
}

function isPrismaMember(expression: ts.Expression, member: string): boolean {
  return (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === 'Prisma' &&
    expression.name.text === member
  );
}

// `const NAME = <initializer>` anywhere in the file; a name declared twice resolves to nothing.
function constantsOf(source: ts.SourceFile): Map<string, ts.Expression | null> {
  const constants = new Map<string, ts.Expression | null>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      (ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const) !== 0
    ) {
      const name = node.name.text;
      constants.set(name, constants.has(name) ? null : node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return constants;
}

class Evaluator {
  constructor(private readonly constants: Map<string, ts.Expression | null>) {}

  // The text of a string expression, HOLE for each part it cannot read; null when nothing of it
  // can be read. `inline`: a substitution naming a plain string constant is replaced by it (SQL
  // built by interpolation); a Prisma tagged template's substitutions are bound values, never.
  text(node: ts.Expression, inline: boolean, depth = 0): string | null {
    if (depth > 6) return null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isTemplateExpression(node)) return this.template(node, inline, depth);
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node)
    ) {
      return this.text(node.expression, inline, depth);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = this.text(node.left, inline, depth + 1);
      const right = this.text(node.right, inline, depth + 1);
      return left === null && right === null ? null : (left ?? HOLE) + (right ?? HOLE);
    }
    if (ts.isIdentifier(node)) {
      const init = this.constants.get(node.text);
      return init === undefined || init === null ? null : this.text(init, inline, depth + 1);
    }
    if (ts.isCallExpression(node)) return this.call(node, inline, depth);
    return null;
  }

  private template(node: ts.TemplateExpression, inline: boolean, depth: number): string {
    let out = node.head.text;
    for (const span of node.templateSpans) {
      out += (inline ? this.inlined(span.expression, depth) : HOLE) + span.literal.text;
    }
    return out;
  }

  private inlined(node: ts.Expression, depth: number): string {
    if (!ts.isIdentifier(node)) return HOLE;
    const value = this.text(node, true, depth + 1);
    return value !== null && !/['"\\]/.test(value) ? value : HOLE;
  }

  // `[…].join(sep)`, `x.trim()` and `x.replace[All](a, b)` with literal arguments.
  private call(node: ts.CallExpression, inline: boolean, depth: number): string | null {
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee)) return null;
    if (callee.name.text === 'trim') return this.text(callee.expression, inline, depth + 1);
    if (callee.name.text === 'replaceAll' || callee.name.text === 'replace') {
      return this.replaced(node, callee, inline, depth);
    }
    if (callee.name.text !== 'join' || !ts.isArrayLiteralExpression(callee.expression)) return null;
    const separatorArg = node.arguments[0];
    const separator =
      separatorArg === undefined ? ',' : (this.text(separatorArg, inline, depth + 1) ?? HOLE);
    return callee.expression.elements
      .map((e) => this.text(e, inline, depth + 1) ?? HOLE)
      .join(separator);
  }

  private replaced(
    node: ts.CallExpression,
    callee: ts.PropertyAccessExpression,
    inline: boolean,
    depth: number,
  ): string | null {
    const [from, to] = node.arguments;
    const text = this.text(callee.expression, inline, depth + 1);
    if (text === null || from === undefined || to === undefined) return text;
    if (!ts.isStringLiteralLike(from) || !ts.isStringLiteralLike(to)) return text;
    return callee.name.text === 'replaceAll'
      ? text.replaceAll(from.text, to.text)
      : text.replace(from.text, to.text);
  }
}

// The parameter names of every function around `node`.
function isParameterOfEnclosing(node: ts.Identifier): boolean {
  const owner = ts.findAncestor(
    node.parent,
    (n) =>
      ts.isFunctionLike(n) &&
      n.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === node.text),
  );
  return owner !== undefined;
}

type FunctionNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

// The file's own functions, by name, with their first parameter's name.
function localFunctions(source: ts.SourceFile): Map<string, { param: string; body: ts.Node }> {
  const out = new Map<string, { param: string; body: ts.Node }>();
  const record = (name: string, fn: FunctionNode): void => {
    const first = fn.parameters[0];
    if (first !== undefined && ts.isIdentifier(first.name) && fn.body !== undefined) {
      out.set(name, { param: first.name.text, body: fn.body });
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) record(node.name.text, node);
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      record(node.name.text, node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

function passesParamTo(body: ts.Node, param: string, helpers: ReadonlySet<string>): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression);
      const arg = node.arguments[0];
      if (name !== null && helpers.has(name) && arg !== undefined && ts.isIdentifier(arg)) {
        found = arg.text === param;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

// The SQL helpers of one file: the shared ones, plus every function of the file that hands its
// first parameter to one (`function rows(sql) { return psql(sql).split('\n') }`).
function helpersOf(source: ts.SourceFile): Set<string> {
  const helpers = new Set([...SQL_HELPERS, ...RAW_CALLS]);
  const functions = localFunctions(source);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, fn] of functions) {
      if (helpers.has(name) || !passesParamTo(fn.body, fn.param, helpers)) continue;
      helpers.add(name);
      grew = true;
    }
  }
  for (const name of RAW_CALLS) helpers.delete(name);
  return helpers;
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function lineAt(text: string, index: number): number {
  return text.slice(0, Math.max(0, index)).split('\n').length;
}

function unescapeDoubleQuoted(text: string): string {
  return text.replaceAll(/\\(["\\$`])/g, '$1');
}

// `psql … -c "…"` inside a string of any file, HOLE for shell variables.
function psqlCommands(text: string): { sql: string; index: number }[] {
  const out: { sql: string; index: number }[] = [];
  for (const match of text.matchAll(PSQL_C)) {
    const doubled = match[1];
    const sql =
      doubled === undefined
        ? (match[2] ?? '')
        : unescapeDoubleQuoted(doubled).replaceAll(/\$\{[^}]*\}|\$\w+/g, HOLE);
    out.push({ sql, index: match.index });
  }
  return out;
}

class TsSiteCollector {
  readonly sites: SqlSite[] = [];
  private readonly evaluator: Evaluator;

  constructor(
    private readonly source: ts.SourceFile,
    private readonly file: string,
  ) {
    this.evaluator = new Evaluator(constantsOf(source));
    this.helpers = helpersOf(source);
  }

  private readonly helpers: Set<string>;

  collect(): SqlSite[] {
    this.visit(this.source);
    return this.sites;
  }

  private add(node: ts.Node, context: SqlContext, sql: string | null): void {
    this.sites.push({ file: this.file, line: lineOf(this.source, node), context, sql });
  }

  private visit = (node: ts.Node): void => {
    if (ts.isTaggedTemplateExpression(node)) this.tagged(node);
    else if (ts.isCallExpression(node)) this.callSite(node);
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)
    ) {
      this.psqlString(node);
    }
    ts.forEachChild(node, this.visit);
  };

  private tagged(node: ts.TaggedTemplateExpression): void {
    const name = calleeName(node.tag);
    let context: SqlContext | null = null;
    if (isPrismaMember(node.tag, 'sql')) context = 'Prisma.sql';
    else if (name !== null && RAW_TAGS.has(name)) context = name as SqlContext;
    if (context === null) return;
    this.add(node, context, this.evaluator.text(node.template, false));
  }

  private callSite(node: ts.CallExpression): void {
    const name = calleeName(node.expression);
    const arg = node.arguments[0];
    if (name === null || arg === undefined) return;
    // A helper's own body handing its parameter on: its callers are the sites.
    if (ts.isIdentifier(arg) && isParameterOfEnclosing(arg)) return;
    if (isPrismaMember(node.expression, 'raw')) {
      this.add(node, 'Prisma.raw', this.evaluator.text(arg, true));
    } else if (RAW_CALLS.has(name)) {
      // `$queryRaw(Prisma.sql`…`)`: the inner tagged template is its own site.
      if (!ts.isTaggedTemplateExpression(arg)) {
        this.add(node, name as SqlContext, this.evaluator.text(arg, true));
      }
    } else if (this.helpers.has(name)) {
      this.add(node, 'helper', this.evaluator.text(arg, true));
    } else if (EXEC_CALLS.has(name)) {
      this.stdin(node);
    }
  }

  // `execSync('… psql …', { input: '<sql>' })`: the statement goes in on stdin.
  private stdin(node: ts.CallExpression): void {
    const runsPsql = node.arguments.some((arg) => {
      const parts = ts.isArrayLiteralExpression(arg) ? [...arg.elements] : [arg];
      return parts.some((p) => /\bpsql\b/.test(this.evaluator.text(p, true) ?? ''));
    });
    if (!runsPsql) return;
    for (const arg of node.arguments) {
      if (!ts.isObjectLiteralExpression(arg)) continue;
      for (const property of arg.properties) {
        if (
          ts.isPropertyAssignment(property) &&
          ts.isIdentifier(property.name) &&
          property.name.text === 'input'
        ) {
          this.add(property, 'stdin', this.evaluator.text(property.initializer, true));
        }
      }
    }
  }

  private psqlString(
    node: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateExpression,
  ): void {
    const text = this.evaluator.text(node, true);
    if (!text?.includes('psql')) return;
    for (const command of psqlCommands(text)) this.add(node, 'psql -c', command.sql);
  }
}

const TS_TRIGGERS = ['$queryRaw', '$executeRaw', 'Prisma.sql', 'Prisma.raw', 'psql', 'dbQuery'];

export function tsSites(text: string, file: string): SqlSite[] {
  if (!TS_TRIGGERS.some((t) => text.includes(t))) return [];
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  return new TsSiteCollector(source, file).collect();
}

export function shellSites(text: string, file: string): SqlSite[] {
  const sites: SqlSite[] = [];
  for (const match of text.matchAll(INFLIGHT)) {
    const sql = unescapeDoubleQuoted(match[1] ?? '').replaceAll(/\$\{[^}]*\}|\$\w+/g, HOLE);
    sites.push({ file, line: lineAt(text, match.index), context: 'inflight_psql', sql });
  }
  for (const command of psqlCommands(text)) {
    sites.push({ file, line: lineAt(text, command.index), context: 'psql -c', sql: command.sql });
  }
  return sites;
}

// Grafana's macros as SQL the scanner can read: `$__timeFilter(x)` is a call, a variable a HOLE.
export function grafanaSqlOf(raw: string): string {
  return raw.replaceAll(/\$__(\w+)/g, '__grafana_$1').replaceAll(/\$\{[^}]*\}|\$\w+/g, HOLE);
}

// A Grafana query as plain SQL Postgres can EXPLAIN (the catalog spec runs each one as
// `grafana_rogo_ro`): the macros the provisioned dashboards and alerts use, rewritten; any other
// macro or variable throws, so a new one is taught here before it ships.
export const NIL_UUID = '00000000-0000-0000-0000-000000000000';

export function grafanaExplainSql(raw: string): string {
  const sql = raw
    .replaceAll(/\$__timeFilter\(([^)]*)\)/g, "$1 > now() - interval '1 day'")
    .replaceAll(
      /\$__timeGroupAlias\(([^)]*)\)/g,
      (_, args: string) => `date_trunc('hour', ${args.split(',')[0]?.trim() ?? ''}) AS "time"`,
    )
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Grafana's variable, written as Grafana writes it
    .replaceAll('${changeRequestId}', NIL_UUID);
  const unknown = /\$(?:__\w+|\{[^}]*\}|[A-Za-z_]\w*)/.exec(sql);
  if (unknown !== null) throw new Error(`grafanaExplainSql: no rewrite for ${unknown[0]}`);
  return sql;
}

export interface GrafanaQuery {
  readonly file: string;
  readonly line: number;
  // As written, macros and all (the catalog spec runs each one).
  readonly raw: string;
}

function byText(a: string, b: string): number {
  return a.localeCompare(b);
}

// Every `rawSql` string, and every `query` of a templating variable of type `query`, in document
// order.
function grafanaStrings(value: unknown, out: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) grafanaStrings(item, out);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const sql = grafanaSqlAt(key, child, value);
    if (sql === undefined) grafanaStrings(child, out);
    else if (sql !== null) out.push(sql);
  }
}

// The SQL under one key: a string, null for a SQL key holding none, undefined for any other key.
function grafanaSqlAt(
  key: string,
  child: unknown,
  parent: Record<string, unknown>,
): string | null | undefined {
  if (key === 'rawSql') return typeof child === 'string' ? child : null;
  if (key !== 'query' || parent['type'] !== 'query') return undefined;
  const query = isRecord(child) ? (child['rawSql'] ?? child['query']) : child;
  return typeof query === 'string' ? query : null;
}

export function grafanaQueries(text: string, file: string): GrafanaQuery[] {
  const parsed: unknown = file.endsWith('.json') ? JSON.parse(text) : parseYaml(text);
  const strings: string[] = [];
  grafanaStrings(parsed, strings);
  let from = 0;
  return strings.map((raw) => {
    // Where the string is written, searched after the previous one.
    const needle = file.endsWith('.json') ? JSON.stringify(raw) : (raw.split('\n')[0] ?? raw);
    const found = text.indexOf(needle, from);
    const index = found === -1 ? from : found;
    if (found !== -1) from = found + needle.length;
    return { file, line: lineAt(text, index), raw };
  });
}

// ─── Walking the repository ──────────────────────────────────────────────────────────────────

// Never scanned: dependencies, build output, plans and history.
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  '.next',
  '.git',
  '.deploy',
  '.turbo',
  'coverage',
  '_plans',
  '_wip',
  'harness-runtimes',
]);
const SKIP_PATHS = [
  'apps/api/test/fixtures/',
  'apps/api/prisma/migrations/',
  '.claude/worktrees/',
  // Replays a migration's own SQL, read from the migration file at run time (as migrations are skipped).
  'apps/api/test/e2e/assist-migration.e2e.spec.ts',
  // Runs the provisioned dashboards' own panel SQL, read from runs.json at run time: the scanner reads
  // those queries in the dashboard itself (`scanGrafana`).
  'apps/api/test/e2e/run-insights/grafana-pricing-states.e2e.spec.ts',
  // Reads the plan panels' SQL from runs.json at run time (the scanner reads them in the
  // dashboard), and probes, by a name it builds, the tables Grafana must not read.
  'apps/api/test/e2e/models/plan-month.contract.e2e.spec.ts',
  // The scanner's own spec: its fixtures are wrong SQL on purpose.
  'apps/api/test/unit/platform/schema-references.spec.ts',
];

export function repoFiles(root: string, extensions: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a walk of the repo itself
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (SKIP_PATHS.some((p) => `${rel}/`.startsWith(p))) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
      } else if (extensions.some((ext) => entry.name.endsWith(ext))) out.push(rel);
    }
  };
  walk(root);
  return out.toSorted(byText);
}

function read(root: string, file: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file of the repo walk
  return readFileSync(path.join(root, file), 'utf8');
}

export function grafanaFiles(root: string): string[] {
  return repoFiles(root, ['.json', '.yaml', '.yml']).filter((f) => f.startsWith('docker/grafana/'));
}

export function scanGrafana(root: string = REPO_ROOT): GrafanaQuery[] {
  return grafanaFiles(root).flatMap((file) => grafanaQueries(read(root, file), file));
}

export function scanRepo(root: string = REPO_ROOT): SqlSite[] {
  const code = repoFiles(root, ['.ts', '.tsx', '.mts', '.cts', '.sh']).filter(
    (f) => !f.endsWith('.d.ts'),
  );
  const sites = code.flatMap((file) => {
    const text = read(root, file);
    return file.endsWith('.sh') ? shellSites(text, file) : tsSites(text, file);
  });
  const grafana = scanGrafana(root).map(
    (q): SqlSite => ({ file: q.file, line: q.line, context: 'grafana', sql: grafanaSqlOf(q.raw) }),
  );
  return [...sites, ...grafana];
}

export function loadLayout(root: string = REPO_ROOT): PrismaLayout {
  return parsePrismaSchema(read(root, 'apps/api/prisma/schema.prisma'));
}

// The snake_cased level-1 functional areas of `_rogo/functional-area-list.yaml`: the domains.
export function domainSchemas(root: string = REPO_ROOT): string[] {
  const parsed: unknown = parseYaml(read(root, '_rogo/functional-area-list.yaml'));
  const areas =
    isRecord(parsed) && Array.isArray(parsed['functionalAreas']) ? parsed['functionalAreas'] : [];
  return areas
    .filter((a): a is Record<string, unknown> => isRecord(a) && a['parent'] === undefined)
    .map((a) => String(a['id']).replaceAll('-', '_'));
}

// ─── The rules ───────────────────────────────────────────────────────────────────────────────

export interface Violation {
  readonly rule: 'A' | 'B' | 'C' | "C'" | 'D' | "D'";
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

const SYSTEM_SCHEMAS = new Set(['pg_catalog', 'information_schema']);

function testCreated(schema: string, name: string): boolean {
  return TEST_CREATED.some((o) => (o.schema === '*' || o.schema === schema) && o.name === name);
}

// Why a qualified reference does not resolve; null when it does (or is no schema reference).
export function unresolved(ref: SqlRef, catalog: Catalog): string | null {
  const [schema, object, column] = ref.parts;
  if (typeof schema !== 'string' || !catalog.schemas.has(schema) || SYSTEM_SCHEMAS.has(schema)) {
    return null;
  }
  // `change_requests.id` with a `change_requests` relation in the statement is a column.
  if (ref.qualifierIsAlias && !ref.tablePosition) return null;
  if (typeof object !== 'string' || object === '*') return null;
  const name = `${schema}.${object}`;
  if (ref.call) return catalog.functions.has(name) ? null : `no function ${name}`;
  if (testCreated(schema, object) || catalog.views.has(name)) return null;
  const columns = catalog.tables.get(name);
  if (columns === undefined) return `no table or view ${name}`;
  if (
    typeof column === 'string' &&
    column !== '*' &&
    ref.parts.length === 3 &&
    !columns.has(column)
  ) {
    return `no column ${name}.${column}`;
  }
  return null;
}

export function ruleA(sites: readonly SqlSite[], catalog: Catalog): Violation[] {
  const out: Violation[] = [];
  for (const site of sites) {
    if (site.sql === null) continue;
    for (const ref of analyzeSql(site.sql).qualified) {
      const why = unresolved(ref, catalog);
      if (why !== null) out.push({ rule: 'A', file: site.file, line: site.line, message: why });
    }
  }
  return out;
}

function bareAllowed(file: string, name: string): boolean {
  return (
    name === '_prisma_migrations' ||
    name.startsWith('pg_') ||
    BARE_ALLOWED.some((a) => a.file === file && a.name === name)
  );
}

export function ruleB(sites: readonly SqlSite[]): Violation[] {
  const out: Violation[] = [];
  for (const site of sites) {
    if (site.sql === null) continue;
    for (const name of analyzeSql(site.sql).bare) {
      if (bareAllowed(site.file, name)) continue;
      out.push({ rule: 'B', file: site.file, line: site.line, message: `bare table name ${name}` });
    }
  }
  return out;
}

function retiredPattern(retiredSchemas: readonly string[]): RegExp | null {
  if (retiredSchemas.length === 0) return null;
  const names = retiredSchemas.map((s) => s.replaceAll(/\W/g, '')).join('|');
  // eslint-disable-next-line security/detect-non-literal-regexp -- built from \w-only schema names
  return new RegExp(String.raw`(?<![\w.])"?(${names})"?\s*\.`, 'g');
}

export function ruleCPrime(
  sites: readonly SqlSite[],
  retiredSchemas: readonly string[],
): Violation[] {
  const re = retiredPattern(retiredSchemas);
  if (re === null) return [];
  const out: Violation[] = [];
  for (const site of sites) {
    for (const match of (site.sql ?? '').matchAll(re)) {
      out.push({
        rule: "C'",
        file: site.file,
        line: site.line,
        message: `retired schema ${match[1] ?? ''} in SQL`,
      });
    }
  }
  return out;
}

// Comment text of a TS/TSX file, each with its line.
export function commentsOf(text: string, file: string): { text: string; line: number }[] {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const seen = new Set<number>();
  const out: { text: string; line: number }[] = [];
  const take = (ranges: ts.CommentRange[] | undefined): void => {
    for (const range of ranges ?? []) {
      if (seen.has(range.pos)) continue;
      seen.add(range.pos);
      const line = source.getLineAndCharacterOfPosition(range.pos).line + 1;
      out.push({ text: text.slice(range.pos, range.end), line });
    }
  };
  const visit = (node: ts.Node): void => {
    take(ts.getLeadingCommentRanges(text, node.pos));
    take(ts.getTrailingCommentRanges(text, node.end));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

// Rule C over one file's prose: comments of TS/TSX, the whole of Markdown and YAML.
export function ruleCText(
  text: string,
  file: string,
  retiredObjects: ReadonlySet<string>,
): Violation[] {
  const chunks = /\.[mc]?tsx?$/.test(file) ? commentsOf(text, file) : [{ text, line: 1 }];
  const out: Violation[] = [];
  for (const chunk of chunks) {
    for (const match of chunk.text.matchAll(/(?<![\w.])([a-z_]+)\.([a-z_]\w*)/g)) {
      const name = `${match[1] ?? ''}.${match[2] ?? ''}`;
      if (!retiredObjects.has(name)) continue;
      const line = chunk.line + lineAt(chunk.text, match.index) - 1;
      out.push({ rule: 'C', file, line, message: `retired ${name}` });
    }
  }
  return out;
}

// History is never edited: migrations, past change requests, plans, test fixtures.
const C_HISTORY = [
  'apps/api/prisma/migrations/',
  '_rogo/change-requests/',
  '_plans/',
  'apps/api/test/fixtures/',
];

export function ruleC(root: string, retiredObjects: ReadonlySet<string>): Violation[] {
  if (retiredObjects.size === 0) return [];
  return repoFiles(root, ['.ts', '.tsx', '.md', '.yaml', '.yml'])
    .filter((f) => !C_HISTORY.some((h) => f.startsWith(h)) && !f.endsWith('.d.ts'))
    .flatMap((file) => ruleCText(read(root, file), file, retiredObjects));
}

const SCHEMA_FILE = 'apps/api/prisma/schema.prisma';

export function ruleD(layout: PrismaLayout, domains: readonly string[]): Violation[] {
  const allowed = new Set(domains);
  const out: Violation[] = [];
  const used = new Set<string>();
  for (const model of layout.models) {
    const schema = model.schema ?? 'public';
    used.add(schema);
    if (!allowed.has(schema)) {
      out.push({
        rule: 'D',
        file: SCHEMA_FILE,
        line: 0,
        message: `${model.name} is in ${schema}, no domain`,
      });
    }
  }
  const expected = [...used, 'public'].toSorted(byText);
  const declared = [...new Set(layout.schemas)].toSorted(byText);
  if (expected.join(',') !== declared.join(',')) {
    out.push({
      rule: 'D',
      file: SCHEMA_FILE,
      line: 0,
      message: `datasource.schemas is [${declared.join(', ')}], the schemas used plus public are [${expected.join(', ')}]`,
    });
  }
  return out;
}

export function ruleDPrime(layout: PrismaLayout, domains: readonly string[]): Violation[] {
  const known = new Set(MODELS_AT_DESIGN);
  const allowed = new Set(domains);
  return layout.models
    .filter((m) => !known.has(m.name) && !allowed.has(m.schema ?? 'public'))
    .map((m) => ({
      rule: "D'" as const,
      file: SCHEMA_FILE,
      line: 0,
      message: `${m.name} is new since 13 was designed and lands in ${m.schema ?? 'public'}; a new table goes in its domain's schema (${[...allowed].join(', ')})`,
    }));
}

// ─── The inventory ───────────────────────────────────────────────────────────────────────────

export type SiteShape = 'no-table' | 'qualified' | 'bare' | 'both' | 'unreadable';

export function shapeOf(site: SqlSite, catalog: Catalog): SiteShape {
  if (site.sql === null) return 'unreadable';
  const analysis = analyzeSql(site.sql);
  const qualified = analysis.qualified.some((r) => {
    const [schema] = r.parts;
    return (
      typeof schema === 'string' &&
      catalog.schemas.has(schema) &&
      !(r.qualifierIsAlias && !r.tablePosition)
    );
  });
  const bare = analysis.bare.some((n) => n !== '_prisma_migrations' && !n.startsWith('pg_'));
  if (qualified && bare) return 'both';
  if (qualified) return 'qualified';
  return bare ? 'bare' : 'no-table';
}

function describe(site: SqlSite, catalog: Catalog): string {
  const where = `${site.file}:${String(site.line)}`;
  if (site.sql === null) return `  ${where}  ${site.context}  (unreadable: built at run time)`;
  const analysis = analyzeSql(site.sql);
  const qualified = analysis.qualified
    .filter((r) => typeof r.parts[0] === 'string' && catalog.schemas.has(r.parts[0]))
    .filter((r) => !(r.qualifierIsAlias && !r.tablePosition))
    .map((r) => r.parts.map((p) => p ?? '(…)').join('.'));
  const parts = [`  ${where}  ${site.context}  ${shapeOf(site, catalog)}`];
  if (qualified.length > 0) parts.push(`qualified: ${[...new Set(qualified)].join(', ')}`);
  if (analysis.bare.length > 0) parts.push(`bare: ${[...new Set(analysis.bare)].join(', ')}`);
  if (analysis.dynamicTables > 0) parts.push(`dynamic tables: ${String(analysis.dynamicTables)}`);
  return parts.join('  ');
}

// The SQL contexts the repository uses today: a scan that stops finding one has stopped reading it.
const REPO_CONTEXTS = [
  '$queryRaw',
  '$executeRaw',
  '$queryRawUnsafe',
  '$executeRawUnsafe',
  'helper',
  'psql -c',
  'inflight_psql',
  'grafana',
] as const;

// The files whose Grafana queries `schema-layout.prisma.e2e` EXPLAINs as grafana_rogo_ro.
const GRAFANA_QUERY_FILES = [
  'docker/grafana/provisioning/dashboards/run-audit.json',
  'docker/grafana/provisioning/dashboards/runs.json',
  'docker/grafana/provisioning/dashboards/coverage.json',
  'docker/grafana/provisioning/alerting/run-audit.yaml',
  'docker/grafana/develop/alerting/run-audit-develop.yaml',
] as const;

/**
 * The repository against the rules that are on (A, B, C, C', D; D' is off — every table is in its
 * domain schema, so D holds a new model to it too), and the scan against what it must find. Each
 * problem is one line; none is a pass. Reads every .ts, .tsx, .md and .yaml file (rule C).
 */
export function checkRepository(root: string = REPO_ROOT): string[] {
  const layout = loadLayout(root);
  const sites = scanRepo(root);
  const violations = [
    ...ruleA(sites, buildCatalog(layout)),
    ...ruleB(sites),
    ...ruleCPrime(sites, RETIRED_SCHEMAS),
    ...ruleC(root, RETIRED_OBJECTS),
    ...ruleD(layout, domainSchemas(root)),
  ];
  return [
    ...scanProblems(sites),
    ...grafanaProblems(scanGrafana(root)),
    ...violations.map((v) => `rule ${v.rule}  ${v.file}:${String(v.line)}  ${v.message}`),
  ];
}

// Every SQL context found, and every site read; the scanner never reads its own spec.
function scanProblems(sites: readonly SqlSite[]): string[] {
  const problems: string[] = [];
  const contexts = new Set(sites.map((s) => s.context));
  for (const context of REPO_CONTEXTS) {
    if (!contexts.has(context)) problems.push(`no SQL site found in the context ${context}`);
  }
  const files = new Set(sites.map((s) => s.file));
  for (const file of ['_rogo/deploy.sh', 'docker/grafana/provisioning/alerting/run-audit.yaml']) {
    if (!files.has(file)) problems.push(`no SQL site found in ${file}`);
  }
  if (files.has('apps/api/test/unit/platform/schema-references.spec.ts'))
    problems.push('the scanner read its own spec, whose fixtures are wrong on purpose');
  for (const file of new Set(sites.filter((s) => s.sql === null).map((s) => s.file)))
    problems.push(`${file}: a SQL site the scanner cannot read`);
  return problems;
}

// Every Grafana query (dashboards and alerts) found, and each rewritten for EXPLAIN.
function grafanaProblems(queries: readonly GrafanaQuery[]): string[] {
  const problems: string[] = [];
  if (queries.length < 55)
    problems.push(`${String(queries.length)} Grafana queries found, expected at least 55`);
  for (const query of queries) {
    try {
      grafanaExplainSql(query.raw);
    } catch (error: unknown) {
      problems.push(
        `${query.file}: a Grafana query that does not rewrite for EXPLAIN (${errorMessage(error)})`,
      );
    }
  }
  const queryFiles = new Set(queries.map((q) => q.file));
  for (const file of GRAFANA_QUERY_FILES) {
    if (!queryFiles.has(file)) problems.push(`no Grafana query found in ${file}`);
  }
  return problems;
}

function check(): void {
  const problems = checkRepository();
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) {
    console.error(`schema:refs: ${String(problems.length)} problem(s)`);
    process.exit(1);
  }
  console.log("schema:refs: the repository holds to rules A, B, C, C' and D");
}

function main(): void {
  const layout = loadLayout();
  const catalog = buildCatalog(layout);
  const sites = scanRepo();
  const byFile = new Map<string, SqlSite[]>();
  for (const site of sites) byFile.set(site.file, [...(byFile.get(site.file) ?? []), site]);
  for (const [file, fileSites] of byFile) {
    console.log(file);
    for (const site of fileSites) console.log(describe(site, catalog));
  }
  const shapes = new Map<SiteShape, number>();
  for (const site of sites) {
    const shape = shapeOf(site, catalog);
    shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
  }
  console.log('');
  console.log(`${String(sites.length)} SQL sites in ${String(byFile.size)} files`);
  for (const [shape, count] of [...shapes].toSorted(([a], [b]) => byText(a, b)))
    console.log(`  ${shape}: ${String(count)}`);
  const domains = domainSchemas();
  const violations = [...ruleA(sites, catalog), ...ruleB(sites), ...ruleDPrime(layout, domains)];
  console.log(`rule A + B + D' violations: ${String(violations.length)}`);
  for (const v of violations) console.log(`  ${v.rule}  ${v.file}:${String(v.line)}  ${v.message}`);
}

if (process.argv[1]?.endsWith('schema-refs.ts') === true) {
  if (process.argv.includes('--check')) check();
  else main();
}
