import { readCrStateView } from '../../pipeline/read-cr-state-view.js';
// The suggestion beside a park (_plans/jev/jev-pilots-implementation.md 4.4): the current park's
// `next_action` answer, its top options with their probabilities, the band of the top one, the
// answering model and the decision. `none` unless the change request is blocked and the row is the
// current park's, answered, and its purpose advises — so a park that is over, a row still
// `pending`, an abstention and a shadow purpose all show nothing.

import type { ParkSuggestion, ParkSuggestionOption } from '@rogo/api-schemas';
import { currentParkOf } from '../../../../shared/core/domain/problem.js';
import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import type { DefinitionSnapshot } from '../../domain/definition-snapshot.js';
import type { LastPark } from '../../domain/park.js';
import type { WorkflowStepRow } from '../../domain/workflow.js';
import { getChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import { getDecisionLog } from '../ports/DecisionLog.port.js';
import { bandOf, decidePurpose } from '../purposes.js';

import { ASK_REQUESTER, OVERRIDE, RESUME, redoStepOf, stepsAtLevel } from './actions.js';
import { NEXT_ACTION } from './questions.js';
import { parkSubject } from './subject.js';

// How many of `next_action`'s options are returned, most probable first.
const TOP_OPTIONS = 3;

const NONE: ParkSuggestion = { status: 'none' };

export async function parkSuggestionOf(cr: ChangeRequest): Promise<ParkSuggestion> {
  if (cr.status !== 'blocked') return NONE;
  const view = await readCrStateView(cr.id);
  const park = view === null ? null : currentParkOf(view);
  if (park?.eventId == null) return NONE;
  const row = await getDecisionLog().bySubject('park_triage', parkSubject(park.eventId));
  if (row?.outcome !== 'ok' || row.answers === null || row.model === null) return NONE;
  if (row.mode !== 'advise') return NONE;
  const answer = new Map(Object.entries(row.answers)).get(NEXT_ACTION);
  if (answer?.kind !== 'choice') return NONE;
  const recorded = await getChangeRequestService().readDefinition(cr.id);
  const definition = recorded === null ? null : { cr: recorded.cr, phase: recorded.phase };
  const options = Object.entries(answer.probabilities)
    .toSorted(([, a], [, b]) => b - a)
    .slice(0, TOP_OPTIONS)
    .map(([key, probability]) => optionOf(key, probability, park, definition));
  const top = options.at(0);
  if (top === undefined) return NONE;
  return {
    status: 'ready',
    decisionId: row.id,
    parkEventId: park.eventId,
    model: row.model,
    modelVersion: row.modelVersion,
    band: bandOf(decidePurpose('park_triage').bands, top.probability),
    options,
  };
}

function stepOf(step: WorkflowStepRow | undefined): ParkSuggestionOption['step'] {
  if (step === undefined) return null;
  switch (step.kind) {
    case 'activity': {
      return { kind: 'activity', activityType: step.activityType, label: null };
    }
    case 'gate_cycle': {
      return {
        kind: 'gate',
        activityType: step.config.producerActivityType,
        label: step.config.label ?? null,
      };
    }
    case 'child_workflow': {
      return { kind: 'phases', activityType: null, label: null };
    }
  }
}

function optionOf(
  key: string,
  probability: number,
  park: LastPark,
  definition: DefinitionSnapshot | null,
): ParkSuggestionOption {
  const base = { key, probability, stepIndex: null, phaseId: null, step: null };
  if (key === RESUME) return { ...base, action: 'resume' };
  if (key === OVERRIDE) return { ...base, action: 'override' };
  if (key === ASK_REQUESTER) return { ...base, action: 'ask_requester' };
  const stepIndex = redoStepOf(key);
  // `unknown`, and any key no option of this version has.
  if (stepIndex === null) return { ...base, action: 'unknown' };
  const steps = definition === null ? [] : stepsAtLevel(park, definition);
  return {
    ...base,
    action: 'redo',
    stepIndex,
    phaseId: park.phaseId,
    step: stepOf(steps.find((s) => s.stepIndex === stepIndex)),
  };
}
