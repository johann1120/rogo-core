// A text completion on a subscription takes a slot like a headless run
// (_plans/subscription-fallback/design.md, D8): the plan-adherence judge,
// triage and seed quality spend the same plan, so they count against the same
// `maxConcurrent`. One lease per call, held for the call; with no slot free the
// call waits up to `SLOT_WAIT_MS` and then fails naming the subscription. A
// subscription that may not run — disabled, no login, cooling down, at its
// threshold (D5 rules 1–3) — fails the call at once: every caller falls back
// to its deterministic answer.
//
// The judge runs inside the phase commit (`commit.ts`, `CONSISTENCY_ORACLE_LLM`):
// behind a 15-minute run holding the only slot it waits its five minutes and
// returns no verdict, which fits inside the commit's attempt (at least 30
// minutes: the minimum of `workflow.agentStep.startToCloseTimeoutMs`).

import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';

import {
  type HarnessId,
  harnessCapabilities,
} from '../../../../agent-execution/core/domain/execution-profile.js';
import { chooseLinks } from '../../../core/domain/subscriptions/choose-link.js';
import { SubscriptionsUnavailableError } from '../../../core/domain/subscriptions/errors.js';
import { SLOT_WAIT_MS } from '../../../core/domain/subscriptions/subscription.js';
import { hasSubscriptionLogin } from '../../../core/ports/SubscriptionLogin.port.js';
import type { ISubscriptionStore } from '../../../core/ports/SubscriptionStore.port.js';
import type {
  ITextCompletion,
  TextCompletionOptions,
} from '../../../core/ports/TextCompletion.port.js';
import { acquireSlot, holdSlot, type SlotClock } from './slots.js';

export interface LeasedTextCompletionConfig {
  readonly harness: HarnessId;
  readonly inner: ITextCompletion;
  readonly store: () => ISubscriptionStore;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
  readonly slotWaitMs?: number;
  readonly clock?: SlotClock;
}

export class LeasedTextCompletion implements ITextCompletion {
  constructor(private readonly config: LeasedTextCompletionConfig) {}

  async complete(prompt: string, options: TextCompletionOptions): Promise<string> {
    const { harness, logger } = this.config;
    const store = this.config.store();
    const subscription = await store.get(harness);
    const loggedIn = await hasSubscriptionLogin(harness);
    const caps = harnessCapabilities(harness);
    const choice = chooseLinks({
      links: [
        {
          index: 0,
          harness,
          model: options.model,
          family: caps.family,
          readOnly: caps.readOnly,
        },
      ],
      stateOf: () => ({ subscription, loggedIn }),
      now: new Date(),
    });
    if (choice.usable.length === 0) {
      throw new SubscriptionsUnavailableError('none_usable', choice.skipped);
    }
    const lease = await acquireSlot({
      store,
      harness,
      kind: 'text',
      holder: `text:${randomUUID()}`,
      waitMs: this.config.slotWaitMs ?? SLOT_WAIT_MS,
      ...(this.config.clock !== undefined && { clock: this.config.clock }),
    });
    if (lease === null) {
      logger.warn({ harness, model: options.model }, 'subscription.all_busy');
      throw new SubscriptionsUnavailableError('all_busy', [
        { harness, model: options.model, reason: 'busy', detail: 'busy: no free slot' },
      ]);
    }
    const release = holdSlot(store, lease, logger);
    try {
      return await this.config.inner.complete(prompt, options);
    } finally {
      await release();
    }
  }
}
