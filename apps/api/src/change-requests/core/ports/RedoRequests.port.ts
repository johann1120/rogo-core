// A person's redo of a finished step, as rows (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9a "A redo request"). Published by the CR workflow: the api writes a request before it sends
// today's `redoFromStep` signal; the workflow's `prepareRedo` activity takes it and stamps each
// part it did; the executor refuses work while the newest one's update from main conflicted; the
// context gatherer hands the applied one's instructions to the redone step's first cycle.
//
// The worker reaches it through `WorkerPorts.redoRequests` (`activities-not-to-port-getters`);
// the api and the executor through the getter.

export type RedoOutcome = 'applied' | 'update_conflicted' | 'failed' | 'superseded';

export interface RedoRequest {
  readonly id: string;
  readonly changeRequestId: string;
  // 1, 2… per change request.
  readonly number: number;
  // What the signal carries: the CR step's index, or the phase step's with `phaseId`.
  readonly stepIndex: number;
  readonly phaseId: string | null;
  // The target step's key prefix, with its separator (`redo/target.ts`).
  readonly stepKey: string;
  readonly label: string;
  readonly instructions: string | null;
  readonly updateBase: boolean;
  // The preview the person confirmed (`RedoPreview`), as it was.
  readonly replaces: unknown;
  // `actorId` of who asked.
  readonly requestedBy: string;
  readonly requestedAt: Date;
  // prepareRedo's stamps, each written once.
  readonly headBefore: string | null;
  readonly resetTo: string | null;
  readonly baseAfter: string | null;
  // The files the update from main conflicted in.
  readonly conflict: string[] | null;
  readonly phasesSupersededAt: Date | null;
  readonly appliedAt: Date | null;
  readonly outcome: RedoOutcome | null;
  readonly reason: string | null;
  // The agent interface's execution it was filed under (_plans/change-request-agent-interface.md
  // 2.7); null for a person's redo.
  readonly executionId: string | null;
}

export interface NewRedoRequest {
  changeRequestId: string;
  stepIndex: number;
  phaseId: string | null;
  stepKey: string;
  label: string;
  instructions: string | null;
  updateBase: boolean;
  replaces: unknown;
  requestedBy: string;
}

// The stamps prepareRedo writes, and the outcome the api writes when the signal fails.
export interface RedoStamp {
  clear?: { prefixes: string[]; recordIds: string[]; phaseIds?: string[] };
  resetTo?: string;
  baseAfter?: string;
  conflict?: string[];
  phasesSupersededAt?: Date;
  appliedAt?: Date;
  outcome?: RedoOutcome;
  reason?: string;
}

export interface IRedoRequests {
  // Writes the change request's next request (its number the highest so far plus one) and marks
  // every older one not applied `superseded`, together.
  create(input: NewRedoRequest): Promise<RedoRequest>;
  // `create` under an execution id (_plans/change-request-agent-interface.md 2.7) — unless a
  // request already carries that id: that one is returned as it is, `created: false`, and nothing
  // is written or superseded. Two calls racing on one id file one request.
  createOnce(
    input: NewRedoRequest,
    executionId: string,
  ): Promise<{ request: RedoRequest; created: boolean }>;
  // The request filed under an execution id, of any change request.
  findByExecutionId(executionId: string): Promise<RedoRequest | null>;
  // Every request of the change request, oldest first.
  list(changeRequestId: string): Promise<RedoRequest[]>;
  findById(id: string): Promise<RedoRequest | null>;
  // `headBefore`, written only while it is still null; the value it holds either way. A retry
  // never replaces the head the first attempt kept with one it already reset.
  keepHeadBefore(id: string, sha: string): Promise<string>;
  stamp(id: string, stamp: RedoStamp): Promise<RedoRequest>;
}

let _impl: IRedoRequests | undefined;

export function registerRedoRequests(impl: IRedoRequests): void {
  _impl = impl;
}

export function getRedoRequests(): IRedoRequests {
  if (!_impl) {
    throw new Error('IRedoRequests not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetRedoRequests(): void {
  _impl = undefined;
}
