// Resolves system prompt templates for activities. Reads the markdown file
// at Activity.prompt_template_path (worktree override → PROMPT_ROOT fallback)
// and interpolates `{crNumber}`, `{crTitle}`, `{repositoryName}`, and phase
// placeholders from the AgentContext.

import type { AgentContext } from '../../../agent-execution/core/domain/agent.js';

// G2 — the resolved prompt plus the join keys that pin a run to the exact
// instruction version that produced it.
export interface PromptResolution {
  // Resolved + interpolated prompt text.
  text: string;
  // sha256:<12> of the resolved text (matches the `agent.prompt.resolved` log).
  promptHash: string;
  // git blob SHA-1 of the RAW template file (pre-interpolation) — pins the run
  // to the exact committed version of the prompt file.
  templateSha: string;
  // Which path resolved (per-CR override or the global PROMPT_ROOT fallback).
  sourcePath: string;
}

export interface IPromptResolver {
  resolve(activityType: string, context: AgentContext): Promise<string>;
  // G2 — like resolve(), but also returns the prompt/template fingerprints.
  resolveWithMeta(activityType: string, context: AgentContext): Promise<PromptResolution>;
}

let _impl: IPromptResolver | undefined;

export function registerPromptResolver(impl: IPromptResolver): void {
  _impl = impl;
}

export function getPromptResolver(): IPromptResolver {
  if (!_impl) {
    throw new Error('IPromptResolver not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetPromptResolver(): void {
  _impl = undefined;
}
