// `run_analysis.answered` (_plans/cr-retro/improvement-bot.md, 2.1): an analysis a System asked
// is announced when it ends, so the bot's hook says the answer is there and it polls no more.
// Every end goes through `AnalysisStore.end` — the rules' at once, a model's from the analyst in
// the worker, a given-up one from the workflow — so the announcement wraps the store, in both
// processes. Only the end that moved the analysis announces; a failed publish is logged, never the
// analysis's failure. An analysis of no change request (a scope that resolved none) is not
// announced: every event names one.

import type { Logger } from 'pino';

import type {
  RunAnalysisAnsweredData,
  WorkflowEvent,
} from '../../../change-requests/core/domain/workflow.js';
import type { AnalysisStore } from './ports/AnalysisStore.port.js';

export function announcingSystemAnswers(
  store: AnalysisStore,
  events: { publish(event: WorkflowEvent): Promise<void> },
  logger: Logger,
): AnalysisStore {
  const announce = async (analysisId: string): Promise<void> => {
    const analysis = await store.get(analysisId);
    if (analysis?.asker.kind !== 'system' || analysis.changeRequestId === null) return;
    if (analysis.state === 'queued' || analysis.state === 'running') return;
    const data: RunAnalysisAnsweredData = {
      analysisId,
      systemId: analysis.asker.systemId,
      customerId: analysis.asker.customerId,
      state: analysis.state,
      kind: analysis.kind,
    };
    await events.publish({
      type: 'run_analysis.answered',
      correlationId: `run-analysis:${analysisId}`,
      changeRequestId: analysis.changeRequestId,
      occurredAt: (analysis.endedAt ?? new Date()).toISOString(),
      eventId: `run-analysis:${analysisId}`,
      data: { ...data },
    });
  };
  return {
    create: (analysis) => store.create(analysis),
    markRunning: (analysisId) => store.markRunning(analysisId),
    get: (analysisId) => store.get(analysisId),
    list: (filter) => store.list(filter),
    async end(analysisId, end) {
      const ended = await store.end(analysisId, end);
      if (ended) {
        await announce(analysisId).catch((error: unknown) => {
          logger.warn({ analysisId, err: error }, 'run_analysis.answered.unannounced');
        });
      }
      return ended;
    },
  };
}
