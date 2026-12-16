// The base conversation wired over a spec's own host, log and relay
// (_plans/mvp-rework/02-base-conversation.md, A3): every socket message goes through it, so a spec
// that steers a session through the bridge needs one. Registers `plain` and `cr_step`, the host
// `cr_step` asks whether a key is live, the room a re-open attaches through, and the service.
// `resetAllPorts` (integration/_setup.ts) takes them all down again.

import pino from 'pino';

import { ConversationService } from '../../src/agent-execution/core/conversations/ConversationService.js';
import { crStepPurpose } from '../../src/agent-execution/core/conversations/purposes/cr-step.js';
import { plainPurpose } from '../../src/agent-execution/core/conversations/purposes/plain.js';
import { FakeConversationStore } from '../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import type { IAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { registerConversationPurpose } from '../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import {
  type ConversationRoom,
  registerConversationRoom,
} from '../../src/agent-execution/core/ports/ConversationRoom.port.js';
import type { ConversationStore } from '../../src/agent-execution/core/ports/ConversationStore.port.js';
import { registerConversations } from '../../src/agent-execution/core/ports/Conversations.port.js';
import {
  registerSessionHost,
  type SessionHost,
} from '../../src/agent-execution/core/ports/SessionHost.port.js';

export function wireConversationBase(deps: {
  host: SessionHost;
  log: IAgentSessionLog;
  room?: ConversationRoom;
  store?: ConversationStore;
}): ConversationService {
  registerConversationPurpose(plainPurpose);
  registerConversationPurpose(crStepPurpose);
  registerSessionHost(deps.host);
  if (deps.room !== undefined) registerConversationRoom(deps.room);
  const store = deps.store ?? new FakeConversationStore();
  const service = new ConversationService({
    host: () => deps.host,
    log: () => deps.log,
    store: () => store,
    room: () => deps.room,
    logger: pino({ level: 'silent' }),
  });
  registerConversations(service);
  return service;
}
