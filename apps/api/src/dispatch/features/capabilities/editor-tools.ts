import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getCapabilityService } from '../../core/capabilities/CapabilityService.js';
import { orCapabilityHttp } from './capabilities.routes.js';

async function capabilityOf(customerId: string, capabilityId: string) {
  const { capabilities } = await getCapabilityService().page(customerId);
  const found = capabilities.find(({ id }) => id === capabilityId);
  if (found === undefined) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
  return found;
}

export const CAPABILITY_TOOLS = {
  capabilities_list: {
    effect: 'read',
    description:
      'A customer’s capabilities, each with its functional areas across repositories, and the ones Rogo suggests.',
    run: (_by, { customerId }) => getCapabilityService().page(customerId),
  },
  capability_add: {
    effect: 'act',
    description:
      'Add a capability to a customer: its `name`, `purpose` and `members` (a repository and a functional area each). The areas are in repository_area_map.',
    run: (by, body) => orCapabilityHttp(() => getCapabilityService().create(body, actorId(by))),
  },
  capability_change: {
    effect: 'act',
    description:
      'Change a capability. What you leave out stays; `members` replaces the whole list (read it with capabilities_list).',
    run: async (_by, { customerId, capabilityId, name, purpose, members }) => {
      const now = await capabilityOf(customerId, capabilityId);
      return orCapabilityHttp(() =>
        getCapabilityService().update(capabilityId, {
          customerId,
          name: name ?? now.name,
          purpose: purpose === undefined ? now.purpose : purpose,
          members:
            members ??
            now.members.map(({ repositoryId, functionalAreaId }) => ({
              repositoryId,
              functionalAreaId,
            })),
        }),
      );
    },
  },
  capability_remove: {
    effect: 'act',
    description: 'Delete a capability. Its functional areas and their work stay.',
    run: async (_by, { customerId, capabilityId }) => {
      const { name } = await capabilityOf(customerId, capabilityId);
      await orCapabilityHttp(() => getCapabilityService().delete(customerId, capabilityId));
      return { removed: name };
    },
  },
} as const satisfies Partial<EditorTools>;
