// An `IAskJudge` a spec scripts: a verdict per item text (a question's `question`, a task's
// `task`), `ask` for any text it names none for — or a whole result (`failed`, `no_judge`).
// Every request is kept.

import type { PersonAskItem } from '@rogo/api-schemas';

import type {
  AskJudgeItemVerdict,
  AskJudgeRequest,
  AskJudgeResult,
  AskJudgeUnavailable,
  IAskJudge,
} from '../AskJudge.port.js';

export class FakeAskJudge implements IAskJudge {
  readonly requests: AskJudgeRequest[] = [];
  private readonly byText = new Map<string, Omit<AskJudgeItemVerdict, 'itemId'>>();
  private unavailable: AskJudgeUnavailable | null = null;

  // The verdict the judge gives an item with this text.
  say(text: string, verdict: AskJudgeItemVerdict['verdict'], reason = `${verdict}: ${text}`): this {
    this.byText.set(text, { verdict, reason });
    return this;
  }

  // Every later call answers "not checked" for this reason.
  fail(reason: AskJudgeUnavailable = 'failed'): this {
    this.unavailable = reason;
    return this;
  }

  judge(request: AskJudgeRequest): Promise<AskJudgeResult> {
    this.requests.push(request);
    if (this.unavailable !== null) {
      return Promise.resolve({ status: 'not_checked', reason: this.unavailable, tries: 1 });
    }
    return Promise.resolve({
      status: 'judged',
      model: 'fake/judge',
      tries: 1,
      verdicts: request.items.map((item) => ({
        itemId: item.id,
        ...(this.byText.get(textOf(item)) ?? { verdict: 'ask' as const, reason: 'an honest ask' }),
      })),
    });
  }
}

function textOf(item: PersonAskItem): string {
  return item.kind === 'question' ? item.question : item.task;
}
