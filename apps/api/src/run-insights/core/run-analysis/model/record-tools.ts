// The record tools (_plans/cr-retro/run-analysis-service.md, 6.3): the session tool server
// `run_record` a model reads run records through. Read-only — no tool writes
// (rule.run-analysis-read-only) — and bounded by a read budget per analysis. `runs_find`,
// `runs_step_history` and `run_search` stay inside the asker's customer unless the asker is a
// service or the operator (operator decision, 2026-10-04); every tool that names a record checks
// the same.

import { CR_STATUSES, type CrStatus } from '@rogo/api-schemas';
import { splitLines } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import {
  pagedResult,
  responseLimitOf,
} from '../../../../agent-execution/core/ports/session-tool-pager.js';
import type {
  SessionToolDefinition,
  SessionToolResponseLimit,
} from '../../../../agent-execution/core/ports/session-tools.js';
import { WORKFLOW_EVENT_TYPES } from '../../../../change-requests/core/domain/workflow.js';
import type { Gap } from '../../run-record/domain/manifest.js';
import { contentOf } from '../../run-record/domain/part.js';
import type { JsonRow } from '../../run-record/domain/sources.js';
import type { RunRecordCatalog } from '../../run-record/ports/RunRecordCatalog.port.js';
import type { RunRecordReader } from '../../run-record/ports/RunRecordReader.port.js';
import type { AttemptView, RecordView } from '../checks/record-view.js';
import { RecordViewBuilder } from '../checks/view-builder.js';
import type { Analysis } from '../domain/analysis.js';
import { type Asker, customerScopeOf } from '../domain/asker.js';
import type { Finding } from '../domain/finding.js';
import type { AnalysisStore } from '../ports/AnalysisStore.port.js';
import type { FindingStore } from '../ports/FindingStore.port.js';
import type { RunCheckouts } from '../ports/RunCheckouts.port.js';
import { COST_GROUPS, type CostGroup, costsBy, recordParts, rework } from './record-facts.js';

export const RECORD_TOOLS_SERVER = 'run_record';

export const RECORD_TOOL_IDS = [
  'run_overview',
  'run_timeline',
  'run_attempt',
  'run_transcript',
  'run_search',
  'run_diff',
  'run_events',
  'run_findings',
  'runs_find',
  'runs_step_history',
  // Typed facts in place of aggregation by hand (model-step-tools 10.5).
  'run_costs_by',
  'run_rework',
  'run_parts',
] as const;
export type RecordToolId = (typeof RECORD_TOOL_IDS)[number];

export const DEFAULT_READ_BUDGET = 400_000;

// What `run_search` can be narrowed to (model-step-tools 1.3): the record's JSON parts and the
// transcripts. An enum, so a kind that is not one is refused with the list, never matched silently
// to nothing.
export const SEARCH_KINDS = [
  'cr',
  'phases',
  'redos',
  'events',
  'intake',
  'work',
  'attempt',
  'transcript',
] as const;
const MAX_LINE_CHARS = 4000;
// The findings one `run_findings` call lists at most, by default.
const FINDINGS_PAGE = 20;

export interface RecordToolsDeps {
  reader: RunRecordReader;
  catalog: RunRecordCatalog;
  findings: Pick<FindingStore, 'ofRecord' | 'byFingerprint'>;
  // Which rules analysis is a record's latest audit (run-audit-service.md, 3.3).
  analyses: Pick<AnalysisStore, 'list'>;
  checkouts: Pick<RunCheckouts, 'diff'>;
}

// `audit@3` → 3; null for anything but one audit set.
function auditVersionOf(analysis: Analysis): number | null {
  const [set, ...rest] = analysis.checks ?? [];
  const match = set === undefined || rest.length > 0 ? null : /^audit@(\d+)$/.exec(set);
  return match?.[1] === undefined ? null : Number(match[1]);
}

// The rules analysis that is a record's latest audit: of the highest audit set version, the
// newest. The audit, each retrospective and a rebuild may run the same set over one record.
export function latestAuditOf(analyses: readonly Analysis[], recordId: string): string | null {
  let best: { id: string; version: number; at: number } | null = null;
  for (const analysis of analyses) {
    const version = auditVersionOf(analysis);
    if (analysis.analyst !== 'rules' || analysis.state !== 'answered' || version === null) continue;
    if (!analysis.recordIds.includes(recordId)) continue;
    const at = analysis.createdAt.getTime();
    if (best === null || version > best.version || (version === best.version && at > best.at)) {
      best = { id: analysis.id, version, at };
    }
  }
  return best?.id ?? null;
}

export interface RecordToolsScope {
  asker: Asker;
  // The records the question is about; the default a tool reads.
  recordIds: readonly string[];
  // Characters of tool results the analysis may read in all.
  readBudget: number;
  // The ceiling one result is held to (model-step-tools 1.2): the run's harness's, through its run
  // facts. A result over it is paged (`page`), never cut. Absent: `DEFAULT_TOOL_RESULT_CHARS`.
  responseLimit?: SessionToolResponseLimit;
}

// The tools, built for one analysis. A tool's result counts against the budget; once it is
// spent every tool says so.
export function buildRecordTools(
  deps: RecordToolsDeps,
  scope: RecordToolsScope,
  only: readonly RecordToolId[] = RECORD_TOOL_IDS,
): SessionToolDefinition[] {
  const reads = new RecordReads(deps, scope);
  const all: Record<RecordToolId, SessionToolDefinition> = {
    run_overview: tool(
      'run_overview',
      'The run: its change request, status, org, totals, gaps and rule-check findings.',
      { recordId: z.string().optional() },
      (input) => reads.overview(input),
    ),
    run_timeline: tool(
      'run_timeline',
      'Every attempt in the order it ran: step, cycle, trigger, status, time split, model, harness, subscription, cost, error.',
      { recordId: z.string().optional() },
      (input) => reads.timeline(input),
    ),
    run_attempt: tool(
      'run_attempt',
      "One attempt's rows in full: its record, sessions, model requests, turns, comments, tickets. `attemptId` is `<activityRecordId>#<n>` or the record id.",
      { attemptId: z.string(), recordId: z.string().optional() },
      (input) => reads.attempt(input),
    ),
    run_transcript: tool(
      'run_transcript',
      "A model session's harness transcript, a page of lines at a time. `sessionId` is the agent session id shown by run_attempt.",
      {
        sessionId: z.string(),
        from: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        recordId: z.string().optional(),
      },
      (input) => reads.transcript(input),
    ),
    run_search: tool(
      'run_search',
      "Lines matching a text across the record's rows and transcripts (case-insensitive).",
      {
        query: z.string().min(2),
        kinds: z.array(z.enum(SEARCH_KINDS)).optional(),
        recordId: z.string().optional(),
      },
      (input) => reads.search(input),
    ),
    run_diff: tool(
      'run_diff',
      "A diff from the run's code: `toSha` (and `fromSha`, else its parent) must be a commit the record names.",
      {
        toSha: z.string(),
        fromSha: z.string().optional(),
        path: z.string().optional(),
        recordId: z.string().optional(),
      },
      (input) => reads.diff(input),
    ),
    run_events: tool(
      'run_events',
      "The CR workflow's events, optionally of the given types. None of them present: the types the record holds.",
      {
        types: z.array(z.enum(WORKFLOW_EVENT_TYPES)).optional(),
        recordId: z.string().optional(),
      },
      (input) => reads.events(input),
    ),
    run_findings: tool(
      'run_findings',
      'Findings already made about this run, and how often each was found in other runs: `limit` at a time from `offset` (`nextOffset` reads on), `check` keeps one check’s, and each finding’s evidence only with `evidence: true`. Repeat a finding’s `key` to make a later finding the same one.',
      {
        recordId: z.string().optional(),
        check: z.string().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(50).optional(),
        evidence: z.boolean().optional(),
      },
      (input) => reads.findingsOf(input),
    ),
    runs_find: tool(
      'runs_find',
      "Other runs' records, newest first: by repository, CR status, an activity they ran, or since a date.",
      {
        repositoryId: z.string().optional(),
        activityType: z.string().optional(),
        status: z.enum(CR_STATUSES as [CrStatus, ...CrStatus[]]).optional(),
        since: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      (input) => reads.findRuns(input),
    ),
    runs_step_history: tool(
      'runs_step_history',
      'How the same step went in earlier runs: status, trigger, time, rejections, error.',
      {
        activityType: z.string(),
        stepId: z.string().optional(),
        limit: z.number().int().min(1).max(30).optional(),
      },
      (input) => reads.stepHistory(input),
    ),
    run_costs_by: tool(
      'run_costs_by',
      'The run’s money, tokens, wall clock and agent loop grouped `by` step, model, harness, subscription, trigger or cycle, most costly first — the run audit’s own numbers — with unpriced sessions and the attempts a later one replaced (`discarded`) said per group, and the totals.',
      { by: z.enum(COST_GROUPS), recordId: z.string().optional() },
      (input) => reads.costsBy(input),
    ),
    run_rework: tool(
      'run_rework',
      'The run’s rework, each with the attempt it cost and what that attempt cost: retries and resumes, send-backs, redos, asks of the person, gate refusals of a submit, subscription failovers, and attempts a later one replaced; with a count per kind.',
      { recordId: z.string().optional() },
      (input) => reads.rework(input),
    ),
    run_parts: tool(
      'run_parts',
      'What a citation of this record may name: its part roles, attempts and sessions (a `record` citation), and the commits a `code` citation may name. Cite from this list.',
      { recordId: z.string().optional() },
      (input) => reads.parts(input),
    ),
  };
  const byId = new Map(Object.entries(all));
  return only.flatMap((id) => {
    const definition = byId.get(id);
    return definition === undefined ? [] : [charged(definition, reads)];
  });
}

// Every record tool reads on from `page` when its answer is larger than one result.
const PAGE_INPUT = {
  page: z
    .string()
    .max(20)
    .optional()
    .describe('Only to read on: the `next` an earlier answer to the same input returned.'),
};

function tool(
  name: RecordToolId,
  description: string,
  inputSchema: z.ZodRawShape,
  run: (input: Record<string, unknown>) => Promise<unknown>,
): SessionToolDefinition {
  return {
    name,
    description,
    inputSchema: { ...inputSchema, ...PAGE_INPUT },
    handler: (input) => run(input),
  };
}

// Every result counted against the budget, and cut to a size a turn can hold.
function charged(definition: SessionToolDefinition, reads: RecordReads): SessionToolDefinition {
  return {
    ...definition,
    handler: async (input, ctx) => {
      if (reads.remaining() <= 0)
        return {
          error: 'The read budget of this analysis is spent. Answer from what you have read.',
        };
      const { page, ...rest } = input;
      return reads.charge(
        await definition.handler(rest, ctx),
        typeof page === 'string' ? page : undefined,
      );
    },
  };
}

function str(row: JsonRow | null | undefined, key: string): string | null {
  const value =
    row === null || row === undefined ? undefined : new Map(Object.entries(row)).get(key);
  return typeof value === 'string' ? value : null;
}

function num(row: JsonRow | null | undefined, key: string): number | null {
  const value =
    row === null || row === undefined ? undefined : new Map(Object.entries(row)).get(key);
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value)))
    return Number(value);
  return null;
}

function ms(from: string | null, to: string | null): number | null {
  if (from === null || to === null) return null;
  return Date.parse(to) - Date.parse(from);
}

function sum(values: readonly (number | null)[]): number {
  return values.reduce<number>((n, v) => n + (v ?? 0), 0);
}

class RecordReads {
  private readonly views = new Map<string, Promise<RecordView | null>>();
  private readonly builder: RecordViewBuilder;
  private spent = 0;

  constructor(
    private readonly deps: RecordToolsDeps,
    private readonly scope: RecordToolsScope,
  ) {
    this.builder = new RecordViewBuilder(deps.reader);
  }

  remaining(): number {
    return this.scope.readBudget - this.spent;
  }

  // A result counted against the budget as it is served: whole when it fits one result, else the
  // page `page` names of it (model-step-tools 1.2).
  charge(result: unknown, page?: string): unknown {
    const out = pagedResult(result, this.scope.responseLimit ?? responseLimitOf(null), page);
    this.spent += JSON.stringify(out).length;
    return out;
  }

  // ── the record a tool reads ──

  private async view(recordId: unknown): Promise<RecordView> {
    const id = typeof recordId === 'string' ? recordId : this.scope.recordIds.at(0);
    if (id === undefined) throw new Error('This analysis names no record.');
    let pending = this.views.get(id);
    if (pending === undefined) {
      pending = this.builder.build(id);
      this.views.set(id, pending);
    }
    const view = await pending;
    if (view === null) throw new Error(`No record ${id}.`);
    const customer = customerScopeOf(this.scope.asker);
    if (customer !== null && view.customerId !== customer) {
      throw new Error(`Record ${id} is outside the customer this question is for.`);
    }
    return view;
  }

  // A record's findings as the tools show them: every model finding, and the rule findings of its
  // latest audit only (run-audit-service.md, 3.3); with no audit yet, every rule finding.
  private async findingsShown(view: RecordView): Promise<Finding[]> {
    const all = await this.deps.findings.ofRecord(view.recordId);
    if (!all.some((f) => f.source === 'rule')) return all;
    const analyses = await this.deps.analyses.list({
      changeRequestId: view.changeRequestId,
      states: ['answered'],
      limit: 500,
    });
    const latest = latestAuditOf(analyses, view.recordId);
    return latest === null
      ? all
      : all.filter((f) => f.source !== 'rule' || f.analysisId === latest);
  }

  private attemptOf(view: RecordView, attemptId: string): AttemptView {
    const found = view.attempts.find(
      (a) => a.key === attemptId || a.activityRecordId === attemptId,
    );
    if (found === undefined) throw new Error(`No attempt ${attemptId} in record ${view.recordId}.`);
    return found;
  }

  // ── the tools ──

  async overview(input: Record<string, unknown>): Promise<unknown> {
    const view = await this.view(input['recordId']);
    const sessions = view.attempts.flatMap((a) => a.sessions);
    const findings = await this.findingsShown(view);
    return {
      recordId: view.recordId,
      kind: view.kind,
      asOf: view.asOf,
      changeRequest: {
        id: view.changeRequestId,
        number: view.crNumber,
        title: str(view.cr, 'title'),
        status: view.crStatus,
        kind: str(view.cr, 'kind'),
        startedAt: str(view.cr, 'startedAt'),
        completedAt: str(view.cr, 'completedAt'),
      },
      org: orgOf(view.org),
      totals: {
        attempts: view.attempts.length,
        failed: view.attempts.filter((a) => a.status === 'failed').length,
        wallMs: sum(view.attempts.map((a) => ms(a.startedAt, a.completedAt))),
        agentLoopMs: sum(view.attempts.map((a) => num(a.timing, 'agentLoopMs'))),
        tokensInput: sum(sessions.map((s) => num(s, 'tokensInput'))),
        tokensOutput: sum(sessions.map((s) => num(s, 'tokensOutput'))),
        costUsd: Number(sum(sessions.map((s) => num(s, 'apiCostUsd'))).toFixed(4)),
      },
      gaps: view.gaps.map((g: Gap) => `${g.role}: ${g.reason}${g.expected ? ' (expected)' : ''}`),
      findings: findings.map((f) => ({
        check: f.checkOrKind,
        severity: f.severity,
        title: f.title,
        step: f.step ?? null,
      })),
    };
  }

  async timeline(input: Record<string, unknown>): Promise<unknown> {
    const view = await this.view(input['recordId']);
    return view.attempts.map((a) => {
      const session = a.sessions.at(-1);
      return {
        attempt: a.key,
        activityType: a.activityType,
        step: a.stepKey,
        cycle: num(a.trigger, 'cycle'),
        trigger: str(a.trigger, 'trigger'),
        status: a.status,
        startedAt: a.startedAt,
        wallMs: ms(a.startedAt, a.completedAt),
        timing: a.timing,
        model: str(session, 'model'),
        harness: str(session, 'harness'),
        subscription:
          new Map(Object.entries((session?.['metadata'] as JsonRow | undefined) ?? {})).get(
            'subscription',
          ) ?? null,
        sessions: a.sessions.map((s) => str(s, 'id')),
        costUsd: Number(sum(a.sessions.map((s) => num(s, 'apiCostUsd'))).toFixed(4)),
        submits: a.submitAttempts,
        rejections: a.submitRejections?.length ?? 0,
        error: a.errorMessage,
      };
    });
  }

  async attempt(input: Record<string, unknown>): Promise<unknown> {
    const view = await this.view(input['recordId']);
    const a = this.attemptOf(view, String(input['attemptId']));
    return { ...a, transcriptRoles: a.transcriptRoles, codeRole: a.codeRole };
  }

  async transcript(input: Record<string, unknown>): Promise<unknown> {
    const view = await this.view(input['recordId']);
    const sessionId = String(input['sessionId']);
    const lines = await this.transcriptLines(view, (role) => role.includes(`/${sessionId}/`));
    if (lines.length === 0) {
      return {
        error: `No transcript of session ${sessionId} in record ${view.recordId}; see its gaps.`,
      };
    }
    const from = typeof input['from'] === 'number' ? input['from'] : 0;
    const limit = typeof input['limit'] === 'number' ? input['limit'] : 50;
    return {
      sessionId,
      total: lines.length,
      from,
      lines: lines
        .slice(from, from + limit)
        .map((l) => ({ ...l, text: l.text.slice(0, MAX_LINE_CHARS) })),
    };
  }

  async search(input: Record<string, unknown>): Promise<unknown> {
    const view = await this.view(input['recordId']);
    const query = String(input['query']).toLowerCase();
    const kinds = Array.isArray(input['kinds']) ? new Set(input['kinds'].map(String)) : null;
    const want = (kind: string): boolean => kinds === null || kinds.has(kind);
    const matches = jsonMatches(view, query, want);
    if (want('transcript')) {
      for (const line of await this.transcriptLines(view, () => true)) {
        if (line.text.toLowerCase().includes(query)) {
          matches.push({ role: line.role, line: line.line, text: line.text.slice(0, 400) });
        }
      }
    }
    return {
      query: input['query'],
      matches: matches.slice(0, 40),
      more: Math.max(0, matches.length - 40),
      // Nothing matched in the kinds asked: the kinds this record has, to search instead (1.3).
      ...(matches.length === 0 &&
        kinds !== null && { kindsPresent: await this.kindsPresent(view) }),
    };
  }

  async diff(input: Record<string, unknown>): Promise<unknown> {
    const view = await this.view(input['recordId']);
    const known = commitsOf(view);
    const toSha = String(input['toSha']);
    const fromSha = typeof input['fromSha'] === 'string' ? input['fromSha'] : undefined;
    for (const sha of [toSha, ...(fromSha === undefined ? [] : [fromSha])]) {
      if (!known.has(sha))
        return {
          error: `${sha} is not a commit this record names; see run_timeline and run_overview.`,
        };
    }
    if (view.repositoryId === null) return { error: 'This record names no repository.' };
    const text = await this.deps.checkouts.diff(view.repositoryId, {
      toSha,
      ...(fromSha !== undefined && { fromSha }),
      ...(typeof input['path'] === 'string' && { path: input['path'] }),
    });
    return { toSha, fromSha: fromSha ?? `${toSha}^`, diff: text };
  }

  async events(input: Record<string, unknown>): Promise<unknown> {
    const view = await this.view(input['recordId']);
    const types = Array.isArray(input['types']) ? new Set(input['types'].map(String)) : null;
    const events = view.events.filter(
      (e) => types === null || types.has(str(e, 'eventType') ?? ''),
    );
    if (types === null || events.length > 0) return events;
    // None of the types asked: the types the record holds, to ask for instead (1.3).
    return {
      events: [],
      typesPresent: [...new Set(view.events.map((e) => str(e, 'eventType') ?? ''))]
        .filter((type) => type !== '')
        .toSorted((a, b) => a.localeCompare(b)),
    };
  }

  async findingsOf(input: Record<string, unknown>): Promise<unknown> {
    const view = await this.view(input['recordId']);
    const all = await this.findingsShown(view);
    const check = typeof input['check'] === 'string' ? input['check'] : null;
    const matching = check === null ? all : all.filter((f) => f.checkOrKind === check);
    const offset = typeof input['offset'] === 'number' ? input['offset'] : 0;
    const limit = typeof input['limit'] === 'number' ? input['limit'] : FINDINGS_PAGE;
    const found = matching.slice(offset, offset + limit);
    const withEvidence = input['evidence'] === true;
    const out = [];
    for (const f of found) {
      const elsewhere = await this.deps.findings.byFingerprint(f.fingerprint, 50);
      out.push({
        check: f.checkOrKind,
        category: f.category,
        target: f.target,
        severity: f.severity,
        title: f.title,
        suggestion: f.suggestion ?? null,
        step: f.step ?? null,
        // Repeat these to make a later finding the same one (its fingerprint).
        key: f.key ?? null,
        fingerprint: f.fingerprint,
        ...(withEvidence && { evidence: f.evidence }),
        inOtherRuns: new Set(
          elsewhere.filter((e) => e.recordId !== view.recordId).map((e) => e.recordId),
        ).size,
      });
    }
    const next = offset + found.length;
    return {
      findings: out,
      total: matching.length,
      nextOffset: next < matching.length ? next : null,
      // Nothing of the check asked: the checks this record's findings are of (1.3).
      ...(check !== null &&
        matching.length === 0 && {
          checksPresent: [...new Set(all.map((f) => f.checkOrKind))].toSorted((a, b) =>
            a.localeCompare(b),
          ),
        }),
    };
  }

  async costsBy(input: Record<string, unknown>): Promise<unknown> {
    const view = await this.view(input['recordId']);
    return costsBy(view, input['by'] as CostGroup);
  }

  async rework(input: Record<string, unknown>): Promise<unknown> {
    return rework(await this.view(input['recordId']));
  }

  async parts(input: Record<string, unknown>): Promise<unknown> {
    const view = await this.view(input['recordId']);
    return recordParts(view, commitsOf(view));
  }

  async findRuns(input: Record<string, unknown>): Promise<unknown> {
    const customer = customerScopeOf(this.scope.asker);
    const limit = typeof input['limit'] === 'number' ? input['limit'] : 20;
    const since = typeof input['since'] === 'string' ? new Date(input['since']) : undefined;
    const found = await this.deps.catalog.find({
      ...(customer !== null && { customerId: customer }),
      ...(typeof input['repositoryId'] === 'string' && { repositoryId: input['repositoryId'] }),
      ...(since !== undefined && !Number.isNaN(since.getTime()) && { since }),
      kind: 'final',
      limit: 200,
    });
    const status = typeof input['status'] === 'string' ? input['status'] : null;
    const byStatus = found.filter((r) => status === null || r.crStatus === status);
    const activityType = typeof input['activityType'] === 'string' ? input['activityType'] : null;
    const out = [];
    for (const record of byStatus) {
      if (out.length >= limit) break;
      if (!(await this.ran(record.id, activityType))) continue;
      out.push({
        recordId: record.id,
        changeRequestId: record.changeRequestId,
        crNumber: record.crNumber,
        crStatus: record.crStatus,
        repositoryId: record.repositoryId,
        asOf: record.asOf.toISOString(),
        gaps: record.gaps.length,
      });
    }
    if (out.length > 0 || (status === null && activityType === null)) return out;
    return await this.noRunsFound(found, byStatus, activityType);
  }

  // Whether the record's attempts ran the step; true when no step is asked.
  private async ran(recordId: string, activityType: string | null): Promise<boolean> {
    if (activityType === null) return true;
    const view = await this.view(recordId);
    return view.attempts.some((a) => a.activityType === activityType);
  }

  // Nothing matched `runs_find`'s filters: the statuses and steps the records found hold (1.3).
  private async noRunsFound(
    found: readonly { crStatus: string | null }[],
    byStatus: readonly { id: string }[],
    activityType: string | null,
  ): Promise<unknown> {
    return {
      runs: [],
      statusesPresent: [...new Set(found.map((r) => r.crStatus ?? ''))]
        .filter((status) => status !== '')
        .toSorted((a, b) => a.localeCompare(b)),
      ...(activityType !== null && {
        activityTypesPresent: await this.activityTypesOf(byStatus.slice(0, 30)),
      }),
    };
  }

  async stepHistory(input: Record<string, unknown>): Promise<unknown> {
    const customer = customerScopeOf(this.scope.asker);
    const activityType = String(input['activityType']);
    const stepId = typeof input['stepId'] === 'string' ? input['stepId'] : null;
    const limit = typeof input['limit'] === 'number' ? input['limit'] : 10;
    const records = await this.deps.catalog.find({
      ...(customer !== null && { customerId: customer }),
      kind: 'final',
      limit: 30,
    });
    const out: Record<string, unknown>[] = [];
    for (const record of records) {
      if (out.length >= limit) break;
      const view = await this.view(record.id);
      out.push(...stepRunsOf(view, activityType, stepId));
    }
    if (out.length > 0) return out.slice(0, limit);
    // No run of that step: the steps the records read ran, to ask for instead (1.3).
    return { runs: [], activityTypesPresent: await this.activityTypesOf(records) };
  }

  // The activity types the records' attempts ran.
  private async activityTypesOf(records: readonly { id: string }[]): Promise<string[]> {
    const types = new Set<string>();
    for (const record of records) {
      const view = await this.view(record.id);
      for (const attempt of view.attempts) types.add(attempt.activityType);
    }
    return [...types].toSorted((a, b) => a.localeCompare(b));
  }

  // The search kinds this record has anything in.
  private async kindsPresent(view: RecordView): Promise<string[]> {
    const kinds = SEARCH_KINDS.filter((kind) => {
      if (kind === 'transcript') return false;
      if (kind === 'attempt') return view.attempts.length > 0;
      const value: unknown = new Map<string, unknown>(Object.entries(view)).get(kind);
      return Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined;
    });
    const transcripts = await this.transcriptLines(view, () => true);
    return transcripts.length > 0 ? [...kinds, 'transcript'] : kinds;
  }

  // ── transcripts ──

  private async transcriptLines(
    view: RecordView,
    match: (role: string) => boolean,
  ): Promise<{ role: string; line: number; text: string }[]> {
    const record = await this.deps.reader.record(view.recordId);
    const refs = (record?.manifest.parts ?? []).filter(
      (p) => p.kind === 'transcript' && match(p.role),
    );
    const parts = await this.deps.reader.parts(refs.map((r) => r.digest));
    const out: { role: string; line: number; text: string }[] = [];
    for (const ref of refs) {
      const part = parts.find((p) => p.digest === ref.digest);
      const content = part === undefined ? null : contentOf(part);
      if (content === null) continue;
      for (const [n, text] of splitLines(content.toString('utf8')).entries()) {
        if (text !== '') out.push({ role: ref.role, line: n, text });
      }
    }
    return out;
  }
}

// The lines of a record's rows that hold the query, part by part.
function jsonMatches(
  view: RecordView,
  query: string,
  want: (kind: string) => boolean,
): { role: string; line: number; text: string }[] {
  const jsonParts: [string, string, unknown][] = [
    ['cr', 'cr', view.cr],
    ['phases', 'phases', view.phases],
    ['redos', 'redos', view.redos],
    ['events', 'events', view.events],
    ['intake', 'intake', view.intake],
    ['work', 'work', view.work],
    ...view.attempts.map((a): [string, string, unknown] => [`attempts/${a.key}`, 'attempt', a]),
  ];
  const matches: { role: string; line: number; text: string }[] = [];
  for (const [role, kind, value] of jsonParts) {
    if (!want(kind)) continue;
    for (const [n, line] of splitLines(JSON.stringify(value, null, 1)).entries()) {
      if (line.toLowerCase().includes(query))
        matches.push({ role, line: n, text: line.trim().slice(0, 400) });
    }
  }
  return matches;
}

// The attempts of one record that ran the step asked about.
function stepRunsOf(
  view: RecordView,
  activityType: string,
  stepId: string | null,
): Record<string, unknown>[] {
  return view.attempts
    .filter((a) => a.activityType === activityType)
    .filter((a) => stepId === null || (a.stepKey ?? '').startsWith(stepId))
    .map((a) => ({
      recordId: view.recordId,
      crNumber: view.crNumber,
      attempt: a.key,
      step: a.stepKey,
      status: a.status,
      trigger: str(a.trigger, 'trigger'),
      wallMs: ms(a.startedAt, a.completedAt),
      timing: a.timing,
      rejections: a.submitRejections?.length ?? 0,
      error: a.errorMessage,
    }));
}

function orgOf(org: JsonRow | null): JsonRow | null {
  if (org === null) return null;
  const project = org['project'] as JsonRow | undefined;
  const product = project?.['product'] as JsonRow | undefined;
  const customer = product?.['customer'] as JsonRow | undefined;
  return {
    repository: str(org, 'name'),
    project: str(project, 'name'),
    product: str(product, 'name'),
    customer: str(customer, 'name'),
  };
}

// Every commit a record names: the base, each attempt's start and delivered commit, the last
// head, the redo heads.
export function commitsOf(view: RecordView): Set<string> {
  const refs = view.codeRefs;
  return new Set(
    [
      refs.base,
      refs.finalHead,
      ...refs.attempts.flatMap((a) => [a.headAtStart, a.deliveredSha]),
      ...view.attempts.flatMap((a) => [a.headAtStart, a.deliveredSha]),
      ...refs.redoHeads.map((h) => h.sha),
    ].filter((sha): sha is string => sha !== null),
  );
}
