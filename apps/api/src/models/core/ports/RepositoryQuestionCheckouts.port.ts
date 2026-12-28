import type { LookOnlyCopyAccess } from '../domain/subscriptions/look-only-copy.js';

export interface RepositoryQuestionCheckout {
  readonly cwd: string;
  readonly lookOnlyCopy: LookOnlyCopyAccess;
  release(): Promise<void>;
}

export interface RepositoryQuestionCheckouts {
  prepare(repositoryId: string, revision: string): Promise<RepositoryQuestionCheckout>;
}
