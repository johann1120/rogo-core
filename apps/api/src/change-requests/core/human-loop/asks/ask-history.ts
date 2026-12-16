// The asks a change request made of the person before (model-step-tools 10.3): what `ask_history`
// answers the ask judge — each earlier ask, by which step, what it asked, how the judge saw each
// item and how the person answered — so the same ask is not let through twice. Reads only, over
// the ask store's rows; the answers worded as a resumed run reads them (`renderAnswers`).

import { truncate } from '@rogo/api-schemas/primitives';

import type { IPersonAskStore, PersonAskRow } from '../../ports/PersonAsks.port.js';
import { renderAnswers } from './render-answers.js';

// The most asks one answer lists, newest first.
const ASK_HISTORY_LIMIT = 20;
const TEXT_CHARS = 300;

export interface AskHistoryItem {
  readonly id: string;
  readonly kind: 'question' | 'task';
  readonly text: string;
  // How the judge saw it when it was asked; null when it was not judged.
  readonly verdict: string | null;
}

export interface AskHistoryEntry {
  readonly askId: string;
  readonly activityType: string;
  readonly stepKey: string;
  readonly state: string;
  readonly askedAt: string;
  readonly answeredAt: string | null;
  readonly items: readonly AskHistoryItem[];
  // The person's answers, worded; null while it is unanswered.
  readonly answers: string | null;
}

export interface AskHistoryAnswer {
  readonly asks: readonly AskHistoryEntry[];
  // Matching asks past the limit, not listed.
  readonly older: number;
  readonly says: string;
}

function entryOf(ask: PersonAskRow): AskHistoryEntry {
  const verdicts = new Map(
    ask.judge.status === 'judged' ? ask.judge.verdicts.map((v) => [v.itemId, v.verdict]) : [],
  );
  return {
    askId: ask.id,
    activityType: ask.activityType,
    stepKey: ask.stepKey,
    state: ask.state,
    askedAt: ask.createdAt.toISOString(),
    answeredAt: ask.answeredAt?.toISOString() ?? null,
    items: ask.items.map(({ item }) => ({
      id: item.id,
      kind: item.kind,
      text: truncate(item.kind === 'question' ? item.question : item.task, TEXT_CHARS),
      verdict: verdicts.get(item.id) ?? null,
    })),
    answers: ask.answers === null || ask.answers.length === 0 ? null : renderAnswers(ask),
  };
}

/** The change request's earlier asks, newest first; one step's alone when `activityType` is given. */
export async function askHistory(
  store: Pick<IPersonAskStore, 'listForChangeRequest'>,
  changeRequestId: string,
  filter: { activityType?: string | undefined } = {},
): Promise<AskHistoryAnswer> {
  const listed = await store.listForChangeRequest(changeRequestId);
  const all = listed
    .filter((ask) => filter.activityType === undefined || ask.activityType === filter.activityType)
    .toReversed();
  const asks = all.slice(0, ASK_HISTORY_LIMIT).map((ask) => entryOf(ask));
  const answered = asks.filter((ask) => ask.answers !== null).length;
  const plural = all.length === 1 ? '' : 's';
  return {
    asks,
    older: Math.max(0, all.length - ASK_HISTORY_LIMIT),
    says:
      all.length === 0
        ? 'No earlier ask of the person on this change request.'
        : `${String(all.length)} earlier ask${plural}, ${String(answered)} answered (newest first).`,
  };
}
