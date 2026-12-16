// Settings owned by the `attachments` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const ATTACHMENT_SWEEP_INTERVAL_MS = defineSetting({
  key: 'attachments.sweepIntervalMs',
  owner: 'attachments',
  kind: 'integer',
  description:
    'How often, in milliseconds, attachments nothing links to are swept. 0 turns the sweep off.',
  default: 3_600_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'ATTACHMENT_SWEEP_INTERVAL_MS',
});

export const ATTACHMENT_UNREFERENCED_RETENTION_HOURS = defineSetting({
  key: 'attachments.unreferencedRetentionHours',
  owner: 'attachments',
  kind: 'integer',
  description:
    'How many hours an attachment nothing links to is kept before the sweep deletes it. 0 turns ' +
    'the sweep off.',
  default: 24,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'ATTACHMENT_UNREFERENCED_RETENTION_HOURS',
});
