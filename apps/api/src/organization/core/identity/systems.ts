// The systems that may call, as the Systems page lists, adds and edits them
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 11 "The page"). A person's writes
// only: the routes refuse a system by default. Deactivating is an edit (`active: false`); a
// system is never deleted, so the work items it created keep its name. A system of no customer is
// an operations System (_plans/cr-retro/hermes-bot-platform.md, 4.1): Rogo's own, served only the
// `ops` toolset, and proposes work items into the customer it names
// (`proposesForCustomerId`, _plans/cr-retro/bots-work-items-messaging-routines.md, 1.2) — which a
// System of a customer never names: it proposes into its own.

import { getLogger } from '../../../logger.js';
import type { RecordedActor } from '../../../shared/core/domain/actor.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { getOrgDirectory } from '../ports/OrgDirectory.port.js';

import {
  BuiltInSystemError,
  ProposalsCustomerError,
  SystemNotFoundError,
  UnknownCustomerError,
} from './errors.js';
import { getSystemStore, type StoredSystem, type SystemChange } from './ports/SystemStore.port.js';

export interface SystemInput {
  name: string;
  auth0ClientId: string;
  // Null: an operations System.
  customerId: string | null;
  // An operations System's proposals customer.
  proposesForCustomerId?: string | null | undefined;
}

async function refuseUnknownCustomer(customerId: string | null): Promise<void> {
  if (customerId !== null && (await getOrgDirectory().customer(customerId)) === null) {
    throw new UnknownCustomerError(customerId);
  }
}

export async function listSystems(): Promise<StoredSystem[]> {
  return getSystemStore().list();
}

export async function addSystem(input: SystemInput, by: RecordedActor): Promise<StoredSystem> {
  const proposesFor = input.proposesForCustomerId ?? null;
  if (input.customerId !== null && proposesFor !== null) {
    throw new ProposalsCustomerError(input.name);
  }
  await refuseUnknownCustomer(input.customerId);
  await refuseUnknownCustomer(proposesFor);
  const added = await getSystemStore().add({
    name: input.name,
    auth0ClientId: input.auth0ClientId,
    customerId: input.customerId,
    proposesForCustomerId: proposesFor,
    createdBy: actorId(by),
  });
  // A machine identity that may now call: security relevant, so one line (run-logging 14.3).
  getLogger().info(
    {
      systemId: added.id,
      name: added.name,
      auth0ClientId: added.auth0ClientId,
      systemCustomerId: added.customerId,
      proposesForCustomerId: added.proposesForCustomerId,
      by: actorId(by),
    },
    'system.added',
  );
  return added;
}

// Edit or deactivate. Rogo's own is refused: it has no client id to change and is never off.
export async function changeSystem(id: string, change: SystemChange): Promise<StoredSystem> {
  const store = getSystemStore();
  const [current] = await store.byIds([id]);
  if (current === undefined) throw new SystemNotFoundError(id);
  if (current.builtIn) throw new BuiltInSystemError(current.name);
  if (change.customerId !== undefined && change.customerId !== current.customerId) {
    await refuseUnknownCustomer(change.customerId);
  }
  const customerId = change.customerId === undefined ? current.customerId : change.customerId;
  const proposesFor =
    change.proposesForCustomerId === undefined
      ? current.proposesForCustomerId
      : change.proposesForCustomerId;
  if (customerId !== null && proposesFor !== null) {
    throw new ProposalsCustomerError(change.name ?? current.name);
  }
  if (proposesFor !== current.proposesForCustomerId) await refuseUnknownCustomer(proposesFor);
  const changed = await store.update(id, change);
  // Who changed it is the request's actor, on the line from its frame (run-logging 14.3).
  getLogger().info(
    {
      systemId: id,
      name: changed.name,
      changed: Object.keys(change).filter((key) => change[key as keyof SystemChange] !== undefined),
      active: changed.active,
      auth0ClientId: changed.auth0ClientId,
      systemCustomerId: changed.customerId,
    },
    'system.changed',
  );
  return changed;
}
