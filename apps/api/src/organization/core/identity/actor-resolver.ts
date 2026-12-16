import { type Actor, person } from '../../../shared/core/domain/actor.js';
import { isSiteSubject } from '../../../shared/core/domain/site-subject.js';
import {
  type Actors,
  clientIdOf,
  isMachineSubject,
  UnknownSystemError,
} from '../ports/Actors.port.js';
import { recordDecision } from '../ports/Grants.port.js';
import { type PeopleStore, resolveIdentity } from '../ports/PeopleStore.port.js';
import type { ISystemStore } from './ports/SystemStore.port.js';

export class ActorResolver implements Actors {
  constructor(
    private readonly systems: ISystemStore,
    private readonly people?: Pick<PeopleStore, 'byIdentity'>,
  ) {}

  private async resolvePerson(sub: string): Promise<Actor> {
    if (isSiteSubject(sub))
      throw Object.assign(new Error('Unknown person'), {
        statusCode: recordDecision(403),
        code: 'UNKNOWN_PERSON',
      });
    if (!this.people) return person(sub);
    const match = await resolveIdentity(this.people, sub).catch((error: unknown) => {
      throw Object.assign(new Error('Identity lookup unavailable', { cause: error }), {
        statusCode: recordDecision(503),
        code: 'IDENTITY_UNAVAILABLE',
      });
    });
    if (!match)
      throw Object.assign(new Error('Unknown person'), {
        statusCode: recordDecision(403),
        code: 'UNKNOWN_PERSON',
      });
    return { ...person(sub), personId: match.id };
  }

  async resolve(sub: string): Promise<Actor> {
    if (!isMachineSubject(sub)) return this.resolvePerson(sub);
    const clientId = clientIdOf(sub);
    const system = await this.systems.byClientId(clientId);
    if (system?.active !== true) throw new UnknownSystemError(clientId, system !== null);
    return {
      kind: 'system',
      systemId: system.id,
      name: system.name,
      customerId: system.customerId,
      // Only an operations System has one (_plans/cr-retro/bots-work-items-messaging-routines.md).
      ...(system.proposesForCustomerId !== null && {
        proposesForCustomerId: system.proposesForCustomerId,
      }),
    };
  }

  async names(systemIds: readonly string[]): Promise<Map<string, string>> {
    if (systemIds.length === 0) return new Map();
    const systems = await this.systems.byIds([...new Set(systemIds)]);
    return new Map(systems.map((system) => [system.id, system.name]));
  }
}
