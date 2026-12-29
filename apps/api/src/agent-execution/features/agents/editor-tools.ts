import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import { allExecutionProfiles } from '../../core/domain/profile-catalog.js';
import { applyGlobalDefaults } from '../activity-assignments/activity-assignments.routes.js';
import { createAgent, deleteAgent, harnessOptions } from './agents.routes.js';

export const AGENT_TOOLS = {
  agent_options: {
    effect: 'read',
    description:
      'What an agent can be made of: every execution profile, and each harness with its modes, efforts and how it signs in.',
    run: () => Promise.resolve({ profiles: allExecutionProfiles(), harnesses: harnessOptions() }),
  },
  agent_create: {
    effect: 'act',
    description:
      'Create an agent: its `type`, `effort`, and in `configuration` the `profile` (from agent_options) and, for a harness on a provider, the `modelEntryId` (from providers_list). Its name follows from these; a second agent with the same ones is refused.',
    run: (_by, body) => createAgent(body),
  },
  agent_delete: {
    effect: 'act',
    description:
      'Delete an agent. Refused, with what uses it, while a step is assigned to it or it has run.',
    run: async (_by, { agentId }) => {
      const { name } = await deleteAgent(agentId);
      return { removed: name };
    },
  },
  assignments_apply_defaults: {
    effect: 'act',
    description:
      'Give every step that has no global agent the default one. A step that has one keeps it.',
    run: () => applyGlobalDefaults(),
  },
} as const satisfies Partial<EditorTools>;
