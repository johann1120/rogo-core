// The run audit sweeper (_plans/cr-retro/run-audit-service.md, "The triggers"): what the
// `cr.run_record.sealed` consumer missed. Every 2 minutes in the api, one pass at a time under
// the store's lease, at most 20 audits a pass:
//
//   1. a pending claim whose caller crashed (stale after 15 minutes) is taken over and finished,
//      reusing its analysis when it was answered — only a claim of a set version this code runs:
//      one a rollback left behind is never taken and spends no budget (CR-17);
//   2. final records in seal order, from how far the last pass got under the current set, are
//      audited when they have no done claim under it — a lost event, or a set version bumped;
//   3. (CR-17) settled audits are re-announced, at most 100 a pass: a keyset walk in
//      (audited_at, id) order from the stored position over audit@10-and-later audits audited
//      more than 5 minutes ago (`complete` commits within 5 s, so none can still land behind the
//      position), each re-published with its own event id — a no-op where the announcement was
//      not lost — and the position moved past it only after it published. A failed publish
//      stops the walk there; a crash between a publish and the position's save only repeats
//      event ids the log already keeps. With no position the walk starts at the oldest.

import { randomUUID } from 'node:crypto';

import type { Logger } from 'pino';

import type { FinalRecordsCursor, RecordRef } from '../run-analysis/domain/scope.js';
import { AUDIT_SETS, CURRENT_AUDIT_SET, setVersionOf } from './check-sets.js';
import type { RunAuditStore } from './ports/RunAuditStore.port.js';
import type { RunChecks } from './ports/RunChecks.port.js';
import { auditSetOf, CLAIM_STALE_MS, type RunAuditService } from './RunAuditService.js';

export const SWEEP_INTERVAL_MS = 2 * 60_000;
// Longer than any pass; a process that died mid-pass frees it by expiry.
const LEASE_MS = 10 * 60_000;
export const SWEEP_BUDGET = 20;
const PAGE = 100;
// The re-announcement walk (CR-17): audits a pass re-publishes at most; how long after its stamp
// an audit is settled (`complete`'s transaction commits within 5 s; the rest is clock margin);
// and the first set version written by code that carries the walk.
export const REANNOUNCE_PAGE = 100;
export const SETTLE_MS = 5 * 60_000;
export const REANNOUNCE_FROM_SET_VERSION = 10;

// Every set version this code runs: a claim of any other is not this code's to take.
const KNOWN_SET_VERSIONS = Object.keys(AUDIT_SETS).map((name) => setVersionOf(name));

export interface RunAuditSweeperDeps {
  service: Pick<RunAuditService, 'auditRecord' | 'announceAgain'>;
  checks: Pick<RunChecks, 'finalRecordsSince'>;
  store: RunAuditStore;
  logger: Logger;
  set?: string;
  budget?: number;
  now?: () => Date;
  holder?: string;
}

interface Walk {
  // Audits the pass may still make.
  left: number;
  // Every record so far has a done claim.
  contiguous: boolean;
  // The seal time the stored point moves to.
  reached: Date | null;
}

export interface SweepResult {
  // Stale pending claims tried again.
  taken: number;
  audited: number;
  failed: number;
  // Settled audits re-published by the walk (most were already announced: a no-op each).
  reannounced: number;
}

export class RunAuditSweeper {
  private readonly now: () => Date;
  private readonly holder: string;
  private readonly set: string;
  private readonly budget: number;

  constructor(private readonly deps: RunAuditSweeperDeps) {
    this.now = deps.now ?? (() => new Date());
    this.holder = deps.holder ?? randomUUID();
    this.set = deps.set ?? CURRENT_AUDIT_SET;
    this.budget = deps.budget ?? SWEEP_BUDGET;
  }

  // The set this sweeper audits under, for its pass's span.
  get setName(): string {
    return this.set;
  }

  // One pass; null when another process holds the lease.
  async tick(): Promise<SweepResult | null> {
    if (!(await this.deps.store.takeLease(this.holder, LEASE_MS))) return null;
    try {
      return await this.pass();
    } finally {
      await this.deps.store.releaseLease(this.holder);
    }
  }

  private async pass(): Promise<SweepResult> {
    const result: SweepResult = { taken: 0, audited: 0, failed: 0, reannounced: 0 };
    let budget = this.budget;
    const staleBefore = new Date(this.now().getTime() - CLAIM_STALE_MS);
    for (const claim of await this.deps.store.stalePending(
      staleBefore,
      budget,
      KNOWN_SET_VERSIONS,
    )) {
      budget -= 1;
      result.taken += 1;
      await this.audit(claim.recordId, claim.checkSet, result);
    }
    const unknown = await this.deps.store.staleUnknownSets(staleBefore, KNOWN_SET_VERSIONS);
    if (unknown.count > 0) {
      this.deps.logger.warn(
        { count: unknown.count, setVersions: unknown.setVersions },
        'run_audit.sweep.unknown_sets',
      );
    }
    await this.walk(budget, result);
    await this.reannounce(result);
    if (result.taken + result.audited + result.failed + result.reannounced > 0) {
      this.deps.logger.info({ set: this.set, ...result }, 'run_audit.swept');
    }
    return result;
  }

  // The settled audits after the stored position, re-published in order; the position moves to
  // the last one published, and is saved only after its publish.
  private async reannounce(result: SweepResult): Promise<void> {
    const from = await this.deps.store.announcedThrough();
    const candidates = await this.deps.store.announceCandidates({
      after: from,
      settledBefore: new Date(this.now().getTime() - SETTLE_MS),
      fromSetVersion: REANNOUNCE_FROM_SET_VERSION,
      limit: REANNOUNCE_PAGE,
    });
    let reached = from;
    for (const candidate of candidates) {
      if (!(await this.deps.service.announceAgain(candidate))) break;
      result.reannounced += 1;
      reached = candidate.position;
    }
    if (reached === null || reached === from) return;
    await this.deps.store.setAnnouncedThrough(reached);
    this.deps.logger.info(
      { count: result.reannounced, from: from?.auditedAt ?? null, until: reached.auditedAt },
      'run_audit.reannounced',
    );
  }

  // Final records in seal order from the stored point; that point moves past each record with a
  // done claim, up to the first that has none, so the next pass starts there.
  private async walk(budget: number, result: SweepResult): Promise<void> {
    const { version } = auditSetOf(this.set);
    const from = await this.deps.store.sweptUntil(version);
    const walk: Walk = { left: budget, contiguous: true, reached: null };
    let cursor: FinalRecordsCursor | null = { since: from ?? new Date(0) };
    while (cursor !== null && (walk.contiguous || walk.left > 0)) {
      const page = await this.deps.checks.finalRecordsSince(cursor, PAGE);
      const done = await this.deps.store.doneOf(
        page.records.map((r) => r.recordId),
        version,
      );
      for (const record of page.records) {
        await this.visit(record, done.has(record.recordId), walk, result);
      }
      cursor = page.next;
    }
    if (walk.reached !== null && (from === null || walk.reached > from)) {
      await this.deps.store.setSweptUntil(version, walk.reached);
    }
  }

  // One record of the walk: audited when it has no done claim and the budget allows, and the
  // stored point moved past it while every record before it is done.
  private async visit(
    record: RecordRef,
    alreadyDone: boolean,
    walk: Walk,
    result: SweepResult,
  ): Promise<void> {
    let done = alreadyDone;
    if (!done && walk.left > 0) {
      walk.left -= 1;
      done = (await this.audit(record.recordId, this.set, result)) === 'audited';
    }
    if (done && walk.contiguous) walk.reached = record.createdAt;
    else walk.contiguous = false;
  }

  private async audit(
    recordId: string,
    set: string,
    result: SweepResult,
  ): Promise<'audited' | 'held' | 'failed'> {
    try {
      const audit = await this.deps.service.auditRecord(recordId, set);
      if (audit === null) return 'held';
      result.audited += 1;
      return 'audited';
    } catch (error) {
      result.failed += 1;
      this.deps.logger.warn({ recordId, set, err: error }, 'run_audit.sweep.audit_failed');
      return 'failed';
    }
  }
}
