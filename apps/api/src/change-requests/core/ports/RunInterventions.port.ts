// A person stepping into a running headless step, between the api and the worker
// (_plans/mvp-rework/04-join-any-session.md, "The watch"). The api writes a step-in request and
// notes for a step's SLOT — `<crId>` + the step key (`<stepId>--<activityType>/cycle-<n>`), not
// the record — so a re-run of the same slot after a worker restart still sees the request and
// stops at its first boundary. The worker's executor opens a watch for every headless run and
// hands it to the runner as its `RunIntervention`.
//
// The request and the notes are facts of the change request, kept in its CR store document
// (`doc.interventions`, _plans/one-cr-store.md 7.1): the one implementation is
// `CrStoreRunInterventions` (`core/step-in/cr-store-run-interventions.ts`). Each stack has its own
// database, so a request never reaches another stack's worker.

import type { RunIntervention } from '../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';

// The request a person's step-in leaves for the run's slot.
export interface StepInRequest {
  readonly stepInId: string;
  // The person's `sub`.
  readonly by: string;
  // Their display name, for the carry-on and the note wording; the `sub` when unknown.
  readonly byName?: string;
  readonly at: string;
}

// A note from a person looking at a copy of the run (04, "Send it a note"), or from whoever
// manages the change request (`note_to_run`, _plans/agent-cr-wait-note-and-step-handoff.md 2.4).
export interface RunNote {
  readonly text: string;
  readonly by: string;
  readonly byName?: string;
  // Absent: a copy's (every note before `note_to_run`).
  readonly from?: 'copy' | 'manager';
  readonly at: string;
}

// How a note reaches the model.
export function noteText(note: RunNote): string {
  const who = note.byName ?? note.by;
  if (note.from === 'manager') {
    const from =
      note.byName === undefined
        ? 'whoever manages this change request'
        : `${note.byName}, managing this change request`;
    return `A note from ${from}: ${note.text}`;
  }
  return `A note from ${who}, who has been looking at your run: ${note.text}`;
}

// The run's side: the runner's `RunIntervention`, plus who stepped in (once someone did) and the
// end of the watch.
export interface RunInterventionWatch extends RunIntervention {
  stepIn(): StepInRequest | null;
  // Stops polling. Idempotent.
  stop(): void;
}

export interface IRunInterventions {
  // api: leaves the request on the slot (it expires after 24 h).
  request(changeRequestId: string, stepKey: string, request: StepInRequest): Promise<void>;
  // The request on the slot now, or null.
  pending(changeRequestId: string, stepKey: string): Promise<StepInRequest | null>;
  // api and worker: removes the slot's request (a withdraw, a stop, a too-late end).
  withdraw(changeRequestId: string, stepKey: string): Promise<void>;
  // Retire only this step-in's exact slot: atomically remove its request and notes if the
  // current request still names stepInId. Missing or newer requests leave both untouched.
  retireStepIn(changeRequestId: string, stepKey: string, stepInId: string): Promise<boolean>;
  // api: a note for the slot's running run (it expires after 24 h, like the request).
  pushNote(changeRequestId: string, stepKey: string, note: RunNote): Promise<void>;
  // Redo and cancel: every request and notes list of the change request goes.
  clearChangeRequest(changeRequestId: string): Promise<void>;
  clearSteps(
    changeRequestId: string,
    stepPrefixes: readonly string[],
    beforeClear?: () => Promise<void>,
  ): Promise<void>;
  // worker: the run's intervention, polled. A failed poll is logged and retried; the run goes on.
  watch(changeRequestId: string, stepKey: string): RunInterventionWatch;
}

let _impl: IRunInterventions | undefined;

export function registerRunInterventions(impl: IRunInterventions): void {
  _impl = impl;
}

// Undefined where none is wired (a spec without step-ins): runs are then not watched.
export function findRunInterventions(): IRunInterventions | undefined {
  return _impl;
}

export function getRunInterventions(): IRunInterventions {
  if (!_impl) {
    throw new Error('IRunInterventions not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetRunInterventions(): void {
  _impl = undefined;
}
