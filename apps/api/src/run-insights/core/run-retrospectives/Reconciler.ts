// The reconciler (_plans/cr-retro/run-retrospective-service.md, 4.4): moves retrospectives along,
// every 15 s in the api, one pass at a time under the store's lease.
//
//   1. announce: a retrospective whose analysis ended (or that failed before one) publishes
//      `cr.retrospective.finished`; a follow-up whose analysis ended `cr.retrospective.answered`.
//      Published first, then marked: at least once.
//   2. automatic ones, one at a time: when none is running, the oldest queued one starts, so
//      automatic work never holds more than one `analysis` lease.
//   3. repair: one asked for by hand that has no analysis after 2 minutes (a crash between the
//      insert and the ask) is started.
//   4. backstop: a completed CR's final record that lacks its automatic types gets them queued,
//      for a seal whose event was lost.

import { randomUUID } from 'node:crypto';

import type { Logger } from 'pino';

import type { WorkflowEvent } from '../../../change-requests/core/domain/workflow.js';
import type { IEventPublisher } from '../../../shared/core/ports/EventPublisher.port.js';
import type { Analysis } from '../run-analysis/domain/analysis.js';
import type { FinalRecordsCursor } from '../run-analysis/domain/scope.js';
import type { FollowUp, Retrospective } from './domain.js';
import type { RunRetrospectiveStore } from './ports/RunRetrospectiveStore.port.js';
import {
  type RunRetrospectiveService,
  type RunsAnalysis,
  stateOf,
} from './RunRetrospectiveService.js';

export const RECONCILE_INTERVAL_MS = 15_000;
const LEASE_MS = 5 * 60_000;
const REPAIR_AFTER_MS = 2 * 60_000;
const BATCH = 50;
// The backstop looks back this far, every BACKSTOP_EVERY passes, at most BACKSTOP_LIMIT records.
const BACKSTOP_WINDOW_MS = 24 * 60 * 60_000;
const BACKSTOP_EVERY = 8;
const BACKSTOP_PAGE = 100;
const BACKSTOP_LIMIT = 1000;

export interface ReconcilerDeps {
  service: Pick<RunRetrospectiveService, 'start' | 'queueAutomatic'>;
  analysis: Pick<RunsAnalysis, 'answerOf' | 'finalRecordsSince'>;
  store: RunRetrospectiveStore;
  events: IEventPublisher;
  logger: Logger;
  now?: () => Date;
  holder?: string;
}

const ended = (analysis: Analysis | null): boolean =>
  analysis === null || !['queued', 'running'].includes(analysis.state);

export class RetrospectiveReconciler {
  private readonly now: () => Date;
  private readonly holder: string;
  private passes = 0;

  constructor(private readonly deps: ReconcilerDeps) {
    this.now = deps.now ?? (() => new Date());
    this.holder = deps.holder ?? randomUUID();
  }

  // One pass; false when another process holds the lease.
  async tick(): Promise<boolean> {
    if (!(await this.deps.store.takeLease(this.holder, LEASE_MS))) return false;
    try {
      await this.announce();
      await this.startAutomatic();
      await this.repair();
      if (this.passes % BACKSTOP_EVERY === 0) await this.backstop();
      this.passes += 1;
    } finally {
      await this.deps.store.releaseLease(this.holder);
    }
    return true;
  }

  private async announce(): Promise<void> {
    for (const retrospective of await this.deps.store.unannounced(BATCH)) {
      const analysis =
        retrospective.analysisId === null
          ? null
          : await this.deps.analysis.answerOf(retrospective.analysisId);
      if (retrospective.failure === null && !ended(analysis)) continue;
      await this.announceRetrospective(retrospective, analysis);
    }
    for (const followUp of await this.deps.store.unannouncedFollowUps(BATCH)) {
      const analysis = await this.deps.analysis.answerOf(followUp.analysisId);
      if (!ended(analysis)) continue;
      await this.announceFollowUp(followUp, analysis);
    }
  }

  private async announceRetrospective(
    retrospective: Retrospective,
    analysis: Analysis | null,
  ): Promise<void> {
    const state = stateOf(retrospective, analysis) === 'finished' ? 'finished' : 'failed';
    await this.publish(
      retrospective.changeRequestId,
      'cr.retrospective.finished',
      `retrospective-finished:${retrospective.id}`,
      {
        retrospectiveId: retrospective.id,
        typeId: retrospective.typeId,
        state,
      },
    );
    await this.deps.store.announce(retrospective.id, {
      customerId: retrospective.customerId,
      retrospectiveId: retrospective.id,
      findingId: null,
      change: 'finished',
    });
    this.deps.logger.info(
      { retrospectiveId: retrospective.id, typeId: retrospective.typeId, state },
      'run_retrospective.finished',
    );
  }

  private async announceFollowUp(followUp: FollowUp, analysis: Analysis | null): Promise<void> {
    const retrospective = await this.deps.store.get(followUp.retrospectiveId);
    if (retrospective === null) return;
    await this.publish(
      retrospective.changeRequestId,
      'cr.retrospective.answered',
      `retrospective-answered:${retrospective.id}:${String(followUp.seq)}`,
      {
        retrospectiveId: retrospective.id,
        seq: followUp.seq,
        analysisId: followUp.analysisId,
        state: analysis?.state === 'answered' ? 'answered' : 'failed',
      },
    );
    await this.deps.store.announceFollowUp(retrospective.id, followUp.seq, {
      customerId: retrospective.customerId,
      retrospectiveId: retrospective.id,
      findingId: null,
      change: 'answered',
    });
  }

  private async startAutomatic(): Promise<void> {
    const running = await this.deps.store.runningAutomatic();
    if (running.length > 0) return;
    const [next] = await this.deps.store.queuedAutomatic(1);
    if (next === undefined) return;
    await this.deps.service.start(next);
  }

  private async repair(): Promise<void> {
    const before = new Date(this.now().getTime() - REPAIR_AFTER_MS);
    for (const retrospective of await this.deps.store.unstarted(before, BATCH)) {
      this.deps.logger.warn({ retrospectiveId: retrospective.id }, 'run_retrospective.repaired');
      await this.deps.service.start(retrospective);
    }
  }

  private async backstop(): Promise<void> {
    const cutoff = await this.deps.store.retrospectivesSince();
    const since = new Date(Math.max(cutoff.getTime(), this.now().getTime() - BACKSTOP_WINDOW_MS));
    let cursor: FinalRecordsCursor | null = { since };
    for (let seen = 0; cursor !== null && seen < BACKSTOP_LIMIT; ) {
      const page = await this.deps.analysis.finalRecordsSince(cursor, BACKSTOP_PAGE);
      for (const record of page.records) {
        if (record.crStatus === 'completed')
          await this.deps.service.queueAutomatic(record.recordId);
      }
      seen += page.records.length;
      cursor = page.next;
    }
  }

  // `eventId` names what ended, so an announcement repeated after a crash is the same event to the
  // archiver and to a bot's hook (_plans/cr-retro/improvement-bot.md, 2.3).
  private async publish(
    changeRequestId: string,
    type: WorkflowEvent['type'],
    eventId: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    await this.deps.events.publish({
      type,
      correlationId: `run-retrospectives:${changeRequestId}`,
      changeRequestId,
      occurredAt: this.now().toISOString(),
      eventId,
      data,
    });
  }
}
