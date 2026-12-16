// The turn cap an agent shows on the wire (_plans/agent-run-caps-as-settings.md, 3.3): the cap its
// runs are held to at global scope, and the setting it comes from. The agent row owns no cap — a
// `headless` agent reads `harnesses.headless.maxTurns` or `…maxToolCalls`, an `auto_session` agent
// reads `sessions.maxTurns` or `…maxToolCalls`, each by its harness's `turnCapUnit`; a
// `user_session` agent and one that runs no model have none. A change request or a scope below
// global may hold a different value: this is what the agents page and `agents_list` show.
//
// The settings are read once and the reader answers for every agent, so a list reads them once,
// not per row.

import {
  HEADLESS_MAX_TOOL_CALLS,
  HEADLESS_MAX_TURNS,
} from '../../../platform/core/domain/settings/harnesses.js';
import {
  SESSION_MAX_TOOL_CALLS,
  SESSION_MAX_TURNS,
} from '../../../platform/core/domain/settings/sessions.js';
import { GLOBAL_SCOPE, type Setting } from '../../../platform/core/domain/settings/setting.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
import {
  effectiveMaxTurns,
  maxTurnsSettingOf,
  sessionMaxTurns,
  sessionMaxTurnsSettingOf,
  type TurnCapConfig,
} from './run-caps.js';

export interface AgentTurnCap {
  // The cap at global scope, in the setting's unit; null for none.
  readonly maxTurns: number | null;
  // The key the cap comes from; null when it has none.
  readonly maxTurnsSetting: string | null;
}

export type AgentTurnCapOf = (agent: Pick<TurnCapConfig, 'mode' | 'harness'>) => AgentTurnCap;

const NONE: AgentTurnCap = { maxTurns: null, maxTurnsSetting: null };

// Reads the four cap settings at global scope and answers each agent's cap from them.
export async function agentTurnCapsAtGlobal(): Promise<AgentTurnCapOf> {
  const settings = getSettings();
  const [headlessTurns, headlessToolCalls, sessionTurns, sessionToolCalls] = await Promise.all([
    settings.get(HEADLESS_MAX_TURNS, GLOBAL_SCOPE),
    settings.get(HEADLESS_MAX_TOOL_CALLS, GLOBAL_SCOPE),
    settings.get(SESSION_MAX_TURNS, GLOBAL_SCOPE),
    settings.get(SESSION_MAX_TOOL_CALLS, GLOBAL_SCOPE),
  ]);
  const session = new Map<Setting<'integer'>, number>([
    [SESSION_MAX_TURNS, sessionTurns],
    [SESSION_MAX_TOOL_CALLS, sessionToolCalls],
  ]);
  return (agent) => {
    // An agent is general-purpose: the fixed caps (the intake draft's 1, the golden eval's 20)
    // belong to catalog profiles no agent row runs.
    const config: TurnCapConfig = { mode: agent.mode, harness: agent.harness, maxTurns: null };
    if (agent.mode === 'headless') {
      return {
        maxTurns: effectiveMaxTurns(config, {
          maxTurns: headlessTurns,
          maxToolCalls: headlessToolCalls,
        }),
        maxTurnsSetting: maxTurnsSettingOf(config),
      };
    }
    if (agent.mode === 'auto_session') {
      return {
        maxTurns: sessionMaxTurns(config, (setting) => session.get(setting) ?? setting.default),
        maxTurnsSetting: sessionMaxTurnsSettingOf(config),
      };
    }
    return NONE;
  };
}
