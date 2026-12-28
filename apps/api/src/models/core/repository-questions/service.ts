import { historyEvent, withHistory } from '../../../shared/core/domain/question-history.js';
import type {
  RepositoryAnswer,
  RepositoryFinding,
  RepositoryInvestigation,
  RepositoryQuestion,
  RepositoryQuestionFailure,
  RepositoryQuestions,
} from '../ports/RepositoryQuestions.port.js';
import type { PinnedRepository, resolveQuestionScope } from './scope.js';

interface Dependencies {
  resolve: typeof resolveQuestionScope;
  run(
    request: RepositoryQuestion,
    repository: PinnedRepository,
    all: readonly PinnedRepository[],
  ): Promise<RepositoryFinding>;
  synthesize(request: RepositoryQuestion, answers: readonly RepositoryFinding[]): Promise<string>;
}

function logFailure(error: unknown) {
  historyEvent({
    stage: 'session',
    operation: 'exception',
    result: 'failed',
    cause: error instanceof TypeError ? 'type_error' : 'execution_error',
  });
}

const minute = 60_000;

function withQuestionDeadline(request: RepositoryQuestion, minutes: number): RepositoryQuestion {
  const deadlineMs = Math.min(request.deadlineMs, Date.now() + minutes * minute);
  const timeout = AbortSignal.timeout(Math.max(0, Math.floor(deadlineMs - Date.now())));
  return {
    ...request,
    deadlineMs,
    signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout,
  };
}

function interruption(request: RepositoryQuestion): RepositoryQuestionFailure | undefined {
  if (
    Date.now() >= request.deadlineMs ||
    (request.signal?.reason instanceof DOMException &&
      request.signal.reason.name === 'TimeoutError')
  )
    return 'timeout';
  return request.signal?.aborted ? 'stopped' : undefined;
}

export class RepositoryQuestionService implements RepositoryQuestions {
  private readonly retries = new WeakMap<
    RepositoryQuestion,
    { key: string; verified: Map<string, RepositoryFinding> }
  >();
  constructor(private readonly deps: Dependencies) {}

  investigate(request: RepositoryQuestion): Promise<RepositoryInvestigation> {
    return this.execute(request, false);
  }

  ask(request: RepositoryQuestion): Promise<RepositoryAnswer> {
    return this.execute(request, true);
  }

  private execute(request: RepositoryQuestion, combine: boolean): Promise<RepositoryAnswer> {
    const { questionId, customerId } = request;
    return withHistory({ questionId, customerId }, async () => {
      const operation = combine ? 'ask' : 'investigate';
      historyEvent({ stage: 'question', operation, result: 'started' });
      let answers: readonly RepositoryFinding[] = [];
      const end = (failure?: RepositoryQuestionFailure, answer?: string): RepositoryAnswer => {
        const outcome = failure ? 'failed' : 'ok';
        historyEvent({
          stage: 'question',
          operation,
          result: failure === 'stopped' ? 'cancelled' : outcome,
          cause: failure,
          count: answers.length,
          action: failure ? 'review' : 'none',
        });
        return { questionId, answers, ...(failure && { failure }), ...(answer && { answer }) };
      };
      let current = withQuestionDeadline(request, 20);
      try {
        if (interruption(current)) return end(interruption(current));
        const scope = await this.deps.resolve(current);
        if (!scope.ok) {
          this.retries.delete(request);
          return end(scope.failure);
        }
        const all = scope.repositories;
        if (all.length === 0) return end('unavailable');
        current.signal?.throwIfAborted();
        const key = JSON.stringify([
          questionId,
          customerId,
          request.question,
          request.context,
          all,
        ]);
        const previous = this.retries.get(request);
        const verified =
          previous?.key === key && !request.attachments?.length
            ? previous.verified
            : new Map<string, RepositoryFinding>();
        this.retries.set(request, { key, verified });
        answers = await Promise.all(
          all.map((repo) =>
            withHistory(
              { repositoryId: repo.repositoryId, revision: repo.revision, aliases: repo.aliases },
              async (): Promise<RepositoryFinding> => {
                historyEvent({
                  stage: 'setup',
                  operation: 'pin',
                  result: 'ok',
                  mapRevision: repo.revision,
                });
                try {
                  const cached = verified.get(repo.repositoryId);
                  if (cached) {
                    historyEvent({
                      stage: 'session',
                      operation: 'reuse',
                      result: 'ok',
                      reused: true,
                      sessionId: cached.sessionId,
                    });
                    return structuredClone(cached);
                  }
                  const answer = await this.deps.run(current, repo, all);
                  if (answer.status === 'supported' || answer.status === 'negative')
                    verified.set(repo.repositoryId, structuredClone(answer));
                  return answer;
                } catch (error) {
                  logFailure(error);
                  historyEvent({
                    stage: 'session',
                    operation: 'run',
                    result: 'failed',
                    cause: interruption(current) ?? 'failed',
                  });
                  return {
                    ...repo,
                    sessionId: '',
                    status: 'failed',
                    finding: '',
                    uncertainty: 'Investigation failed',
                    evidence: [],
                  };
                }
              },
            ),
          ),
        );
        current.signal?.throwIfAborted();
        const failed = answers.find(
          (a) => a.status !== 'supported' && a.status !== 'negative',
        )?.status;
        if (failed && failed !== 'supported' && failed !== 'negative') return end(failed);
        if (!combine) return end();
        current = withQuestionDeadline(request, 5);
        current.signal?.throwIfAborted();
        const answer = await this.deps.synthesize(current, answers);
        current.signal?.throwIfAborted();
        return answer.trim() ? end(undefined, answer) : end('invalid');
      } catch (error) {
        logFailure(error);
        return end(interruption(current) ?? 'failed');
      }
    });
  }
}
