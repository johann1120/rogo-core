// How long an act's card holds the model's tool call (_plans/mvp-rework/11-rogo-toolsets.md, A2.0):
// the first of 10 minutes, the request's expiry and the host's MCP client ceiling less a margin —
// dsh's client gives up on a call after 60 s (`@deepseek-ai/dsh-mcp-client`), so a card on dsh
// answers `pending` before then.

import { describe, expect, it } from 'vitest';

import {
  CARD_WAIT_MAX_MS,
  cardWaitMs,
} from '../../../src/agent-execution/core/conversations/act-card.js';
import { createDshLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';

const NOW = new Date('2026-10-19T10:00:00.000Z');
const inADay = { expiresAt: new Date(NOW.getTime() + 24 * 60 * 60_000) };

describe('cardWaitMs', () => {
  it('ten minutes where nothing bounds the call (Claude’s in-process tools)', () => {
    expect(cardWaitMs(inADay, undefined, CARD_WAIT_MAX_MS, NOW)).toBe(10 * 60_000);
    expect(cardWaitMs(inADay, {}, CARD_WAIT_MAX_MS, NOW)).toBe(10 * 60_000);
  });

  it('below the host’s MCP client ceiling: dsh’s 60 s leaves 50 s', () => {
    expect(cardWaitMs(inADay, { callCeilingMs: 60_000 }, CARD_WAIT_MAX_MS, NOW)).toBe(50_000);
  });

  it('never past the request’s expiry, never negative', () => {
    const soon = { expiresAt: new Date(NOW.getTime() + 30_000) };
    expect(cardWaitMs(soon, undefined, CARD_WAIT_MAX_MS, NOW)).toBe(30_000);
    const gone = { expiresAt: new Date(NOW.getTime() - 1) };
    expect(cardWaitMs(gone, undefined, CARD_WAIT_MAX_MS, NOW)).toBe(0);
  });

  it('dsh’s launch profile declares its 60 s client timeout', () => {
    const profile = createDshLaunchProfile({ dataDir: '/data' });
    expect(profile.mcpToolTimeoutMs).toBe(60_000);
  });
});
