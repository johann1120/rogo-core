// A hosted session's runaway stop, read from the session settings when it opens
// (_plans/agent-run-caps-as-settings.md, 2.4). One place for every opener — a CR ticket's session,
// intake, CR assist, target chat, a conversation about runs, a step-in chat and its copy — so each
// reads `sessions.maxTurns` or `sessions.maxToolCalls` (by the harness's `turnCapUnit`) the same way.
//
// The settings are `live`: never frozen with a change request, read at the most specific scope the
// opener knows (repository, else customer, else global).

import {
  SESSION_MAX_TOOL_CALLS,
  SESSION_MAX_TURNS,
} from '../../../platform/core/domain/settings/sessions.js';
import { GLOBAL_SCOPE, type SettingScope } from '../../../platform/core/domain/settings/setting.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
import { SettingRefusal } from '../../../platform/core/settings/errors.js';
import { sessionMaxTurns, sessionMaxTurnsSettingOf, type TurnCapConfig } from './run-caps.js';

const SESSION_CAP_SETTINGS = [SESSION_MAX_TURNS, SESSION_MAX_TOOL_CALLS] as const;

// The cap a hosted session opens with, or null when it has none (a `user_session` profile, or a
// harness that counts nothing).
//
// The cap never comes from the agent: the row carries none (3.2), and a hosted session has no
// fixed-purpose profile (the only fixed caps — the intake draft's 1 and the golden eval's 20 — are
// headless), so every hosted session is general-purpose and its cap is always the setting.
export async function sessionTurnCapAt(
  config: Pick<TurnCapConfig, 'mode' | 'harness'>,
  at: SettingScope,
): Promise<number | null> {
  const general: TurnCapConfig = { mode: config.mode, harness: config.harness, maxTurns: null };
  const key = sessionMaxTurnsSettingOf(general);
  const setting = SESSION_CAP_SETTINGS.find((s) => s.key === key);
  if (setting === undefined) return null;
  const value = await readAt(setting, at);
  return sessionMaxTurns(general, () => value);
}

// A scope that is gone (a deleted customer or repository) never stops a session opening: the
// setting is read at global instead, which is the default unless an operator set one there.
async function readAt(setting: (typeof SESSION_CAP_SETTINGS)[number], at: SettingScope) {
  try {
    return await getSettings().get(setting, at);
  } catch (error) {
    if (
      error instanceof SettingRefusal &&
      error.code === 'scope_not_found' &&
      at.level !== 'global'
    ) {
      return getSettings().get(setting, GLOBAL_SCOPE);
    }
    throw error;
  }
}

// The scope a session reads its cap at: its repository when known, else its customer, else global.
// Never a scope with an empty id (the settings reader refuses one).
export function sessionCapScope(
  repositoryId: string | null | undefined,
  customerId: string | null | undefined,
): SettingScope {
  if (repositoryId) return { level: 'repository', id: repositoryId };
  if (customerId) return { level: 'customer', id: customerId };
  return GLOBAL_SCOPE;
}
