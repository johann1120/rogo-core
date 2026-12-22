import type {
  SiteQuestionAnswer,
  SiteQuestionAnswersBody,
  SiteRequestQuestion,
  SiteRequestQuestions,
} from '@rogo/site-api';
import {
  IntakeActionError,
  type IntakeActions,
  type IntakeQuestionFacts,
} from '../../../change-requests/core/ports/IntakeActions.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type {
  ForwardedQuestion,
  ForwardedQuestions,
} from '../../../work-tracking/core/ports/ForwardedQuestions.port.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import type { SiteRequests, SiteWorkPlace } from './site-requests.js';
import { SiteWriteRefused, type SiteWriter } from './site-writes.js';

export interface SiteQuestionsDeps {
  requests: () => Pick<SiteRequests, 'one' | 'memberIds'>;
  receipts: IProductReceipts;
  intake: () => Pick<IntakeActions, 'waitingQuestions' | 'questions' | 'answer'>;
  forwarded: () => Pick<ForwardedQuestions, 'openOf' | 'ofWorkItem' | 'answer'>;
}

type Target = { from: 'intake'; intakeId: string; questionId: string } | { from: 'delivery' };

interface Open {
  requestId: string;
  question: SiteRequestQuestion;
  target: Target;
}

type Given = { choiceId: string } | { text: string } | null;

const INTAKE_KEY = /^i\.([0-9a-f-]{36})\.([\w-]{1,10})$/;
const FORWARDED_KEY = /^f\.([0-9a-f-]{36})$/;

function intakeKey(question: Pick<IntakeQuestionFacts, 'intakeId' | 'id'>): string {
  return `i.${question.intakeId}.${question.id}`;
}

function forwardedKey(question: Pick<ForwardedQuestion, 'id'>): string {
  return `f.${question.id}`;
}

function ofIntake(question: IntakeQuestionFacts): Open {
  return {
    requestId: question.workItemId,
    target: { from: 'intake', intakeId: question.intakeId, questionId: question.id },
    question: {
      id: intakeKey(question),
      source: 'intake',
      text: question.question,
      why: question.why,
      choices: question.choices,
      askedAt: question.askedAt,
    },
  };
}

function ofForwarded(question: ForwardedQuestion): Open {
  return {
    requestId: question.workItemId,
    target: { from: 'delivery' },
    question: {
      id: forwardedKey(question),
      source: 'delivery',
      text: question.text,
      why: question.why,
      choices: question.choices,
      askedAt: question.forwardedAt.toISOString(),
    },
  };
}

function productBatches(waiting: readonly IntakeQuestionFacts[]): IntakeQuestionFacts[] {
  const technical = new Set(
    waiting.filter((question) => question.level !== 'product').map((q) => q.intakeId),
  );
  return waiting.filter((question) => !technical.has(question.intakeId));
}

export function siteQuestionsVersion(
  questions: readonly Pick<SiteRequestQuestion, 'id'>[],
): string {
  const ids = questions.map((question) => question.id).toSorted((a, b) => a.localeCompare(b));
  return sha256(ids.join('\n')).slice(0, 16);
}

function questionGroups(open: readonly Open[]) {
  const groups = new Map<string, Open[]>();
  for (const entry of open) {
    const { text, why, choices } = entry.question;
    const key = JSON.stringify([text, why, choices]);
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  return groups;
}

function batchOf(open: readonly Open[]): SiteRequestQuestions {
  const questions = [...questionGroups(open).values()].flatMap((group) =>
    group[0] ? [group[0].question] : [],
  );
  return { version: siteQuestionsVersion(open.map((entry) => entry.question)), questions };
}

function givenOf(answer: SiteQuestionAnswer): Given {
  if (answer.choiceId !== undefined) return { choiceId: answer.choiceId };
  return answer.text === undefined ? null : { text: answer.text };
}

function sameGiven(a: Given, b: Given): boolean {
  if (a === null || b === null) return false;
  if ('choiceId' in a) return 'choiceId' in b && a.choiceId === b.choiceId;
  return 'text' in b && a.text === b.text;
}

function intakeGiven(answer: IntakeQuestionFacts['answer']): Given {
  if (answer === null || 'useRecommendation' in answer) return null;
  return 'optionId' in answer ? { choiceId: answer.optionId } : { text: answer.text };
}

export class SiteQuestions {
  constructor(private readonly deps: SiteQuestionsDeps) {}

  private async openOf(customerId: string, requestIds: readonly string[]): Promise<Open[]> {
    if (requestIds.length === 0) return [];
    const [waiting, forwarded] = await Promise.all([
      this.deps.intake().waitingQuestions(customerId, requestIds),
      this.deps.forwarded().openOf(customerId, requestIds),
    ]);
    return [
      ...productBatches(waiting).map((question) => ofIntake(question)),
      ...forwarded.map((question) => ofForwarded(question)),
    ];
  }

  async asking(customerId: string, requestIds: readonly string[]): Promise<Set<string>> {
    const open = await this.openOf(customerId, requestIds);
    return new Set(open.map((entry) => entry.requestId));
  }

  private async request(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    viewer: Viewer,
  ): Promise<string[]> {
    const found = await this.deps.requests().one(place, by.personId, id, viewer);
    if (!found) throw new SiteWriteRefused('NOT_FOUND');
    return found.kind === 'idea' ? [] : this.deps.requests().memberIds(place, found.id, viewer);
  }

  async open(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    viewer: Viewer,
  ): Promise<SiteRequestQuestions> {
    return batchOf(await this.openOf(place.customerId, await this.request(place, by, id, viewer)));
  }

  private async stored(customerId: string, requestId: string): Promise<Map<string, Given>> {
    const forwarded = await this.deps.forwarded().ofWorkItem(customerId, requestId);
    return new Map(forwarded.map((question) => [forwardedKey(question), question.answer]));
  }

  private async storedIntake(customerId: string, key: string): Promise<Given> {
    const [, intakeId, questionId] = INTAKE_KEY.exec(key) ?? [];
    if (intakeId === undefined) return null;
    try {
      const questions = await this.deps.intake().questions(intakeId, customerId);
      const held = questions.find((question) => question.id === questionId);
      return held === undefined ? null : intakeGiven(held.answer);
    } catch (error) {
      if (error instanceof IntakeActionError && error.status < 500) return null;
      throw error;
    }
  }

  private async repeated(
    customerId: string,
    requestId: string,
    answers: readonly SiteQuestionAnswer[],
  ): Promise<boolean> {
    const forwarded = await this.stored(customerId, requestId);
    const same = await Promise.all(
      answers.map(async (answer) => {
        const held = FORWARDED_KEY.test(answer.questionId)
          ? (forwarded.get(answer.questionId) ?? null)
          : await this.storedIntake(customerId, answer.questionId);
        return sameGiven(givenOf(answer), held);
      }),
    );
    return same.every(Boolean);
  }

  private checked(open: readonly Open[], answers: readonly SiteQuestionAnswer[]) {
    const given = new Map(answers.map((answer) => [answer.questionId, answer]));
    const whole =
      given.size === answers.length &&
      given.size === open.length &&
      open.every((entry) => given.has(entry.question.id));
    if (!whole) throw new SiteWriteRefused('INVALID', 'partial_answers');
    for (const { question } of open) {
      const choiceId = given.get(question.id)?.choiceId;
      if (choiceId !== undefined && !question.choices.some((choice) => choice.id === choiceId))
        throw new SiteWriteRefused('INVALID', 'unknown_choice');
    }
    return given;
  }

  private async write(
    customerId: string,
    by: SiteWriter,
    open: readonly Open[],
    given: ReadonlyMap<string, SiteQuestionAnswer>,
  ): Promise<void> {
    const byIntake = new Map<string, { questionId: string; optionId?: string; text?: string }[]>();
    for (const { question, target } of open) {
      if (target.from !== 'intake') continue;
      const answer = given.get(question.id);
      const items = byIntake.get(target.intakeId) ?? [];
      items.push({
        questionId: target.questionId,
        ...(answer?.choiceId === undefined
          ? { text: answer?.text ?? '' }
          : { optionId: answer.choiceId }),
      });
      byIntake.set(target.intakeId, items);
    }
    for (const [intakeId, items] of byIntake)
      await this.deps.intake().answer(intakeId, customerId, items, by.actor.sub);
    for (const { question, target } of open) {
      const answer = givenOf(given.get(question.id) ?? { questionId: question.id });
      const [, id] = FORWARDED_KEY.exec(question.id) ?? [];
      if (target.from !== 'delivery' || answer === null || id === undefined) continue;
      await this.deps.forwarded().answer(customerId, id, answer, by.actor.sub);
    }
  }

  private answersFor(original: Open[], answers: SiteQuestionAnswersBody['answers']) {
    const groups = [...questionGroups(original).values()];
    const given = this.checked(
      groups.flatMap((group) => group.slice(0, 1)),
      answers,
    );
    for (const group of groups) {
      const answer = given.get(group[0]?.question.id ?? '');
      if (answer)
        for (const entry of group)
          given.set(entry.question.id, { ...answer, questionId: entry.question.id });
    }
    return given;
  }
  private async outstanding(
    customerId: string,
    open: Open[],
    original: Open[],
    given: Map<string, SiteQuestionAnswer>,
  ) {
    const pending = new Set(open.map((entry) => entry.question.id));
    for (const entry of original) {
      if (pending.has(entry.question.id)) continue;
      const answer = given.get(entry.question.id);
      if (!answer || !(await this.repeated(customerId, entry.requestId, [answer])))
        throw new SiteWriteRefused('INVALID', 'stale_version');
    }
    return pending;
  }
  async answer(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    body: Pick<SiteQuestionAnswersBody, 'version' | 'answers'>,
    viewer: Viewer,
  ): Promise<SiteRequestQuestions> {
    const requestIds = await this.request(place, by, id, viewer);
    const open = await this.openOf(place.customerId, requestIds);
    const current = batchOf(open);
    const root = requestIds[0];
    if (!root) throw new SiteWriteRefused('NOT_FOUND');
    const key = {
      customerId: place.customerId,
      opId: `questions:${root}:${body.version}`,
      by: by.actor.sub,
      context: { version: body.version, answers: body.answers },
    };
    const prior = await this.deps.receipts.get(place.customerId, key.opId);
    if (!prior && body.version !== current.version) {
      if (requestIds.length === 1 && (await this.repeated(place.customerId, root, body.answers)))
        return current;
      throw new SiteWriteRefused('INVALID', 'stale_version');
    }
    const original = prior ? (prior.answer as Open[]) : open;
    const given = this.answersFor(original, body.answers);
    try {
      await this.deps.receipts.remember(key, original);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'OP_MISMATCH')
        throw new SiteWriteRefused('INVALID', 'stale_version');
      throw error;
    }
    const pending = await this.outstanding(place.customerId, open, original, given);
    await this.write(
      place.customerId,
      by,
      original.filter((entry) => pending.has(entry.question.id)),
      given,
    );
    return batchOf(await this.openOf(place.customerId, requestIds));
  }
}

let implementation: SiteQuestions | undefined;

export function registerSiteQuestions(service: SiteQuestions): void {
  implementation = service;
}

export function getSiteQuestions(): SiteQuestions {
  if (!implementation) throw new Error('SiteQuestions not wired');
  return implementation;
}

export function resetSiteQuestions(): void {
  implementation = undefined;
}
