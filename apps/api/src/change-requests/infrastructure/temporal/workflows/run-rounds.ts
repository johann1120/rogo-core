// Run and rounds (_plans/activity-data-model.md, Phase 2): which run this state is progress for,
// and how many cycles of work each workflow step began in it. Pure functions over `CrProgressState`; the
// workflow calls them inside the mutations it already makes, so no new command, no extra `seq`.
//
// A round opens exactly where a step's cycle moves up: a step's `cycle` only ever rises inside a
// run (`Math.max` at every writer — `enterStep`, the gate's `currentCycle` setter, `applyGate`'s
// hoist, a design correction's retained gate) and only a reset (a redo, a recovery, a design
// correction's rewind) puts it back to 0. So "the cycle rose" is the one signal: a first entry
// (0 → 1), a gate's next round (n → n + 1), the re-entry after a reset (0 → 1 again). A resume, an
// answer, a carry-on, a continue-as-new or a replay leaves the cycle where it was and opens nothing.
// A phase (`<impl>/phase-<n>`) has no cycle: its round opens when the phase turns `in_progress`
// (`startPhase`), which it does once per entry and again only after a redo put it back to pending.
//
// `rounds` is never reset by a redo; only a start-over (a new run, `seedRun`) empties it.

import {
  type CrProgressState,
  type CrRoundPath,
  crRoundPathSchema,
  phaseRoundStepKey,
} from '@rogo/api-schemas';
import type { RoundOpenedBy, RoundPathLevel } from '../../../core/domain/inputs/placement.js';
import type { CrWorkflowInput, ExecuteActivityInput } from '../../../core/domain/inputs.js';

function own<T>(entries: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  if (entries === undefined) return undefined;
  return Object.getOwnPropertyDescriptor(entries, key)?.value as T | undefined;
}

// A round path from its levels, or null when a level cannot be one (a step id with `/` or `~`):
// such a step simply gets no round, and its records are placed as a run from before Phase 2 is.
function pathOf(levels: readonly string[]): CrRoundPath | null {
  const parsed = crRoundPathSchema.safeParse(levels.join('/'));
  return parsed.success ? parsed.data : null;
}

// The implementation step: the CR step a phase and its steps nest under.
export function implementationStepId(definition: CrWorkflowInput['definition']): string | null {
  return definition.steps.find((row) => row.kind === 'child_workflow')?.id ?? null;
}

// A state step key's round path: `cr/<id>` → `<id>`; `phase:<phaseId>/<id>` →
// `<impl>/phase-<n>/<id>`, `n` the phase's NUMBER in `phases` (so a re-planned phase 1 is the
// same step). Null when the phase is not in `phases`.
export function roundPathOfStepKey(
  state: Pick<CrProgressState, 'phases'>,
  key: string,
  implStepId: string | null,
): CrRoundPath | null {
  if (key.startsWith('cr/')) return pathOf([key.slice(3)]);
  const match = /^phase:([^/]+)\/([^/]+)$/.exec(key);
  if (match === null || implStepId === null) return null;
  const phase = state.phases.find((candidate) => candidate.id === match[1]);
  if (phase === undefined) return null;
  return pathOf([implStepId, phaseRoundStepKey(phase.number), match[2] ?? '']);
}

function phasePath(implStepId: string | null, phaseNumber: number): CrRoundPath | null {
  return implStepId === null ? null : pathOf([implStepId, phaseRoundStepKey(phaseNumber)]);
}

function dropRedo(state: CrProgressState, path: CrRoundPath): void {
  if (state.roundRedos === undefined) return;
  Reflect.deleteProperty(state.roundRedos, path);
  if (Object.keys(state.roundRedos).length === 0) delete state.roundRedos;
}

function openRound(state: CrProgressState, path: CrRoundPath, sendBack: boolean): void {
  if (state.rounds === undefined) return;
  const round = (own(state.rounds, path) ?? 0) + 1;
  Reflect.set(state.rounds, path, round);
  // A first round and a send-back are not a redo's: an entry left from an earlier reset is spent.
  if (round === 1 || sendBack) dropRedo(state, path);
}

// The paths `after` reset relative to `before`: a step that had begun a cycle and is back at 0 (or
// gone — a superseded phase's steps), a phase that had started and is pending again (or gone).
// Read with `before`'s phase numbers, since a superseding redo drops the phases themselves.
function resetPaths(
  before: CrProgressState,
  after: CrProgressState,
  implStepId: string | null,
): CrRoundPath[] {
  const steps = Object.entries(before.steps).flatMap(([key, prior]) => {
    const now = own(after.steps, key);
    if (prior.cycle === 0 || (now !== undefined && now.cycle !== 0)) return [];
    return [roundPathOfStepKey(before, key, implStepId)];
  });
  const phases = before.phases.flatMap((prior) => {
    const now = after.phases.find((phase) => phase.id === prior.id);
    if (prior.status === 'pending' || (now !== undefined && now.status !== 'pending')) return [];
    return [phasePath(implStepId, prior.number)];
  });
  return [...steps, ...phases].filter((path): path is CrRoundPath => path !== null);
}

// Each path the reset put back remembers the redo's request for its next round, or — a reset
// without a request — forgets an older one.
function rememberReset(
  before: CrProgressState,
  after: CrProgressState,
  implStepId: string | null,
  redoRequestId: string | null,
): void {
  for (const path of resetPaths(before, after, implStepId)) {
    if (redoRequestId === null) {
      dropRedo(after, path);
      continue;
    }
    after.roundRedos ??= {};
    Reflect.set(after.roundRedos, path, { requestId: redoRequestId, generation: after.generation });
  }
}

// Brings `after.rounds` up to date with the transition `before` → `after`, in place: every step
// whose cycle rose opens its next round, every phase that turned `in_progress` opens its next. With
// `reset`, the transition is a redo (its request id) or a reset without one (a design
// correction's rewind, `null`): each path it reset remembers that request for its next round, or
// forgets an older one. A no-op on a state from before run history (`rounds` absent).
export function advanceRounds(
  before: CrProgressState,
  after: CrProgressState,
  implStepId: string | null,
  reset?: { redoRequestId: string | null },
): void {
  if (after.rounds === undefined) return;
  if (reset !== undefined) rememberReset(before, after, implStepId, reset.redoRequestId);
  for (const [key, step] of Object.entries(after.steps)) {
    if (step.cycle <= (own(before.steps, key)?.cycle ?? 0)) continue;
    const path = roundPathOfStepKey(after, key, implStepId);
    if (path !== null) openRound(after, path, step.cycle > 1);
  }
  for (const phase of after.phases) {
    const prior = before.phases.find((candidate) => candidate.id === phase.id);
    if (phase.status !== 'in_progress' || prior?.status === 'in_progress') continue;
    const path = phasePath(implStepId, phase.number);
    if (path !== null) openRound(after, path, false);
  }
}

// The seeded state's run (Phase 2.3). The input says which run this start is for (`input.run`,
// set by the start and the start-over, Phase 3); the seed says which run its progress was made in.
//
// - No `input.run` (a continue-as-new of a state written before run history, a start from before
//   Phase 3): the seed as is.
// - Seed in the same run (`input.run === seed.run`): a continue-as-new or a later-step recovery —
//   the run and every round carry on.
// - Input past the seed's run (`input.run > seed.run`): THE start-over signal. The seed is the old
//   run's state cleared from the first step; the new run starts with `run = input.run` and no
//   rounds. Exactly once: the new run's own state carries `run = input.run`, so its continue-as-new
//   (which hands the same input and its own state on) is the case above.
// - Input before the seed's run: refused — the start names a run the CR has already left.
// - A seed from before run history (no `seed.run`) with an `input.run`: it takes the run; its rounds
//   start empty only when nothing in it has begun (a start-over's cleared seed). A later-step
//   recovery of such a CR keeps `rounds` absent, so its records are placed by inference (Phase 3.4),
//   never numbered against rounds this state never counted.
export function seedRun(
  input: Pick<CrWorkflowInput, 'run'>,
  seed: CrProgressState,
): CrProgressState {
  if (input.run === undefined) return seed;
  const cleared =
    seed.phases.length === 0 && Object.values(seed.steps).every((step) => step.cycle === 0);
  if (seed.run === undefined) {
    seed.run = input.run;
    if (cleared) seed.rounds = {};
    return seed;
  }
  if (input.run === seed.run) return seed;
  if (input.run < seed.run || !cleared)
    throw new Error(
      `workflow seed run ${String(seed.run)} does not match its start's run ${String(input.run)}`,
    );
  seed.run = input.run;
  seed.rounds = {};
  delete seed.roundRedos;
  return seed;
}

// Why the round at `path` opened: a gate's cycle past 1 is a send-back; a round past the first at
// cycle 1 is a re-entry after a reset — a redo, with its request when the workflow applied it in
// this generation; else the first.
function openingOf(
  state: CrProgressState,
  path: CrRoundPath,
  cycle: number,
): { openedBy: RoundOpenedBy; redoRequestId?: string } {
  if (cycle > 1) return { openedBy: 'send_back' };
  if ((own(state.rounds, path) ?? 1) <= 1) return { openedBy: 'first' };
  const redo = own(state.roundRedos, path);
  return redo?.generation === state.generation
    ? { openedBy: 'redo', redoRequestId: redo.requestId }
    : { openedBy: 'redo' };
}

function stepLevel(
  state: CrProgressState,
  key: string,
  stepId: string,
  path: CrRoundPath,
  phase: { number: number; id: string } | null,
  cycle?: number,
): RoundPathLevel | null {
  const step = own(state.steps, key);
  const round = own(state.rounds, path);
  if (step === undefined || round === undefined) return null;
  const gateCycle =
    step.kind === 'gate_cycle'
      ? (cycle ?? own(state.gates, key)?.cycle ?? Math.max(1, step.cycle))
      : null;
  return {
    stepKey: stepId,
    phaseNumber: phase?.number ?? null,
    stepIndex: step.stepIndex,
    kind: step.kind,
    round,
    gateCycle,
    phaseId: phase?.id ?? null,
    ...openingOf(state, path, gateCycle ?? Math.max(1, cycle ?? step.cycle)),
  };
}

// The path of steps and rounds an activity call at the current position runs in, outermost first:
// the CR step; or implementation → `phase-<n>` → the phase's step. Null when any level has no round
// (a state from before run history, or a CR adopted mid-run): the executor then places the record
// by inference, as for any call from before Phase 2.
function placementLevels(
  state: CrProgressState,
  implStepId: string | null,
  cycle: number | undefined,
): RoundPathLevel[] | null {
  const { crStepKey, phaseId, phaseStepKey } = state.position;
  if (crStepKey === null) return null;
  const crStepId = crStepKey.slice(3);
  if (phaseId === null) {
    const path = pathOf([crStepId]);
    const level = path === null ? null : stepLevel(state, crStepKey, crStepId, path, null, cycle);
    return level === null ? null : [level];
  }
  const phase = state.phases.find((candidate) => candidate.id === phaseId);
  if (phase === undefined || phaseStepKey === null || implStepId !== crStepId) return null;
  const implPath = pathOf([crStepId]);
  const phaseRoundPath = phasePath(implStepId, phase.number);
  const stepId = phaseStepKey.slice(phaseStepKey.indexOf('/') + 1);
  const stepPath = roundPathOfStepKey(state, phaseStepKey, implStepId);
  if (implPath === null || phaseRoundPath === null || stepPath === null) return null;
  const impl = stepLevel(state, crStepKey, crStepId, implPath, null);
  const phaseRound = own(state.rounds, phaseRoundPath);
  const inner = stepLevel(state, phaseStepKey, stepId, stepPath, phase, cycle);
  if (impl === null || phaseRound === undefined || inner === null) return null;
  return [
    impl,
    {
      stepKey: phaseRoundStepKey(phase.number),
      phaseNumber: phase.number,
      stepIndex: Math.max(0, state.phases.indexOf(phase)),
      kind: 'phase',
      round: phaseRound,
      gateCycle: null,
      phaseId: phase.id,
      ...openingOf(state, phaseRoundPath, 1),
    },
    inner,
  ];
}

// What an activity call is told about its run and round (Phase 2.2): `run`, the `placement` path
// with each level's round and opening, and the innermost round's `openedBy` / `redoRequestId`.
// `cycle` is the call's own (a panel seat states it; else the gate's or the step's). Nothing when
// the state predates run history; `run` alone when the path cannot be told.
export function runPlacement(
  state: CrProgressState,
  implStepId: string | null,
  cycle: number | undefined,
): Pick<ExecuteActivityInput, 'run' | 'placement' | 'openedBy' | 'redoRequestId'> {
  if (state.run === undefined) return {};
  const placement = placementLevels(state, implStepId, cycle);
  const inner = placement?.at(-1);
  if (placement === null || inner === undefined) return { run: state.run };
  return {
    run: state.run,
    placement,
    ...(inner.openedBy !== undefined && { openedBy: inner.openedBy }),
    ...(inner.redoRequestId !== undefined && { redoRequestId: inner.redoRequestId }),
  };
}
