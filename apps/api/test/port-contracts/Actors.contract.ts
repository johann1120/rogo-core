// The Actors port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage4.md, 11; the
// Liskov row of "How SOLID applies"): `ActorResolver` over a systems store. Run over the fake
// store in `pnpm check` (Actors.fake.spec.ts) and over Prisma on the e2e database
// (test/e2e/organization/actors.contract.e2e.spec.ts).
//
// A person; a registered system; an unknown client refused; a deactivated one refused; systems
// named by id; one system per client id.

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  ClientIdTakenError,
  SystemNotFoundError,
} from '../../src/organization/core/identity/errors.js';
import type {
  ISystemStore,
  StoredSystem,
} from '../../src/organization/core/identity/ports/SystemStore.port.js';
import { type Actors, UnknownSystemError } from '../../src/organization/core/ports/Actors.port.js';

// A client id no other run has used: the e2e database is shared.
const clientId = () => `contract-${randomUUID().slice(0, 12)}`;

export interface ActorsContractHarness {
  actors: Actors;
  systems: ISystemStore;
  // Removes these systems.
  reset(systemIds: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

export function describeActorsContract(
  name: string,
  factory: () => Promise<ActorsContractHarness>,
): void {
  describe(`Actors contract — ${name}`, () => {
    let h: ActorsContractHarness;
    let added: string[] = [];

    async function add(
      over: { name?: string; auth0ClientId?: string; customerId?: string } = {},
    ): Promise<StoredSystem> {
      const system = await h.systems.add({
        name: over.name ?? 'Postmortems',
        auth0ClientId: over.auth0ClientId ?? clientId(),
        customerId: over.customerId ?? randomUUID(),
        createdBy: 'auth0|ops',
      });
      added.push(system.id);
      return system;
    }

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset(added);
      added = [];
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('reads any other subject as a person', async () => {
      await expect(h.actors.resolve('auth0|alice')).resolves.toEqual({
        kind: 'person',
        sub: 'auth0|alice',
      });
      await expect(h.actors.resolve('dev-bypass-user')).resolves.toEqual({
        kind: 'person',
        sub: 'dev-bypass-user',
      });
      // A subject that only mentions `@clients` is not a machine token.
      await expect(h.actors.resolve('auth0|pm@clients.example')).resolves.toMatchObject({
        kind: 'person',
      });
    });

    it('reads a machine token as the active system registered for its client', async () => {
      const customerId = randomUUID();
      const system = await add({ customerId });
      expect(system).toMatchObject({ builtIn: false, active: true, createdBy: 'auth0|ops' });
      await expect(h.actors.resolve(`${String(system.auth0ClientId)}@clients`)).resolves.toEqual({
        kind: 'system',
        systemId: system.id,
        name: 'Postmortems',
        customerId,
      });
    });

    it('reads an operations System with the customer its proposals go to', async () => {
      const proposesFor = randomUUID();
      const system = await h.systems.add({
        name: 'Rogo ops bots',
        auth0ClientId: clientId(),
        customerId: null,
        proposesForCustomerId: proposesFor,
        createdBy: 'auth0|ops',
      });
      added.push(system.id);
      expect(system.proposesForCustomerId).toBe(proposesFor);
      await expect(h.actors.resolve(`${String(system.auth0ClientId)}@clients`)).resolves.toEqual({
        kind: 'system',
        systemId: system.id,
        name: 'Rogo ops bots',
        customerId: null,
        proposesForCustomerId: proposesFor,
      });
      const cleared = await h.systems.update(system.id, { proposesForCustomerId: null });
      expect(cleared.proposesForCustomerId).toBeNull();
      await expect(
        h.systems.update(system.id, {
          customerId: randomUUID(),
          proposesForCustomerId: randomUUID(),
        }),
      ).rejects.toThrow(/systems_proposals_customer/);
    });

    it('refuses a machine token no system is registered for', async () => {
      await add();
      const client = clientId();
      const refusal = h.actors.resolve(`${client}@clients`);
      await expect(refusal).rejects.toBeInstanceOf(UnknownSystemError);
      await expect(refusal).rejects.toMatchObject({ clientId: client, inactive: false });
    });

    it('refuses the token of a deactivated system, from the next request on', async () => {
      const system = await add();
      const sub = `${String(system.auth0ClientId)}@clients`;
      await expect(h.actors.resolve(sub)).resolves.toMatchObject({ kind: 'system' });
      await h.systems.update(system.id, { active: false });
      await expect(h.actors.resolve(sub)).rejects.toMatchObject({
        name: 'UnknownSystemError',
        inactive: true,
      });
    });

    it('names systems by id, active or not, leaving out an id it does not know', async () => {
      const system = await add();
      await h.systems.update(system.id, { active: false });
      const names = await h.actors.names([system.id, randomUUID()]);
      expect([...names]).toEqual([[system.id, 'Postmortems']]);
      expect(await h.actors.names([])).toEqual(new Map());
    });

    it('keeps one system per client id, and edits what it is given', async () => {
      const first = await add({ name: 'Postmortems' });
      const second = await add({ name: 'Alerts' });
      await expect(
        h.systems.add({
          name: 'Again',
          auth0ClientId: String(first.auth0ClientId),
          customerId: randomUUID(),
          createdBy: null,
        }),
      ).rejects.toBeInstanceOf(ClientIdTakenError);
      await expect(
        h.systems.update(second.id, { auth0ClientId: String(first.auth0ClientId) }),
      ).rejects.toBeInstanceOf(ClientIdTakenError);
      await expect(h.systems.update(randomUUID(), { active: false })).rejects.toBeInstanceOf(
        SystemNotFoundError,
      );

      const renamed = await h.systems.update(second.id, { name: 'Alerting' });
      expect(renamed).toMatchObject({
        name: 'Alerting',
        auth0ClientId: second.auth0ClientId,
        active: true,
      });
      await expect(h.systems.byClientId(String(second.auth0ClientId))).resolves.toEqual(renamed);
      // Listed by name, after Rogo's own.
      const listed = (await h.systems.list()).filter((s) => added.includes(s.id));
      expect(listed.map((s) => s.name)).toEqual(['Alerting', 'Postmortems']);
    });
  });
}
