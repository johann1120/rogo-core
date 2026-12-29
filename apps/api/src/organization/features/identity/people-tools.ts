import { grantCreateBodySchema } from '@rogo/api-schemas';
import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { recordDecision } from '../../core/ports/Grants.port.js';
import { giveGrant, registerPerson, removeGrant } from './people.routes.js';
import { editSystem, registerSystem, systemsAll } from './systems.routes.js';

function storedPerson({ personId }: Viewer): string {
  if (personId === undefined)
    throw new HttpError(
      recordDecision(403, undefined, 'rogo.admin'),
      'FORBIDDEN',
      'Stored operator required.',
    );
  return personId;
}

export const PEOPLE_TOOLS = {
  person_invite: {
    effect: 'act',
    description:
      'Add a person to Rogo by `name` and the `identities` they sign in with. They can do nothing until person_grant gives them a role. For a customer’s site use site_person_invite.',
    run: async (_by, body, viewer) => {
      storedPerson(viewer);
      return registerPerson(body);
    },
  },
  person_grant: {
    effect: 'act',
    description:
      'Give a person a `role` at a `place` and everything under it. `personId` is in person_invite’s answer and in site_people, the place ids in org_list.',
    run: async (_by, { personId, role, place }, viewer) =>
      giveGrant(personId, grantCreateBodySchema.parse({ role, place }), storedPerson(viewer)),
  },
  person_grant_remove: {
    effect: 'act',
    description:
      'Take one grant from a person (`grantId` from person_grant or site_people). Their other grants stay.',
    run: async (_by, { grantId }, viewer) => ({
      removed: await removeGrant(grantId, storedPerson(viewer)),
    }),
  },
  systems_list: {
    effect: 'read',
    description:
      'Every System that may call Rogo: its Auth0 client id, its customer (none: an operations System), where its proposals go, and whether it is on.',
    run: async () => ({ systems: await systemsAll() }),
  },
  system_add: {
    effect: 'act',
    description:
      'Let a System call Rogo: its `name`, `auth0ClientId` and `customerId`. A null customer makes it an operations System, which reads across customers.',
    run: (by, body) => registerSystem(body, by),
  },
  system_change: {
    effect: 'act',
    description:
      'Change a System (`systemId` from systems_list), or switch it off with `active: false`. What you leave out stays.',
    run: (_by, { systemId, ...body }) => editSystem(systemId, body),
  },
} as const satisfies Partial<EditorTools>;
