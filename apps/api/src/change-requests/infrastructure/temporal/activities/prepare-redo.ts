// Prepares a redo, once (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a "Prepared
// once: `prepareRedo`"): the reset, the clean, the update from main, the phases superseded, the
// request applied — `core/pipeline/redo/prepare-redo.ts`, over the worker's ports. Called by
// `applyRedo` and the phase's own redo behind `wf.patched('redo-prepares')`.
//
// Repeat property (unbounded retry, Phase 5): idempotent — every part checks its own stamp on
// the request, so a retry after a crash does the rest and nothing twice.

import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import {
  type PrepareRedoDeps,
  type PrepareRedoResult,
  prepareRedo,
} from '../../../core/pipeline/redo/prepare-redo.js';
import type { RedoPhaseEffects } from '../../../core/ports/PhaseService.port.js';

import { withActivity } from './_correlation.js';

export interface PrepareRedoFnInput {
  correlationId: string;
  changeRequestId: string;
  // What the `redoFromStep` signal carried.
  stepIndex: number;
  phaseId: string | null;
  clearStepPrefixes: string[];
  phaseEffects?: RedoPhaseEffects;
}

export function makePrepareRedoFn(ports: {
  redoRequests: PrepareRedoDeps['requests'];
  sessionAnchors: Pick<WorkerPorts['sessionAnchors'], 'clearSteps'>;
  runInterventions: Pick<WorkerPorts['runInterventions'], 'clearSteps'>;
  git: PrepareRedoDeps['git'];
  phases: PrepareRedoDeps['phases'];
  changeRequests: PrepareRedoDeps['changeRequests'];
  repositories: PrepareRedoDeps['repositories'];
  activityRecords: PrepareRedoDeps['records'];
  // Absent keeps every record (a sim without run history).
  runHistory?: PrepareRedoDeps['runs'];
  crChanges: PrepareRedoDeps['crChanges'];
  crDocuments: PrepareRedoDeps['documents'];
}) {
  return function prepareRedoFn(input: PrepareRedoFnInput): Promise<PrepareRedoResult> {
    return withActivity(input.correlationId, async () => {
      // A Redo starts every seat over (_plans/mvp-rework/01-session-resume.md, Decision 3): the
      // change request's headless session anchors are cleared, each under its own lease, before
      // the reset. Idempotent: a retry finds them cleared already.
      await ports.sessionAnchors.clearSteps(input.changeRequestId, input.clearStepPrefixes);
      await ports.runInterventions.clearSteps(input.changeRequestId, input.clearStepPrefixes);
      return await prepareRedo(
        {
          changeRequestId: input.changeRequestId,
          stepIndex: input.stepIndex,
          phaseId: input.phaseId,
          ...(input.phaseEffects === undefined ? {} : { phaseEffects: input.phaseEffects }),
        },
        {
          requests: ports.redoRequests,
          git: ports.git,
          phases: ports.phases,
          changeRequests: ports.changeRequests,
          repositories: ports.repositories,
          records: ports.activityRecords,
          ...(ports.runHistory === undefined ? {} : { runs: ports.runHistory }),
          crChanges: ports.crChanges,
          documents: ports.crDocuments,
        },
      );
    });
  };
}
