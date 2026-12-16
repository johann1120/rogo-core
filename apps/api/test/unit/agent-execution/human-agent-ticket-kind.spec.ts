// harness-session-modes Phase 2 — the ticket kind an announce agent opens is
// read off its profile, never passed in: a person is `human`, a model in a
// session mode opens a ticket of THAT mode, and a headless profile behind an
// announce agent is refused rather than parking a step nobody will answer.

import { describe, expect, it } from 'vitest';

import { ticketKindFor } from '../../../src/agent-execution/infrastructure/agents/human-agent.js';

describe('ticketKindFor', () => {
  it('a person announces a human ticket', () => {
    expect(ticketKindFor({ name: 'human', harness: 'none', mode: null })).toBe('human');
  });

  it('a model in a session mode announces a ticket of that mode', () => {
    expect(ticketKindFor({ name: 'a', harness: 'claude_code', mode: 'auto_session' })).toBe(
      'auto_session',
    );
    expect(ticketKindFor({ name: 'a', harness: 'dsh', mode: 'user_session' })).toBe('user_session');
  });

  it('refuses a headless profile — nothing would answer the ticket', () => {
    expect(() => ticketKindFor({ name: 'a', harness: 'dsh', mode: 'headless' })).toThrow(
      /only auto_session and user_session/,
    );
  });
});
