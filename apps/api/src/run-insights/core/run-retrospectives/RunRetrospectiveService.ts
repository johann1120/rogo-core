// The Run Retrospective Service (_plans/cr-retro/run-retrospective-service.md, 4.3): starts and
// stores retrospectives of a CR's run and serves a CR's page of them. A retrospective runs its
// type's rule checks first, as evidence, then asks its type's analysis kind — both through the
// Run Analysis Service, as a service asker carrying the CR's customer — and keeps only the link.
// Its state, synopsis, failure and cost are read from that analysis, never copied.

import { randomUUID } from 'node:crypto';

import type { UsageSummary } from '@rogo/api-schemas';
import { andMore, errorMessage, oneLine } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';

import type { ChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { sessionCostOf } from '../../../models/core/domain/session-cost.js';
import { usageSummaryOf } from '../../../models/core/domain/usage-summary.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Analysis } from '../run-analysis/domain/analysis.js';
import type { Asker } from '../run-analysis/domain/asker.js';
import type { Finding } from '../run-analysis/domain/finding.js';
import { type RecordRef, ScopeUnresolvedError } from '../run-analysis/domain/scope.js';
import { RUN_QUESTION_KIND } from '../run-analysis/kinds/run-question.js';
import type { RunAnalysisService, RunBuilds } from '../run-analysis/RunAnalysisService.js';
import {
  type AcrossFindingRow,
  type Change,
  type DecisionKind,
  type FindingProposalView,
  type FindingRow,
  type FindingsAcrossFilter,
  type FindingsCursor,
  type FollowUp,
  type Requester,
  type Retrospective,
  type RetrospectiveCountInput,
  type RetrospectiveState,
  raisedAfterFix,
} from './domain.js';
import type { RunRetrospectiveStore } from './ports/RunRetrospectiveStore.port.js';
import type {
  RetrospectiveTrigger,
  RetrospectiveTypeRegistry,
  RunRetrospectiveType,
} from './types/type.js';

const ROGO = Viewer.rogo('run insights read the runs they analyse');

export const RETROSPECTIVES_SERVICE = 'run-retrospectives';

// What the service asks of the Run Analysis Service, and nothing else of it.
export type RunsAnalysis = Pick<
  RunAnalysisService,
  | 'resolveScope'
  | 'runChecks'
  | 'ask'
  | 'answerOf'
  | 'findingsOf'
  | 'finding'
  | 'finalRecordsSince'
  | 'rogoShasOf'
  | 'openConversation'
  | 'tell'
  | 'conversation'
>;

export type RetrospectiveRefusal =
  | 'NOT_FOUND'
  | 'UNKNOWN_TYPE'
  | 'NO_RECORD'
  | 'NOT_OFFERED'
  | 'OUTSIDE_CUSTOMER'
  | 'NOT_FINISHED'
  | 'DECIDED_NOT_NOW'
  | 'ALREADY_ACCEPTED'
  | 'NO_ROGO_REPOSITORY'
  // A System decides only on a finding it proposed on, and accepts only with a work item of the
  // finding's customer (_plans/cr-retro/improvement-bot.md, 3.3).
  | 'NOT_PROPOSED'
  | 'WORK_ITEM_NOT_FOUND'
  // `fixed` names where (_plans/retro-findings-tool.md, 2.3); a finding is marked fixed once, and a
  // scope decided `fixed` takes no proposal until a run after the fix raises it again.
  | 'FIXED_IN_REQUIRED'
  | 'DECIDED_FIXED'
  // `fixed` is a person's: a System does not tell it (2.6).
  | 'PERSON_ONLY';

export class RetrospectiveRefusedError extends Error {
  constructor(
    readonly code: RetrospectiveRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'RetrospectiveRefusedError';
  }
}

export interface RunRetrospectiveDeps {
  analysis: RunsAnalysis;
  store: RunRetrospectiveStore;
  types: RetrospectiveTypeRegistry;
  crs: Pick<ChangeRequestGateway, 'summaries'>;
  customerOfRepository: (repositoryId: string) => Promise<string | null>;
  // Rogo's own repository and its customer, where it is registered (production): a `rogo_*`
  // finding is filed there. Null elsewhere, and Accept is not offered on one.
  rogoRepository?: () => Promise<{ repositoryId: string; customerId: string } | null>;
  // The current names of Systems that proposed; wired to Actors.names at the composition root.
  systemNames?: (ids: readonly string[]) => Promise<Map<string, string>>;
  logger: Logger;
  now?: () => Date;
  newId?: () => string;
}

// ── what the page shows ──

export interface RetrospectiveCost {
  costUsd: number | null;
  tokensInput: number | null;
  tokensOutput: number | null;
  durationMs: number | null;
  model: string | null;
  harness: string | null;
  // The tokens and split behind costUsd (tokens-and-cost-everywhere 5.2), derived from the
  // analysis; absent when it recorded no usage.
  usage?: UsageSummary;
}

export type Filing = 'filed' | 'linked' | 'pending' | 'did_not_finish' | null;

export interface FindingView extends FindingRow {
  proposalsList: FindingProposalView[];
  filing: Filing;
  // A person may accept it here: a `target_*` finding always; a `rogo_*` one only where Rogo's
  // own repository is registered.
  canAccept: boolean;
  // Its run started after its scope was decided `fixed`: the fix did not hold.
  raisedAfterFix: boolean;
}

export interface FollowUpView {
  seq: number;
  askedBy: Requester;
  analysisId: string;
  conversationId: string | null;
  question: string | null;
  state: Analysis['state'] | 'missing';
  answer: string | null;
  // A bot's answer is checked for citations; a person's conversation answer is not.
  citationsChecked: boolean;
  error: string | null;
  createdAt: Date;
  endedAt: Date | null;
}

// Where a follow-up's answer is: the analysis, and for a person's the conversation whose session
// streams it.
export interface FollowUpRef {
  retrospectiveId: string;
  seq: number;
  analysisId: string;
  conversationId: string | null;
  sessionKey: string | null;
}

export interface RetrospectiveView {
  id: string;
  typeId: string;
  title: string;
  trigger: RetrospectiveTrigger;
  requestedBy: Requester;
  note: string | null;
  onSnapshot: boolean;
  recordId: string;
  state: RetrospectiveState;
  synopsis: string | null;
  failure: string | null;
  cost: RetrospectiveCost | null;
  analysisId: string | null;
  checksAnalysisId: string | null;
  createdAt: Date;
  endedAt: Date | null;
  findings: FindingView[];
  followUps: FollowUpView[];
}

export interface TypeOnPage {
  id: string;
  title: string;
  purpose: string;
  // How it runs for this CR's status: `manual` while the CR is not completed, failed or cancelled.
  trigger: RetrospectiveTrigger;
}

export interface RetrospectivesPage {
  changeRequestId: string;
  crStatus: string;
  // Its final record, a snapshot, or none (a CR from before the recording cutoff, or one with no
  // snapshot yet: a run by hand takes one).
  record: 'final' | 'snapshot' | 'none';
  types: TypeOnPage[];
  // The types offered on a failed or cancelled CR that it has not run yet.
  offer: string[];
  retrospectives: RetrospectiveView[];
}

// ── the cross-run read (_plans/retro-findings-tool.md, 4.3) ──

// How many findings one read looks at before it stops short of `limit` (`truncated`).
const ACROSS_SCAN_MAX = 5000;
// A suggestion as the row carries it: one line, cut.
const ACROSS_SUGGESTION_MAX = 300;

// One finding as the cross-run read lists it: who, where, the run's builds, what was decided.
export interface FindingAcross {
  findingId: string;
  retrospectiveId: string;
  // The record the retrospective read, the finding's fingerprint, the paths its evidence names (at
  // most ACROSS_EVIDENCE_PATHS, deduplicated) and the target head its run ended on
  // (top-improvements-tool 4.1): what the improvement suggestions group and look for commits by.
  recordId: string;
  fingerprint: string;
  evidencePaths: string[];
  targetHead: string | null;
  typeId: string;
  changeRequestId: string;
  crNumber: number | null;
  customerId: string | null;
  repositoryId: string | null;
  createdAt: string;
  rogoShas: string[];
  category: string;
  target: string;
  severity: string;
  step: string | null;
  key: string | null;
  title: string;
  suggestion: string | null;
  evidenceCount: number;
  decision: DecisionKind | null;
  fixedIn: string | null;
  scopeDecision: DecisionKind | null;
  scopeFixedIn: string | null;
  scopeFixedAt: string | null;
  workItemRef: string | null;
  scopeWorkItemRef: string | null;
  seenInCrs: number;
  raisedAfterFix: boolean;
}

export interface FindingsAcrossPage {
  rows: FindingAcross[];
  // Where the next page starts; null when nothing more matches.
  next: FindingsCursor | null;
  // The read stopped after ACROSS_SCAN_MAX findings with fewer than `limit` rows: read on from `next`.
  truncated: boolean;
}

function acrossRowOf(
  row: AcrossFindingRow,
  builds: RunBuilds | null,
  raised: boolean,
  numbers: ReadonlyMap<string, number>,
): FindingAcross {
  return {
    findingId: row.findingId,
    retrospectiveId: row.retrospectiveId,
    recordId: row.recordId,
    fingerprint: row.fingerprint,
    evidencePaths: evidencePathsOf(row.evidence),
    targetHead: builds?.targetHead ?? null,
    typeId: row.typeId,
    changeRequestId: row.changeRequestId,
    crNumber: numbers.get(row.changeRequestId) ?? null,
    customerId: row.customerId,
    repositoryId: row.repositoryId,
    createdAt: row.createdAt.toISOString(),
    rogoShas: builds?.rogoShas ?? [],
    category: row.category,
    target: row.target,
    severity: row.severity,
    step: row.step,
    key: row.key,
    title: row.title,
    suggestion: row.suggestion === null ? null : oneLine(row.suggestion, ACROSS_SUGGESTION_MAX),
    evidenceCount: row.evidence.length,
    decision: row.decision,
    fixedIn: row.fixedIn,
    scopeDecision: row.scopeDecision,
    scopeFixedIn: row.scopeFixedIn,
    scopeFixedAt: row.scopeFixedAt?.toISOString() ?? null,
    workItemRef: row.workItemRef,
    scopeWorkItemRef: row.scopeWorkItemRef,
    seenInCrs: row.seenInCrs,
    raisedAfterFix: raised,
  };
}

const ACROSS_EVIDENCE_PATHS = 10;

// The paths a finding's evidence names, in order, each once, at most ACROSS_EVIDENCE_PATHS.
function evidencePathsOf(evidence: readonly unknown[]): string[] {
  const paths: string[] = [];
  for (const item of evidence) {
    if (typeof item !== 'object' || item === null) continue;
    const path = (item as { path?: unknown }).path;
    if (typeof path !== 'string' || path === '' || paths.includes(path)) continue;
    paths.push(path);
    if (paths.length === ACROSS_EVIDENCE_PATHS) break;
  }
  return paths;
}

const FILING_GRACE_MS = 2 * 60_000;
const PRIMER_FINDINGS = 40;

export function triggerFor(type: RunRetrospectiveType, crStatus: string): RetrospectiveTrigger {
  if (crStatus === 'completed') return type.runs.completed;
  if (crStatus === 'failed') return type.runs.failed;
  if (crStatus === 'cancelled') return type.runs.cancelled;
  return 'manual';
}

export function stateOf(
  retrospective: Pick<Retrospective, 'analysisId' | 'failure'>,
  analysis: Pick<Analysis, 'state'> | null,
): RetrospectiveState {
  if (retrospective.failure !== null) return 'failed';
  if (retrospective.analysisId === null) return 'queued';
  if (analysis === null) return 'failed';
  if (analysis.state === 'queued' || analysis.state === 'running') return 'running';
  return analysis.state === 'answered' ? 'finished' : 'failed';
}

export class RunRetrospectiveService {
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly deps: RunRetrospectiveDeps) {
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
  }

  // ── starting ──

  // A retrospective a person or a System asked for: on the CR's final record or, for an
  // unfinished CR, a snapshot taken now. Started at once.
  async request(
    changeRequestId: string,
    typeId: string,
    requestedBy: Requester,
    trigger: 'offered' | 'manual',
    note?: string,
  ): Promise<Retrospective> {
    const type = this.typeOrThrow(typeId);
    const cr = await this.crOrThrow(changeRequestId);
    if (trigger === 'offered' && triggerFor(type, cr.status) !== 'offered') {
      throw new RetrospectiveRefusedError(
        'NOT_OFFERED',
        `${type.title} is not offered on a ${cr.status} change request; run it by hand`,
      );
    }
    const record = await this.recordOf(changeRequestId, 'now', cr.customerId);
    if (record === null) {
      throw new RetrospectiveRefusedError(
        'NO_RECORD',
        'this change request has no run record (it started before the recording cutoff)',
      );
    }
    const created = await this.deps.store.create({
      id: this.newId(),
      changeRequestId,
      customerId: cr.customerId,
      repositoryId: cr.repositoryId,
      recordId: record.recordId,
      typeId,
      trigger,
      requestedBy,
      note: note?.trim() === '' ? null : (note ?? null),
      onSnapshot: record.kind === 'snapshot',
    });
    if (created === null)
      throw new Error('a retrospective run by hand is never refused as a repeat');
    return (await this.start(created)) ?? created;
  }

  // A caller's run of a type on a CR of its customer. On a
  // completed CR whose type runs by itself, the automatic retrospective of its final record —
  // queued now if the seal's consumer has not yet — rather than a second one; otherwise one run by
  // hand, requested by the caller. A failed or cancelled CR's offer stays a person's.
  async runFor(
    changeRequestId: string,
    typeId: string,
    requester: Requester,
    customerId: string,
    note?: string,
  ): Promise<{ retrospective: Retrospective; created: boolean }> {
    const type = this.typeOrThrow(typeId);
    const cr = await this.crOrThrow(changeRequestId);
    if (cr.customerId !== customerId) {
      throw new RetrospectiveRefusedError(
        'OUTSIDE_CUSTOMER',
        'the change request is another customer’s',
      );
    }
    const automaticServes = cr.status === 'completed' && type.runs.completed === 'auto';
    if (automaticServes && (note ?? '') === '') {
      const record = await this.recordOf(changeRequestId, 'latest', cr.customerId);
      if (record?.kind === 'final') {
        await this.queueAutomatic(record.recordId);
        const ofCr = await this.deps.store.ofChangeRequest(changeRequestId);
        const automatic = ofCr.find(
          (r) => r.typeId === typeId && r.trigger === 'auto' && r.recordId === record.recordId,
        );
        if (automatic !== undefined) return { retrospective: automatic, created: false };
      }
    }
    const retrospective = await this.request(changeRequestId, typeId, requester, 'manual', note);
    return { retrospective, created: true };
  }

  // The automatic types of a completed CR's final record, queued for the reconciler, which runs
  // them one at a time. A record sealed before `retrospectives_since`, a snapshot, or a CR that
  // did not complete queues nothing. Safe to repeat: one automatic retrospective per record and
  // type.
  async queueAutomatic(recordId: string): Promise<number> {
    let ref: RecordRef | undefined;
    try {
      const scope = await this.deps.analysis.resolveScope(
        { recordIds: [recordId] },
        { kind: 'service', name: RETROSPECTIVES_SERVICE },
      );
      [ref] = scope.records;
    } catch (error) {
      if (error instanceof ScopeUnresolvedError) return 0;
      throw error;
    }
    if (ref?.kind !== 'final' || ref.crStatus !== 'completed') return 0;
    const cutoff = await this.deps.store.retrospectivesSince();
    if (ref.createdAt.getTime() < cutoff.getTime()) return 0;
    let queued = 0;
    for (const type of this.deps.types.all()) {
      if (type.runs.completed !== 'auto') continue;
      const created = await this.deps.store.create({
        id: this.newId(),
        changeRequestId: ref.changeRequestId,
        customerId: ref.customerId,
        repositoryId: ref.repositoryId,
        recordId: ref.recordId,
        typeId: type.id,
        trigger: 'auto',
        requestedBy: { kind: 'service', id: RETROSPECTIVES_SERVICE },
        note: null,
        onSnapshot: false,
      });
      if (created !== null) queued += 1;
    }
    if (queued > 0) {
      this.deps.logger.info(
        { recordId, changeRequestId: ref.changeRequestId, queued },
        'run_retrospective.queued',
      );
    }
    return queued;
  }

  // Runs the type's checks, then asks its kind, and links both to the retrospective. A
  // retrospective that cannot reach an analysis is failed; one that already has one is left.
  async start(retrospective: Retrospective): Promise<Retrospective | null> {
    const type = this.deps.types.get(retrospective.typeId);
    if (type === null) {
      await this.deps.store.fail(retrospective.id, `no retrospective type ${retrospective.typeId}`);
      return this.deps.store.get(retrospective.id);
    }
    const asker = serviceAsker(retrospective.customerId);
    const scope = { recordIds: [retrospective.recordId] };
    try {
      const checks = await this.runChecks(type, scope, asker);
      const analysis = await this.deps.analysis.ask(scope, questionOf(type, retrospective), asker, {
        kind: type.kind.id,
        primer: checks.primer,
      });
      await this.deps.store.link(retrospective.id, {
        checksAnalysisId: checks.analysisId,
        analysisId: analysis.id,
      });
    } catch (error) {
      const message = errorMessage(error);
      this.deps.logger.warn(
        { retrospectiveId: retrospective.id, err: error },
        'run_retrospective.start_failed',
      );
      await this.deps.store.fail(retrospective.id, `not started: ${message}`);
    }
    return this.deps.store.get(retrospective.id);
  }

  // The checks run first: their outcomes and findings go into the primer. A check set that cannot
  // run (none registered) leaves the model to read the record alone, and says so.
  private async runChecks(
    type: RunRetrospectiveType,
    scope: { recordIds: string[] },
    asker: Asker,
  ): Promise<{ analysisId: string | null; primer: string }> {
    const named = typeof type.checks === 'string' ? type.checks : type.checks.join(', ');
    try {
      const checks = await this.deps.analysis.runChecks(scope, type.checks, asker);
      const findings = await this.deps.analysis.findingsOf(checks.id);
      return { analysisId: checks.id, primer: primerOf(type, named, checks, findings) };
    } catch (error) {
      if (error instanceof ScopeUnresolvedError) throw error;
      const message = errorMessage(error);
      this.deps.logger.warn(
        { typeId: type.id, checks: named, err: error },
        'run_retrospective.checks_unavailable',
      );
      return {
        analysisId: null,
        primer: `${type.title} — ${type.purpose}\nThe rule checks (${named}) could not run: ${message}. Read the record yourself.`,
      };
    }
  }

  // ── follow-up questions ──

  // A person's question, told in the retrospective's conversation: everyone on the CR shares it,
  // and its answer streams to the page. A closed conversation is replaced by a new one primed
  // with the retrospective and every earlier follow-up, bots' included.
  async followUp(
    retrospectiveId: string,
    question: string,
    person: { sub: string },
  ): Promise<FollowUpRef> {
    const { retrospective, view } = await this.finishedOrThrow(retrospectiveId);
    const asker: Asker = {
      kind: 'person',
      sub: person.sub,
      customerId: retrospective.customerId ?? '',
    };
    const open = await this.openConversationOf(retrospective);
    let conversationId = open;
    let told: Analysis | null = null;
    if (conversationId !== null) {
      told = await this.deps.analysis
        .tell(conversationId, question, asker)
        .catch((error: unknown) => {
          if (codeOf(error) === 'CLOSED' || codeOf(error) === 'NOT_FOUND') return null;
          throw error;
        });
    }
    if (told === null) {
      const conversation = await this.deps.analysis.openConversation(
        { recordIds: [retrospective.recordId] },
        asker,
        { primer: this.primerFor(retrospective, view) },
      );
      conversationId = conversation.id;
      told = await this.deps.analysis.tell(conversation.id, question, asker);
    }
    const followUp = await this.deps.store.addFollowUp({
      retrospectiveId,
      analysisId: told.id,
      conversationId,
      askedBy: { kind: 'person', id: person.sub },
    });
    const conversation =
      conversationId === null ? null : await this.deps.analysis.conversation(conversationId);
    return {
      retrospectiveId,
      seq: followUp.seq,
      analysisId: told.id,
      conversationId,
      sessionKey: conversation?.sessionKey ?? null,
    };
  }

  // A bot's question: an `ask` of `run_question@1`, gated like any, with the same primer. A bot
  // cannot use sockets (rule.systems-default-deny), so it reads the answer by polling the analysis.
  async ask(
    retrospectiveId: string,
    question: string,
    system: { systemId: string; customerId: string },
  ): Promise<FollowUpRef> {
    const { retrospective, view } = await this.finishedOrThrow(retrospectiveId);
    if (retrospective.customerId !== system.customerId) {
      throw new RetrospectiveRefusedError(
        'OUTSIDE_CUSTOMER',
        'the retrospective is another customer’s',
      );
    }
    const analysis = await this.deps.analysis.ask(
      { recordIds: [retrospective.recordId] },
      question,
      { kind: 'system', systemId: system.systemId, customerId: system.customerId },
      { kind: RUN_QUESTION_KIND, primer: this.primerFor(retrospective, view) },
    );
    const followUp = await this.deps.store.addFollowUp({
      retrospectiveId,
      analysisId: analysis.id,
      conversationId: null,
      askedBy: { kind: 'system', id: system.systemId },
    });
    return {
      retrospectiveId,
      seq: followUp.seq,
      analysisId: analysis.id,
      conversationId: null,
      sessionKey: null,
    };
  }

  private async finishedOrThrow(
    retrospectiveId: string,
  ): Promise<{ retrospective: Retrospective; view: RetrospectiveView }> {
    const retrospective = await this.deps.store.get(retrospectiveId);
    if (retrospective === null) {
      throw new RetrospectiveRefusedError('NOT_FOUND', `no retrospective ${retrospectiveId}`);
    }
    const view = await this.view(retrospective);
    if (view.state !== 'finished') {
      throw new RetrospectiveRefusedError(
        'NOT_FINISHED',
        `the retrospective is ${view.state}; ask once it has finished`,
      );
    }
    return { retrospective, view };
  }

  // The conversation people last asked in, while it is open.
  private async openConversationOf(retrospective: Retrospective): Promise<string | null> {
    const followUps = await this.deps.store.followUps(retrospective.id);
    const last = followUps.findLast((f) => f.conversationId !== null);
    if (last?.conversationId == null) return null;
    const conversation = await this.deps.analysis.conversation(last.conversationId);
    return conversation?.state === 'open' ? conversation.id : null;
  }

  // What every follow-up is told besides its question: the type's purpose, the synopsis, the
  // findings and every earlier follow-up with its answer.
  private primerFor(retrospective: Retrospective, view: RetrospectiveView): string {
    const type = this.deps.types.get(retrospective.typeId);
    const purpose = type === null ? '' : ` — ${type.purpose}`;
    const findings = view.findings.map((f) => {
      const step = f.step === null ? '' : ` [${f.step}]`;
      return `- ${f.title}${step} (${f.severity}, ${f.target}, key ${f.key ?? '-'}): ${f.suggestion ?? ''}`;
    });
    const earlier = view.followUps.flatMap((f) => {
      const answer = f.answer ?? `(${f.state})`;
      return [
        `Q${String(f.seq)} (${f.askedBy.kind}): ${f.question ?? ''}`,
        `A${String(f.seq)}: ${answer}`,
      ];
    });
    return [
      `This is a follow-up question in a ${type?.title ?? retrospective.typeId} retrospective of this run${purpose}`,
      '',
      'Its synopsis:',
      view.synopsis ?? '(none)',
      '',
      ...(findings.length === 0 ? ['It found nothing.'] : ['Its findings:', ...findings]),
      ...(earlier.length === 0
        ? []
        : ['', 'Earlier follow-up questions and their answers:', ...earlier]),
    ].join('\n');
  }

  // ── the page ──

  async page(changeRequestId: string): Promise<RetrospectivesPage> {
    const cr = await this.crOrThrow(changeRequestId);
    const retrospectives = await this.deps.store.ofChangeRequest(changeRequestId);
    const views: RetrospectiveView[] = [];
    for (const retrospective of retrospectives) views.push(await this.view(retrospective));
    const types = this.deps.types.all().map((t) => ({
      id: t.id,
      title: t.title,
      purpose: t.purpose,
      trigger: triggerFor(t, cr.status),
    }));
    const ran = new Set(retrospectives.map((r) => r.typeId));
    const record = await this.recordOf(changeRequestId, 'latest', cr.customerId);
    return {
      changeRequestId,
      crStatus: cr.status,
      record: record?.kind ?? 'none',
      types,
      offer: types.filter((t) => t.trigger === 'offered' && !ran.has(t.id)).map((t) => t.id),
      retrospectives: views,
    };
  }

  // One retrospective as the page and the bots read it.
  async view(retrospective: Retrospective): Promise<RetrospectiveView> {
    const analysis =
      retrospective.analysisId === null
        ? null
        : await this.deps.analysis.answerOf(retrospective.analysisId);
    const state = stateOf(retrospective, analysis);
    const type = this.deps.types.get(retrospective.typeId);
    const rows = await this.deps.store.findingRows(retrospective.id);
    const proposals = await this.deps.store.proposalsOf(retrospective.id);
    const systemIds = proposals.flatMap((p) =>
      p.proposer.kind === 'system' ? [p.proposer.id] : [],
    );
    const names =
      (await this.deps.systemNames?.([...new Set(systemIds)])) ?? new Map<string, string>();
    const namedProposals: FindingProposalView[] = proposals.map((proposal) => ({
      ...proposal,
      proposer:
        proposal.proposer.kind === 'system'
          ? { ...proposal.proposer, name: names.get(proposal.proposer.id) ?? proposal.proposer.id }
          : proposal.proposer,
    }));
    const followUps = await this.deps.store.followUps(retrospective.id);
    const rogoKnown = rows.some((r) => r.target.startsWith('rogo_'))
      ? (await this.deps.rogoRepository?.()) != null
      : false;
    // The run's start only when a finding's scope was decided `fixed`: a page with no fix reads
    // no record.
    const firstAttemptAt = rows.some((r) => r.scopeFixedAt !== null)
      ? await this.firstAttemptOf(retrospective)
      : null;
    return {
      id: retrospective.id,
      typeId: retrospective.typeId,
      title: type?.title ?? retrospective.typeId,
      trigger: retrospective.trigger,
      requestedBy: retrospective.requestedBy,
      note: retrospective.note,
      onSnapshot: retrospective.onSnapshot,
      recordId: retrospective.recordId,
      state,
      synopsis: state === 'finished' ? (analysis?.answerText ?? null) : null,
      failure:
        retrospective.failure ??
        (state === 'failed' ? (analysis?.error ?? 'the analysis is gone') : null),
      cost: analysis === null ? null : costOf(analysis),
      analysisId: retrospective.analysisId,
      checksAnalysisId: retrospective.checksAnalysisId,
      createdAt: retrospective.createdAt,
      endedAt: analysis?.endedAt ?? null,
      findings: rows.map((row) => ({
        ...row,
        proposalsList: namedProposals.filter((p) => p.findingId === row.findingId),
        filing: this.filingOf(row),
        canAccept: row.target.startsWith('target_') || rogoKnown,
        raisedAfterFix: raisedAfterFix(firstAttemptAt, row.scopeFixedAt),
      })),
      followUps: await this.followUpViews(followUps),
    };
  }

  // The Rogo builds the retrospective's run ran on, oldest first (_plans/retro-findings-tool.md,
  // 3.2): read through the Run Analysis Service as the retrospective's customer. `retro_read`
  // carries them; the page does not, so a page load reads no record for them.
  async rogoShasOf(retrospective: Retrospective): Promise<string[]> {
    const builds = await this.deps.analysis.rogoShasOf(
      retrospective.recordId,
      serviceAsker(retrospective.customerId),
    );
    return builds?.rogoShas ?? [];
  }

  async get(retrospectiveId: string): Promise<Retrospective | null> {
    return this.deps.store.get(retrospectiveId);
  }

  // The bots' feed: a customer's changes after the cursor, each with its CR.
  async changes(input: {
    customerId: string;
    after: number;
    limit: number;
    settledBefore: Date;
  }): Promise<(Change & { changeRequestId: string | null })[]> {
    const rows = await this.deps.store.changes(input);
    const crOf = new Map<string, string | null>();
    for (const row of rows) {
      if (crOf.has(row.retrospectiveId)) continue;
      const retrospective = await this.deps.store.get(row.retrospectiveId);
      crOf.set(row.retrospectiveId, retrospective?.changeRequestId ?? null);
    }
    return rows.map((row) => ({ ...row, changeRequestId: crOf.get(row.retrospectiveId) ?? null }));
  }

  // ── every finding across retrospectives (_plans/retro-findings-tool.md, 4.3) ──

  // One short row per finding in the window, newest first, with each run's Rogo SHAs and its CR's
  // number; no evidence bodies (`retro_read` is the drill-down). The store applies every filter
  // but whether a fix held: an `open` read leaves out a finding whose scope was decided `fixed`
  // unless its run started after the fix, and reads on until `limit` rows are found or
  // ACROSS_SCAN_MAX findings were looked at (`truncated`).
  async findingsAcross(filter: FindingsAcrossFilter): Promise<FindingsAcrossPage> {
    const builds = new Map<string, Promise<RunBuilds | null>>();
    const buildsOf = (row: AcrossFindingRow) => {
      let read = builds.get(row.retrospectiveId);
      if (read === undefined) {
        read = this.deps.analysis.rogoShasOf(row.recordId, serviceAsker(row.customerId));
        builds.set(row.retrospectiveId, read);
      }
      return read;
    };
    const kept: { row: AcrossFindingRow; builds: RunBuilds | null; raised: boolean }[] = [];
    let after = filter.after;
    let scanned = 0;
    let more = true;
    while (kept.length < filter.limit && more && scanned < ACROSS_SCAN_MAX) {
      const page = await this.deps.store.findingsAcross({
        ...filter,
        ...(after !== undefined && { after }),
        limit: filter.limit,
      });
      more = page.length === filter.limit;
      for (const [at, row] of page.entries()) {
        scanned += 1;
        after = row.cursor;
        const read = await buildsOf(row);
        const raised = raisedAfterFix(read?.firstAttemptAt ?? null, row.scopeFixedAt);
        if (filter.open && row.scopeDecision === 'fixed' && !raised) continue;
        kept.push({ row, builds: read, raised });
        if (kept.length === filter.limit) {
          more ||= at < page.length - 1;
          break;
        }
      }
    }
    const numbers = await this.crNumbersOf(kept.map((k) => k.row.changeRequestId));
    return {
      rows: kept.map(({ row, builds: read, raised }) => acrossRowOf(row, read, raised, numbers)),
      next: more && after !== undefined ? after : null,
      truncated: more && kept.length < filter.limit,
    };
  }

  // How many retrospectives of these types ran after a moment in a scope (the store's count): what
  // tells a finding that stopped from one nobody looked for since (top-improvements-tool 4.2).
  async retrospectiveCount(input: RetrospectiveCountInput): Promise<number> {
    return this.deps.store.retrospectiveCount(input);
  }

  // Each CR's number, from one `summaries` call; a CR that is gone has none.
  private async crNumbersOf(ids: readonly string[]): Promise<Map<string, number>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const summaries = await this.deps.crs.summaries(unique, ROGO);
    return new Map(summaries.map((s) => [s.id, s.number]));
  }

  private filingOf(row: FindingRow): Filing {
    if (row.acceptedDecisionId === null) return null;
    if (row.workItemId !== null) return row.workItemFiled === true ? 'filed' : 'linked';
    // A filing that failed says so at once, never "filing" (failures-always-visible 2.6).
    if (row.filingError !== null) return 'did_not_finish';
    // From the accept itself: a later `fixed` does not restart the grace.
    const decided = row.acceptedAt?.getTime() ?? 0;
    return this.now().getTime() - decided > FILING_GRACE_MS ? 'did_not_finish' : 'pending';
  }

  // When the retrospective's run started (its first attempt), read through the Run Analysis
  // Service as the retrospective's customer; null when the record is gone or says nothing.
  private async firstAttemptOf(retrospective: Retrospective): Promise<Date | null> {
    const builds = await this.deps.analysis.rogoShasOf(
      retrospective.recordId,
      serviceAsker(retrospective.customerId),
    );
    return builds?.firstAttemptAt ?? null;
  }

  private async followUpViews(followUps: readonly FollowUp[]): Promise<FollowUpView[]> {
    const views: FollowUpView[] = [];
    for (const f of followUps) {
      const analysis = await this.deps.analysis.answerOf(f.analysisId);
      views.push({
        seq: f.seq,
        askedBy: f.askedBy,
        analysisId: f.analysisId,
        conversationId: f.conversationId,
        question: analysis?.question ?? null,
        state: analysis?.state ?? 'missing',
        answer: analysis?.answerText ?? null,
        citationsChecked: f.conversationId === null,
        error: analysis?.error ?? null,
        createdAt: f.createdAt,
        endedAt: analysis?.endedAt ?? null,
      });
    }
    return views;
  }

  // ── helpers ──

  private typeOrThrow(typeId: string): RunRetrospectiveType {
    const type = this.deps.types.get(typeId);
    if (type === null) {
      throw new RetrospectiveRefusedError('UNKNOWN_TYPE', `no retrospective type ${typeId}`);
    }
    return type;
  }

  private async crOrThrow(
    changeRequestId: string,
  ): Promise<{ status: string; repositoryId: string; customerId: string | null }> {
    const [summary] = await this.deps.crs.summaries([changeRequestId], ROGO);
    if (summary === undefined) {
      throw new RetrospectiveRefusedError('NOT_FOUND', `no change request ${changeRequestId}`);
    }
    return {
      status: summary.status,
      repositoryId: summary.repositoryId,
      customerId: await this.deps.customerOfRepository(summary.repositoryId),
    };
  }

  // The record a retrospective reads: `now` takes a snapshot of an unfinished CR; `latest` never
  // does. Null when there is none.
  private async recordOf(
    changeRequestId: string,
    as: 'now' | 'latest',
    customerId: string | null,
  ): Promise<RecordRef | null> {
    try {
      const scope = await this.deps.analysis.resolveScope(
        { crIds: [changeRequestId], as },
        serviceAsker(customerId),
      );
      return scope.records.at(0) ?? null;
    } catch (error) {
      if (error instanceof ScopeUnresolvedError) return null;
      throw error;
    }
  }
}

// A refusal's code, whatever raised it (a conversation's `CLOSED`).
function codeOf(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : null;
}

// The analysis runs as this service, inside the CR's customer (run-retrospective-service 2.2).
export function serviceAsker(customerId: string | null): Asker {
  return {
    kind: 'service',
    name: RETROSPECTIVES_SERVICE,
    ...(customerId !== null && { customerId }),
  };
}

function questionOf(type: RunRetrospectiveType, retrospective: Retrospective): string {
  const snapshot = retrospective.onSnapshot
    ? '\n\nThe change request had not finished: this record is a snapshot of it as of when it was asked.'
    : '';
  const note =
    retrospective.note === null ? '' : `\n\nThe person who ran it adds: ${retrospective.note}`;
  return `${type.question}${snapshot}${note}`;
}

function primerOf(
  type: RunRetrospectiveType,
  named: string,
  checks: Analysis,
  findings: readonly Finding[],
): string {
  const listed = andMore(
    findings.map((f) => {
      const step = f.step === undefined ? '' : ` [${f.step}]`;
      return `- ${f.checkOrKind}${step} (${f.severity}, ${f.target}): ${f.title}`;
    }),
    PRIMER_FINDINGS,
    // The `… and N more` line says where the rest are.
  ).map((line, at) => (at < PRIMER_FINDINGS ? line : `${line} (run_findings lists them)`));
  return [
    `${type.title} — ${type.purpose}`,
    '',
    `The rule checks (${named}) ran first: ${checks.answerText ?? 'no summary'}.`,
    ...(listed.length === 0 ? ['They found nothing.'] : ['What they found:', ...listed]),
  ].join('\n');
}

function costOf(analysis: Analysis): RetrospectiveCost {
  return {
    costUsd: analysis.costUsd,
    tokensInput: analysis.tokensInput,
    tokensOutput: analysis.tokensOutput,
    durationMs: analysis.durationMs,
    model: analysis.model,
    harness: analysis.harness,
    ...withUsage(analysis),
  };
}

// The tokens and split of an analysis's one model run, derived on read through the one split rule
// (`dm-18-cr18-analysis-usage-route-and-cache`) — nothing is stored on the retrospective. Its route
// is the auth mode it recorded; an analysis from before that has none falls back to the link/model
// inference, its cache unknown. Nothing when the analysis recorded no usage at all: never 0 tokens
// or $0 for a run not counted.
function withUsage(analysis: Analysis): { usage?: UsageSummary } {
  if (
    analysis.tokensInput === null &&
    analysis.tokensOutput === null &&
    analysis.costUsd === null
  ) {
    return {};
  }
  const cost = sessionCostOf(
    {
      authMode: analysis.authMode,
      hasSubscriptionLink: analysis.subscriptionLink !== null,
      provider: null,
      model: analysis.model,
      apiCostUsd: analysis.costUsd,
      tokensInput: analysis.tokensInput ?? 0,
      tokensOutput: analysis.tokensOutput ?? 0,
      tokensCachedInput: analysis.tokensCachedInput,
    },
    [],
  );
  const running = analysis.state === 'queued' || analysis.state === 'running';
  return { usage: usageSummaryOf([cost], running) };
}

let _service: RunRetrospectiveService | undefined;

export function registerRunRetrospectiveService(service: RunRetrospectiveService): void {
  _service = service;
}

export function getRunRetrospectiveService(): RunRetrospectiveService {
  if (!_service) {
    throw new Error('RunRetrospectiveService not wired. Call wireApiPorts() first.');
  }
  return _service;
}

export function resetRunRetrospectiveService(): void {
  _service = undefined;
}
