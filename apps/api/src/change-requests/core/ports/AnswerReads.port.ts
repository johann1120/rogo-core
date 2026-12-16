// The reads an `answer_*` block makes in the api (model-step-tools 10.1): the toolset catalog's own
// rows, each run for the caller as a conversation or the editor would run it — the same grants,
// the same customer, the same subjects. The editor bridge reads over HTTP instead; both hand the
// one assembly (`agent-interface/answers/compose.ts`) an `AnswerReads`.
//
// A port because the catalog's guard is the conversation layer's (`agent-execution/core/
// conversations/catalog-reads.ts`), and the composition root hands it in.

import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import type { AnswerReads } from '../agent-interface/answers/compose.js';

// The reads `names` may make for `caller`; a name the caller is not offered is refused
// `NOT_OFFERED` at its call.
export type AnswerReadsFor = (caller: ToolCaller, names: readonly string[]) => Promise<AnswerReads>;

let _impl: AnswerReadsFor | undefined;

export function registerAnswerReads(impl: AnswerReadsFor): void {
  _impl = impl;
}

export function getAnswerReads(): AnswerReadsFor {
  if (!_impl) throw new Error('AnswerReads not wired. Call wireInfrastructurePorts() first.');
  return _impl;
}

export function resetAnswerReads(): void {
  _impl = undefined;
}
