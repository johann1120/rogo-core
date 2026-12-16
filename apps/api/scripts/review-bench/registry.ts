// The review bench's candidate checks, by name (`pnpm review:bench -- --check <name>`). Adding one
// is its module under `checks/` and one entry here. Each is loaded only when it is asked for, so a
// check that wires the api's ports costs nothing to a run of another.

import type { BenchCheck } from './check.js';
import type { ReplayMode } from './replay.js';

export interface CheckEntry {
  name: string;
  description: string;
  load: () => Promise<BenchCheck>;
}

export const CHECKS: readonly CheckEntry[] = [
  {
    name: 'gate-today',
    description:
      "today's submit gate (judgeGate: the obligation ledger's conformance and evidence rules, the detailed design's own rules) on the delivered result.json at the base SHA",
    load: () => import('./checks/gate-today.js').then((module) => module.gateTodayCheck),
  },
  {
    name: 'gate-today-hld',
    description:
      "today's high-level design submit gate (judgeGate over solutionDesignContract: the obligation ledger's conformance and evidence rules, the solution design's own rules) on the delivered result.json at the base SHA — run over the review-bench-hld corpus",
    load: () => import('./checks/gate-today.js').then((module) => module.gateTodayHldCheck),
  },
  // `judge-today` — the obligation judge as it stood — measured Phase 0's Baseline
  // (`.review-bench/judge-today/2026-11-04.md`) and went with the judge (verified-review-cycle 11.4).
  {
    name: 'claims-deterministic',
    description:
      "the submit gate's deterministic claim checks (resolveClaimFacts → checkClaims, claim-rule.ts) on each design's claims at the base SHA: the labelled claims of 0.2 and the claims the doer wrote",
    load: () =>
      import('./checks/claims-deterministic.js').then((module) => module.claimsDeterministicCheck),
  },
  {
    name: 'claims-verified',
    description:
      'the one claim verifier as the doer session runs it: the deterministic claim checks, then the reading verifier (IClaimVerifier → SubscriptionClaimVerifier, repo read tools in a look-only copy of the base SHA) on the claims they leave for reading; and read_all — every labelled claim sent to reading, for a flip rate and catch rate per claim kind',
    load: () => import('./checks/claims-verified.js').then((module) => module.claimsVerifiedCheck),
  },
  {
    name: 'known-facts',
    description:
      "the known facts (verified-review-cycle 10): the first class-K finding's refuted doc claims proposed and accepted as facts, then every later design's doc_fact claims on those facts' sources checked against them (the facts document as data, before it lands), with each fact's standing on its source and its delivery by area",
    load: () => import('./checks/known-facts.js').then((module) => module.knownFactsCheck),
  },
];

// The replay bench (verified-review-cycle 5.10, `--replay`): not a check of one design, a mode of
// its own — CR-14 and CR-15's recorded rounds re-reviewed with the checkpoint brief, scored against
// the next recorded round (`replay.ts`, `replay-run.ts`). Loaded only when asked for: it wires the
// api's ports and a model.
export function loadReplay(): Promise<ReplayMode> {
  return import('./replay-run.js').then((module) => module.replayMode);
}

export class UnknownCheckError extends Error {
  constructor(name: string, known: readonly string[]) {
    super(`review-bench: no check named '${name}' — known: ${known.join(', ')}`);
    this.name = 'UnknownCheckError';
  }
}

/** The entry named `name`; throws `UnknownCheckError` naming the known ones. */
export function findCheck(name: string, entries: readonly CheckEntry[] = CHECKS): CheckEntry {
  const entry = entries.find((candidate) => candidate.name === name);
  if (entry === undefined) {
    throw new UnknownCheckError(
      name,
      entries.map((candidate) => candidate.name),
    );
  }
  return entry;
}

/** The entry's check, loaded; throws when the module's check is named otherwise. */
export async function loadCheck(entry: CheckEntry): Promise<BenchCheck> {
  const check = await entry.load();
  if (check.name !== entry.name) {
    throw new Error(
      `review-bench: the registry's '${entry.name}' loaded a check named '${check.name}'`,
    );
  }
  return check;
}
