export interface SimilarCandidate {
  key: string;
  kind: string;
  title: string;
  doneAt: string | null;
}

export interface SimilarQuestion {
  customerId: string;
  text: string;
  candidates: readonly SimilarCandidate[];
}

export interface SimilarPick {
  key: string;
  reason: string;
}

export interface SimilarRequestJudge {
  pick(question: SimilarQuestion, signal?: AbortSignal): Promise<SimilarPick[] | null>;
}

let implementation: SimilarRequestJudge | undefined;

export function registerSimilarRequestJudge(port: SimilarRequestJudge): void {
  implementation = port;
}

export function getSimilarRequestJudge(): SimilarRequestJudge {
  if (!implementation) throw new Error('SimilarRequestJudge not wired');
  return implementation;
}

export function resetSimilarRequestJudge(): void {
  implementation = undefined;
}
