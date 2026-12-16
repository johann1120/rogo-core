// The model analyst (_plans/cr-retro/run-analysis-service.md, 6.5): runs one queued analysis on
// the agent assigned to `run_analysis` — read-only checkouts of the record's code, a feature's
// headless run on the agent's subscription chain with an `analysis` lease, the kind's contract
// through the engine — and stores the answer and its findings. Called by the
// `runModelAnalysisFn` activity; "no slot free" is thrown back for the workflow to retry with
// backoff, anything else ends the analysis failed.

import { randomUUID } from 'node:crypto';

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import type { HeadlessRunCaps } from '../../../../agent-execution/core/domain/agent.js';

import { featureOwner } from '../../../../change-requests/core/domain/run-owner.js';
import type { IArtifactPersister } from '../../../../change-requests/core/ports/ArtifactPersister.port.js';
import type { DocumentSink } from '../../../../change-requests/core/ports/DocumentSink.port.js';
import type {
  FeatureHeadlessRuns,
  FeatureRunUsage,
} from '../../../../change-requests/core/ports/FeatureHeadlessRuns.port.js';
import type { IStepCommentService } from '../../../../change-requests/core/ports/StepCommentService.port.js';
import {
  createEngine,
  type EngineOutcome,
} from '../../../../change-requests/core/structured-contract/index.js';
import { SubscriptionsUnavailableError } from '../../../../models/core/domain/subscriptions/errors.js';
import type { IAuditEmitter } from '../../../../platform/core/ports/AuditEmitter.port.js';
import { withRunContext } from '../../../../run-context.js';
import type { StoredRecord } from '../../run-record/domain/records.js';
import type { Analysis } from '../domain/analysis.js';
import { findingFingerprint } from '../domain/finding.js';
import {
  type AnalysisRunParameters,
  analysisContractOf,
  CHECK_ANSWER,
  SUBMIT_ANALYSIS,
} from '../kinds/contract.js';
import { type AnalysisKind, type AnalysisKindRegistry, readsCode } from '../kinds/kind.js';
import type { AnalysisStore } from '../ports/AnalysisStore.port.js';
import type { FindingStore } from '../ports/FindingStore.port.js';
import type { RunCheckouts } from '../ports/RunCheckouts.port.js';
import { checkoutPlansOf } from './checkout-plans.js';
import type { RunAnalysisReads } from './reads.js';
import { DEFAULT_READ_BUDGET } from './record-tools.js';

export const RUN_ANALYSIS_FEATURE = 'run-analysis';
export const RUN_ANALYSIS_ACTIVITY = 'run_analysis';

// No subscription had an `analysis` lease free for the whole wait: the workflow tries again
// later. Named for the Temporal retry policy.
export class AnalysisSlotBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnalysisSlotBusyError';
  }
}

export interface ModelAnalystDeps {
  analyses: AnalysisStore;
  findings: FindingStore;
  reads: RunAnalysisReads;
  checkouts: RunCheckouts;
  kinds: AnalysisKindRegistry;
  featureRuns: () => FeatureHeadlessRuns;
  // The agent assigned to `run_analysis` for a repository (the global default without one).
  agentFor: (repositoryId: string | null) => Promise<string | null>;
  engine: () => {
    persister: IArtifactPersister;
    comments: IStepCommentService;
    audit: IAuditEmitter;
  };
  // Rogo's own source, for a kind that reads it (`code.rogo`): the running build's (the answer
  // says so).
  rogoSource: string | null;
  readBudget?: number;
  logger: Logger;
}

export type ModelAnalysisOutcome = 'answered' | 'failed' | 'skipped';

// How one run takes its slot and when it is stopped: the workflow's run waits the gate's default
// and runs to its own timeout; a step's question (`ask_about_runs`) asks once and is cut off.
export interface AnalystRunOptions {
  caps?: HeadlessRunCaps;
  slotWaitMs?: number;
  signal?: AbortSignal;
}

export class ModelAnalyst {
  constructor(private readonly deps: ModelAnalystDeps) {}

  async run(analysisId: string, options: AnalystRunOptions = {}): Promise<ModelAnalysisOutcome> {
    const analysis = await this.deps.analyses.get(analysisId);
    if (analysis === null || (analysis.state !== 'queued' && analysis.state !== 'running')) {
      return 'skipped';
    }
    if (analysis.state === 'queued') await this.deps.analyses.markRunning(analysisId);
    // The analysis of one CR's runs runs in that CR's frame: its lines name the CR (run-logging
    // 12.1). An analysis across CRs names none.
    const ids =
      analysis.changeRequestId === null ? {} : { changeRequestId: analysis.changeRequestId };
    return withRunContext(ids, () => this.runIn(analysis, options));
  }

  private async runIn(
    analysis: Analysis,
    options: AnalystRunOptions,
  ): Promise<ModelAnalysisOutcome> {
    const analysisId = analysis.id;
    const started = Date.now();
    try {
      return await this.answer(analysis, started, options);
    } catch (error) {
      if (error instanceof SubscriptionsUnavailableError && error.why === 'all_busy') {
        throw new AnalysisSlotBusyError(error.message);
      }
      // The row keeps the message; the line keeps the error, its stack and cause chain.
      this.deps.logger.warn(
        { analysisId, recordIds: analysis.recordIds, err: error },
        'run_analysis.failed',
      );
      await this.fail(analysisId, errorMessage(error), started);
      return 'failed';
    } finally {
      await this.deps.checkouts.release(analysisId).catch((error: unknown) => {
        this.deps.logger.warn({ analysisId, err: error }, 'run_analysis.checkouts.unreleased');
      });
    }
  }

  // Ends an analysis the workflow gave up on.
  async fail(analysisId: string, error: string, started?: number): Promise<void> {
    await this.deps.analyses.end(analysisId, {
      state: 'failed',
      error,
      ...(started !== undefined && { usage: { durationMs: Date.now() - started } }),
    });
  }

  private async answer(
    analysis: Analysis,
    started: number,
    options: AnalystRunOptions,
  ): Promise<ModelAnalysisOutcome> {
    const kind = this.deps.kinds.get(analysis.kind ?? '');
    const records = await this.recordsOf(analysis);
    const first = records.at(0);
    if (first === undefined) throw new Error('the analysis names no record that exists');
    // An analysis with no owner (`ask(..., { owner: 'none' })`, an operator's read across
    // customers): the global `run_analysis` agent, no repository's settings, and the first
    // record's customer only as the account the run's sessions are filed and priced under
    // (top-improvements-tool 2.5) — never as a reader.
    const ownerless = isOwnerless(analysis);
    const customerId = analysis.customerId ?? first.customerId;
    if (customerId === null) throw new Error('the analysis belongs to no customer');
    const repositoryId = ownerless ? null : first.repositoryId;
    const prepared = await this.deps.checkouts.prepare(
      analysis.id,
      await checkoutPlansOf(this.deps.reads.reader, kind.code, first),
    );
    const agentId = await this.deps.agentFor(repositoryId);
    if (agentId === null) throw new Error(`no agent is assigned to ${RUN_ANALYSIS_ACTIVITY}`);

    const owner = featureOwner(RUN_ANALYSIS_FEATURE, analysis.id, customerId);
    const readOnlyDirs =
      kind.code.rogo && this.deps.rogoSource !== null ? [this.deps.rogoSource] : [];
    const workspace = { cwd: prepared.root, readOnlyDirs };
    const question = analysis.question ?? '';
    const contextToolNames = this.deps.kinds.contextTools.toolNames(kind.contextTools ?? []);
    const headless = await this.deps.featureRuns().open({
      owner,
      repositoryId,
      ...(options.caps !== undefined && { caps: options.caps }),
      agentId,
      workspace,
      systemPrompt: systemPromptOf(
        kind,
        prepared.dirs.map((d) => ({ name: d.name, problem: d.problem })),
        readOnlyDirs,
        contextToolNames,
      ),
      prompt: firstMessageOf(analysis, records),
      correlationId: `run-analysis:${analysis.id}`,
      nullScenario: 'minimal',
      subscription: {
        leaseKind: 'analysis',
        lookOnlyCopy: this.deps.checkouts.lookOnlyCopy(analysis.id),
        ...(options.slotWaitMs !== undefined && { slotWaitMs: options.slotWaitMs }),
      },
      ...(options.signal !== undefined && { signal: options.signal }),
    });
    const parameters: AnalysisRunParameters = {
      analysisId: analysis.id,
      asker: analysis.asker,
      recordIds: analysis.recordIds,
      question,
      readBudget: this.deps.readBudget ?? DEFAULT_READ_BUDGET,
    };
    const outcome: EngineOutcome = await createEngine(this.deps.engine()).runActivity(
      {
        contract: analysisContractOf(kind, this.deps.kinds.contextTools),
        activityRole: 'analyst',
      },
      headless.host,
      {
        owner,
        workspace,
        documents: memorySink(),
        stepKey: `run-analysis/${analysis.id}`,
        activityType: RUN_ANALYSIS_ACTIVITY,
        agentId,
        today: new Date().toISOString().slice(0, 10),
        stepParameters: { ...parameters },
        priorOutputs: {},
      },
    );
    await headless.finish(
      outcome.delivered ? { delivered: true } : { delivered: false, message: outcome.message },
    );
    const usage = usageOf(headless.usage(), started);
    if (!outcome.delivered) {
      await this.deps.analyses.end(analysis.id, { state: 'failed', error: outcome.message, usage });
      return 'failed';
    }
    const payload = kind.schema.parse(outcome.output.payload);
    const answer = kind.answerOf(payload);
    await this.deps.findings.add(
      (kind.findingsOf?.(payload) ?? []).map((draft) => ({
        id: randomUUID(),
        analysisId: analysis.id,
        recordId: first.id,
        source: 'model' as const,
        checkOrKind: kind.id,
        category: draft.category,
        target: draft.target,
        severity: draft.severity,
        title: draft.title,
        ...(draft.suggestion !== undefined && { suggestion: draft.suggestion }),
        ...(draft.step !== undefined && { step: draft.step }),
        ...(draft.key !== undefined && { key: draft.key }),
        fingerprint: findingFingerprint(kind.id, draft),
        evidence: draft.evidence,
      })),
    );
    await this.deps.analyses.end(analysis.id, {
      state: 'answered',
      answerText: answer.text,
      answer: answer.answer,
      evidence: answer.citations,
      usage,
    });
    return 'answered';
  }

  private async recordsOf(analysis: Analysis): Promise<StoredRecord[]> {
    const records: StoredRecord[] = [];
    for (const id of analysis.recordIds) {
      const record = await this.deps.reads.reader.record(id);
      if (record !== null) records.push(record);
    }
    return records;
  }
}

function usageOf(usage: FeatureRunUsage | null, started: number) {
  return {
    durationMs: Date.now() - started,
    ...(usage !== null && {
      model: usage.model,
      harness: usage.harness,
      tokensInput: usage.tokensInput,
      tokensOutput: usage.tokensOutput,
      costUsd: usage.costUsd,
      subscriptionLink: usage.subscription,
      // The route and the cache, so the retrospective splits this analysis's cost by how it
      // actually ran (tokens-and-cost-everywhere 5.2).
      authMode: usage.authMode,
      tokensCachedInput: usage.tokensCachedInput,
    }),
  };
}

// The engine's draft, kept in memory for the one run: an analysis writes no documents.
function memorySink(): DocumentSink {
  let draft: Record<string, unknown> | null = null;
  return {
    writeArtifact: (artifact) =>
      Promise.reject(
        new Error(`a run analysis writes no documents (asked to write ${artifact.relativePath})`),
      ),
    readDraft: () => Promise.resolve(draft),
    mergeDraft: (patch) => {
      draft = { ...draft, ...patch };
      return Promise.resolve();
    },
  };
}

// An analysis no customer owns: an operator's read across customers, asked by a service with no
// customer (`RunAnalysisService.ask(..., { owner: 'none' })`).
export function isOwnerless(analysis: Pick<Analysis, 'customerId' | 'asker'>): boolean {
  return (
    analysis.customerId === null &&
    analysis.asker.kind === 'service' &&
    analysis.asker.customerId === undefined
  );
}

export function systemPromptOf(
  kind: Pick<AnalysisKind, 'title' | 'instructions' | 'tools' | 'code'>,
  dirs: readonly { name: string; problem: string | null }[],
  readOnlyDirs: readonly string[],
  contextToolNames: readonly string[] = [],
): string {
  const code =
    dirs.length === 0
      ? noCheckoutLine(kind, readOnlyDirs)
      : dirs
          .map((d) =>
            d.problem === null
              ? `\`${d.name}/\` is the target repository at the run's last head, read-only.`
              : `\`${d.name}/\` could not be checked out (${d.problem}); use run_diff for its commits.`,
          )
          .join('\n');
  const rogo =
    readOnlyDirs.length === 0
      ? ''
      : `\nRogo's own source is at ${readOnlyDirs.join(', ')}: the RUNNING build, which may differ from the one that ran the attempts (their Rogo SHA is on each attempt). Say so when it matters.`;
  return [
    `You are Rogo's run analyst: ${kind.title}.`,
    kind.instructions,
    '',
    toolsLine(kind, contextToolNames),
    code + rogo,
    '',
    `When you have the answer, check it with ${CHECK_ANSWER} (nothing is saved), then call ${SUBMIT_ANALYSIS} once with it and its citations.`,
  ].join('\n');
}

// What the prompt says when there is no target checkout: a kind that reads only Rogo's source
// reads the running build; one that reads none, or whose Rogo source is not there, reads no code.
function noCheckoutLine(kind: Pick<AnalysisKind, 'code'>, readOnlyDirs: readonly string[]): string {
  if (kind.code.target) {
    return 'There is no checkout of the code for this question; read the record only.';
  }
  if (kind.code.rogo) {
    return readOnlyDirs.length === 0
      ? "There is no target repository checkout for this question, and Rogo's own source is not available here: there is no code to read; read the record only."
      : "There is no target repository checkout for this question: the code you read is Rogo's own source, the running build.";
  }
  return 'There is no checkout of the code for this question; read the record only.';
}

// The tools this kind's run is handed, by name (model-step-tools 10.5): its record tools, its
// context tools, the dry run and the code reads only where it reads code — never a tool the run
// does not have.
export function toolsLine(
  kind: Pick<AnalysisKind, 'tools' | 'code'>,
  contextToolNames: readonly string[] = [],
): string {
  const record = `you read the run record through the run_record tools (${kind.tools.join(', ')})`;
  const context =
    contextToolNames.length === 0
      ? ''
      : `, what is open and what changed since through its context tools (${contextToolNames.join(', ')})`;
  return readsCode(kind.code)
    ? `You change nothing: ${record}${context} and the code with Read, Grep and Glob.`
    : `You change nothing: ${record}${context}; this question reads no code.`;
}

function firstMessageOf(analysis: Analysis, records: readonly StoredRecord[]): string {
  const scope = records
    .map(
      (r) =>
        `- record ${r.id}: CR-${String(r.crNumber)} (${r.kind}, ${r.crStatus ?? 'unknown status'}, as of ${r.asOf.toISOString()})`,
    )
    .join('\n');
  return [
    `The question: ${analysis.question ?? '(none)'}`,
    ...(analysis.primer === null ? [] : ['', analysis.primer]),
    '',
    'The run records it is about:',
    scope,
  ].join('\n');
}

let _analyst: ModelAnalyst | undefined;

export function registerModelAnalyst(analyst: ModelAnalyst): void {
  _analyst = analyst;
}

export function getModelAnalyst(): ModelAnalyst {
  if (!_analyst) throw new Error('ModelAnalyst not wired. Call wireSharedPorts() first.');
  return _analyst;
}

export function resetModelAnalyst(): void {
  _analyst = undefined;
}
