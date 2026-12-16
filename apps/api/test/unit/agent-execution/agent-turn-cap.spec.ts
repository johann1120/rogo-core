// _plans/agent-run-caps-as-settings.md 3.3 — an agent carries the turn cap its runs are held to at
// global scope and the setting it comes from: headless and hosted agents read their mode's setting
// in their harness's unit; a `user_session` agent and one that runs no model have none.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { agentTurnCapsAtGlobal } from '../../../src/agent-execution/core/domain/agent-turn-cap.js';
import {
  HEADLESS_MAX_TOOL_CALLS,
  HEADLESS_MAX_TURNS,
} from '../../../src/platform/core/domain/settings/harnesses.js';
import {
  SESSION_MAX_TOOL_CALLS,
  SESSION_MAX_TURNS,
} from '../../../src/platform/core/domain/settings/sessions.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';

describe('agentTurnCapsAtGlobal', () => {
  let settings: FakeSettings;
  beforeEach(() => {
    settings = new FakeSettings();
    registerSettings(settings);
  });
  afterEach(() => {
    resetSettings();
  });

  it('reads each mode its own setting, in the harness unit, at the defaults', async () => {
    const capOf = await agentTurnCapsAtGlobal();
    expect(capOf({ mode: 'headless', harness: 'claude_code' })).toEqual({
      maxTurns: 1000,
      maxTurnsSetting: 'harnesses.headless.maxTurns',
    });
    expect(capOf({ mode: 'headless', harness: 'dsh' })).toEqual({
      maxTurns: 1000,
      maxTurnsSetting: 'harnesses.headless.maxToolCalls',
    });
    expect(capOf({ mode: 'auto_session', harness: 'claude_code' })).toEqual({
      maxTurns: 1000,
      maxTurnsSetting: 'sessions.maxTurns',
    });
    expect(capOf({ mode: 'auto_session', harness: 'codex' })).toEqual({
      maxTurns: 1000,
      maxTurnsSetting: 'sessions.maxToolCalls',
    });
  });

  it('carries a global override of each of the four settings', async () => {
    await settings.override(HEADLESS_MAX_TURNS, 11);
    await settings.override(HEADLESS_MAX_TOOL_CALLS, 22);
    await settings.override(SESSION_MAX_TURNS, 33);
    await settings.override(SESSION_MAX_TOOL_CALLS, 44);
    const capOf = await agentTurnCapsAtGlobal();
    expect(capOf({ mode: 'headless', harness: 'claude_code' }).maxTurns).toBe(11);
    expect(capOf({ mode: 'headless', harness: 'grok' }).maxTurns).toBe(22);
    expect(capOf({ mode: 'auto_session', harness: 'claude_code' }).maxTurns).toBe(33);
    expect(capOf({ mode: 'auto_session', harness: 'dsh' }).maxTurns).toBe(44);
  });

  it('gives none to a user_session agent and to one that runs no model', async () => {
    const capOf = await agentTurnCapsAtGlobal();
    const none = { maxTurns: null, maxTurnsSetting: null };
    expect(capOf({ mode: 'user_session', harness: 'claude_code' })).toEqual(none);
    expect(capOf({ mode: null, harness: 'none' })).toEqual(none);
    expect(capOf({ mode: 'headless', harness: 'none' })).toEqual(none);
  });
});
