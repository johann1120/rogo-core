import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { personTools } from '../../src/agent-execution/core/assist/person-tools.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import type { ConversationView } from '../../src/agent-execution/core/ports/Conversations.port.js';
import TOOLS from '../fixtures/tool-baseline.json' with { type: 'json' };
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

const key = (ref: { toolset: string; tool: string }): string => `${ref.toolset}.${ref.tool}`;

describe('Ask’s person tools (4.5)', () => {
  beforeEach(() => {
    buildTestApp();
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('on a conversation with a customer, the scope drops only the facts across customers', async () => {
    const conversation: ConversationView = {
      id: '00000000-0000-4000-8000-0000000000f1',
      purpose: 'assist',
      type: 'change_request',
      ref: null,
      customerId: TEST_IDS.customerId,
      openedBy: 'auth0|ada',
      state: 'open',
      sessionKey: 'assist:00000000-0000-4000-8000-0000000000f1',
      live: false,
    };
    const offered = await getConversationAccess().offeredTools(
      { kind: 'person', sub: 'auth0|ada' },
      conversation,
      personTools(),
    );
    const kept = new Set(offered.map((ref) => key(ref)));
    expect(
      personTools()
        .map((ref) => key(ref))
        .filter((tool) => !kept.has(tool)),
    ).toEqual(TOOLS.acrossCustomers);
  });
});
