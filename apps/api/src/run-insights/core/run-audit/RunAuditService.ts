// The Run Audit Service (_plans/cr-retro/run-audit-service.md, "The service"): turns one rules
// analysis of a final run record into one audit. It claims (record, set version) first, so two
// triggers make one analysis and one audit; runs the set through the Run Analysis Service, the
// only reader of records (arch.run-audit); and writes the audit, its rows and the claim's `done`
// at once. A caller that crashed leaves a pending claim the sweeper takes over after 15 minutes,
// reusing the analysis when it was answered. The audit never creates work.

import { randomUUID } from 'node:crypto';

import type { Logger } from 'pino';

import type {
  CrRunAuditAuditedData,
  WorkflowEvent,
} from '../../../change-requests/core/domain/workflow.js';
import type { Analysis } from '../run-analysis/domain/analysis.js';
import type { Asker } from '../run-analysis/domain/asker.js';
import type { Finding } from '../run-analysis/domain/finding.js';
import { type RecordRef, ScopeUnresolvedError } from '../run-analysis/domain/scope.js';
import { CURRENT_AUDIT_SET, setIdsOf, setVersionOf, severityOf } from './check-sets.js';
import { type AuditSetSpec, foldAudit, type RunAudit } from './domain.js';
import type { AnnounceCandidate, RunAuditStore } from './ports/RunAuditStore.port.js';
import type { RunChecks } from './ports/RunChecks.port.js';

// A pending claim untouched this long is its caller's crash: anyone may take it over.
export const CLAIM_STALE_MS = 15 * 60_000;

// The audit reads every customer's runs (run-analysis-service.md, 5.2).
export const AUDIT_ASKER: Asker = { kind: 'service', name: 'run-audit' };

// A finding under an audit's analysis: the route reads it through this area, never the analysis
// area itself.
export type AuditFinding = Finding;

// What a change request's run audit is now (5.1): the audit of its latest final record — a redone
// CR has one per run that ended, the highest generation the latest
// (_plans/one-redo-always-available.md 1.8) — and the findings under it; the audit that record is
// waiting for; or no final record — still running, or ended before the recording cutoff.
// `generation` is the record's (0 for the first run); null when the record was not found through
// the analysis service.
export type ChangeRequestAudit =
  | { state: 'audited'; audit: RunAudit; findings: Finding[]; generation: number | null }
  | {
      state: 'pending';
      recordId: string;
      sealedAt: Date;
      customerId: string | null;
      generation: number;
    }
  | { state: 'not_recorded' };

export interface RunAuditDeps {
  checks: Pick<RunChecks, 'runChecks' | 'answerOf' | 'findingsOf' | 'resolveScope'>;
  store: RunAuditStore;
  logger: Logger;
  // Where a written audit is announced (`cr.run_audit.audited`, _plans/cr-retro/improvement-bot.md,
  // 2.1); none announces nothing. A failed publish is logged, never the audit's failure.
  events?: { publish(event: WorkflowEvent): Promise<void> };
  // The process, written on its claims (`claimed_by`).
  holder?: string;
  now?: () => Date;
  newId?: () => string;
}

// What an audit's `cr.run_audit.audited` event is built from: the audit itself, or a settled audit
// the sweeper's walk re-announces.
type Announced = Pick<
  RunAudit,
  | 'id'
  | 'recordId'
  | 'changeRequestId'
  | 'checkSet'
  | 'blockingFailed'
  | 'advisoryFailed'
  | 'complete'
>;

// The event, one way for both: the same id, `run-audit:<auditId>`, makes a re-publish the same
// event, which the event log keeps once; the body is ids and states only.
function auditedEvent(audit: Announced, occurredAt: string): WorkflowEvent {
  const data: CrRunAuditAuditedData = {
    recordId: audit.recordId,
    auditId: audit.id,
    checkSet: audit.checkSet,
    blockingFailed: audit.blockingFailed,
    advisoryFailed: audit.advisoryFailed,
    complete: audit.complete,
  };
  return {
    type: 'cr.run_audit.audited',
    correlationId: `run-audit:${audit.changeRequestId}`,
    changeRequestId: audit.changeRequestId,
    occurredAt,
    eventId: `run-audit:${audit.id}`,
    data: { ...data },
  };
}

export function auditSetOf(name: string): AuditSetSpec {
  const checkIds = setIdsOf(name);
  if (checkIds === undefined) throw new Error(`no audit set "${name}"`);
  return { name, version: setVersionOf(name), checkIds };
}

export class RunAuditService {
  trends(customerId: string, limit = 50) {
    return this.deps.store.trends(customerId, limit);
  }
  private readonly holder: string;
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly deps: RunAuditDeps) {
    this.holder = deps.holder ?? randomUUID();
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
  }

  // Audits a final record under a set. Null when another caller holds the claim or the record
  // already has its audit under this set version; throws when the analysis cannot be run (the
  // claim stays pending, and the sweeper tries again once it is stale).
  async auditRecord(
    recordId: string,
    set: string = CURRENT_AUDIT_SET,
    opts: { rebuild?: boolean } = {},
  ): Promise<RunAudit | null> {
    const spec = auditSetOf(set);
    const claimedBy = `${this.holder}#${this.newId()}`.slice(0, 100);
    const claim = await this.deps.store.claim({
      recordId,
      checkSet: spec.name,
      setVersion: spec.version,
      claimedBy,
      staleBefore: new Date(this.now().getTime() - CLAIM_STALE_MS),
    });
    if (claim === null) return null;

    const analysis = await this.analysisFor(recordId, spec, claim.analysisId, claimedBy);
    const audit = foldAudit({
      id: this.newId(),
      recordId,
      analysis,
      set: spec,
      severityOf,
      rebuild: opts.rebuild ?? false,
    });
    const written = await this.deps.store.complete(audit, claimedBy);
    if (written === null) {
      this.deps.logger.info({ recordId, set: spec.name }, 'run_audit.claim_lost');
      return null;
    }
    this.deps.logger.info(
      {
        recordId,
        changeRequestId: written.changeRequestId,
        set: spec.name,
        analysisId: written.analysisId,
        complete: written.complete,
        blockingFailed: written.blockingFailed,
        advisoryFailed: written.advisoryFailed,
        errored: written.errored,
        rebuild: written.rebuild,
      },
      'run_audit.audited',
    );
    await this.announce(written);
    return written;
  }

  // A rebuild (`pnpm run-audit:rebuild`, every final record again) announces nothing: bots heard
  // of each record when it was first audited.
  private async announce(audit: RunAudit): Promise<void> {
    if (this.deps.events === undefined || audit.rebuild) return;
    await this.deps.events
      .publish(auditedEvent(audit, this.now().toISOString()))
      .catch((error: unknown) => {
        this.deps.logger.warn({ auditId: audit.id, err: error }, 'run_audit.audited.unannounced');
      });
  }

  // Re-publishes a settled audit's announcement (CR-17): the sweeper's walk repairs one lost
  // between `complete` and the publish. The same event id makes it a no-op where the event is
  // already in the log. The walk reads no rebuild, so none is ever re-announced. False, logged,
  // when the publish failed: the walk stops there and the next pass retries it.
  async announceAgain(audit: AnnounceCandidate): Promise<boolean> {
    if (this.deps.events === undefined) return true;
    try {
      // When it was audited: the same moment on every re-publish.
      await this.deps.events.publish(auditedEvent(audit, audit.position.auditedAt));
      return true;
    } catch (error) {
      this.deps.logger.warn({ auditId: audit.id, err: error }, 'run_audit.reannounce_failed');
      return false;
    }
  }

  // The claim's analysis when it was answered (a caller crashed after it), else a new one.
  private async analysisFor(
    recordId: string,
    spec: AuditSetSpec,
    noted: string | null,
    claimedBy: string,
  ): Promise<Analysis> {
    if (noted !== null) {
      const earlier = await this.deps.checks.answerOf(noted);
      if (earlier?.state === 'answered') return earlier;
    }
    const analysis = await this.deps.checks.runChecks(
      { recordIds: [recordId] },
      spec.name,
      AUDIT_ASKER,
    );
    await this.deps.store.noteAnalysis(recordId, spec.version, claimedBy, analysis.id);
    return analysis;
  }

  // A record's latest audit: the highest set version.
  async latestOf(recordId: string): Promise<RunAudit | null> {
    return this.deps.store.latestOf(recordId);
  }

  // A change request's run audit, as the CR page and a bot read it: its latest final record's
  // (the Run Analysis Service's `final`, the highest generation). While that record waits for its
  // audit the CR's audit is pending, never an earlier run's.
  async auditOfChangeRequest(changeRequestId: string): Promise<ChangeRequestAudit> {
    const record = await this.latestFinalOf(changeRequestId);
    if (record !== null) {
      const generation = record.generation ?? 0;
      const audit = await this.deps.store.latestOf(record.recordId);
      if (audit !== null) {
        const findings = await this.deps.checks.findingsOf(audit.analysisId);
        return { state: 'audited', audit, findings, generation };
      }
      return {
        state: 'pending',
        recordId: record.recordId,
        sealedAt: record.createdAt,
        customerId: record.customerId,
        generation,
      };
    }
    // No record to read (it is not found through the analysis service): the newest audit stored.
    const audit = await this.deps.store.latestOfChangeRequest(changeRequestId);
    if (audit !== null) {
      const findings = await this.deps.checks.findingsOf(audit.analysisId);
      return { state: 'audited', audit, findings, generation: null };
    }
    return { state: 'not_recorded' };
  }

  private async latestFinalOf(changeRequestId: string): Promise<RecordRef | null> {
    try {
      const { records } = await this.deps.checks.resolveScope(
        { crIds: [changeRequestId], as: 'final' },
        AUDIT_ASKER,
      );
      return records[0] ?? null;
    } catch (error) {
      if (!(error instanceof ScopeUnresolvedError)) throw error;
      return null;
    }
  }
}

let _service: RunAuditService | undefined;

export function registerRunAuditService(service: RunAuditService): void {
  _service = service;
}

export function getRunAuditService(): RunAuditService {
  if (!_service) throw new Error('RunAuditService not wired. Call wireApiPorts() first.');
  return _service;
}

export function resetRunAuditService(): void {
  _service = undefined;
}
