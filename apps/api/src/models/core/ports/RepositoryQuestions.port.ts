import type { AskQuestionTool } from '../ask/types.js';

export interface RepositorySelection {
  readonly repositoryId: string;
  readonly alias?: string;
  readonly description?: string;
  readonly projectId?: string;
  readonly revision?: string;
}

export interface RepositoryQuestion {
  readonly questionId: string;
  readonly customerId: string;
  readonly productId?: string;
  readonly projectIds?: readonly string[];
  readonly question: string;
  readonly context: string;
  readonly repositories: readonly RepositorySelection[];
  readonly authorize: (repositoryId: string) => Promise<boolean>;
  readonly attachments?: readonly AskQuestionTool[];
  readonly deadlineMs: number;
  readonly signal?: AbortSignal;
}

export type RepositoryQuestionFailure =
  | 'forbidden'
  | 'unavailable'
  | 'stopped'
  | 'invalid'
  | 'failed'
  | 'timeout'
  | 'no_model';

export interface RepositoryCitation {
  readonly path: string;
  readonly fromLine: number;
  readonly toLine: number;
}

export interface RepositoryFinding {
  readonly repositoryId: string;
  readonly revision: string;
  readonly aliases: readonly string[];
  readonly responsibilities: string;
  readonly sessionId: string;
  readonly status: 'supported' | 'negative' | Exclude<RepositoryQuestionFailure, 'forbidden'>;
  readonly finding: string;
  readonly uncertainty: string;
  readonly evidence: readonly RepositoryCitation[];
}

export interface RepositoryInvestigation {
  readonly questionId: string;
  readonly answers: readonly RepositoryFinding[];
  readonly failure?: RepositoryQuestionFailure;
}

export interface RepositoryAnswer extends RepositoryInvestigation {
  readonly answer?: string;
}

export interface RepositoryQuestions {
  investigate(request: RepositoryQuestion): Promise<RepositoryInvestigation>;
  ask(request: RepositoryQuestion): Promise<RepositoryAnswer>;
}

let implementation: RepositoryQuestions | undefined;

export function registerRepositoryQuestions(port: RepositoryQuestions): void {
  implementation = port;
}

export function getRepositoryQuestions(): RepositoryQuestions {
  if (!implementation) throw new Error('RepositoryQuestions not wired');
  return implementation;
}

export function resetRepositoryQuestions(): void {
  implementation = undefined;
}
