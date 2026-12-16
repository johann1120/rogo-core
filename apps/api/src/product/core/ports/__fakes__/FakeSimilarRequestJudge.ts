import type {
  SimilarPick,
  SimilarQuestion,
  SimilarRequestJudge,
} from '../SimilarRequestJudge.port.js';

export class FakeSimilarRequestJudge implements SimilarRequestJudge {
  readonly questions: SimilarQuestion[] = [];
  answer: (question: SimilarQuestion) => SimilarPick[] | null = () => [];

  pick(question: SimilarQuestion): Promise<SimilarPick[] | null> {
    this.questions.push(question);
    return Promise.resolve(this.answer(question));
  }
}
