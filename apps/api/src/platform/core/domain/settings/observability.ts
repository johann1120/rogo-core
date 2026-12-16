// Settings owned by the `observability` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const FLIGHT_RECORDER_BUFFER = defineSetting({
  key: 'observability.flightRecorderBuffer',
  owner: 'observability',
  kind: 'integer',
  description:
    'How many debug breadcrumbs the flight recorder holds in memory per correlation id before ' +
    'the oldest are dropped; they reach the log only on a trigger.',
  default: 500,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'FLIGHT_RECORDER_BUFFER',
});

// Read when the logger loads, before the database is reachable: declared for the page only (1.6).
export const LOG_LEVEL = defineSetting({
  key: 'observability.logLevel',
  owner: 'observability',
  kind: 'enum',
  description:
    'The lowest level of log line the api and the worker write. Read from the env variable ' +
    'alone, before the database is reachable: a database override is refused.',
  default: 'info',
  options: ['trace', 'debug', 'info', 'warn', 'error', 'fatal'],
  scopes: [],
  effect: 'restart',
  env: 'LOG_LEVEL',
  envOnly: true,
});

// Read when tracing loads, before the database is reachable: declared for the page only (1.6).
export const OTEL_SAMPLE_RATIO = defineSetting({
  key: 'observability.otelSampleRatio',
  owner: 'observability',
  kind: 'number',
  description:
    'The share of new traces kept, from 0 to 1: 1 keeps every trace, 0.1 one in ten. Read from ' +
    'the env variable alone, before the database is reachable: a database override is refused.',
  default: 1,
  min: 0,
  max: 1,
  scopes: [],
  effect: 'restart',
  env: 'OTEL_SAMPLE_RATIO',
  envOnly: true,
});
