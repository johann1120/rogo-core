// Settings owned by the `traces` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`. Split from the
// former `code-harnesses` file: trace retention and content capture.
//
// The env variables of 6.2 (_plans/settings-registry/settings-registry.md, 1.6): each stays a layer
// under a database override (decision 7), and `default` equals `env.ts`'s zod default
// (`settings-registry-env-declarations.spec.ts`).

import { defineSetting } from './setting.js';

export const AGENT_TRACE_RETENTION_DAYS = defineSetting({
  key: 'traces.agentTraceRetentionDays',
  owner: 'traces',
  formerly: ['code-harnesses.agentTraceRetentionDays'],
  kind: 'integer',
  description:
    'How many days captured agent turns and their trace files on disk are kept before the ' +
    'retention sweep deletes them. 0 turns the sweep off and keeps them.',
  default: 30,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'AGENT_TRACE_RETENTION_DAYS',
});

export const AGENT_TRACE_SWEEP_INTERVAL_MS = defineSetting({
  key: 'traces.agentTraceSweepIntervalMs',
  owner: 'traces',
  formerly: ['code-harnesses.agentTraceSweepIntervalMs'],
  kind: 'integer',
  description: 'How often, in milliseconds, the agent trace retention sweep runs. 0 turns it off.',
  default: 3_600_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'AGENT_TRACE_SWEEP_INTERVAL_MS',
});

// A privacy gate: a database row must never turn content capture on, so it is declared for the
// page only (1.6) and read from env alone.
export const CAPTURE_AGENT_CONTENT = defineSetting({
  key: 'traces.captureContent',
  owner: 'traces',
  formerly: ['code-harnesses.captureContent'],
  kind: 'boolean',
  description:
    'Whether full agent prompts, replies and tool results are stored (scrubbed of ' +
    'secret-looking values); off stores metadata only. Read from the env variable alone: a ' +
    'database override is refused.',
  default: false,
  scopes: [],
  effect: 'restart',
  env: 'CAPTURE_AGENT_CONTENT',
  envOnly: true,
});
