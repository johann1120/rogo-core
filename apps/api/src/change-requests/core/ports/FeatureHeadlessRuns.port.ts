// A feature's headless run of its contract (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The headless path"): the host that obtains the submission — the
// agent's harness run once in the feature's workspace, or the Null agent's
// canned payload — and, once the engine is done with it, the run's record
// under the feature's owner, as a CR's headless run records its own.
//
// The agents layer implements it; a feature's workflow activity holds the
// engine and this port, and never a harness.

import type { HeadlessRunCaps } from '../../../agent-execution/core/domain/agent.js';
import type { LookOnlyCopyAccess } from '../../../models/core/domain/subscriptions/look-only-copy.js';
import type { LeaseKind } from '../../../models/core/domain/subscriptions/subscription.js';
import type { ClaudeApiKeyUse } from '../../../platform/core/domain/settings/harnesses.js';
import type { FeatureRunOwner } from '../domain/run-owner.js';
import type { ActivityHost, ContractScenario } from '../structured-contract/index.js';

export interface FeatureHeadlessRunInput {
  owner: FeatureRunOwner;
  // Frozen by the launcher where one exists; otherwise captured when opened.
  caps?: HeadlessRunCaps;
  repositoryId?: string | null;
  agentId: string;
  // Where it runs, and what it may read outside it.
  workspace: { cwd: string; readOnlyDirs: string[] };
  // The feature's system prompt; the engine's output schema is added to it.
  systemPrompt: string;
  // The first message.
  prompt: string;
  correlationId: string;
  // The Null agent's canned payload. Ignored for a model.
  nullScenario?: ContractScenario;
  // How the run takes its subscription (_plans/cr-retro/run-analysis-service.md, 6.1). The
  // agent's fallback chain is always on; these shape it: the lease kind (`analysis` for a model
  // analysis), the slot wait (0 asks once), the families to pass over, when the hosting attempt
  // ends, and a throwaway copy a `checked` link (Codex) runs in.
  subscription?: FeatureRunSubscription;
  // Stops the run: a caller that cannot wait past a cap (a step's `ask_about_runs`).
  signal?: AbortSignal;
  onEvent?: (body: import('@rogo/api-schemas').SessionEventBody) => void;
  // What the run is for, as far as ANTHROPIC_API_KEY is concerned (_plans/claude-api-key-per-use.md):
  // carried into the run's `RunParams`. Absent = never on the key.
  apiKeyUse?: ClaudeApiKeyUse;
}

export interface FeatureRunSubscription {
  leaseKind?: LeaseKind;
  slotWaitMs?: number;
  deadlineAt?: number;
  lookOnlyCopy?: LookOnlyCopyAccess;
}

// What the run spent and on which link, once it ran (run-analysis-service 6.5).
export interface FeatureRunUsage {
  model: string;
  harness: string;
  tokensInput: number;
  tokensOutput: number;
  costUsd: number | null;
  subscription: Record<string, unknown> | null;
  // How the run reached its model — the run's own auth mode, which every fallback link runs on and
  // its session row records (tokens-and-cost-everywhere 5.2). Null when not known.
  authMode: 'subscription' | 'api_key' | 'none' | null;
  // The cached share of tokensInput the run reported; null when it reported none (unknown, never
  // 0). A measured 0 is 0.
  tokensCachedInput: number | null;
}

export interface FeatureHeadlessRun {
  host: ActivityHost;
  // Null before the run, and for the Null agent.
  usage(): FeatureRunUsage | null;
  // Records the run — its session, turns and model requests, priced — under
  // the owner. Best-effort; a run the host never made records nothing.
  finish(outcome: { delivered: boolean; message?: string }): Promise<void>;
}

export interface FeatureHeadlessRuns {
  // Refuses an agent that runs no model and is not the Null agent (a person,
  // a system agent), and a model agent whose profile is not headless.
  open(input: FeatureHeadlessRunInput): Promise<FeatureHeadlessRun>;
}

let _impl: FeatureHeadlessRuns | undefined;

export function registerFeatureHeadlessRuns(impl: FeatureHeadlessRuns): void {
  _impl = impl;
}

export function getFeatureHeadlessRuns(): FeatureHeadlessRuns {
  if (!_impl) {
    throw new Error('FeatureHeadlessRuns not wired. Call wireSharedPorts() first.');
  }
  return _impl;
}

export function resetFeatureHeadlessRuns(): void {
  _impl = undefined;
}
