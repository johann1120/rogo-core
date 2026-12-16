// Settings owned by the `sessions` functional area (decision 8: one file per
// level-2 functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const AGENT_SESSION_MAX_CONCURRENT = defineSetting({
  key: 'sessions.maxConcurrent',
  owner: 'sessions',
  formerly: ['answering-a-live-session.maxConcurrent'],
  kind: 'integer',
  description:
    'How many hosted sessions one api process allows open at once; past it, starting another ' +
    'is refused (429).',
  default: 10,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'AGENT_SESSION_MAX_CONCURRENT',
});

export const AGENT_SESSION_IDLE_TIMEOUT_MS = defineSetting({
  key: 'sessions.idleTimeoutMs',
  owner: 'sessions',
  formerly: ['answering-a-live-session.idleTimeoutMs'],
  kind: 'integer',
  description:
    'How long, in milliseconds, a hosted session may sit with neither the person nor the agent ' +
    'active before it is closed (it stays re-openable). 0 turns the reclaim off.',
  default: 900_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'AGENT_SESSION_IDLE_TIMEOUT_MS',
});

// A hosted session's runaway stop (_plans/agent-run-caps-as-settings.md, 1.1), in the unit its
// harness counts (`HarnessCapabilities.turnCapUnit`). Read when the session opens, at the most
// specific scope the caller knows; its USD ceiling stays on the agent.
export const SESSION_MAX_TURNS = defineSetting({
  key: 'sessions.maxTurns',
  owner: 'sessions',
  kind: 'integer',
  description:
    'How many model turns a hosted session may take before it is stopped (default 1000; 1 to ' +
    '10 000). Counted in model turns, the unit Claude Code reads. Never applies to the intake ' +
    'draft or the golden eval, which keep their own caps. Read when the session opens.',
  default: 1000,
  min: 1,
  max: 10_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'live',
});

export const SESSION_MAX_TOOL_CALLS = defineSetting({
  key: 'sessions.maxToolCalls',
  owner: 'sessions',
  kind: 'integer',
  description:
    'How many tool calls a hosted session may make before it is stopped (default 1000; 1 to ' +
    '10 000). Counted in tool calls, the unit the ACP harnesses (dsh, codex, grok) read. Never ' +
    'applies to the intake draft or the golden eval, which keep their own caps. Read when the ' +
    'session opens.',
  default: 1000,
  min: 1,
  max: 10_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'live',
});
