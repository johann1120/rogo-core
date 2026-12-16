// The `propose` tool every target gets (_plans/target-chat-and-attachments.md, 3.2): the model's one
// way to suggest a change. Its changes are checked against the target's proposal schema with the
// latest state and descriptor — a field the form does not have, a value outside a select's options,
// an oversized text are refused with a tool error the model can repair from, never cut — then
// stored, then announced as `target.proposal`. The store is the truth: a proposal whose event failed
// is still returned by the conversation's read. Nothing is applied here.

import { schemaIssuesOf } from '@rogo/api-schemas';
import { z } from 'zod';
import type { SessionToolDefinition } from '../../../agent-execution/core/ports/session-tools.js';
import type { AnyChatTarget, ChatTargetContext } from '../ports/ChatTargets.port.js';
import type { TargetChatStore } from './ports/TargetChatStore.port.js';

export interface ProposeToolDeps {
  conversationId: string;
  target: AnyChatTarget;
  // The target as the latest message carried it.
  context: () => ChatTargetContext<unknown, unknown, unknown>;
  descriptorVersion: () => number | null;
  store: TargetChatStore;
  newId: () => string;
}

export const PROPOSE_TOOL = 'propose';

export function buildProposeTool(deps: ProposeToolDeps): SessionToolDefinition {
  return {
    name: PROPOSE_TOOL,
    description:
      'Suggest new values for some of the target’s fields. The person accepts or dismisses each field in the form; nothing changes until they do. `changes` maps a field key to its new value.',
    inputSchema: {
      changes: z.record(z.string(), z.unknown()),
      rationale: z.string().trim().min(1).max(1000),
    },
    handler: async (input, ctx) => {
      const context = deps.context();
      const parsed = deps.target.proposalSchema(context).safeParse(input['changes']);
      if (!parsed.success) {
        const issues = schemaIssuesOf(parsed.error, { separator: '; ', root: 'changes' });
        throw new Error(`The proposal does not fit the target: ${issues}. Propose again.`);
      }
      const changes = parsed.data;
      const fields = Object.keys(changes);
      if (fields.length === 0) throw new Error('A proposal changes at least one field.');
      const rationale = typeof input['rationale'] === 'string' ? input['rationale'] : '';
      const proposal = await deps.store.addProposal({
        id: deps.newId(),
        conversationId: deps.conversationId,
        changes,
        rationale,
        descriptorVersion: deps.descriptorVersion(),
        seen: deps.target.seen(context.state, fields),
      });
      ctx.emitEvent({
        kind: 'target.proposal',
        actor: 'agent',
        proposalId: proposal.id,
        changes,
        rationale,
      });
      return { proposalId: proposal.id, fields, status: 'shown to the person' };
    },
  };
}
