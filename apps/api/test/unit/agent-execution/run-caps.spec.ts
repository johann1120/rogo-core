// _plans/agent-run-caps-as-settings.md 1.3 — a run's turn cap comes from the setting in its
// harness's unit, unless its profile has a cap of its own; a `user_session` run and a harness that
// runs no model get none.

import { describe, expect, it } from 'vitest';

import {
  effectiveMaxTurns,
  maxTurnsSettingOf,
  sessionMaxTurns,
  sessionMaxTurnsSettingOf,
  type TurnCapConfig,
} from '../../../src/agent-execution/core/domain/run-caps.js';
import type { Setting } from '../../../src/platform/core/domain/settings/setting.js';

const CAPS = { maxTurns: 70, maxToolCalls: 30 };
const headless = (harness: TurnCapConfig['harness'], maxTurns: number | null = null) =>
  ({ mode: 'headless', harness, maxTurns }) as const;

describe('effectiveMaxTurns', () => {
  it('keeps a fixed-purpose cap over any setting', () => {
    expect(effectiveMaxTurns(headless('dsh', 1), CAPS)).toBe(1);
    expect(effectiveMaxTurns(headless('dsh', 20), CAPS)).toBe(20);
    expect(maxTurnsSettingOf(headless('dsh', 20))).toBeNull();
  });

  it('reads model turns on Claude Code and tool calls over ACP', () => {
    expect(effectiveMaxTurns(headless('claude_code'), CAPS)).toBe(70);
    expect(maxTurnsSettingOf(headless('claude_code'))).toBe('harnesses.headless.maxTurns');
    for (const harness of ['dsh', 'codex', 'grok'] as const) {
      expect(effectiveMaxTurns(headless(harness), CAPS)).toBe(30);
      expect(maxTurnsSettingOf(headless(harness))).toBe('harnesses.headless.maxToolCalls');
    }
  });

  it('reads the defaults for a context with no caps', () => {
    // eslint-disable-next-line unicorn/no-useless-undefined -- `caps` is required; this is its no-caps branch
    expect(effectiveMaxTurns(headless('claude_code'), undefined)).toBe(1000);
    expect(effectiveMaxTurns(headless('dsh'), {})).toBe(1000);
  });

  it('gives a user_session run and a harness with nothing to count no cap', () => {
    const user = { mode: 'user_session', harness: 'claude_code', maxTurns: null } as const;
    expect(effectiveMaxTurns(user, CAPS)).toBeNull();
    expect(maxTurnsSettingOf(user)).toBeNull();
    const none = { mode: null, harness: 'none', maxTurns: null } as const;
    expect(effectiveMaxTurns(none, CAPS)).toBeNull();
    expect(maxTurnsSettingOf(none)).toBeNull();
  });
});

const read = (setting: Setting<'integer'>): number =>
  setting.key === 'sessions.maxTurns' ? 400 : 200;
const session = (harness: TurnCapConfig['harness']) =>
  ({ mode: 'auto_session', harness, maxTurns: null }) as const;

describe('sessionMaxTurns', () => {
  it('reads the session setting in the unit the harness counts', () => {
    expect(sessionMaxTurns(session('claude_code'), read)).toBe(400);
    expect(sessionMaxTurnsSettingOf(session('claude_code'))).toBe('sessions.maxTurns');
    expect(sessionMaxTurns(session('dsh'), read)).toBe(200);
    expect(sessionMaxTurnsSettingOf(session('codex'))).toBe('sessions.maxToolCalls');
  });

  it('keeps a fixed cap and gives a user_session none', () => {
    expect(sessionMaxTurns({ ...session('dsh'), maxTurns: 5 }, read)).toBe(5);
    const user = { mode: 'user_session', harness: 'claude_code', maxTurns: null } as const;
    expect(sessionMaxTurns(user, read)).toBeNull();
    expect(sessionMaxTurnsSettingOf(user)).toBeNull();
  });
});
