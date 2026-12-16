// A slot of a subscription held by a person's chat with a stopped run
// (_plans/mvp-rework/04-join-any-session.md, "Subscription slot"): a `headless` lease, as the
// step's own run held, so the chat and a run never use one subscription past its slots (Codex's one
// refresh token is never used by two processes at once). Asked once — none free is answered at
// once — and renewed while held; a renewal that fails is logged and the chat goes on, as a running
// step does.

import type { Logger } from 'pino';

import type { HarnessId } from '../../../../agent-execution/core/domain/execution-profile.js';
import type { ChatSlots } from '../../../../change-requests/core/step-in/chat-common.js';
import { LEASE_RENEW_MS, LEASE_TTL_MS } from '../../../core/domain/subscriptions/subscription.js';
import type { ISubscriptionStore } from '../../../core/ports/SubscriptionStore.port.js';

export class SubscriptionChatSlots implements ChatSlots {
  constructor(
    private readonly store: () => ISubscriptionStore,
    private readonly logger: Pick<Logger, 'warn'>,
  ) {}

  async take(harness: HarnessId, holder: string): Promise<(() => Promise<void>) | null> {
    const lease = await this.store().acquireLease(harness, {
      kind: 'headless',
      holder,
      ttlMs: LEASE_TTL_MS,
    });
    if (lease === null) return null;
    const timer = setInterval(() => {
      void this.store()
        .renewLease(lease.id, LEASE_TTL_MS)
        .then((held) => {
          if (!held) this.logger.warn({ holder, harness }, 'subscription.lease_lost');
        })
        .catch((error: unknown) => {
          this.logger.warn({ holder, harness, err: error }, 'subscription.lease_renew_failed');
        });
    }, LEASE_RENEW_MS);
    timer.unref();
    return async () => {
      clearInterval(timer);
      await this.store().releaseLease(lease.id);
    };
  }
}
