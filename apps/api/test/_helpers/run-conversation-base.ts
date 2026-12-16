// A conversation about runs on the base conversation (_plans/mvp-rework/03-move-chats-onto-base.md,
// step 4), for a spec that builds `RunConversations` over its own host: the base wired over that
// host, the spec's rows and a transcript, with `plain` and the `run_conversation` purpose
// registered (the registry is cleared first, so a spec may build more than one), and the base
// registered as the port's (`getConversations()`). `make` is handed the base to give
// `RunConversations` as its `base`. A spec that builds one calls `resetRunConversationsOnBase` after
// each test: the registries are module state its worker's next file shares.

import pino from 'pino';

import { ConversationService } from '../../src/agent-execution/core/conversations/ConversationService.js';
import { plainPurpose } from '../../src/agent-execution/core/conversations/purposes/plain.js';
import type { IAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import {
  registerConversationPurpose,
  resetConversationPurposes,
} from '../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import type { ConversationStore } from '../../src/agent-execution/core/ports/ConversationStore.port.js';
import {
  type Conversations,
  registerConversations,
  resetConversations,
} from '../../src/agent-execution/core/ports/Conversations.port.js';
import type { SessionHost } from '../../src/agent-execution/core/ports/SessionHost.port.js';
import { buildRunConversationPurpose } from '../../src/run-insights/core/run-analysis/conversations/purpose.js';
import type { RunConversations } from '../../src/run-insights/core/run-analysis/conversations/RunConversations.js';
import { FakeAgentSessionLog } from '../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

export function runConversationsOnBase(
  deps: { host: SessionHost; rows: ConversationStore; log?: IAgentSessionLog },
  make: (base: () => Conversations) => RunConversations,
): RunConversations {
  const log = deps.log ?? new FakeAgentSessionLog(createInMemoryStore());
  const service = new ConversationService({
    host: () => deps.host,
    log: () => log,
    store: () => deps.rows,
    logger: pino({ level: 'silent' }),
  });
  const conversations = make(() => service);
  resetConversationPurposes();
  registerConversationPurpose(plainPurpose);
  registerConversationPurpose(buildRunConversationPurpose(conversations, () => deps.host));
  registerConversations(service);
  return conversations;
}

// What `runConversationsOnBase` registered: the purposes and the base.
export function resetRunConversationsOnBase(): void {
  resetConversationPurposes();
  resetConversations();
}
