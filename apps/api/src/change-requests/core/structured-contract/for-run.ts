// The contract a run of a change request's step takes (_plans/settings-registry/settings-registry.md,
// 5.1 / 5.2a and 1.3): the registered contract built for that change request's frozen settings.
// Called once where a run with a submit starts — the headless run (`contract-run.ts`), a hosted
// session (`AgentSessionService`) and a person's brief (`human-loop.ts`) — and the resolved object
// is handed down. Every reader of stored data keeps the registered contract.
//
// The reader of the frozen values is handed in: nothing under core/structured-contract resolves a
// port from the registry (depcruise `structured-contract-not-to-port-getters`). Callers pass it
// lazily, so a contract that takes no setting never reads the database.

import type { FrozenSettings } from '../../../platform/core/domain/settings/frozen.js';
import { frozenValue, frozenValueOrBefore } from '../../../platform/core/domain/settings/frozen.js';
import {
  RECHECK_SCOPE,
  TICK_LAPSE,
} from '../../../platform/core/domain/settings/review-and-ship.js';
import type { ContractRunFacts, StructuredContract } from './contract.js';
import { findingContract } from './finding-contract.js';
import { findingRevisionContract } from './finding-revision-contract.js';
import { getStructuredContract } from './registry.js';

// A change request's frozen settings, by its id; null when none were recorded (a change request
// started before the freeze existed), which reads the code defaults.
export type ReadFrozenSettings = (changeRequestId: string) => Promise<FrozenSettings | null>;

// `run`: what the run is (`ContractRunFacts`) — a doer's revise is built as its revise variant
// (obligation-list-review-and-scoped-revision 3.2). Every caller passes it: the headless run and a
// person's brief from the execute input's failed list, a hosted session and the finalizer from the
// run's own record.
//
// A reviewer (`attestsObligations`) takes a setting too, whatever its own `forSettings`: what it
// re-checks after a failed round (`review-and-ship.recheckScope`, obligation-list-review-and-
// scoped-revision 4.3), put on by `withRecheckScope`.
export async function contractForRun(
  id: string,
  changeRequestId: string,
  readFrozen: ReadFrozenSettings,
  run?: ContractRunFacts,
): Promise<StructuredContract> {
  const contract = getStructuredContract(id);
  if (contract.forSettings === undefined && contract.attestsObligations === undefined) {
    return contract;
  }
  const frozen = await readFrozen(changeRequestId);
  const built = contract.forSettings === undefined ? contract : contract.forSettings(frozen, run);
  const scoped = withRecheckScope(built, frozen);
  if (run?.findingProtocol !== 2) return scoped;
  return scoped.reviewProtocol?.side === 'doer'
    ? findingRevisionContract(scoped)
    : findingContract(scoped);
}

// One `failed` variant per contract object and tick binding, built once.
const failedVariants = new WeakMap<StructuredContract, StructuredContract>();
const obligationBoundVariants = new WeakMap<StructuredContract, StructuredContract>();

/**
 * A reviewer built for its change request's `review-and-ship.recheckScope` (4.3): under `failed`
 * (the default since verified-review-cycle 5.6 — so also with no frozen settings, or a snapshot
 * without the key), the same contract marked `recheckScope: 'failed'` — the engine then hands an
 * agent's run the confirms it carries; under `all`, frozen explicitly, the contract itself. A
 * contract that attests nothing is returned as it is.
 *
 * Under `failed`, also marked `tickLapse: 'obligation'` when the change request froze
 * `review-and-ship.tickLapse` at `obligation` (design-levels-adoption 2.4): its ticks are bound to
 * each obligation's own digest. A snapshot without that key — no snapshot at all, or one taken
 * before 2.4 — keeps the list digest it started with. PURE: never mutates the contract.
 */
export function withRecheckScope(
  contract: StructuredContract,
  frozen: FrozenSettings | null,
): StructuredContract {
  if (contract.attestsObligations === undefined) return contract;
  if (frozenValue(frozen, RECHECK_SCOPE) !== 'failed') return contract;
  if (contract.recheckScope === 'failed') return contract;
  const bound = frozenValueOrBefore(frozen, TICK_LAPSE, 'list') === 'obligation';
  const variants = bound ? obligationBoundVariants : failedVariants;
  const known = variants.get(contract);
  if (known !== undefined) return known;
  const built: StructuredContract = {
    ...contract,
    recheckScope: 'failed',
    ...(bound && { tickLapse: 'obligation' as const }),
  };
  variants.set(contract, built);
  return built;
}
