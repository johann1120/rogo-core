import type {
  CrEvidenceRef,
  CrProgressGate,
  CrProgressState,
  CrProgressStep,
  CrStateInput,
} from '@rogo/api-schemas';
import type { WorkflowStepRow } from '../domain/workflow.js';
import { CrStateInvariantError } from './assert.js';
import { pendingStep } from './create.js';
import { overrideCorrectionReview } from './design-correction-progress.js';
import { answersFinding } from './input.js';
import { type CrPipeline, pipelineOf } from './pipeline.js';
import { mutateCrState } from './transition.js';

export type CrClearOperation =
  | { kind: 'resume'; inputId: string }
  | { kind: 'grant_rounds'; inputId: string }
  | { kind: 'decide_finding'; inputId: string }
  | { kind: 'override'; inputId: string }
  | { kind: 'pause'; inputId: string; at: string }
  | { kind: 'unpause'; inputId: string }
  | { kind: 'redo'; targetStepKey: string; inputId?: string }
  | {
      kind: 'recover_restart';
      targetStepKey: string;
      reservedGeneration: number;
      crSteps?: readonly WorkflowStepRow[];
    }
  | {
      kind: 'terminal';
      outcome: 'completed' | 'failed' | 'cancelled';
      at: string;
      evidenceRefs?: CrEvidenceRef[];
      retiredParkRef?: CrEvidenceRef | null;
    };

export interface CrClearingEffects {
  invalidatedStepKeys: string[];
  clearAnchorsFor: string[];
  clearInterventionsFor: string[];
  supersededPhaseIds: string[];
  resetPhaseIds: string[];
}
export interface CrClearingResult {
  state: CrProgressState;
  effects: CrClearingEffects;
}

function noEffects(): CrClearingEffects {
  return {
    invalidatedStepKeys: [],
    clearAnchorsFor: [],
    clearInterventionsFor: [],
    supersededPhaseIds: [],
    resetPhaseIds: [],
  };
}
function fail(message: string): never {
  throw new CrStateInvariantError(message);
}

function assertClearingInput(
  state: CrProgressState,
  input: CrStateInput,
  kind: CrClearOperation['kind'],
): void {
  const parkSpecific = kind !== 'pause' && kind !== 'unpause';
  if (
    input.generation !== state.generation ||
    (parkSpecific && input.parkId !== (state.park?.id ?? null))
  )
    fail('clearing input no longer answers current state');
}

// The one way out of a terminal state: a failed or cancelled one restarted (redone) into its next
// generation. A completed one never leaves: its work has landed.
function restartsEnded(state: CrProgressState, operation: CrClearOperation): boolean {
  return (
    operation.kind === 'recover_restart' &&
    state.lifecycle.kind === 'terminal' &&
    (state.lifecycle.outcome === 'failed' || state.lifecycle.outcome === 'cancelled')
  );
}

export function clearFor(
  state: CrProgressState,
  operation: CrClearOperation,
  pipeline?: CrPipeline,
): CrClearingResult {
  if (operation.kind === 'terminal') return terminate(state, operation);
  if (state.lifecycle.kind === 'terminal' && !restartsEnded(state, operation))
    fail('terminal state cannot release work');
  if (operation.kind === 'redo' || operation.kind === 'recover_restart')
    return clearSuffix(state, operation, pipeline ?? pipelineOf(state));
  const input =
    state.inputs.find((entry) => entry.id === operation.inputId) ??
    fail('clearing input was not accepted');
  assertClearingInput(state, input, operation.kind);
  if (operation.kind === 'pause' || operation.kind === 'unpause') {
    // Admission already fenced this CR-wide intent. A concurrent human verdict may retire
    // its park before the scheduler reaches the cooperative control boundary.
    if (input.kind !== operation.kind) fail('pause control kind differs from its accepted input');
    return {
      state: mutateCrState(state, (candidate) => {
        if (operation.kind === 'pause') candidate.control.pausedSince ??= operation.at;
        else candidate.control.pausedSince = null;
        candidate.control.paused = operation.kind === 'pause';
        candidate.inputs = candidate.inputs.filter((entry) => entry.id !== input.id);
      }),
      effects: noEffects(),
    };
  }
  const park = state.park ?? fail('clearing requires a park');
  if (operation.kind === 'resume') {
    if (park.kind === 'exhausted') fail('exhausted gate requires an explicit grant or override');
    if (
      ![
        'resume',
        'verdict',
        'ask_answer',
        'carry_on',
        'stop_release',
        'preview_available',
      ].includes(input.kind)
    )
      fail('input cannot resume this park');
    if (!park.allowedInputs.includes(input.kind)) fail('park does not allow this release');
  } else if (input.kind !== operation.kind)
    fail('clearing control kind differs from its accepted input');
  const next = mutateCrState(state, (candidate) => {
    const gate = new Map(Object.entries(candidate.gates)).get(park.stepKey);
    if (input.kind === 'decide_finding') {
      if (gate === undefined || !answersFinding(candidate, input))
        fail('decision no longer answers this finding');
      const { findingId, deliveryRecordId, decision, reason } = input;
      gate.findingDecision = { findingId, deliveryRecordId, decision, reason };
    }
    if (input.kind === 'grant_rounds') {
      grantGate(candidate, gate, park, input);
    }
    if (input.kind === 'override') {
      if (gate === undefined) {
        if (park.kind !== 'closer') fail('override has no review gate or closer');
        const step =
          new Map(Object.entries(candidate.steps)).get(park.stepKey) ?? fail('closer has no step');
        step.status = 'success';
        step.overrideRef = input.reasonRef;
      } else {
        overrideCorrectionReview(candidate, park.stepKey, input.source);
        gate.outcome = 'overridden';
        gate.overrideRef = input.source;
        gate.at = 'done';
        gate.exhaustedBudget = null;
        gate.exhaustedResumeAt = null;
        candidate.position.gateAt = gate.at;
      }
    }
    if (input.kind === 'carry_on') {
      candidate.control.paused = false;
      candidate.control.pausedSince = null;
    }
    if (input.kind === 'stop_release') {
      candidate.control.stop.passed = true;
      candidate.control.stop.releaseRef = input.source;
    }
    candidate.park = null;
    candidate.inputs = candidate.inputs.filter((entry) => entry.id !== input.id);
  });
  return { state: next, effects: noEffects() };
}

function grantGate(
  state: CrProgressState,
  gate: CrProgressGate | undefined,
  park: NonNullable<CrProgressState['park']>,
  input: Extract<CrStateInput, { kind: 'grant_rounds' }>,
): void {
  if (
    park.kind !== 'exhausted' ||
    gate === undefined ||
    input.budget !== (park.exhaustedBudget ?? 'review')
  )
    fail('grant does not answer the exhausted budget');
  const allowance =
    (input.budget === 'review' ? gate.roundAllowance : gate.checkAllowance) + input.rounds;
  if (!Number.isSafeInteger(allowance) || allowance < 1)
    fail('grant allowance exceeds the safe integer bound');
  if (input.budget === 'review') gate.roundAllowance = allowance;
  else gate.checkAllowance = allowance;
  const resumeAt = gate.exhaustedResumeAt;
  if (resumeAt === undefined || resumeAt === null)
    fail('exhausted gate has no explicit resume stage');
  gate.outcome = 'open';
  gate.at = resumeAt;
  gate.exhaustedBudget = null;
  gate.exhaustedResumeAt = null;
  state.position.gateAt = resumeAt;
}

function resetStep(step: CrProgressStep): CrProgressStep {
  return {
    stepIndex: step.stepIndex,
    kind: step.kind,
    statusOnEntry: step.statusOnEntry,
    activityType: step.activityType,
    status: 'pending',
    cycle: 0,
  };
}

// A forward target explicitly bypasses unfinished work. Keep its evidence and counters;
// only the target suffix is invalidated. The enclosing phase owner still has work to finish.
function skipBypassedSteps(
  state: CrProgressState,
  pipeline: CrPipeline,
  targetIndex: number,
): void {
  const currentKey = state.position.phaseStepKey ?? state.position.crStepKey;
  const currentIndex = pipeline.steps.findIndex((entry) => entry.key === currentKey);
  if (targetIndex <= currentIndex) return;
  const owner = pipeline.steps.at(targetIndex)?.crStepKey;
  const steps = new Map(Object.entries(state.steps));
  for (const entry of pipeline.steps.slice(Math.max(0, currentIndex), targetIndex)) {
    const step = steps.get(entry.key);
    if (entry.key !== owner && step !== undefined && step.status !== 'success')
      step.status = 'skipped';
  }
}

function clearSuffix(
  state: CrProgressState,
  operation: Extract<CrClearOperation, { kind: 'redo' | 'recover_restart' }>,
  pipeline: CrPipeline,
): CrClearingResult {
  const targetIndex = pipeline.steps.findIndex((entry) => entry.key === operation.targetStepKey);
  if (targetIndex === -1) fail('clearing target is not in frozen pipeline order');
  const target =
    pipeline.steps.at(targetIndex) ?? fail('clearing target is not in frozen pipeline order');
  const keys = pipeline.steps.slice(targetIndex).map((entry) => entry.key);
  const invalidated = new Set(keys);
  if (new Set(pipeline.steps.map((entry) => entry.key)).size !== pipeline.steps.length)
    fail('pipeline repeats a step identity');
  if (Object.keys(state.steps).some((key) => !pipeline.steps.some((entry) => entry.key === key)))
    fail('pipeline omits state steps');
  if (operation.kind === 'redo' && operation.inputId !== undefined) {
    const input = state.inputs.find((entry) => entry.id === operation.inputId);
    if (input?.kind !== 'redo' || input.targetStepKey !== target.key)
      fail('redo does not match its accepted request');
  }
  if (operation.kind === 'recover_restart' && operation.reservedGeneration !== state.generation + 1)
    fail('recovery must use the next reserved generation');
  const affectedPhases = new Set(
    pipeline.steps
      .slice(targetIndex)
      .flatMap((entry) => (entry.phaseId === null ? [] : [entry.phaseId])),
  );
  const supersedesPhases = target.phaseId === null && affectedPhases.size > 0;
  const effects: CrClearingEffects = {
    invalidatedStepKeys: keys,
    clearAnchorsFor: keys,
    clearInterventionsFor: keys,
    supersededPhaseIds: supersedesPhases ? [...affectedPhases] : [],
    resetPhaseIds: [...affectedPhases],
  };
  const next = mutateCrState(
    state,
    (candidate) => {
      skipBypassedSteps(candidate, pipeline, targetIndex);
      resetSuffixCollections(
        candidate,
        invalidated,
        affectedPhases,
        supersedesPhases,
        operation.kind === 'redo' ? operation.inputId : undefined,
      );
      if (operation.kind === 'recover_restart' && operation.crSteps !== undefined)
        rebuildCrSuffix(candidate, invalidated, target, operation.crSteps);
      const targetStep =
        new Map(Object.entries(candidate.steps)).get(target.key) ??
        fail('clearing target has no step metadata');
      const crStep =
        new Map(Object.entries(candidate.steps)).get(target.crStepKey) ??
        fail('clearing target has no CR owner');
      // The scheduler enters phase steps through their CR child. Reopening a completed
      // descendant must make that owner runnable while preserving the surviving prefix.
      if (target.phaseId !== null) crStep.status = 'pending';
      candidate.position = {
        crStepKey: target.crStepKey,
        crStepIndex: crStep.stepIndex,
        phaseId: target.phaseId,
        phaseIndex:
          target.phaseId === null
            ? -1
            : candidate.phases.findIndex((phase) => phase.id === target.phaseId),
        phaseStepKey: target.phaseId === null ? null : target.key,
        phaseStepIndex: target.phaseId === null ? -1 : targetStep.stepIndex,
        activityType: targetStep.activityType,
        cycle: 0,
        gateAt: null,
      };
      candidate.park = null;
      const stopIndex = pipeline.steps.findIndex(
        (entry) => entry.key === (pipeline.stopStepKey ?? candidate.control.stop.at),
      );
      if (stopIndex > targetIndex || (stopIndex === targetIndex && !candidate.control.stop.passed))
        candidate.control.stop = {
          at: pipeline.stopStepKey ?? candidate.control.stop.at,
          passed: false,
          epoch: candidate.control.stop.epoch + 1,
          releaseRef: null,
        };
      candidate.delivery = { pr: null, closeRecordRef: null, mergeRecordRef: null };
      if (operation.kind === 'recover_restart') {
        candidate.generation = operation.reservedGeneration;
        candidate.executionEpoch = 0;
        candidate.inputs = [];
        candidate.lifecycle = { kind: 'active' };
      }
    },
    {
      invalidatedStepKeys: keys,
      ...(operation.kind === 'recover_restart'
        ? { generationReserved: operation.reservedGeneration }
        : {}),
    },
  );
  return { state: next, effects };
}

function rebuildCrSuffix(
  candidate: CrProgressState,
  invalidated: ReadonlySet<string>,
  target: CrPipeline['steps'][number],
  rows: readonly WorkflowStepRow[],
): void {
  if (target.phaseId !== null) return;
  const from = rows.findIndex((row) => `cr/${row.id}` === target.key);
  if (from === -1) fail('clearing target is not in the definition the next run starts on');
  const kept = Object.entries(candidate.steps).filter(
    ([key]) => !key.startsWith('cr/') || !invalidated.has(key),
  );
  const rebuilt = rows
    .slice(from)
    .map((row): [string, CrProgressStep] => [`cr/${row.id}`, pendingStep(row)]);
  if (rebuilt.some(([key]) => kept.some(([held]) => held === key)))
    fail('the definition repeats a step the restart keeps');
  candidate.steps = Object.fromEntries([...kept, ...rebuilt]);
}

function terminate(
  state: CrProgressState,
  operation: Extract<CrClearOperation, { kind: 'terminal' }>,
): CrClearingResult {
  if (state.lifecycle.kind === 'terminal') {
    if (state.lifecycle.outcome !== operation.outcome) fail('terminal outcome cannot change');
    return { state, effects: noEffects() };
  }
  if (state.park !== null && operation.retiredParkRef == null)
    fail('terminal transition must retain its park evidence');
  return {
    state: mutateCrState(state, (candidate) => {
      candidate.lifecycle = {
        kind: 'terminal',
        outcome: operation.outcome,
        at: operation.at,
        evidenceRefs: operation.evidenceRefs ?? [],
        retiredParkRef: operation.retiredParkRef ?? null,
      };
      for (const step of Object.values(candidate.steps)) delete step.activeExecutions;
      candidate.park = null;
      candidate.inputs = [];
      candidate.control.paused = false;
      candidate.control.pausedSince = null;
    }),
    effects: noEffects(),
  };
}

function resetSuffixCollections(
  candidate: CrProgressState,
  invalidated: ReadonlySet<string>,
  affectedPhases: ReadonlySet<string>,
  supersedesPhases: boolean,
  consumedInputId: string | undefined,
): void {
  if (candidate.designCorrection !== undefined)
    candidate.designCorrectionHistoryRef ??= candidate.designCorrection.ref;
  delete candidate.designCorrection;
  for (const step of Object.values(candidate.steps)) delete step.incomingCorrection;
  candidate.steps = Object.fromEntries(
    Object.entries(candidate.steps)
      .filter(([key]) => !supersedesPhases || !invalidated.has(key) || !key.startsWith('phase:'))
      .map(([key, before]) => [key, invalidated.has(key) ? resetStep(before) : before]),
  );
  candidate.gates = Object.fromEntries(
    Object.entries(candidate.gates).filter(([key]) => !invalidated.has(key)),
  );
  candidate.counters = Object.fromEntries(
    Object.entries(candidate.counters).filter(([key]) => !invalidated.has(key)),
  );
  candidate.panels = Object.fromEntries(
    Object.entries(candidate.panels).filter(([, panel]) => !invalidated.has(panel.stepKey)),
  );
  candidate.inputs = candidate.inputs.filter(
    (input) => !invalidated.has(input.position.stepKey ?? '') && input.id !== consumedInputId,
  );
  if (supersedesPhases)
    candidate.phases = candidate.phases.filter((phase) => !affectedPhases.has(phase.id));
  else
    for (const phase of candidate.phases)
      if (affectedPhases.has(phase.id)) phase.status = 'pending';
}
