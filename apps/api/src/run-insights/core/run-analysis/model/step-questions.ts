// A pipeline step's question about runs (_plans/cr-retro/run-analysis-service.md, 8.2), behind
// `ask_about_runs`: `run_question@1` run in the step's own process, asked as the step for the
// CR's customer, over records that already exist — the asking CR's final record or its newest
// snapshot, or its repository's newest final records; a step never takes a snapshot. It asks
// once for an `analysis` lease: with none free it answers "unavailable now" at once and stores
// the question `unavailable`. It is cut off after five minutes, under every harness's MCP tool
// timeout (Codex's is raised to six for Rogo's server).

import { randomUUID } from 'node:crypto';

import type { Logger } from 'pino';
import { Viewer } from '../../../../shared/core/domain/access-scope.js';
import type {
  FeatureRunQuestion,
  RunQuestions,
  StepRunAnswer,
  StepRunQuestion,
} from '../../ports/RunQuestions.port.js';
import type { RecordSummary } from '../../run-record/domain/records.js';
import type { RunRecordCatalog } from '../../run-record/ports/RunRecordCatalog.port.js';
import type { Asker } from '../domain/asker.js';
import { RUN_QUESTION_KIND } from '../kinds/run-question.js';
import type { AnalysisStore } from '../ports/AnalysisStore.port.js';
import { AnalysisSlotBusyError, type ModelAnalyst } from './model-analyst.js';

const ROGO = Viewer.rogo('run insights read the runs they analyse');

const ASK_CAP_MS = 5 * 60_000;
const REPOSITORY_RECORDS = 5;

export interface StepRunQuestionsDeps {
  analyses: AnalysisStore;
  catalog: RunRecordCatalog;
  analyst: () => ModelAnalyst;
  // The repository a CR belongs to, and the customer a repository belongs to; null for none.
  repositoryOf: (changeRequestId: string, viewer: Viewer) => Promise<string | null>;
  customerOf: (repositoryId: string) => Promise<string | null>;
  capMs?: number;
  newId?: () => string;
  logger: Logger;
}

export class StepRunQuestions implements RunQuestions {
  constructor(private readonly deps: StepRunQuestionsDeps) {}

  async ask(q: StepRunQuestion | FeatureRunQuestion): Promise<StepRunAnswer> {
    if ('feature' in q) {
      const { customerId } = q;
      const found = await this.deps.catalog.find({
        customerId,
        kind: 'final',
        limit: REPOSITORY_RECORDS,
      });
      if (found.length === 0) return refused('no change request here has a finished run yet');
      return await this.askOver(q.question, found, {
        kind: 'service',
        name: q.feature,
        customerId,
      });
    }
    const repositoryId = await this.deps.repositoryOf(q.changeRequestId, ROGO);
    if (repositoryId === null) return refused(`no change request ${q.changeRequestId}`);
    const customerId = await this.deps.customerOf(repositoryId);
    if (customerId === null) return refused('the change request belongs to no customer');
    const records = await this.recordsFor(q, customerId, repositoryId);
    if (records.length === 0) {
      return refused(
        q.scope === 'this_cr'
          ? 'this change request has no run record yet'
          : 'this repository has no finished run on record yet',
      );
    }
    return await this.askOver(q.question, records, {
      kind: 'step',
      activityRecordId: q.activityRecordId,
      customerId,
    });
  }

  private async askOver(
    question: string,
    records: readonly RecordSummary[],
    asker: Asker & { customerId: string },
  ): Promise<StepRunAnswer> {
    const { customerId } = asker;
    const recordIds = records.map((r) => r.id);
    const analysis = await this.deps.analyses.create({
      id: (this.deps.newId ?? randomUUID)(),
      asker,
      customerId,
      changeRequestId: records[0]?.changeRequestId ?? null,
      conversationId: null,
      scopeRequest: { recordIds },
      recordIds,
      analyst: 'model',
      checks: null,
      kind: RUN_QUESTION_KIND,
      question,
      state: 'queued',
    });
    return this.answer(analysis.id);
  }

  private async answer(analysisId: string): Promise<StepRunAnswer> {
    const capMs = this.deps.capMs ?? ASK_CAP_MS;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      stop.abort();
    }, capMs);
    try {
      const outcome = await this.deps
        .analyst()
        .run(analysisId, { slotWaitMs: 0, signal: stop.signal });
      const analysis = await this.deps.analyses.get(analysisId);
      if (outcome === 'answered' && analysis?.state === 'answered') {
        return {
          state: 'answered',
          analysisId,
          answer: analysis.answerText ?? '',
          citations: analysis.evidence ?? [],
        };
      }
      const reason = stop.signal.aborted
        ? `no answer within ${String(Math.round(capMs / 1000))} s`
        : (analysis?.error ?? 'the analysis did not answer');
      return { state: 'failed', analysisId, reason };
    } catch (error) {
      if (!(error instanceof AnalysisSlotBusyError)) throw error;
      const reason = 'no analysis slot is free';
      await this.deps.analyses.end(analysisId, { state: 'unavailable', error: reason });
      this.deps.logger.info({ analysisId }, 'run_analysis.step_question.unavailable');
      return { state: 'unavailable', analysisId, reason };
    } finally {
      clearTimeout(timer);
    }
  }

  // The records a step's question reads, all already made.
  private async recordsFor(
    q: StepRunQuestion,
    customerId: string,
    repositoryId: string,
  ): Promise<RecordSummary[]> {
    const { catalog } = this.deps;
    if (q.scope === 'repository') {
      return catalog.find({ customerId, repositoryId, kind: 'final', limit: REPOSITORY_RECORDS });
    }
    const own =
      (await catalog.finalOf(q.changeRequestId)) ??
      (await catalog.latestSnapshotOf(q.changeRequestId));
    return own?.customerId === customerId ? [own] : [];
  }
}

function refused(reason: string): StepRunAnswer {
  return { state: 'failed', analysisId: null, reason };
}
