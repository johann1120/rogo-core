import { defineSetting } from './setting.js';

export const PRODUCT_TICKETS_ENABLED = defineSetting({
  key: 'product-tickets.enabled',
  owner: 'product-tickets',
  kind: 'boolean',
  description:
    "Whether Rogo triages the Monday Tickets boards connected to it: reads new tickets, asks a model for a verdict, comments, links and creates Development items, and mirrors the status of Rogo's own work. Off by default; a connection's own switch turns one board pair off.",
  default: false,
  scopes: ['global'],
  effect: 'live',
});

export const PRODUCT_TICKETS_INTERVAL_MS = defineSetting({
  key: 'product-tickets.intervalMs',
  owner: 'product-tickets',
  kind: 'integer',
  description:
    'How often, in milliseconds, a connected Tickets board is triaged: one pass per board pair, one at a time across processes.',
  default: 300_000,
  min: 30_000,
  max: 86_400_000,
  scopes: ['global', 'customer'],
  effect: 'live',
});

export const PRODUCT_TICKETS_SUMMARY_MAX_LENGTH = defineSetting({
  key: 'product-tickets.summaryMaxLength',
  owner: 'product-tickets',
  kind: 'integer',
  description:
    'Maximum characters in a ticket Summary before triage shortens it and keeps the original in Detail.',
  default: 80,
  min: 1,
  max: 255,
  scopes: ['global', 'customer'],
  effect: 'live',
});

export const PRODUCT_TICKETS_REMINDER_DAYS = defineSetting({
  key: 'product-tickets.reminderDays',
  owner: 'product-tickets',
  kind: 'integer',
  description:
    'How many days a ticket waits for the answers Rogo asked for before its one reminder for that round of questions. 0 sends no reminder.',
  default: 3,
  min: 0,
  max: 90,
  scopes: ['global', 'customer'],
  effect: 'live',
});

export const PRODUCT_TICKETS_MAX_NEW_ITEMS_PER_DAY = defineSetting({
  key: 'product-tickets.maxNewItemsPerDay',
  owner: 'product-tickets',
  kind: 'integer',
  description:
    'Maximum Development items reserved per connected board pair in a rolling 24 hours, including direct work.',
  default: 10,
  min: 0,
  max: 10_000,
  scopes: ['global', 'customer'],
  effect: 'live',
});

export const PRODUCT_TICKETS_MAX_ATTEMPTS = defineSetting({
  key: 'product-tickets.maxAttempts',
  owner: 'product-tickets',
  kind: 'integer',
  description:
    'How many passes may fail on one ticket before triage gives up on it: Rogo stops retrying, lists it as failed and, when the connection maps a failed label, sets the ticket to it.',
  default: 3,
  min: 1,
  max: 50,
  scopes: ['global', 'customer'],
  effect: 'live',
});

export const PRODUCT_TICKETS_WAIT_AFTER_EDIT_MINUTES = defineSetting({
  key: 'product-tickets.waitAfterEditMinutes',
  owner: 'product-tickets',
  kind: 'integer',
  description:
    'How many minutes a new Monday ticket must go unchanged before triage picks it up, so a person still writing it is not triaged mid-edit. 0 triages at the next pass.',
  default: 10,
  min: 0,
  max: 1440,
  scopes: ['global', 'customer'],
  effect: 'live',
});
