// A run's asks of the person (_plans/mvp-rework/05-asking-the-person.md, "Data model"): one row
// per accepted `ask_person` call, in `change_requests.person_asks`. `drafted` once the tool stored
// it; `asked` once its ticket is open (or, in a hosted session, once it is shown); `withdrawn` when
// it is never shown (the run delivered, or the worker died before it was asked), or when a restart
// closed its run while it was still open — drafted, or asked and never answered, its ticket then
// cancelled (_plans/activity-data-model.md Phase 6, `PrismaRestartCloser`); the row is kept. After
// `asked` the ticket is the lifecycle: pending → resolved `answered` | cancelled.

import type {
  PersonAskAnswerItem,
  PersonAskJudgeRecord,
  PersonAskShownItem,
  PersonAskState,
} from '@rogo/api-schemas';

export interface PersonAskRow {
  readonly id: string;
  readonly changeRequestId: string;
  readonly phaseId: string | null;
  readonly activityType: string;
  // `<stepId>/cycle-<n>`: the slot the step waits on.
  readonly stepKey: string;
  // The asking attempt.
  readonly activityRecordId: string;
  readonly state: PersonAskState;
  readonly ticketId: string | null;
  // The provider session the answer resumes.
  readonly sessionId: string | null;
  // The step's session key (`step:<id>`): its `headless_run` conversation, the chat "Talk about
  // it" opens. Null for a run with no seat.
  readonly sessionKey: string | null;
  readonly items: readonly PersonAskShownItem[];
  readonly judge: PersonAskJudgeRecord;
  readonly answers: readonly PersonAskAnswerItem[] | null;
  // An answer is being accepted: the `ask` chat hold is closed; cleared when it is refused.
  readonly claimedAt: Date | null;
  readonly answeredBy: string | null;
  readonly answeredAt: Date | null;
  // The re-run read the answers.
  readonly deliveredAt: Date | null;
  readonly createdAt: Date;
}

export interface NewPersonAsk {
  readonly changeRequestId: string;
  readonly phaseId: string | null;
  readonly activityType: string;
  readonly stepKey: string;
  readonly activityRecordId: string;
  readonly state: 'drafted' | 'asked';
  readonly sessionKey: string | null;
  readonly items: readonly PersonAskShownItem[];
  readonly judge: PersonAskJudgeRecord;
}

export interface IPersonAskStore {
  create(row: NewPersonAsk): Promise<PersonAskRow>;
  get(id: string): Promise<PersonAskRow | null>;
  findByTicket(ticketId: string): Promise<PersonAskRow | null>;
  // Every ask of the change request, oldest first, whichever run asked it (B-23): an answer is a
  // fact about the change request, so a redo and a new run read the answers given before them.
  listForChangeRequest(changeRequestId: string): Promise<PersonAskRow[]>;
  // drafted → asked, with its ticket (null in a hosted session) and the session it resumes.
  markAsked(
    id: string,
    opened: { ticketId: string | null; sessionId: string | null },
  ): Promise<PersonAskRow | null>;
  // drafted → withdrawn. False when it was not drafted.
  withdraw(id: string): Promise<boolean>;
  // Every drafted ask of the step key with no ticket → withdrawn (a worker died between the ask
  // and its ticket). Returns how many.
  withdrawDrafted(changeRequestId: string, stepKey: string): Promise<number>;
  // Compare-and-set: claims an unclaimed, unanswered ask for the answer being accepted. Null when
  // it was claimed or answered already.
  claim(id: string, at: Date): Promise<PersonAskRow | null>;
  // Lets go of a claim that stored nothing (the chat was mid-turn): the next answer may claim it.
  release(id: string): Promise<void>;
  // The answers, once: a second store keeps the first. Returns the row as it stands.
  storeAnswers(
    id: string,
    answers: readonly PersonAskAnswerItem[],
    by: string,
    at: Date,
  ): Promise<PersonAskRow | null>;
  markDelivered(id: string, at: Date): Promise<void>;
}

let _store: IPersonAskStore | undefined;

export function registerPersonAskStore(impl: IPersonAskStore): void {
  _store = impl;
}

// Undefined where none is wired: nothing asks.
export function findPersonAskStore(): IPersonAskStore | undefined {
  return _store;
}

export function getPersonAskStore(): IPersonAskStore {
  if (!_store) throw new Error('IPersonAskStore not wired. Call wireInfrastructurePorts() first.');
  return _store;
}

export function resetPersonAskStore(): void {
  _store = undefined;
}
