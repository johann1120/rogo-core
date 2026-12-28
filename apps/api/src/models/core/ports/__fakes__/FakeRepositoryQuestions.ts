import type { PinnedRepository, QuestionScope } from '../../repository-questions/scope.js';
import type {
  RepositoryAnswer,
  RepositoryFinding,
  RepositoryInvestigation,
  RepositoryQuestion,
  RepositoryQuestions,
} from '../RepositoryQuestions.port.js';

export class FakeRepositoryQuestions implements RepositoryQuestions {
  readonly requests: RepositoryQuestion[] = [];

  constructor(
    private readonly deps: {
      resolve: (request: RepositoryQuestion) => Promise<QuestionScope>;
      run: (request: RepositoryQuestion, repo: PinnedRepository) => Promise<RepositoryFinding>;
      synthesize: (
        request: RepositoryQuestion,
        answers: readonly RepositoryFinding[],
      ) => Promise<string>;
    },
  ) {}

  async investigate(request: RepositoryQuestion): Promise<RepositoryInvestigation> {
    this.requests.push(request);
    const { questionId } = request;
    const scope = await this.deps.resolve(request);
    if (!scope.ok) return { questionId, answers: [], failure: scope.failure };
    const answers = await Promise.all(
      scope.repositories.map((repo) => this.deps.run(request, repo)),
    );
    if (request.signal?.aborted) return { questionId, answers, failure: 'stopped' };
    for (const { status } of answers)
      if (status !== 'supported' && status !== 'negative')
        return { questionId, answers, failure: status };
    return { questionId, answers };
  }

  async ask(request: RepositoryQuestion): Promise<RepositoryAnswer> {
    const result = await this.investigate(request);
    if (result.failure) return result;
    return { ...result, answer: await this.deps.synthesize(request, result.answers) };
  }
}
