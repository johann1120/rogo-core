import { randomUUID } from 'node:crypto';
import { getGrants } from '../../../organization/core/ports/Grants.port.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { historyEvent } from '../../../shared/core/domain/question-history.js';
import {
  getRepositoryQuestions,
  type RepositoryAnswer,
} from '../ports/RepositoryQuestions.port.js';
import { repositoryProductScope } from './scope.js';

interface RecordOfQuestion {
  productId: string;
  customerId: string;
  repositoryIds: readonly string[];
  owner: string;
  controller: AbortController;
  result?: RepositoryAnswer;
}

interface QuestionInput {
  productId?: string | undefined;
  customerId: string;
  repositoryIds: readonly string[];
  question: string;
  context?: string | undefined;
}

interface Lookup {
  customerId: string;
  questionId: string;
}

export class QuestionUnavailable extends Error {}
const refuse = () => new QuestionUnavailable('Question unavailable');

async function operator(caller: ToolCaller, viewer: Viewer, customerId: string) {
  if (
    caller.kind !== 'person_via_model' ||
    (caller.way === 'conversation' && caller.access === 'site') ||
    (caller.customerId && caller.customerId !== customerId) ||
    viewer.kind !== 'person' ||
    caller.sub !== viewer.sub ||
    !(await viewer.can('work.view', { customerId }))
  )
    throw refuse();
  return caller.sub;
}

async function authorized(
  sub: string,
  customerId: string,
  productId: string,
  repositoryId: string,
) {
  const grants = await getGrants().read(sub);
  const place = await getOrgDirectory().placeOf('repository', repositoryId);
  return (
    !!place &&
    place.customerId === customerId &&
    place.productId === productId &&
    (await grants.can('work.view', { customerId })) &&
    (await grants.can('work.view', place))
  );
}

async function checkSelection(
  sub: string,
  customerId: string,
  repositoryIds: readonly string[],
  expectedProductId?: string,
) {
  const scope = await repositoryProductScope(
    getOrgDirectory(),
    customerId,
    repositoryIds,
    expectedProductId,
  );
  if (!scope) throw refuse();
  for (const id of repositoryIds)
    if (!(await authorized(sub, customerId, scope.product.id, id))) throw refuse();
  return scope.product.id;
}

export class OperatorQuestions {
  private readonly entries = new Map<string, RecordOfQuestion>();

  async start(caller: ToolCaller, args: QuestionInput, viewer: Viewer) {
    const { customerId, question } = args;
    const owner = await operator(caller, viewer, customerId);
    const repositoryIds = [...new Set(args.repositoryIds)];
    const productId = await checkSelection(owner, customerId, repositoryIds, args.productId);
    const port = getRepositoryQuestions();
    const questionId = randomUUID();
    const entry: RecordOfQuestion = {
      customerId,
      productId,
      owner,
      repositoryIds,
      controller: new AbortController(),
    };
    this.entries.set(questionId, entry);
    historyEvent({
      stage: 'question',
      operation: 'register',
      result: 'ok',
      customerId,
      productId,
      questionId,
      repositoryIds,
    });
    const request = {
      customerId,
      productId,
      questionId,
      question,
      context: args.context ?? '',
      repositories: repositoryIds.map((repositoryId) => ({ repositoryId })),
      deadlineMs: Date.now() + 25 * 60_000,
      signal: entry.controller.signal,
      authorize: (id: string) => authorized(owner, customerId, productId, id),
    };
    void Promise.resolve()
      .then(() => port.ask(request))
      .then(
        (result) => {
          entry.result = result;
        },
        (error: unknown) => {
          historyEvent({
            stage: 'question',
            operation: 'ask',
            result: 'failed',
            customerId,
            questionId,
            cause: error instanceof TypeError ? 'type_error' : 'execution_error',
          });
          entry.result = { questionId, answers: [], failure: 'failed' };
        },
      )
      .finally(() => {
        setTimeout(() => this.entries.delete(questionId), 60 * 60_000).unref();
      });
    return { questionId, state: 'running' };
  }

  async read(
    caller: ToolCaller,
    { customerId, questionId }: Lookup,
    viewer: Viewer,
    cancel: boolean,
  ) {
    const sub = await operator(caller, viewer, customerId);
    const entry = this.entries.get(questionId);
    if (entry?.customerId !== customerId) throw refuse();
    await checkSelection(sub, customerId, entry.repositoryIds, entry.productId);
    if (cancel) {
      if (sub !== entry.owner && !(await viewer.can('work.manage', { customerId }))) throw refuse();
      if (!entry.result && !entry.controller.signal.aborted) {
        historyEvent({
          stage: 'question',
          operation: 'cancel',
          result: 'started',
          customerId,
          questionId,
        });
        entry.controller.abort();
      }
    }
    if (!entry.result)
      return { questionId, state: entry.controller.signal.aborted ? 'stopping' : 'running' };
    const { failure } = entry.result;
    if (failure === 'stopped') return { ...entry.result, state: 'stopped' };
    return {
      ...entry.result,
      state: failure ? 'failed' : 'complete',
    };
  }
}
