// WorkflowHistorySource on Temporal (_plans/cr-retro/run-analysis-service.md, 4.3): the history of
// one run of the CR workflow, read only once Temporal describes that run as closed. Encoded as the
// replay fixtures are (`history-fixture.ts`), so a record's history replays like a fixture.
//
// A CR's workflow has one id and one run per generation (_plans/one-redo-always-available.md 1.8):
// each redo starts the next under the same id, its memo naming its generation and the run it
// replaced (`restartOf`). The run is the one the caller names by id, else the one of its
// generation, found by walking back from the latest run through `restartOf` — so a run sealed
// after a redo already started the next one still gets its own history.

import { type Client, type WorkflowHandle, WorkflowNotFoundError } from '@temporalio/client';
import {
  GENERATION_MEMO_KEY,
  generationOf,
  RESTART_OF_MEMO_KEY,
} from '../../../../change-requests/core/domain/workflow-generation.js';
import { workflowIdFor } from '../../../../change-requests/core/domain/workflow-id.js';
import { encodeHistoryFixture } from '../../../../change-requests/infrastructure/temporal/history-fixture.js';
import type {
  HistoryRun,
  WorkflowHistory,
  WorkflowHistorySource,
} from '../../../core/run-record/ports/WorkflowHistorySource.port.js';

// The most runs walked back from the latest: far more generations than a CR is ever redone.
const MAX_RUNS_WALKED = 100;

interface DescribedRun {
  runId: string;
  running: boolean;
  // The memo's generation; a first run carries none (0).
  generation: number;
  restartOf: string | null;
}

type Found = { run: DescribedRun } | { notStarted: true } | { gone: string };

export class TemporalHistorySource implements WorkflowHistorySource {
  constructor(private readonly client: () => Promise<Client>) {}

  async history(changeRequestId: string, run: HistoryRun): Promise<WorkflowHistory> {
    const workflowId = workflowIdFor(changeRequestId);
    try {
      const client = await this.client();
      const found = await this.runOf(client, workflowId, run);
      if ('gone' in found) return { state: 'gone', reason: found.gone };
      if ('notStarted' in found) return { state: 'open', notStarted: true };
      if (found.run.running) return { state: 'open' };
      const history = await client.workflow.getHandle(workflowId, found.run.runId).fetchHistory();
      return { state: 'closed', json: Buffer.from(encodeHistoryFixture(history).text, 'utf8') };
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) {
        return { state: 'gone', reason: 'not found: past Temporal retention, or never started' };
      }
      throw error;
    }
  }

  // The run named by id, else the run of the generation.
  private async runOf(client: Client, workflowId: string, run: HistoryRun): Promise<Found> {
    if (typeof run.runId === 'string' && run.runId !== '') {
      return { run: await describe(client.workflow.getHandle(workflowId, run.runId)) };
    }
    let at = await describe(client.workflow.getHandle(workflowId));
    for (let walked = 0; walked < MAX_RUNS_WALKED; walked += 1) {
      if (at.generation === run.generation) return { run: at };
      // The latest run is of an earlier generation: the named one has not started yet.
      if (at.generation < run.generation) return { notStarted: true };
      if (at.restartOf === null) {
        return {
          gone: `no run of generation ${String(run.generation)}: run ${at.runId} (generation ${String(at.generation)}) names none it replaced`,
        };
      }
      at = await describe(client.workflow.getHandle(workflowId, at.restartOf));
    }
    return {
      gone: `no run of generation ${String(run.generation)} within ${String(MAX_RUNS_WALKED)} runs`,
    };
  }
}

async function describe(handle: WorkflowHandle): Promise<DescribedRun> {
  const described = await handle.describe();
  const memo = new Map(Object.entries(described.memo ?? {}));
  const restartOf = memo.get(RESTART_OF_MEMO_KEY);
  return {
    runId: described.runId,
    running: described.status.name === 'RUNNING',
    generation: generationOf(memo.get(GENERATION_MEMO_KEY)) ?? 0,
    restartOf: typeof restartOf === 'string' && restartOf !== '' ? restartOf : null,
  };
}
