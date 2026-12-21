// The bot hook dispatcher (_plans/cr-retro/improvement-bot.md, 2.4): posts due deliveries, signed
// with their subscription's secret (rule.bot-hooks-signed-and-scoped). A 2xx is delivered;
// anything else — another status, a network error, a timeout, a hook switched off — is tried again
// at 30 s, 2 min, 10 min, then hourly, and given up once the next try would be 24 h after the
// delivery was written, the failure kept on it. A secret the key cannot open gives up at once. One
// pass at a time across processes, under the store's lease.

import { randomUUID } from 'node:crypto';

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';

import { withRunContext } from '../../../run-context.js';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';
import { type SecretBox, SecretUnreadableError } from '../../../shared/core/domain/secrets.js';

import { type AttemptOutcome, type DueDelivery, nextTryAt } from './domain.js';
import type { BotHookStore } from './ports/BotHookStore.port.js';
import type { HookSender } from './ports/HookSender.port.js';
import { signatureOf } from './secrets.js';

// Longer than any pass; a process that died mid-pass frees it by expiry.
const LEASE_MS = 5 * 60_000;
export const DISPATCH_BATCH = 50;
export const SEND_TIMEOUT_MS = 10_000;
const ERROR_MAX = 500;
const HOOK_SECRET_UNREADABLE = 'the hook secret cannot be read with this key: make the hook again';

export interface DispatcherDeps {
  store: BotHookStore;
  sender: HookSender;
  secrets: SecretBox;
  logger: Logger;
  now?: () => Date;
  holder?: string;
  batch?: number;
}

export interface DispatchResult {
  delivered: number;
  failed: number;
  givenUp: number;
}

export class BotHookDispatcher {
  private readonly now: () => Date;
  private readonly holder: string;
  private readonly batch: number;

  constructor(private readonly deps: DispatcherDeps) {
    this.now = deps.now ?? (() => new Date());
    this.holder = deps.holder ?? randomUUID();
    this.batch = deps.batch ?? DISPATCH_BATCH;
  }

  // One pass; null when another process holds the lease.
  async tick(): Promise<DispatchResult | null> {
    if (!(await this.deps.store.takeLease(this.holder, LEASE_MS))) return null;
    try {
      const result: DispatchResult = { delivered: 0, failed: 0, givenUp: 0 };
      for (const delivery of await this.deps.store.due(this.now(), this.batch)) {
        const outcome = await this.attempt(delivery);
        if (outcome.deliveredAt === null && outcome.givenUpAt === null) result.failed += 1;
        else if (outcome.deliveredAt === null) result.givenUp += 1;
        else result.delivered += 1;
      }
      if (result.delivered + result.failed + result.givenUp > 0) {
        this.deps.logger.info({ ...result }, 'bot_hooks.dispatched');
      }
      return result;
    } finally {
      await this.deps.store.releaseLease(this.holder);
    }
  }

  // Posts one delivery now and keeps what came of it: a person's test, or a pass's. In the frame of
  // the change request its event is about, when it is about one (run-logging 12.2).
  async attempt(delivery: DueDelivery): Promise<AttemptOutcome> {
    const changeRequestId = delivery.body.changeRequestId;
    return withRunContext(changeRequestId === null ? {} : { changeRequestId }, () =>
      this.attemptIn(delivery),
    );
  }

  private async attemptIn(delivery: DueDelivery): Promise<AttemptOutcome> {
    const now = this.now();
    const attempts = delivery.attempts + 1;
    const failed = (status: number | null, error: string, giveUp = false): AttemptOutcome => {
      const nextAt = giveUp ? null : nextTryAt(attempts, delivery.createdAt, now);
      return {
        attempts,
        lastAttemptAt: now,
        lastStatus: status,
        lastError: error.slice(0, ERROR_MAX),
        nextAt,
        deliveredAt: null,
        givenUpAt: nextAt === null ? now : null,
      };
    };
    const outcome = delivery.subscriptionActive
      ? await this.post(delivery, attempts, now, failed)
      : failed(null, 'the hook is switched off');
    await this.deps.store.recordAttempt(delivery.id, outcome);
    if (outcome.givenUpAt !== null) {
      this.deps.logger.warn(
        {
          deliveryId: delivery.id,
          subscriptionId: delivery.subscriptionId,
          type: delivery.type,
          attempts,
          lastStatus: outcome.lastStatus,
          lastError: outcome.lastError,
        },
        'bot_hooks.given_up',
      );
    }
    return outcome;
  }

  private async post(
    delivery: DueDelivery,
    attempts: number,
    now: Date,
    failed: (status: number | null, error: string, giveUp?: boolean) => AttemptOutcome,
  ): Promise<AttemptOutcome> {
    let secret: string;
    try {
      secret = this.deps.secrets.open(delivery.secretSealed);
    } catch (error) {
      if (error instanceof SecretUnreadableError) return failed(null, HOOK_SECRET_UNREADABLE, true);
      throw error;
    }
    const body = JSON.stringify(delivery.body);
    const sentAt = Date.now();
    // Each attempt's line: who, which try, the status and how long it took.
    const fields = (status: number | null): Record<string, unknown> => ({
      deliveryId: delivery.id,
      subscriptionId: delivery.subscriptionId,
      type: delivery.type,
      attempts,
      status,
      ms: Date.now() - sentAt,
    });
    try {
      const answer = await this.deps.sender.send({
        url: delivery.url,
        body,
        timeoutMs: SEND_TIMEOUT_MS,
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Rogo-Hooks/1',
          'x-rogo-event': delivery.type,
          'x-rogo-delivery': delivery.id,
          'x-rogo-signature': signatureOf(secret, body),
        },
      });
      const { status } = answer;
      if (status >= 200 && status < 300) {
        this.deps.logger.debug(fields(status), 'bot_hooks.attempt');
        return {
          attempts,
          lastAttemptAt: now,
          lastStatus: status,
          lastError: null,
          nextAt: null,
          deliveredAt: now,
          givenUpAt: null,
        };
      }
      // The bot refused it: what it answered, bounded and scrubbed.
      const evidence = failureEvidence(answer.body);
      this.deps.logger.warn(
        { ...fields(status), ...(evidence !== undefined && { evidence }) },
        'bot_hooks.attempt.failed',
      );
      return failed(status, `HTTP ${String(status)}`);
    } catch (error) {
      // A network error or the timeout: no answer.
      this.deps.logger.warn({ ...fields(null), err: error }, 'bot_hooks.attempt.failed');
      return failed(null, errorMessage(error));
    }
  }
}

let _dispatcher: BotHookDispatcher | undefined;

export function registerBotHookDispatcher(dispatcher: BotHookDispatcher): void {
  _dispatcher = dispatcher;
}

export function getBotHookDispatcher(): BotHookDispatcher {
  if (!_dispatcher) throw new Error('BotHookDispatcher not wired. Call wireApiPorts() first.');
  return _dispatcher;
}

export function resetBotHookDispatcher(): void {
  _dispatcher = undefined;
}
