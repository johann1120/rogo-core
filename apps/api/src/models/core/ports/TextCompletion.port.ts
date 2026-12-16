// One-shot text completion: a prompt in, the model's text out. The narrowest
// seam a piece of core/feature code needs when it wants an LLM opinion and
// nothing else — no tools, no session, no transcript, no cost accounting.
//
// It exists so feature code stops reaching past core into a vendor SDK. Two
// callers today (triage's LLM refinement, the consistency oracle's plan-
// adherence judge) previously imported '@anthropic-ai/claude-agent-sdk'
// directly AND spread `{...process.env}` into the agent subprocess, leaking
// every credential on the box. The adapter behind this port routes through
// `buildSubprocessEnv`, which injects the subscription's token and strips the
// rest.
//
// Both callers are best-effort: they catch and fall back to a deterministic
// result. So `complete` THROWS on a provider/transport error — the caller
// decides, not the port. A run the model itself ended as failed throws too
// (`TextCompletionFailedError`, run-logging 2.7): its text is never returned
// as the answer.

import type { ClaudeApiKeyUse } from '../../../platform/core/domain/settings/harnesses.js';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';

export interface TextCompletionOptions {
  // Model id or alias ('haiku' / 'sonnet' / 'opus'). Required — no default,
  // no env-sniffing; the caller states which model it wants.
  model: string;
  // Which credential the subprocess gets. Explicit, per call. Claude runs on
  // the operator's subscription only (llm-provider-design D13): the adapter
  // refuses 'api_key', which stays in the type only because frozen triage's
  // retired LLM step still names it (the boot refuses `TRIAGE_LLM`, so that
  // call never runs). Throws if the subscription's token is unset.
  authMode: 'subscription' | 'api_key';
  // What the completion is for, as far as ANTHROPIC_API_KEY is concerned
  // (_plans/claude-api-key-per-use.md): on the key only for a use `harnesses.claudeCode.apiKeyFor`
  // lists, while `harnesses.claudeCode.useApiKey` is on. Absent = never on the key.
  apiKeyUse?: ClaudeApiKeyUse;
  // What the completion is for (`plan_adherence`, `seed_quality`), on its `text_completion.done`
  // line (run-logging 2.7).
  purpose?: string;
  // The run it is part of, when the caller is not already in its frame: the adapter enters them
  // for its lines (`withRunContext`). Inside a frame they can be left out.
  changeRequestId?: string;
  activityRecordId?: string;
}

// A completion the model's run itself ended as failed (an assistant turn flagged `error`, a
// result flagged `is_error`): what it said is the failure's evidence, never an answer
// (run-logging 2.7). `evidence` is bounded and secret-scrubbed (`failureEvidence`).
export class TextCompletionFailedError extends Error {
  readonly model: string;
  // The SDK result's subtype (`error_during_execution`, …); null when the stream ended without one.
  readonly subtype: string | null;
  // What the run said, bounded and scrubbed: never the raw text, which an error serializer would
  // log whole.
  readonly evidence: string | undefined;

  constructor(
    message: string,
    failed: { readonly model: string; readonly subtype: string | null; readonly text: string },
  ) {
    super(message);
    this.name = 'TextCompletionFailedError';
    this.model = failed.model;
    this.subtype = failed.subtype;
    this.evidence = failureEvidence(failed.text);
  }
}

export interface ITextCompletion {
  // Returns the model's final text (trimmed of nothing — callers parse it).
  // Throws on a provider or transport failure.
  complete(prompt: string, options: TextCompletionOptions): Promise<string>;
}

let _impl: ITextCompletion | undefined;

export function registerTextCompletion(impl: ITextCompletion): void {
  _impl = impl;
}

export function getTextCompletion(): ITextCompletion {
  if (!_impl) {
    throw new Error('ITextCompletion not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetTextCompletion(): void {
  _impl = undefined;
}
