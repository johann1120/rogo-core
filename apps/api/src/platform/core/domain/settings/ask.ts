// Settings owned by the `ask` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const ASK_DEFAULT_MODEL = defineSetting({
  key: 'ask.defaultModel',
  owner: 'ask',
  formerly: ['asking-a-model.defaultModel'],
  kind: 'string',
  // A model id lands in fixed-width `model` columns (the narrowest is VarChar(100)).
  maxLength: 100,
  description:
    'The model a question goes to when its model use and purpose name none, as <route>/<model>. ' +
    'Unset: it goes to the agent the `ask` assignment names (Activities page).',
  default: null,
  scopes: ['global'],
  effect: 'restart',
  env: 'ROGO_ASK_MODEL',
});

export const ASK_TIMEOUT_MS = defineSetting({
  key: 'ask.timeoutMs',
  owner: 'ask',
  formerly: ['asking-a-model.timeoutMs'],
  kind: 'integer',
  description: 'How long, in milliseconds, one question may take, its repair included.',
  default: 20_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'ASK_TIMEOUT_MS',
});

export const ASK_NEVER_SUCCEEDED_WINDOW = defineSetting({
  key: 'ask.neverSucceededWindow',
  owner: 'ask',
  kind: 'integer',
  description:
    "How many of a required purpose's latest questions the model_uses check reads: all of them not ok fails it (never succeeded).",
  default: 5,
  min: 1,
  max: 100,
  scopes: ['global'],
  effect: 'live',
});

// Hosted Ask conversations, distinct from the model-question settings above. Read on each open
// or re-open; changing it affects the next hosted session, including existing conversations.
export const ASK_ACCESS = defineSetting({
  key: 'ask.access',
  owner: 'ask',
  kind: 'enum',
  options: ['full', 'confined'],
  default: 'full',
  scopes: ['global'],
  effect: 'live',
  description:
    'Hosted Ask access: full offers every Rogo tool and built-in tool, with immediate audited acts; ' +
    'confined keeps read-only code mounts and approval cards. Read when an Ask session opens.',
});

export const ASK_SITE_OPEN_PER_PERSON = defineSetting({
  key: 'ask.site.openPerPerson',
  owner: 'ask',
  kind: 'integer',
  description:
    'How many conversations one person may hold open on a customer site at once. Over it, opening another answers LIMIT_REACHED until one is closed.',
  default: 5,
  min: 1,
  max: 100,
  scopes: ['global'],
  effect: 'live',
});

export const ASK_SITE_MESSAGES_PER_PERSON_PER_DAY = defineSetting({
  key: 'ask.site.messagesPerPersonPerDay',
  owner: 'ask',
  kind: 'integer',
  description:
    'How many messages one person may send to site conversations in a UTC day. Over it, a message answers LIMIT_REACHED with the next UTC midnight.',
  default: 200,
  min: 1,
  max: 100_000,
  scopes: ['global'],
  effect: 'live',
});

export const ASK_SITE_MESSAGES_PER_CUSTOMER_PER_DAY = defineSetting({
  key: 'ask.site.messagesPerCustomerPerDay',
  owner: 'ask',
  kind: 'integer',
  description:
    'How many messages all people of one customer may send to site conversations in a UTC day. Over it, a message answers LIMIT_REACHED with the next UTC midnight.',
  default: 2000,
  min: 1,
  max: 1_000_000,
  scopes: ['global'],
  effect: 'live',
});
