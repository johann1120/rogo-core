// Every tool a person may be offered (_plans/intake-reruns-and-ask-about-intake.md, 4.5): each
// registered toolset's rows a conversation may mount, composed from the catalog's own filter
// (`mountableTools`: no System's row, no editor-only row, no act without a card) — never a hand-kept
// list, so a tool registered in a toolset reaches every conversation by itself. What a person is then
// actually offered stays the base's: their grants ∩ the conversation's scope (`offeredTools`), and
// every act is a card the clicker approves with their own grants.
//
// The checked-in list is `test/fixtures/tool-baseline.json`, so a growth is seen, not silent.

import { mountableTools, toolsets } from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import type { AskAccess } from '../../../shared/core/domain/ask-access.js';
import type { ToolRef } from '../ports/ConversationPurposes.port.js';
import { askAccessPolicy } from './access-policy.js';

export function personTools(): ToolRef[] {
  return toolsets().flatMap((toolset) =>
    mountableTools(toolset).map((tool) => ({ toolset: toolset.id, tool: tool.name })),
  );
}

export function conversationTools(access?: AskAccess): readonly ToolRef[] {
  return askAccessPolicy(access).tools ?? personTools();
}
