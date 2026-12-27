// `ask_person` (_plans/mvp-rework/05-asking-the-person.md): a run enabled to ask stops and asks
// the person a question, or to do something only they can. The engine offers it iff the run may
// ask (`CrRunContext.askPerson`, the frozen `workflow.askPerson.*` settings) and its host can
// deliver an ask (`ActivityHost.personAsk`) — never through `ownerDialogue`, so a headless run's
// audit still says `headless`.
//
//   1. the rules (`rules.ts`): a whole call refused, every problem named;
//   2. the judge (`IAskJudge`), on every item not replied to: `decide` / `unclear` hands an item
//      back with its reason; an item handed back earlier in this run may be asked once more with a
//      `judgeReplies` entry — `overruled`, never judged twice; a judge that did not answer lets
//      every item through `not_checked` (it never fails the step);
//   3. nothing left: nothing asked — the call counts neither as the run's ask nor against the cap;
//   4. else the ask is stored, and:
//        end_attempt (headless)  `drafted`; the run is told to end its turn, and the host ends
//                                the run there — the step waits in the workflow and the answer
//                                resumes this session (one accepted ask per run)
//        in_session (hosted)     `asked`, shown in the session as a question set and awaited;
//                                the answers go back as the tool result
//
// A call after an accepted submit, a second accepted ask in a headless run, and an ask past the
// step's cap are refused — except after an accepted submit HELD for a claim dispute
// (verified-review-cycle 3.4, `held`): the claim verifier's refutation stood after the
// doer's counter-evidence and its finding offered the ask, so the submission is not the step's
// delivery while the dispute stands. The refusal's reason — an accepted submit delivers, so an ask
// would never be shown — does not hold there: an ask made then is the attempt's end
// (`PersonAskLatch.overSubmission`), and the held submission waits in the draft for the answer.

import {
  type AskJudgeVerdict,
  PERSON_ASK_MAX_ITEMS,
  type PersonAskAnswerItem,
  type PersonAskInput,
  type PersonAskItem,
  type PersonAskJudgeRecord,
  type PersonAskShownItem,
  personAskItemSchema,
  personAskJudgeReplySchema,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import type { AskPersonRun } from '../../../../agent-execution/core/domain/agent.js';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../../agent-execution/core/ports/session-tools.js';
import { getLogger } from '../../../../logger.js';
import type { AskJudgeResult, IAskJudge } from '../../ports/AskJudge.port.js';
import type { IPersonAskStore, PersonAskRow } from '../../ports/PersonAsks.port.js';
import { answersFromOwner, renderAnswers, TASK_DONE, TASK_NOT_DONE } from './render-answers.js';
import { askProblems } from './rules.js';

export const ASK_PERSON_TOOL = 'ask_person';

// How a host delivers an ask: a headless run ends its attempt and the step waits in the workflow;
// a hosted session asks the person in the session.
export type PersonAskMode = 'end_attempt' | 'in_session';

// The run's ask state: the one accepted ask of a headless run, and the items the judge handed back
// in this run (by id, with its reason) — the only ones a `judgeReplies` entry may name.
export interface PersonAskLatch {
  asked(): string | null;
  markAsked(askId: string, options?: { overSubmission?: boolean }): void;
  // The ask was made while a claim dispute held an accepted submission (3.4): it ends the attempt,
  // and the submission is not delivered by it. Optional for a latch made elsewhere.
  overSubmission?(): boolean;
  readonly handedBack: Map<string, string>;
  // The ask is never shown (the run delivered after all).
  withdraw(): Promise<void>;
  // Whether a question asked on the run's next turn would be taken: set by the tool bound to it.
  available?: () => boolean;
}

export function createPersonAskLatch(store: Pick<IPersonAskStore, 'withdraw'>): PersonAskLatch {
  let askId: string | null = null;
  let over = false;
  return {
    asked: () => askId,
    markAsked: (id, options) => {
      askId = id;
      over = options?.overSubmission === true;
    },
    overSubmission: () => over,
    handedBack: new Map(),
    withdraw: async () => {
      if (askId !== null) await store.withdraw(askId);
    },
  };
}

// The `ask.judged` fact, without its subject (the engine's).
export interface AskJudgedFact {
  readonly askId?: string;
  readonly stepKey: string;
  readonly items: { itemId: string; kind: PersonAskItem['kind']; verdict: JudgedMark }[];
  readonly judge: {
    status: 'judged' | 'not_checked';
    model?: string;
    tries: number;
    reason?: string;
  };
  readonly asked: number;
  readonly handedBack: number;
}
type JudgedMark = AskJudgeVerdict | 'overruled' | 'not_checked';

export interface PersonAskToolArgs {
  readonly mode: PersonAskMode;
  readonly run: {
    readonly openQuestions?: readonly unknown[];
    readonly changeRequestId: string;
    readonly repositoryId?: string;
    readonly phaseId: string | null;
    readonly activityType: string;
    readonly stepKey: string;
    readonly activityRecordId: string;
    // The step's session key, the chat "Talk about it" opens; null for a run with no seat.
    readonly sessionKey: string | null;
  };
  readonly ask: AskPersonRun;
  readonly store: IPersonAskStore;
  readonly judge: IAskJudge | undefined;
  readonly latch: PersonAskLatch;
  // An accepted submit: the step delivers, nothing is asked.
  readonly submitted: () => boolean;
  // The accepted submission is held for a claim dispute (verified-review-cycle 3.4): an ask is
  // allowed though it was accepted. Absent: never held.
  readonly held?: () => boolean;
  // Best-effort; never fails the call.
  readonly judged: (fact: AskJudgedFact) => void;
}

const inputShape = {
  items: z
    .array(personAskItemSchema)
    .min(1)
    .max(PERSON_ASK_MAX_ITEMS)
    .describe(
      'Up to 5. A `question`: a real choice you cannot settle from the brief, the design, the code or the documents — why it matters, what it affects, where it comes from, 2–4 options with exactly one recommended and its reason. A `task`: something only the person can do (a credential, a machine, an outside system) — what it is for, the exact steps or commands, and what to tell back.',
    ),
  judgeReplies: z
    .array(personAskJudgeReplySchema)
    .max(PERSON_ASK_MAX_ITEMS)
    .optional()
    .describe(
      'Only for an item the judge handed back earlier in this run: why it must be asked anyway. It goes to the person with the judge’s reason and your reply beside it.',
    ),
};
const inputSchema = z.object(inputShape);

const DESCRIPTION = [
  'Ask the person something you cannot decide or do yourself: a question with your recommendation, or a task only they can do. A judge checks every item first and hands back what you should decide yourself — record that as an assumption and go on.',
  'Ask at most once per run and a few times per step; everything you need asked goes in one call.',
].join(' ');

export function personAskTool(args: PersonAskToolArgs): SessionToolDefinition {
  let askedInRun = 0;
  args.latch.available = () => spentReason(args, askedInRun) === null;
  return {
    name: ASK_PERSON_TOOL,
    description: DESCRIPTION,
    inputSchema: inputShape,
    handler: async (raw, ctx) => {
      const input = inputSchema.parse(raw);
      refuseOutOfTurn(args, askedInRun);
      const replies = repliesOf(input, args.latch);
      const problems = askProblems(
        input.items,
        args.ask.priorItems.map((text) => ({ text })),
      );
      if (problems !== null) throw new Error(problems);
      const toJudge = input.items.filter((item) => !replies.has(item.id));
      const verdict = await judgeOf(args, toJudge);
      const sorted = sortItems(input.items, replies, args.latch, verdict);
      if (sorted.shown.length === 0) {
        args.judged(judgedFact(args, sorted, verdict));
        // The tool's outcome (run-logging 9.2); the run's ids come from the tool host's frame.
        getLogger().info(
          { handedBack: sorted.handedBack.length, judge: verdict?.status ?? null },
          'person_ask.nothing_asked',
        );
        return nothingAsked(sorted.handedBack);
      }
      const row = await args.store.create({
        changeRequestId: args.run.changeRequestId,
        phaseId: args.run.phaseId,
        activityType: args.run.activityType,
        stepKey: args.run.stepKey,
        activityRecordId: args.run.activityRecordId,
        state: args.mode === 'end_attempt' ? 'drafted' : 'asked',
        sessionKey: args.run.sessionKey,
        items: sorted.shown,
        judge: judgeRecordOf(verdict),
      });
      args.judged(judgedFact(args, sorted, verdict, row.id));
      getLogger().info(
        {
          askId: row.id,
          mode: args.mode,
          shown: sorted.shown.length,
          handedBack: sorted.handedBack.length,
          overruled: sorted.marks.filter((mark) => mark.verdict === 'overruled').length,
          judge: verdict?.status ?? null,
        },
        'person_ask.created',
      );
      askedInRun += 1;
      // A reply is spent: the item is never judged, or replied to, again.
      for (const id of replies.keys()) args.latch.handedBack.delete(id);
      if (args.mode === 'end_attempt') {
        args.latch.markAsked(row.id, { overSubmission: args.submitted() });
        return {
          asked: true,
          askId: row.id,
          ...handedBackField(sorted.handedBack),
          note: 'Asked. End your turn now; this session resumes with the answers.',
        };
      }
      return await askInSession(args, row, ctx, sorted.handedBack);
    },
  };
}

function refuseOutOfTurn(args: PersonAskToolArgs, askedInRun: number): void {
  if (args.submitted() && args.held?.() !== true) {
    throw new Error('Your submission was accepted: the step delivers. Nothing was asked.');
  }
  const spent = spentReason(args, askedInRun);
  if (spent !== null) throw new Error(spent);
}

function spentReason(args: PersonAskToolArgs, askedInRun: number): string | null {
  if (args.mode === 'end_attempt' && args.latch.asked() !== null) {
    return 'You asked the person already in this run. End your turn now; this session resumes with the answers.';
  }
  const asked = args.ask.askedSoFar + askedInRun;
  if (asked >= args.ask.maxPerStep) {
    return `This step has asked the person ${String(asked)} time${asked === 1 ? '' : 's'}, its limit. Nothing was asked: decide yourself and record it as an assumption.`;
  }
  return null;
}

// The run's replies to the judge, by item id: each must name an item the judge handed back
// earlier in this run, and an item of this call.
function repliesOf(input: PersonAskInput, latch: PersonAskLatch): Map<string, string> {
  const replies = new Map<string, string>();
  const ids = new Set(input.items.map((item) => item.id));
  const wrong: string[] = [];
  for (const { itemId, reply } of input.judgeReplies ?? []) {
    if (!latch.handedBack.has(itemId)) {
      wrong.push(`${itemId} was not handed back by the judge in this run`);
    } else if (ids.has(itemId)) {
      replies.set(itemId, reply);
    } else {
      wrong.push(`${itemId} is not among the items of this call`);
    }
  }
  if (wrong.length > 0) {
    throw new Error(
      `Nothing was asked. judgeReplies: ${wrong.join('; ')}. Reply only to an item the judge handed back, and send the item again with it.`,
    );
  }
  return replies;
}

// The judge's answer for the items it is asked about; never throws.
async function judgeOf(
  args: PersonAskToolArgs,
  items: readonly PersonAskItem[],
): Promise<AskJudgeResult | null> {
  if (items.length === 0) return null;
  if (args.judge === undefined) return { status: 'not_checked', reason: 'no_judge', tries: 0 };
  try {
    return await args.judge.judge({
      changeRequestId: args.run.changeRequestId,
      ...(args.run.repositoryId !== undefined && { repositoryId: args.run.repositoryId }),
      activityType: args.run.activityType,
      stepKey: args.run.stepKey,
      ...(args.run.openQuestions?.length && { openQuestions: args.run.openQuestions }),
      items,
      deadlineMs: args.ask.judgeDeadlineMs,
      ...(args.ask.judgeMaxAttempts !== undefined && { maxAttempts: args.ask.judgeMaxAttempts }),
      ...(args.ask.judgeMaxFallbacks !== undefined && { maxFallbacks: args.ask.judgeMaxFallbacks }),
      ...(args.ask.judgeSlotWaitMs !== undefined && { slotWaitMs: args.ask.judgeSlotWaitMs }),
    });
  } catch (error) {
    // The port never throws; one that does goes through to the person unchecked, its error logged.
    getLogger().warn(
      { stepKey: args.run.stepKey, items: items.length, err: error },
      'ask_judge.failed',
    );
    return {
      status: 'not_checked',
      reason: 'failed',
      tries: 0,
      detail: errorMessage(error),
    };
  }
}

interface Sorted {
  readonly shown: PersonAskShownItem[];
  readonly handedBack: { item: PersonAskItem; verdict: 'decide' | 'unclear'; reason: string }[];
  readonly marks: { itemId: string; kind: PersonAskItem['kind']; verdict: JudgedMark }[];
}

// Each item shown (with its mark) or handed back (remembered for a reply in this run).
function sortItems(
  items: readonly PersonAskItem[],
  replies: ReadonlyMap<string, string>,
  latch: PersonAskLatch,
  verdict: AskJudgeResult | null,
): Sorted {
  const sorted: Sorted = { shown: [], handedBack: [], marks: [] };
  for (const item of items) {
    const reply = replies.get(item.id);
    if (reply !== undefined) {
      const judgeReason = latch.handedBack.get(item.id) ?? '';
      sorted.shown.push({ item, mark: 'overruled', judgeReason, reply });
      sorted.marks.push({ itemId: item.id, kind: item.kind, verdict: 'overruled' });
      continue;
    }
    const call =
      verdict?.status === 'judged' ? verdict.verdicts.find((v) => v.itemId === item.id) : undefined;
    if (call === undefined || call.verdict === 'ask') {
      const mark = call === undefined ? 'not_checked' : 'ask';
      sorted.shown.push({ item, mark });
      sorted.marks.push({ itemId: item.id, kind: item.kind, verdict: mark });
      continue;
    }
    latch.handedBack.set(item.id, call.reason);
    sorted.handedBack.push({ item, verdict: call.verdict, reason: call.reason });
    sorted.marks.push({ itemId: item.id, kind: item.kind, verdict: call.verdict });
  }
  return sorted;
}

function judgeRecordOf(verdict: AskJudgeResult | null): PersonAskJudgeRecord {
  if (verdict === null) return { status: 'judged', tries: 0, verdicts: [] };
  if (verdict.status === 'judged') {
    return {
      status: 'judged',
      model: verdict.model,
      tries: verdict.tries,
      verdicts: verdict.verdicts.map((v) => ({ ...v })),
    };
  }
  return {
    status: 'not_checked',
    ...(verdict.model !== undefined && { model: verdict.model }),
    tries: verdict.tries,
    reason: verdict.reason,
    verdicts: [],
  };
}

function judgedFact(
  args: PersonAskToolArgs,
  sorted: Sorted,
  verdict: AskJudgeResult | null,
  askId?: string,
): AskJudgedFact {
  const record = judgeRecordOf(verdict);
  return {
    ...(askId !== undefined && { askId }),
    stepKey: args.run.stepKey,
    items: sorted.marks,
    judge: {
      status: record.status,
      ...(record.model !== undefined && { model: record.model }),
      tries: record.tries,
      ...(record.reason !== undefined && { reason: record.reason }),
    },
    asked: sorted.shown.length,
    handedBack: sorted.handedBack.length,
  };
}

const HANDED_BACK_WORDS = {
  decide: 'decide yourself and record it as an assumption',
  unclear: 'say it so a person can answer without the code',
} as const;

function handedBackField(handedBack: Sorted['handedBack']): {
  handedBack?: { itemId: string; judge: string; do: string }[];
} {
  if (handedBack.length === 0) return {};
  return {
    handedBack: handedBack.map((h) => ({
      itemId: h.item.id,
      judge: h.reason,
      do: HANDED_BACK_WORDS[h.verdict],
    })),
  };
}

function nothingAsked(handedBack: Sorted['handedBack']): Record<string, unknown> {
  return {
    asked: false,
    ...handedBackField(handedBack),
    note: 'Nothing was asked: the judge handed every item back. Do what it says for each — or, if one must still be asked, call ask_person again with that item and a judgeReplies entry saying why.',
  };
}

// A hosted session's ask: shown as a question set (a task as a question with the fixed options
// done / not done) and awaited. A session closed meanwhile leaves the ask `asked` with no answers
// and says which items were not answered.
async function askInSession(
  args: PersonAskToolArgs,
  row: PersonAskRow,
  ctx: SessionToolContext,
  handedBack: Sorted['handedBack'],
): Promise<Record<string, unknown>> {
  await args.store.markAsked(row.id, { ticketId: null, sessionId: null });
  ctx.emitEvent({
    kind: 'agent.questions',
    actor: 'agent',
    refId: ctx.callId,
    questions: row.items.map((shown) => questionEventOf(shown)),
    status: 'asked',
  });
  const outcome = await ctx.awaitOwnerAnswer(
    ctx.callId,
    row.items.map((shown) => shown.item.id),
  );
  if (outcome.pending) {
    getLogger().info(
      { askId: row.id, unanswered: outcome.questionIds.length },
      'person_ask.session_paused',
    );
    return {
      asked: true,
      askId: row.id,
      answered: false,
      unanswered: outcome.questionIds,
      ...handedBackField(handedBack),
      note: 'The session is pausing before the person answered. Their answers reach you when it resumes — do not ask again.',
    };
  }
  const answers: PersonAskAnswerItem[] = answersFromOwner(row.items, outcome.answers);
  const stored = await args.store.storeAnswers(row.id, answers, 'session', new Date());
  getLogger().info({ askId: row.id, items: answers.length }, 'person_ask.answered_in_session');
  return {
    asked: true,
    askId: row.id,
    answered: true,
    answers: renderAnswers(stored ?? { items: row.items, answers }),
    ...handedBackField(handedBack),
  };
}

// One item as a hosted session's question set shows it.
export function questionEventOf(shown: PersonAskShownItem): Record<string, unknown> {
  const marks = {
    mark: shown.mark,
    ...(shown.judgeReason !== undefined && { judgeReason: shown.judgeReason }),
    ...(shown.reply !== undefined && { reply: shown.reply }),
  };
  const { item } = shown;
  if (item.kind === 'task') {
    return {
      id: item.id,
      kind: 'task',
      question: item.task,
      context: item.purpose,
      steps: item.steps,
      expect: item.expect,
      ...(item.location !== undefined && { location: item.location }),
      options: [
        { id: TASK_DONE, label: 'Done', detail: item.expect },
        { id: TASK_NOT_DONE, label: 'Couldn’t do it', detail: 'Say why in a note.' },
      ],
      ...marks,
    };
  }
  const recommended = item.options.find((o) => o.recommended === true);
  return {
    id: item.id,
    kind: 'question',
    question: item.question,
    context: item.why,
    affects: item.affects,
    ...(item.location !== undefined && { location: item.location }),
    options: item.options.map((o) => ({
      id: o.id,
      label: o.label,
      detail: o.detail,
      ...(o.recommended === true && { recommended: true, reason: o.reason }),
    })),
    ...(recommended !== undefined && { suggested: recommended.id }),
    ...marks,
  };
}
