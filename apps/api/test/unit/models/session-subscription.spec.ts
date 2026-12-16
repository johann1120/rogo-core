// tokens-and-cost-everywhere 6.1: which subscription a session's spend counts against — the one
// rule the gate and every session opener call. Decided by the chosen link's auth mode, never by
// its harness alone.

import { describe, expect, it } from 'vitest';

import { sessionSubscriptionOf } from '../../../src/models/core/domain/subscriptions/session-subscription.js';

describe('sessionSubscriptionOf', () => {
  it('a link on its plan names its harness’s subscription', () => {
    expect(sessionSubscriptionOf({ authMode: 'subscription', harness: 'codex' })).toBe('codex');
    expect(sessionSubscriptionOf({ authMode: 'subscription', harness: 'claude_code' })).toBe(
      'claude_code',
    );
  });

  it('a key route, no route or an unknown route names none, whatever the harness', () => {
    for (const authMode of ['api_key', 'none', null] as const) {
      expect(sessionSubscriptionOf({ authMode, harness: 'claude_code' })).toBeNull();
    }
  });
});
