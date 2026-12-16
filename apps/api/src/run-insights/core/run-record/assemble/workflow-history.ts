// Part `workflow_history`: the history of the CR workflow's run the record is of (its generation's,
// _plans/one-redo-always-available.md 1.8), read once Temporal describes that run as closed, well
// inside its 24-hour retention. A snapshot takes no history: an open
// workflow's is still being written.

import { blobPart } from '../domain/part.js';
import type { WorkflowHistorySource } from '../ports/WorkflowHistorySource.port.js';
import { type Assembled, type CrAssembler, type CrInput, expectedGap, gap } from './assembler.js';

export const WORKFLOW_HISTORY_KIND = 'workflow_history';

export function workflowHistoryAssembler(source: WorkflowHistorySource): CrAssembler {
  return {
    kind: WORKFLOW_HISTORY_KIND,
    async assemble({ changeRequestId, kind, run }: CrInput): Promise<Assembled> {
      const role = WORKFLOW_HISTORY_KIND;
      // The record's own run's history, never a later generation's.
      const history = await source.history(changeRequestId, {
        generation: run.generation,
        runId: run.runId,
      });
      if (history.state === 'closed') {
        return { parts: [{ role, part: blobPart(WORKFLOW_HISTORY_KIND, history.json) }], gaps: [] };
      }
      if (history.state === 'gone') {
        return { parts: [], gaps: [gap(role, WORKFLOW_HISTORY_KIND, 'gone', history.reason)] };
      }
      if (kind === 'snapshot') {
        return { parts: [], gaps: [expectedGap(role, WORKFLOW_HISTORY_KIND, 'still_running')] };
      }
      if (history.notStarted === true) {
        return {
          parts: [],
          gaps: [gap(role, WORKFLOW_HISTORY_KIND, 'not_started')],
          notReady: `the run of generation ${String(run.generation)} has not started`,
        };
      }
      return {
        parts: [],
        gaps: [gap(role, WORKFLOW_HISTORY_KIND, 'still_open')],
        notReady: 'the workflow is not closed yet',
      };
    },
  };
}
