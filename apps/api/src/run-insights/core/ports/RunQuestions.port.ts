// A pipeline step's question about runs (_plans/cr-retro/run-analysis-service.md, 8.2): what the
// `ask_about_runs` session tool calls. The Run Analysis Service implements it; the contract
// engine is handed it (`EnginePorts.runQuestions`) and offers the tool to a contract that asks
// for it. Registered only when `RUN_ASK_TOOL=on`.

// What the question reads: the asking CR's own record (its final one, else its newest existing
// snapshot — a step never takes a new snapshot), or the newest final records of its repository.
export type RunQuestionScope = 'this_cr' | 'repository';

export interface StepRunQuestion {
  changeRequestId: string;
  activityRecordId: string;
  question: string;
  scope: RunQuestionScope;
}

// A question of a feature's run, which has no change request (an intake): over its customer's
// newest final records.
export interface FeatureRunQuestion {
  feature: string;
  customerId: string;
  question: string;
}

export type StepRunAnswer =
  | {
      state: 'answered';
      analysisId: string;
      answer: string;
      citations: readonly unknown[];
    }
  // No analysis slot free now (stored as `unavailable`), the run failed or ran out of time, or
  // there was no record to read (nothing stored: `analysisId` null).
  | { state: 'unavailable' | 'failed'; analysisId: string | null; reason: string };

export interface RunQuestions {
  ask(question: StepRunQuestion | FeatureRunQuestion): Promise<StepRunAnswer>;
}

let _questions: RunQuestions | undefined;

export function registerRunQuestions(questions: RunQuestions): void {
  _questions = questions;
}

// The engine's port, spread into `createEngine({...})`: empty while the tool is off, and the
// engine then offers no `ask_about_runs`.
export function runQuestionsPort(): { runQuestions?: RunQuestions } {
  return _questions === undefined ? {} : { runQuestions: _questions };
}

export function resetRunQuestions(): void {
  _questions = undefined;
}
