// Settings owned by the `in-flight` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const IN_FLIGHT_QUIET_AFTER_MS = defineSetting({
  key: 'in-flight.quietAfterMs',
  owner: 'in-flight',
  formerly: ['watching-the-work.quietAfterMs'],
  kind: 'integer',
  description:
    'How long, in milliseconds, a running headless step may go without a model turn or tool ' +
    'call before its change request is listed as stuck.',
  default: 600_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'IN_FLIGHT_QUIET_AFTER_MS',
});

export const IN_FLIGHT_NOT_PICKED_UP_AFTER_MS = defineSetting({
  key: 'in-flight.notPickedUpAfterMs',
  owner: 'in-flight',
  formerly: ['watching-the-work.notPickedUpAfterMs'],
  kind: 'integer',
  description:
    'How long, in milliseconds, a scheduled step may wait for a worker to start it before its ' +
    'change request is listed as stuck.',
  default: 120_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'IN_FLIGHT_NOT_PICKED_UP_AFTER_MS',
});

export const IN_FLIGHT_DONE_WINDOW_MS = defineSetting({
  key: 'in-flight.doneWindowMs',
  owner: 'in-flight',
  formerly: ['watching-the-work.doneWindowMs'],
  kind: 'integer',
  description: 'The period, in milliseconds, the Done filter\'s "Today" covers.',
  default: 86_400_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'IN_FLIGHT_DONE_WINDOW_MS',
});

export const IN_FLIGHT_WAIT_LATE_MS = defineSetting({
  key: 'in-flight.waitLateMs',
  owner: 'in-flight',
  formerly: ['watching-the-work.waitLateMs'],
  kind: 'integer',
  description:
    'How long, in milliseconds, a change request may wait on a person before the Dashboard ' +
    'marks the wait amber.',
  default: 86_400_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'IN_FLIGHT_WAIT_LATE_MS',
});

export const IN_FLIGHT_WAIT_OVERDUE_MS = defineSetting({
  key: 'in-flight.waitOverdueMs',
  owner: 'in-flight',
  formerly: ['watching-the-work.waitOverdueMs'],
  kind: 'integer',
  description:
    'How long, in milliseconds, a change request may wait on a person before the wait turns ' +
    'red, and how long a pause may last before it is listed under Stuck.',
  default: 259_200_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'IN_FLIGHT_WAIT_OVERDUE_MS',
});
