// The Run Recorder (_plans/cr-retro/run-analysis-service.md, phase 4): captures an attempt once
// its rows are complete, seals a CR into its final record when it ends, and takes snapshots of an
// unfinished one. Three idempotent operations, called by the `rogo-run-recorder` consumer and the
// sweeper — never from a step's path (rule.recording-off-the-step-path). It writes the sealed
// outbox row with the record and publishes nothing itself.

import { randomUUID } from 'node:crypto';

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';

import { withRunContext } from '../../../run-context.js';

import type { AssembledPart, AssemblerRegistry, CrInput, RecordRun } from './assemble/assembler.js';
import {
  type Gap,
  MANIFEST_SCHEMA_VERSION,
  type Manifest,
  manifestDigest,
  orderedManifest,
  type PartRef,
  type RecordKind,
} from './domain/manifest.js';
import type { AttemptCapture, CrIdentity } from './domain/records.js';
import type { AttemptKey, AttemptRows, CrRows, RunEnd } from './domain/sources.js';
import type { CaptureLedger } from './ports/CaptureLedger.port.js';
import type { RunRecordWriter } from './ports/RunRecordWriter.port.js';
import type { AttemptSource, ChangeRequestSource } from './ports/RunSources.port.js';

// A capture that failed transiently is tried this many times before it is written final with its
// gaps.
export const MAX_CAPTURE_TRIES = 5;
// How long a seal waits for a source that is not ready (a workflow closing, the archiver behind)
// before it records the gap.
export const SEAL_WAIT_MS = 30 * 60_000;

export type CaptureOutcome =
  | 'captured'
  | 'incomplete'
  | 'already'
  | 'not_ready'
  | 'before_cutoff'
  | 'missing';

// Which run a seal is for (_plans/one-redo-always-available.md 1.8), as the event that ended it
// says; whatever it leaves out is the CR's current run's.
export interface SealTarget {
  // `cr_state.generation` of the run that ended.
  generation?: number;
  // Its Temporal run id.
  runId?: string | null;
  // How and when it ended: `completed`, `failed` or `cancelled`.
  outcome?: string;
  endedAt?: Date;
}

export type SealOutcome =
  | { status: 'sealed'; recordId: string; gaps: Gap[] }
  | { status: 'already'; recordId: string }
  | { status: 'not_ready'; reason: string }
  | { status: 'not_ended' | 'before_cutoff' | 'unknown' };

export interface RunRecorderDeps {
  writer: RunRecordWriter;
  ledger: CaptureLedger;
  attempts: AttemptSource;
  changeRequests: Pick<ChangeRequestSource, 'changeRequest'>;
  assemblers: AssemblerRegistry;
  logger: Logger;
  now?: () => Date;
  newId?: () => string;
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
// The most gaps `run_record.sealed` names; the rest are counted.
const SEALED_GAPS_LOGGED = 20;

export class RunRecorder {
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly deps: RunRecorderDeps) {
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
  }

  // ── captureAttempt ──────────────────────────────────────────────────────

  async captureAttempt(activityRecordId: string): Promise<CaptureOutcome> {
    const rows = await this.deps.attempts.attempt(activityRecordId);
    if (rows === null) return 'missing';
    return this.captureRows(rows);
  }

  private async captureRows(rows: AttemptRows): Promise<CaptureOutcome> {
    if (rows.captureReadyAt === null) return 'not_ready';
    if (!(await this.afterCutoff(rows.crStartedAt))) return 'before_cutoff';
    const existing = await this.deps.ledger.captureOf(rows.activityRecordId, rows.attemptNumber);
    if (existing?.state === 'final') return 'already';

    // In the CR's frame: an assembler's failure line names the CR (run-logging 12.1).
    const assembled = await withRunContext({ changeRequestId: rows.changeRequestId }, () =>
      this.assembleAttempt(rows),
    );
    await this.deps.writer.putParts(assembled.parts.map((p) => p.part));
    const tries = (existing?.tries ?? 0) + 1;
    const state = assembled.retry && tries < MAX_CAPTURE_TRIES ? 'incomplete' : 'final';
    const capture: AttemptCapture = {
      activityRecordId: rows.activityRecordId,
      attemptNumber: rows.attemptNumber,
      changeRequestId: rows.changeRequestId,
      state,
      tries,
      capturedAt: this.now(),
      parts: assembled.parts.map((p) => refOf(p)),
      gaps: assembled.gaps,
    };
    const written = await this.deps.writer.putAttemptCapture(capture);
    if (written === 'kept') return 'already';
    return state === 'final' ? 'captured' : 'incomplete';
  }

  private async assembleAttempt(
    rows: AttemptRows,
  ): Promise<{ parts: AssembledPart[]; gaps: Gap[]; retry: boolean }> {
    const key = attemptKey(rows.activityRecordId, rows.attemptNumber);
    const parts: AssembledPart[] = [];
    const gaps: Gap[] = [];
    let retry = false;
    for (const assembler of this.deps.assemblers.attemptAssemblers()) {
      try {
        const out = await assembler.assemble({ rows, key });
        parts.push(...out.parts);
        gaps.push(...out.gaps);
        retry ||= out.retry === true;
      } catch (error) {
        retry = true;
        gaps.push(this.failedGap(`${assembler.kind}/${key}`, assembler.kind, error));
      }
    }
    return { parts, gaps, retry };
  }

  // ── seal ──

  // Seals the final record of one run of the CR (_plans/one-redo-always-available.md 1.8): the run
  // `target` names — the one whose ending event called it — else the CR's current run. One final
  // record per (CR, generation); a run replaced by a later generation has ended whatever the row
  // says now.
  async seal(changeRequestId: string, target: SealTarget = {}): Promise<SealOutcome> {
    const cr = await this.deps.changeRequests.changeRequest(changeRequestId);
    const identity = await this.deps.ledger.identityOf(changeRequestId);
    if (cr === null && identity === null) return { status: 'unknown' };
    // A deleted CR's runs are unknown: its latest final record stands for it, or generation 0.
    const generation = target.generation ?? cr?.generation ?? 0;
    const existing = await this.deps.ledger.finalRecordOf(
      changeRequestId,
      cr === null ? undefined : generation,
    );
    if (existing !== null) return { status: 'already', recordId: existing };
    if (!(await this.afterCutoff(cr?.startedAt ?? identity?.startedAt ?? null))) {
      return { status: 'before_cutoff' };
    }
    const end = cr === null ? null : runEndOf(cr, generation, target);
    if (cr !== null && end === null) return { status: 'not_ended' };

    const endedAt = target.endedAt ?? end?.at ?? identity?.deletedAt ?? null;
    const run: RecordRun = { generation, runId: target.runId ?? null, endedAt };
    if (cr !== null) await this.captureReady(changeRequestId);
    const built = await withRunContext({ changeRequestId }, () =>
      this.build(changeRequestId, 'final', cr, identity, run, end?.outcome),
    );
    const waited = endedAt === null ? 0 : this.now().getTime() - endedAt.getTime();
    if (built.notReady !== null && waited < SEAL_WAIT_MS) {
      return { status: 'not_ready', reason: built.notReady };
    }
    const written = await this.write(built, 'final', generation);
    if (!written.created) return { status: 'already', recordId: written.recordId };
    this.logSealed(changeRequestId, written.recordId, generation, built.manifest.gaps);
    return { status: 'sealed', recordId: written.recordId, gaps: built.manifest.gaps };
  }

  // Every attempt ready to capture is captured first; a final record reuses its parts.
  private async captureReady(changeRequestId: string): Promise<void> {
    for (const key of await this.deps.attempts.attemptsOf(changeRequestId)) {
      if (key.captureReady) await this.captureAttempt(key.activityRecordId);
    }
  }

  // A thrown assembler: a gap naming it in the record, and a line with the error itself — its
  // stack and cause chain, which the gap's `detail` (the message) does not keep (run-logging
  // 12.1). Called inside the CR's frame, so the line names the CR.
  private failedGap(role: string, kind: string, error: unknown): Gap {
    this.deps.logger.warn({ err: error, assembler: kind, role }, 'run_record.assembler.failed');
    return {
      role,
      kind,
      reason: 'assembler_failed',
      expected: false,
      detail: errorMessage(error),
    };
  }

  // Each gap named, not only counted (_plans/failure-logging-and-diagnosis.md, 6.6), the first
  // SEALED_GAPS_LOGGED of them; `gaps` stays the count.
  private logSealed(
    changeRequestId: string,
    recordId: string,
    generation: number,
    gaps: readonly Gap[],
  ): void {
    this.deps.logger.info(
      {
        changeRequestId,
        recordId,
        generation,
        gaps: gaps.length,
        gapList: gaps
          .slice(0, SEALED_GAPS_LOGGED)
          .map(({ role, kind, reason }) => ({ role, kind, reason })),
        ...(gaps.length > SEALED_GAPS_LOGGED && {
          gapsNotListed: gaps.length - SEALED_GAPS_LOGGED,
        }),
      },
      'run_record.sealed',
    );
  }

  // ── identity ────────────────────────────────────────────────────────────

  // A started CR's identity, kept so its record can be sealed after the CR row is gone. Kept
  // once; false for a CR that is gone, not started, or started before the cutoff.
  async noteIdentity(changeRequestId: string): Promise<boolean> {
    const cr = await this.deps.changeRequests.changeRequest(changeRequestId);
    if (cr === null || !(await this.afterCutoff(cr.startedAt))) return false;
    await this.deps.writer.noteCrIdentity({
      changeRequestId,
      crNumber: cr.crNumber,
      customerId: cr.customerId,
      repositoryId: cr.repositoryId,
      baseSha: cr.baseSha,
      startedAt: cr.startedAt,
    });
    return true;
  }

  // ── snapshot ────────────────────────────────────────────────────────────

  // A record of the CR as of now. Attempts with a final capture reuse its parts; every other
  // attempt is assembled into the snapshot's own parts and never writes a capture, so the real
  // capture is still made when its attempt ends.
  //
  // A CR whose current run ended and is sealed answers with that final record instead: it is the
  // CR as of now. A redone CR's earlier final record never is — its current run is a later one
  // (_plans/one-redo-always-available.md 1.8).
  async snapshot(changeRequestId: string): Promise<{ recordId: string } | null> {
    const cr = await this.deps.changeRequests.changeRequest(changeRequestId);
    const identity = await this.deps.ledger.identityOf(changeRequestId);
    if (cr === null && identity === null) return null;
    const generation = cr?.generation ?? 0;
    if (cr === null || runEndOf(cr, generation, {}) !== null) {
      const sealed = await this.deps.ledger.finalRecordOf(
        changeRequestId,
        cr === null ? undefined : generation,
      );
      if (sealed !== null) return { recordId: sealed };
    }
    const run: RecordRun = { generation, runId: null, endedAt: null };
    const built = await withRunContext({ changeRequestId }, () =>
      this.build(changeRequestId, 'snapshot', cr, identity, run),
    );
    const written = await this.write(built, 'snapshot', generation);
    return { recordId: written.recordId };
  }

  // ── the record ──────────────────────────────────────────────────────────

  // `outcome`: how the run ended, the record's `crStatus` (a run replaced by a redo ended, while the
  // row now says how its later run is doing).
  private async build(
    changeRequestId: string,
    kind: RecordKind,
    cr: CrRows | null,
    identity: CrIdentity | null,
    run: RecordRun,
    outcome?: string,
  ): Promise<{ manifest: Manifest; newParts: AssembledPart[]; notReady: string | null }> {
    const keys = cr === null ? [] : await this.deps.attempts.attemptsOf(changeRequestId);
    const held = heldBy(keys, run.endedAt);
    const later = new Set(keys.filter((k) => !held.includes(k)).map((k) => k.activityRecordId));
    const attempts = await this.attemptRowsOf(held);
    const captures = await this.deps.ledger.capturesOf(changeRequestId);
    const parts: PartRef[] = [];
    const gaps: Gap[] = [];
    const newParts: AssembledPart[] = [];

    for (const rows of attempts) {
      const capture = captures.find(
        (c) =>
          c.activityRecordId === rows.activityRecordId && c.attemptNumber === rows.attemptNumber,
      );
      if (capture?.state === 'final') {
        parts.push(...capture.parts);
        gaps.push(...capture.gaps);
      } else if (kind === 'snapshot') {
        const assembled = await this.assembleAttempt(rows);
        newParts.push(...assembled.parts);
        gaps.push(...assembled.gaps);
      } else {
        const key = attemptKey(rows.activityRecordId, rows.attemptNumber);
        gaps.push({
          role: `attempts/${key}`,
          kind: 'attempt',
          reason: rows.captureReadyAt === null ? 'never_completed' : 'not_captured',
          expected: false,
        });
      }
    }
    for (const capture of orphanedCaptures(captures, attempts, later)) {
      parts.push(...capture.parts);
      gaps.push(...capture.gaps);
    }

    const input: CrInput = {
      changeRequestId,
      kind,
      run,
      cr,
      identity,
      attempts,
      finalHead: finalHeadOf(attempts),
    };
    let notReady: string | null = null;
    const redoHeads: { ref: string; sha: string }[] = [];
    for (const assembler of this.deps.assemblers.crAssemblers()) {
      try {
        const out = await assembler.assemble(input);
        newParts.push(...out.parts);
        gaps.push(...out.gaps);
        redoHeads.push(...(out.redoHeads ?? []));
        notReady ??= out.notReady ?? null;
      } catch (error) {
        gaps.push(this.failedGap(assembler.kind, assembler.kind, error));
      }
    }
    parts.push(...newParts.map((p) => refOf(p)));

    const manifest = orderedManifest({
      schemaVersion: MANIFEST_SCHEMA_VERSION,
      changeRequestId,
      crNumber: cr?.crNumber ?? identity?.crNumber ?? 0,
      customerId: cr?.customerId ?? identity?.customerId ?? null,
      repositoryId: cr?.repositoryId ?? identity?.repositoryId ?? null,
      kind,
      asOf: this.now().toISOString(),
      crStatus: outcome ?? cr?.status ?? null,
      parts: dedupe(parts),
      codeRefs: {
        base: cr?.baseSha ?? identity?.baseSha ?? null,
        attempts: attempts.map((a) => ({
          activityRecordId: a.activityRecordId,
          attemptNumber: a.attemptNumber,
          headAtStart: a.headAtStart,
          deliveredSha: a.deliveredSha,
        })),
        finalHead: input.finalHead,
        redoHeads,
        prUrl: cr?.prUrl ?? null,
      },
      rogoShas: attempts.map((a) => ({
        activityRecordId: a.activityRecordId,
        deploySha: a.deploySha,
      })),
      gaps,
    });
    return { manifest, newParts, notReady };
  }

  private async write(
    built: { manifest: Manifest; newParts: AssembledPart[] },
    kind: RecordKind,
    generation: number,
  ): Promise<{ recordId: string; created: boolean }> {
    const { manifest } = built;
    await this.deps.writer.putParts(built.newParts.map((p) => p.part));
    return this.deps.writer.putRecord(
      {
        id: this.newId(),
        changeRequestId: manifest.changeRequestId,
        crNumber: manifest.crNumber,
        customerId: manifest.customerId,
        repositoryId: manifest.repositoryId,
        kind,
        generation,
        asOf: new Date(manifest.asOf),
        crStatus: manifest.crStatus,
        manifest,
        manifestDigest: manifestDigest(manifest),
        gaps: manifest.gaps,
      },
      manifest.parts,
    );
  }

  private async attemptRowsOf(keys: readonly AttemptKey[]): Promise<AttemptRows[]> {
    const rows: AttemptRows[] = [];
    for (const key of keys) {
      const found = await this.deps.attempts.attempt(key.activityRecordId);
      if (found !== null) rows.push(found);
    }
    return rows;
  }

  private async afterCutoff(startedAt: Date | null): Promise<boolean> {
    if (startedAt === null) return false;
    const since = await this.deps.ledger.recordingSince();
    return startedAt.getTime() >= since.getTime();
  }
}

// Whether the CR's run of `generation` has ended, and how (_plans/one-redo-always-available.md
// 1.8). A generation before the current one was replaced by a redo, so it ended: how, the event
// that ended it says (`target`). The current one ended when the CR says so; a later one has not
// started.
export function runEndOf(cr: CrRows, generation: number, target: SealTarget): RunEnd | null {
  const current = cr.generation ?? 0;
  if (generation > current) return null;
  if (generation < current) {
    return { outcome: target.outcome ?? 'redone', at: target.endedAt ?? null };
  }
  const end = cr.runEnd === undefined ? rowEndOf(cr) : cr.runEnd;
  if (end === null) return null;
  return { outcome: target.outcome ?? end.outcome, at: target.endedAt ?? end.at };
}

// Attempts captured whose rows are gone (the CR was deleted) still count; one made after the run
// ended (a later generation's) does not.
function orphanedCaptures(
  captures: readonly AttemptCapture[],
  attempts: readonly AttemptRows[],
  later: ReadonlySet<string>,
): AttemptCapture[] {
  return captures.filter(
    (capture) =>
      capture.state === 'final' &&
      !later.has(capture.activityRecordId) &&
      !attempts.some(
        (a) =>
          a.activityRecordId === capture.activityRecordId &&
          a.attemptNumber === capture.attemptNumber,
      ),
  );
}

// How the row says the CR ended, for a source that names no run end.
function rowEndOf(cr: CrRows): RunEnd | null {
  return TERMINAL.has(cr.status) ? { outcome: cr.status, at: cr.endedAt } : null;
}

// The attempts a record holds: every one made before its run ended, so a redone CR's record keeps
// the steps its run kept from earlier generations (what the audit judges the run on, as one run
// holding a redo always did) and never a later generation's attempts. Its run still running (a
// snapshot), or its end unknown: every attempt.
function heldBy(keys: readonly AttemptKey[], endedAt: Date | null): AttemptKey[] {
  if (endedAt === null) return [...keys];
  return keys.filter((k) => k.createdAt === undefined || k.createdAt <= endedAt);
}

export function attemptKey(activityRecordId: string, attemptNumber: number): string {
  return `${activityRecordId}#${String(attemptNumber)}`;
}

function refOf(assembled: AssembledPart): PartRef {
  return { role: assembled.role, kind: assembled.part.kind, digest: assembled.part.digest };
}

// One ref per role: the last wins (a part captured once and assembled again is the same role).
function dedupe(refs: PartRef[]): PartRef[] {
  return [...new Map(refs.map((ref) => [ref.role, ref])).values()];
}

// The newest delivered commit, else the newest head an attempt started from.
function finalHeadOf(attempts: AttemptRows[]): string | null {
  const byStart = attempts.toSorted(
    (a, b) => (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0),
  );
  const delivered = byStart.findLast((a) => a.deliveredSha !== null)?.deliveredSha;
  return delivered ?? byStart.findLast((a) => a.headAtStart !== null)?.headAtStart ?? null;
}
