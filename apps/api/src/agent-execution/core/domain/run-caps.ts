// A run's runaway stop, from the settings (_plans/agent-run-caps-as-settings.md, 1.3). The turn
// cap is an operator setting named by the unit it counts, not by harness: a harness declares its
// `turnCapUnit` and reads the setting in that unit — model turns on Claude Code, tool calls over
// ACP. A profile with a cap of its own (the intake draft's 1, the golden eval's 20) keeps it and no
// setting overrides it. A `user_session` run is the developer's own, and a harness that runs no
// model has nothing to count: both get null.
//
// Pure, in core, so every ring can call it. Headless runs read the change request's frozen caps
// (`HeadlessRunCaps`); hosted sessions read the session settings when they open.

import {
  HEADLESS_MAX_TOOL_CALLS,
  HEADLESS_MAX_TURNS,
} from '../../../platform/core/domain/settings/harnesses.js';
import {
  SESSION_MAX_TOOL_CALLS,
  SESSION_MAX_TURNS,
} from '../../../platform/core/domain/settings/sessions.js';
import type { Setting } from '../../../platform/core/domain/settings/setting.js';
import type { HeadlessRunCaps } from './agent.js';
import { type HarnessId, harnessCapabilities, type Mode } from './execution-profile.js';

// What the cap depends on: who runs it, and the profile's own cap (null = from the setting).
export interface TurnCapConfig {
  readonly mode: Mode | null;
  readonly harness: HarnessId;
  readonly maxTurns: number | null;
}

export type TurnCapCaps = Pick<HeadlessRunCaps, 'maxTurns' | 'maxToolCalls'>;
export type SessionCapReader = (setting: Setting<'integer'>) => number;

interface CapSettings {
  readonly model_turns: Setting<'integer'>;
  readonly tool_calls: Setting<'integer'>;
}
const HEADLESS: CapSettings = {
  model_turns: HEADLESS_MAX_TURNS,
  tool_calls: HEADLESS_MAX_TOOL_CALLS,
};
const SESSION: CapSettings = { model_turns: SESSION_MAX_TURNS, tool_calls: SESSION_MAX_TOOL_CALLS };

// The setting a run's cap comes from, or null when it has none to read: a fixed-purpose cap, a
// `user_session` run, or a harness that counts nothing.
function capSetting(config: TurnCapConfig, settings: CapSettings): Setting<'integer'> | null {
  if (config.mode === 'user_session' || config.maxTurns !== null) return null;
  const unit = harnessCapabilities(config.harness).turnCapUnit;
  if (unit === null) return null;
  return unit === 'model_turns' ? settings.model_turns : settings.tool_calls;
}

// The cap a headless run is held to. A context with no caps (a legacy shape) reads the defaults.
export function effectiveMaxTurns(
  config: TurnCapConfig,
  caps: TurnCapCaps | undefined,
): number | null {
  if (config.mode === 'user_session') return null;
  if (config.maxTurns !== null) return config.maxTurns;
  const setting = capSetting(config, HEADLESS);
  if (setting === null) return null;
  const value = setting === HEADLESS_MAX_TURNS ? caps?.maxTurns : caps?.maxToolCalls;
  return value ?? setting.default;
}

// The key a headless run's cap came from, recorded beside it (2.5). Null for a fixed cap.
export function maxTurnsSettingOf(config: TurnCapConfig): string | null {
  return capSetting(config, HEADLESS)?.key ?? null;
}

// The cap a hosted session is held to, read when it opens.
export function sessionMaxTurns(config: TurnCapConfig, read: SessionCapReader): number | null {
  if (config.mode === 'user_session') return null;
  if (config.maxTurns !== null) return config.maxTurns;
  const setting = capSetting(config, SESSION);
  return setting === null ? null : read(setting);
}

// The key a hosted session's cap came from. Null for a fixed cap.
export function sessionMaxTurnsSettingOf(config: TurnCapConfig): string | null {
  return capSetting(config, SESSION)?.key ?? null;
}
