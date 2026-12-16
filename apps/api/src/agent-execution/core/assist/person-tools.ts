// Every tool a person may be offered (_plans/intake-reruns-and-ask-about-intake.md, 4.5): each
// registered toolset's rows a conversation may mount, composed from the catalog's own filter
// (`mountableTools`: no System's row, no editor-only row, no act without a card) — never a hand-kept
// list, so a tool registered in a toolset reaches every Ask by itself. What a person is then
// actually offered stays the base's: their grants ∩ the conversation's scope (`offeredTools`), and
// every act is a card the clicker approves with their own grants.
//
// The CR assistant's hand-kept list it replaced is frozen as a fixture
// (`test/fixtures/cr-assist-toolsets.json`); a spec diffs the two, so a growth is seen, not silent.

import { mountableTools, toolsets } from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import type { ToolRef } from '../ports/ConversationPurposes.port.js';

export function personTools(): ToolRef[] {
  return toolsets().flatMap((toolset) =>
    mountableTools(toolset).map((tool) => ({ toolset: toolset.id, tool: tool.name })),
  );
}
