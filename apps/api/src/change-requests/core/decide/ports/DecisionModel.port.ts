// One call to a decision model: a state and its questions, every question answered in the same
// pass (_plans/jev/jev-pilots-implementation.md 1.2). Decide's seam to a model: no text, no
// tools, no session, no harness. The model is a model entry, chosen per purpose on the Model uses
// page (`IModelUses`); its provider row says where it is, and the box's
// `ROGO_PROVIDER_<ID>_URL` / `_KEY` whether it can be reached from here.

import type { ModelEntryRecord } from '../../../../models/core/domain/providers/provider.js';
import type { Answer, DecisionQuestion, DecisionState } from '../types.js';

export interface DecisionModelRequest {
  readonly model: ModelEntryRecord;
  // Scrubbed and capped by `decide()` before it gets here.
  readonly state: DecisionState;
  // As they are sent: `unknown` added, options in the order the model reads them.
  readonly questions: readonly DecisionQuestion[];
  readonly signal: AbortSignal;
}

export type DecisionModelReply =
  | {
      readonly ok: true;
      // The model that answered, as the provider names it (`jev-1.13.0`): the row's version.
      readonly modelVersion: string;
      // One answer per question asked, by id, each of the question's own kind.
      readonly answers: Readonly<Record<string, Answer>>;
      readonly inputTokens: number;
      readonly outputTokens: number;
      // USD; null when the model's rate is not known.
      readonly costUsd: number | null;
    }
  | {
      readonly ok: false;
      // `no_route`: the entry's provider has no URL or no key on this box. `failed`: a refusal,
      // a 429, a 5xx, a network error or an answer that does not fit the questions.
      readonly reason: 'no_route' | 'timeout' | 'failed';
      readonly detail: string;
      // What a failure was decided on — the provider's body, bounded and scrubbed
      // (`failureEvidence`, run-logging 2.9). Absent when there was none.
      readonly evidence?: string;
    };

export interface IDecisionModel {
  // Whether a call to this entry would leave the box: its provider has a URL here and, when it
  // is keyed, its key is set. Read per call; rejects when the rows cannot be read.
  hasRoute(model: ModelEntryRecord): Promise<boolean>;
  // One request, no retry. May also throw; `decide()` reads a throw as `failed`, or `timeout`
  // when its signal was aborted.
  decide(request: DecisionModelRequest): Promise<DecisionModelReply>;
}

let _impl: IDecisionModel | undefined;

export function registerDecisionModel(impl: IDecisionModel): void {
  _impl = impl;
}

export function getDecisionModel(): IDecisionModel {
  if (!_impl) {
    throw new Error('IDecisionModel not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetDecisionModel(): void {
  _impl = undefined;
}
