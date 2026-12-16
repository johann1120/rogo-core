// The Run Analysis Service (_plans/cr-retro/run-analysis-service.md, phases 5–7): the only reader
// of run records. It routes a question to rule checks or to a model, and stores the question and
// its answer; it changes nothing else (rule.run-analysis-read-only). A person, a System or a
// pipeline step reads its own customer's runs only; the audit and retrospective services and the
// operator read every customer's.

import { randomUUID } from 'node:crypto';

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';

import type { Manifest } from '../run-record/domain/manifest.js';
import type { RecordSummary } from '../run-record/domain/records.js';
import {
  CATALOG_PAGE_MAX,
  type RunRecordCatalog,
} from '../run-record/ports/RunRecordCatalog.port.js';
import type { RunRecordReader } from '../run-record/ports/RunRecordReader.port.js';
import type { RecordView } from './checks/record-view.js';
import { type CheckOutcome, type CheckRegistry, runChecks } from './checks/rule-check.js';
import { RecordViewBuilder } from './checks/view-builder.js';
import type { RunConversations } from './conversations/RunConversations.js';
import type { Analysis } from './domain/analysis.js';
import { type Asker, customerScopeOf } from './domain/asker.js';
import type { Conversation } from './domain/conversation.js';
import { type Finding, findingFingerprint } from './domain/finding.js';
import type { AnsweredRecord, RulesAnswer } from './domain/rules-answer.js';
import {
  type FinalRecordsCursor,
  type FinalRecordsPage,
  type RecordRef,
  type RunScope,
  type RunScopeRequest,
  ScopeUnresolvedError,
} from './domain/scope.js';
import type { AnalysisKindRegistry } from './kinds/kind.js';
import { RUN_QUESTION_KIND } from './kinds/run-question.js';
import type { AnalysisLauncher } from './ports/AnalysisLauncher.port.js';
import type { AnalysisFilter, AnalysisStore } from './ports/AnalysisStore.port.js';
import type { FindingStore, NewFinding } from './ports/FindingStore.port.js';
import type { Snapshots } from './ports/Snapshots.port.js';

export interface RunAnalysisDeps {
  // Starts a model analysis; absent in a process that answers no question (the worker).
  launcher?: AnalysisLauncher;
  // The kinds a model answers.
  kinds?: AnalysisKindRegistry;
  // Conversations about runs (7.2); absent in a process that holds no session.
  conversations?: RunConversations;
  reader: RunRecordReader;
  catalog: RunRecordCatalog;
  snapshots: Snapshots;
  analyses: AnalysisStore;
  findings: FindingStore;
  checks: CheckRegistry;
  logger: Logger;
  newId?: () => string;
}

export class RunAnalysisService {
  private readonly newId: () => string;
  private readonly views: RecordViewBuilder;

  constructor(protected readonly deps: RunAnalysisDeps) {
    this.newId = deps.newId ?? (() => randomUUID());
    this.views = new RecordViewBuilder(deps.reader);
  }

  // ── scope ───────────────────────────────────────────────────────────────

  // The records a request names, each inside the asker's customer unless the asker crosses
  // customers. A pipeline step never takes a snapshot: it reads the final record or the latest
  // one there is (rule.recording-off-the-step-path).
  async resolveScope(request: RunScopeRequest, asker: Asker): Promise<RunScope> {
    const summaries =
      'recordIds' in request
        ? await this.recordsById(request.recordIds)
        : await this.recordsOfCrs(request.crIds, request.as, asker);
    const customer = customerScopeOf(asker);
    if (customer !== null && summaries.some((s) => s.customerId !== customer)) {
      throw new ScopeUnresolvedError("a record outside the asker's customer");
    }
    return { records: summaries.map((s) => refOf(s)) };
  }

  private async recordsById(ids: readonly string[]): Promise<RecordSummary[]> {
    const found: RecordSummary[] = [];
    for (const id of ids) {
      const record = await this.deps.reader.record(id);
      if (record === null) throw new ScopeUnresolvedError(`no record ${id}`);
      found.push(record);
    }
    return found;
  }

  private async recordsOfCrs(
    crIds: readonly string[],
    as: 'final' | 'now' | 'latest',
    asker: Asker,
  ): Promise<RecordSummary[]> {
    if (as === 'now' && asker.kind === 'step') {
      throw new ScopeUnresolvedError('a pipeline step reads the final or the latest record');
    }
    const found: RecordSummary[] = [];
    for (const crId of crIds) {
      const record = await this.recordOfCr(crId, as);
      if (record === null)
        throw new ScopeUnresolvedError(`no ${as} record of change request ${crId}`);
      found.push(record);
    }
    return found;
  }

  // A redone CR has a final record per run that ended (_plans/one-redo-always-available.md 1.8):
  // `final` is its latest; `latest` that one, unless a snapshot of a later run is newer; `now` a
  // snapshot, which the recorder answers with the final record when the CR's current run is sealed.
  private async recordOfCr(
    crId: string,
    as: 'final' | 'now' | 'latest',
  ): Promise<RecordSummary | null> {
    const final = await this.deps.catalog.finalOf(crId);
    if (as === 'final') return final;
    if (as === 'latest') {
      const snapshot = await this.deps.catalog.latestSnapshotOf(crId);
      if (final === null) return snapshot;
      return snapshot !== null && snapshot.generation > final.generation ? snapshot : final;
    }
    const taken = await this.deps.snapshots.snapshot(crId);
    return taken === null ? final : this.deps.reader.record(taken.recordId);
  }

  // ── rule checks ─────────────────────────────────────────────────────────

  // Reads the records, runs the pure checks over their views — a named set (`audit@1`) or check
  // ids — and stores the analysis, its findings, each outcome's rows and a summary of each record
  // read (`RulesAnswer`). The same records give the same answer.
  async runChecks(
    request: RunScopeRequest,
    checks: string | readonly string[],
    asker: Asker,
  ): Promise<Analysis> {
    const scope = await this.resolveScope(request, asker);
    const selected = this.deps.checks.resolve(checks);
    const views: RecordView[] = [];
    const records: AnsweredRecord[] = [];
    for (const ref of scope.records) {
      const view = await this.views.build(ref.recordId);
      if (view === null) continue;
      views.push(view);
      records.push(answeredRecordOf(ref, view));
    }
    const started = Date.now();
    const outcomes = runChecks(views, selected);
    const analysis = await this.deps.analyses.create({
      id: this.newId(),
      asker,
      customerId: ownerCustomerOf(asker, scope),
      changeRequestId: scope.records.at(0)?.changeRequestId ?? null,
      conversationId: null,
      scopeRequest: request,
      recordIds: scope.records.map((r) => r.recordId),
      analyst: 'rules',
      checks: typeof checks === 'string' ? [checks] : [...checks],
      kind: null,
      question: null,
      state: 'running',
    });
    await this.deps.findings.add(findingsOf(analysis.id, outcomes, this.newId));
    await this.deps.analyses.end(analysis.id, {
      state: 'answered',
      answerText: summaryOf(outcomes),
      answer: rulesAnswer(outcomes, records),
      evidence: null,
      usage: { durationMs: Date.now() - started },
    });
    return (await this.deps.analyses.get(analysis.id)) ?? analysis;
  }

  // ── model analyses ──────────────────────────────────────────────────────

  // A question for a model: stored queued, then started off the asker's path. Read the answer
  // with `answerOf` once it is answered.
  //
  // `owner: 'none'` (top-improvements-tool 2.5): an operator's read across customers, asked by a
  // service with no customer — the analysis belongs to no customer and no change request, so no
  // customer's people or Systems can read it, and its run is logged under no CR. Refused for any
  // other asker.
  async ask(
    request: RunScopeRequest,
    question: string,
    asker: Asker,
    opts: { kind?: string; primer?: string; conversationId?: string; owner?: 'none' } = {},
  ): Promise<Analysis> {
    const { launcher, kinds } = this.deps;
    if (launcher === undefined || kinds === undefined) {
      throw new Error('this process starts no model analysis');
    }
    const ownerless = opts.owner === 'none';
    if (ownerless && (asker.kind !== 'service' || asker.customerId !== undefined)) {
      throw new OwnerRefusedError(
        'only a service asker with no customer asks an analysis no customer owns',
      );
    }
    const kind = opts.kind ?? RUN_QUESTION_KIND;
    kinds.get(kind);
    const scope = await this.resolveScope(request, asker);
    const analysis = await this.deps.analyses.create({
      id: this.newId(),
      asker,
      customerId: ownerless ? null : ownerCustomerOf(asker, scope),
      changeRequestId: ownerless ? null : (scope.records.at(0)?.changeRequestId ?? null),
      conversationId: opts.conversationId ?? null,
      scopeRequest: request,
      recordIds: scope.records.map((r) => r.recordId),
      analyst: 'model',
      checks: null,
      kind,
      question,
      primer: opts.primer ?? null,
      state: 'queued',
    });
    try {
      await launcher.launch(analysis.id);
    } catch (error) {
      await this.deps.analyses.end(analysis.id, {
        state: 'failed',
        error: `not started: ${errorMessage(error)}`,
      });
      this.deps.logger.warn({ analysisId: analysis.id, err: error }, 'run_analysis.launch_failed');
    }
    return (await this.deps.analyses.get(analysis.id)) ?? analysis;
  }

  // ── conversations ───────────────────────────────────────────────────────

  async openConversation(
    request: RunScopeRequest,
    asker: Asker,
    opts: { primer?: string } = {},
  ): Promise<Conversation> {
    const scope = await this.resolveScope(request, asker);
    return this.conversationsOrThrow().open(scope, asker, opts);
  }

  async tell(conversationId: string, question: string, asker: Asker): Promise<Analysis> {
    return this.conversationsOrThrow().tell(conversationId, question, asker);
  }

  async closeConversation(conversationId: string): Promise<boolean> {
    return this.conversationsOrThrow().close(conversationId);
  }

  // After a restart: the analyses a conversation left running are failed.
  async recoverConversations(): Promise<number> {
    return this.deps.conversations === undefined ? 0 : this.deps.conversations.recover();
  }

  async conversation(conversationId: string): Promise<Conversation | null> {
    return this.conversationsOrThrow().get(conversationId);
  }

  private conversationsOrThrow(): RunConversations {
    if (this.deps.conversations === undefined) {
      throw new Error('this process holds no conversation about runs');
    }
    return this.deps.conversations;
  }

  // ── reading answers ─────────────────────────────────────────────────────

  async answerOf(analysisId: string): Promise<Analysis | null> {
    return this.deps.analyses.get(analysisId);
  }

  async listAnalyses(filter: AnalysisFilter): Promise<Analysis[]> {
    return this.deps.analyses.list(filter);
  }

  // ── reads for the services that ask (run-retrospective-service.md, 2.3) ──

  async findingsOf(analysisId: string): Promise<Finding[]> {
    return this.deps.findings.ofAnalysis(analysisId);
  }

  // One finding, with the customer and CR of the analysis that made it: what a guard on a
  // finding-keyed route checks.
  async finding(findingId: string): Promise<OwnedFinding | null> {
    const found = await this.deps.findings.byId(findingId);
    if (found === null) return null;
    const analysis = await this.deps.analyses.get(found.analysisId);
    return {
      ...found,
      customerId: analysis?.customerId ?? null,
      changeRequestId: analysis?.changeRequestId ?? null,
    };
  }

  // The Rogo builds a record's run ran on (`deploySha` per attempt, from its manifest), distinct
  // and oldest first, and when its first attempt started — what a retrospective's reader needs to
  // tell a finding still true on today's code, and a fix that did not hold
  // (_plans/retro-findings-tool.md, 3.1) — and the target repository's head the run ended on
  // (`codeRefs.finalHead`, else its base), where "what changed since" starts for a target finding
  // (top-improvements-tool 4.1). Refused outside the asker's customer unless the asker crosses
  // customers. A record from before the manifest carried them answers no SHAs; a record that is
  // gone answers null.
  async rogoShasOf(recordId: string, asker: Asker): Promise<RunBuilds | null> {
    const record = await this.deps.reader.record(recordId);
    if (record === null) return null;
    const customer = customerScopeOf(asker);
    if (customer !== null && record.customerId !== customer) {
      throw new ScopeUnresolvedError("a record outside the asker's customer");
    }
    const { manifest } = record;
    const attemptRefs = manifest.parts.filter((ref) => ref.role.startsWith('attempts/'));
    const parts = await this.deps.reader.parts(attemptRefs.map((ref) => ref.digest));
    const byDigest = new Map(parts.map((part) => [part.digest, part]));
    // Each activity's earliest attempt start: the order its SHA is listed in.
    const startOf = new Map<string, string>();
    for (const ref of attemptRefs) {
      const activityRecordId = ref.role.slice('attempts/'.length).split('#')[0] ?? '';
      const started = attemptStart(byDigest.get(ref.digest)?.json);
      if (started === null) continue;
      const known = startOf.get(activityRecordId);
      if (known === undefined || started < known) startOf.set(activityRecordId, started);
    }
    const shas = (manifest.rogoShas as Manifest['rogoShas'] | undefined) ?? [];
    const ordered = shas
      .map((entry, at) => ({ ...entry, at, started: startOf.get(entry.activityRecordId) ?? null }))
      .toSorted((a, b) => byStart(a.started, b.started) || a.at - b.at);
    const rogoShas: string[] = [];
    for (const { deploySha } of ordered) {
      if (deploySha !== null && !rogoShas.includes(deploySha)) rogoShas.push(deploySha);
    }
    const starts = [...startOf.values()].toSorted(byStart);
    const targetHead = manifest.codeRefs.finalHead ?? manifest.codeRefs.base;
    return {
      rogoShas,
      firstAttemptAt: starts[0] === undefined ? null : new Date(starts[0]),
      ...(targetHead !== null && { targetHead }),
    };
  }

  // Final records in seal order, a page at a time (run-audit-service.md 2.0): start with
  // `{ since }`, then pass each page's `next` until it is null — how a sweeper or a rebuild
  // walks every record without reading the record store. At most CATALOG_PAGE_MAX a page.
  async finalRecordsSince(cursor: FinalRecordsCursor, limit: number): Promise<FinalRecordsPage> {
    const page = Math.min(Math.max(Math.trunc(limit), 1), CATALOG_PAGE_MAX);
    const found = await this.deps.catalog.finalsInSealOrder(cursor, page);
    const last = found.at(-1);
    return {
      records: found.map((s) => refOf(s)),
      next: found.length === page && last !== undefined ? { after: last.id } : null,
    };
  }
}

// The builds a run ran on, and when it started (rogoShasOf).
export interface RunBuilds {
  rogoShas: string[];
  firstAttemptAt: Date | null;
  // The target repository's head the run ended on, else its base; absent when the record names
  // neither.
  targetHead?: string;
}

// Earlier first; an unknown start last.
function byStart(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

// An attempt part's `record.startedAt`, as an ISO string; null when it has none.
function attemptStart(json: unknown): string | null {
  if (typeof json !== 'object' || json === null) return null;
  const record = (json as { record?: unknown }).record;
  if (typeof record !== 'object' || record === null) return null;
  const started = (record as { startedAt?: unknown }).startedAt;
  return typeof started === 'string' && !Number.isNaN(Date.parse(started))
    ? new Date(started).toISOString()
    : null;
}

// An `ask` for an analysis no customer owns, from an asker that may not ask one.
export class OwnerRefusedError extends Error {
  constructor(readonly reason: string) {
    super(`run analysis owner: ${reason}`);
    this.name = 'OwnerRefusedError';
  }
}

export interface OwnedFinding extends Finding {
  customerId: string | null;
  changeRequestId: string | null;
}

function refOf(s: RecordSummary): RecordRef {
  return {
    recordId: s.id,
    changeRequestId: s.changeRequestId,
    customerId: s.customerId,
    repositoryId: s.repositoryId,
    kind: s.kind,
    generation: s.generation,
    crStatus: s.crStatus,
    createdAt: s.createdAt,
  };
}

function answeredRecordOf(ref: RecordRef, view: RecordView): AnsweredRecord {
  return {
    recordId: ref.recordId,
    changeRequestId: ref.changeRequestId,
    crNumber: view.crNumber,
    customerId: ref.customerId,
    repositoryId: ref.repositoryId,
    kind: ref.kind,
    crStatus: ref.crStatus,
    asOf: view.asOf,
    sealedAt: ref.kind === 'final' ? ref.createdAt.toISOString() : null,
  };
}

// What a rules analysis stores as its answer: the outcomes with their findings counted (the
// findings are rows of their own) and their rows kept, and the records read.
function rulesAnswer(
  outcomes: readonly CheckOutcome[],
  records: AnsweredRecord[],
): Record<string, unknown> {
  const answer: RulesAnswer = {
    outcomes: outcomes.map((o) => ({ ...o, findings: o.findings.length })),
    records,
  };
  return { ...answer };
}

// The customer an analysis belongs to: the asker's, or its first record's for an asker that
// crosses customers.
export function ownerCustomerOf(asker: Asker, scope: RunScope): string | null {
  return customerScopeOf(asker) ?? scope.records.at(0)?.customerId ?? null;
}

function findingsOf(
  analysisId: string,
  outcomes: readonly CheckOutcome[],
  newId: () => string,
): NewFinding[] {
  return outcomes.flatMap((outcome) =>
    outcome.findings.map((draft) => {
      return {
        category: draft.category,
        target: draft.target,
        severity: draft.severity,
        title: draft.title,
        ...(draft.suggestion !== undefined && { suggestion: draft.suggestion }),
        ...(draft.step !== undefined && { step: draft.step }),
        ...(draft.key !== undefined && { key: draft.key }),
        evidence: draft.evidence,
        id: newId(),
        analysisId,
        recordId: outcome.recordId,
        source: 'rule' as const,
        checkOrKind: outcome.checkId,
        fingerprint: findingFingerprint(outcome.checkId, draft),
      };
    }),
  );
}

function summaryOf(outcomes: readonly CheckOutcome[]): string {
  const count = (status: CheckOutcome['status']) =>
    outcomes.filter((o) => o.status === status).length;
  const findings = outcomes.reduce((n, o) => n + o.findings.length, 0);
  return `${String(outcomes.length)} checks: ${String(count('pass'))} pass, ${String(count('fail'))} fail, ${String(count('not_applicable'))} not applicable, ${String(count('error'))} error; ${String(findings)} findings`;
}

let _service: RunAnalysisService | undefined;

export function registerRunAnalysisService(service: RunAnalysisService): void {
  _service = service;
}

export function getRunAnalysisService(): RunAnalysisService {
  if (!_service) throw new Error('RunAnalysisService not wired. Call wireApiPorts() first.');
  return _service;
}

export function resetRunAnalysisService(): void {
  _service = undefined;
}
