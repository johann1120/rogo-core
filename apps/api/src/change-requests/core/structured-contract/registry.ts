// The contract registry (machinery §1.4) — the OCP extension point. Adding a
// structured activity is a folder plus one roster line; the executor, the
// runner and the persister are closed against modification.
//
// Fail-loud on an unknown id: a seeded `structuredContract` naming a contract
// nobody registered is a wiring bug, never a silent fall-back to the prose
// path.

import type { FeatureContract, PromptBriefRun, StructuredContract } from './contract.js';

const registry = new Map<string, StructuredContract<never, never>>();

// A feature's contracts (chunk 4b), kept apart: nothing that walks a change
// request's activities — the conformance suite, the prompt flags, a seeded
// `Activity.structured_contract` — may find one, and a feature never reaches a
// CR's contract by its id.
const featureRegistry = new Map<string, FeatureContract<never, never>>();

export function registerStructuredContract<TPayload, TGateCtx>(
  contract: StructuredContract<TPayload, TGateCtx>,
): void {
  const existing = registry.get(contract.id);
  if (existing && existing !== (contract as unknown as StructuredContract<never, never>)) {
    throw new Error(
      `Structured contract "${contract.id}" is already registered by a different object; ` +
        `a breaking change must register a new versioned id (e.g. "${contract.activityType}@2").`,
    );
  }
  registry.set(contract.id, contract as unknown as StructuredContract<never, never>);
}

export function getStructuredContract(id: string): StructuredContract {
  const contract = registry.get(id);
  if (!contract) {
    const known =
      [...registry.keys()].toSorted((a, b) => a.localeCompare(b)).join(', ') || '(none registered)';
    throw new Error(
      `Structured contract "${id}" is not registered. Known contracts: ${known}. ` +
        `Import the activity roster at bootstrap, or fix the Activity.structured_contract seed.`,
    );
  }
  return contract;
}

// Whether the activity behind this contract id attests its producers' obligation lists
// (`attestsObligations`). False for no contract or an unregistered id: a prompt is never refused
// over it.
export function contractAttestsObligations(id: string | null): boolean {
  if (id === null) return false;
  return registry.get(id)?.attestsObligations !== undefined;
}

// Whether the work the activity behind this contract id attests is code that exists
// (`attestsObligations.codeExists`, a code review). False for no contract or an unregistered id.
export function contractAttestsCode(id: string | null): boolean {
  if (id === null) return false;
  return registry.get(id)?.attestsObligations?.codeExists === true;
}

// Whether the contract behind this id declares it reads the upstream gates' verdict record
// (`readsUpstreamVerdicts`, verified-review-cycle 7.1) — the answer for a run told no upstream; a
// run told one reads it by its level (`readsSettledUpstream`, plan-review-on-the-shared-doer-
// reviewer-base 3.5). False for no contract or an unregistered id.
export function contractReadsUpstreamVerdicts(id: string | null): boolean {
  if (id === null) return false;
  return registry.get(id)?.readsUpstreamVerdicts === true;
}

// Whether the activity behind this contract id is a reviewer: it attests its producers' obligation
// lists (`attestsObligations`) or sits on the reviewer side of the review protocol. False for no
// contract or an unregistered id.
export function contractReviews(id: string | null): boolean {
  if (id === null) return false;
  const contract = registry.get(id);
  if (contract === undefined) return false;
  return contract.attestsObligations !== undefined || contract.reviewProtocol?.side === 'reviewer';
}

// Whether the activity behind this contract id answers its obligation list in
// `documentConformance` rows (`answersObligations`). False for no contract or an unregistered id
// — like the capability above, a prompt is never refused over it.
export function contractAnswersObligations(id: string | null): boolean {
  if (id === null) return false;
  return registry.get(id)?.answersObligations !== undefined;
}

// The section of the user message this contract renders from its prior
// outputs and what the run was told (`promptBrief`). Null for no contract, an
// unregistered id or a contract with no brief — like the flag above, a prompt
// is never refused over it.
export function contractPromptBrief(
  id: string | null,
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>,
  run: PromptBriefRun,
): string | null {
  if (id === null) return null;
  const contract = registry.get(id);
  if (contract === undefined) return null;
  return contract.promptBrief?.(priorOutputs, run) ?? null;
}

export function listStructuredContracts(): StructuredContract[] {
  return [...registry.values()];
}

// Test-only: drop every registration (the roster re-registers on import).
export function resetStructuredContracts(): void {
  registry.clear();
}

// Test-only: drop one registration, so a fixture contract does not outlive its spec file.
export function unregisterStructuredContractForTest(id: string): void {
  registry.delete(id);
}

// Same rules as a CR's: one object per id, a breaking change registers a new
// id. An id a CR's contract already holds is refused too — the audit record
// and the logs name a contract by its id alone.
export function registerFeatureContract<TPayload, TGateCtx>(
  contract: FeatureContract<TPayload, TGateCtx>,
): void {
  if (registry.has(contract.id)) {
    throw new Error(
      `Feature contract "${contract.id}" collides with a change request's contract of the same id.`,
    );
  }
  const existing = featureRegistry.get(contract.id);
  if (existing && existing !== (contract as unknown as FeatureContract<never, never>)) {
    throw new Error(
      `Feature contract "${contract.id}" is already registered by a different object; ` +
        `a breaking change must register a new versioned id (e.g. "${contract.activityType}@2").`,
    );
  }
  featureRegistry.set(contract.id, contract as unknown as FeatureContract<never, never>);
}

// Fail-loud on an unknown id, as for a CR's.
export function getFeatureContract(id: string): FeatureContract {
  const contract = featureRegistry.get(id);
  if (!contract) {
    const known =
      [...featureRegistry.keys()].toSorted((a, b) => a.localeCompare(b)).join(', ') ||
      '(none registered)';
    throw new Error(
      `Feature contract "${id}" is not registered. Known feature contracts: ${known}. ` +
        `Register it where the feature is wired.`,
    );
  }
  return contract;
}

// Test-only.
export function resetFeatureContracts(): void {
  featureRegistry.clear();
}
