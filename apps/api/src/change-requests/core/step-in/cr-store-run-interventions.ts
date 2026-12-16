// A person stepping into a running step, through the CR store (_plans/one-cr-store.md, 7.1;
// _plans/mvp-rework/04-join-any-session.md, "The watch"): `IRunInterventions`, the port the api and
// the worker's executor use, kept as it was, over `doc.interventions` — what Redis kept under
// `rogo:run:step-in:<crId>:<stepKey>` and `rogo:run:notes:<crId>:<stepKey>`. The request and the
// notes are facts of the change request now, read and written only through the store; what is
// left outside the database is the wake (`wake`, a signal on `rogo:work-signals`), which only
// hurries the page that shows them.
//
// Keyed by the slot, not the record: a re-run of the same slot after a worker restart (01's
// interrupted park) reads the same request and stops at its first boundary. The worker's watch
// polls the store every 2 s (`watchIntervention`); a watch in the same process as the write polls at
// once. A failed poll is logged and retried, and the run goes on.
//
// A request and a note expire 24 h after they were left (`at`), as their Redis keys did: past it a
// request reads as none, and a note is taken without being delivered, so an unread note never
// reaches a later run of the slot.
//
// Every write reads the document, decides on it and applies the one change for it
// (`writeThroughStore`); a write that lost a race decides again on the document it reads next. The
// compare-and-sets the Redis scripts made are the rules' (`apply-interventions.ts`).

import { randomUUID } from 'node:crypto';

import type { CrViewIntervention, CrViewRunNote, CrViewRunRequest } from '@rogo/api-schemas';
import type { Logger } from 'pino';
import { z } from 'zod';

import { writeThroughStore } from '../cr-store-facts/write.js';
import type { CrChange } from '../domain/cr-store/changes.js';
import type { CrRead, ICrStore } from '../ports/CrStore.port.js';
import type {
  IRunInterventions,
  RunInterventionWatch,
  RunNote,
  StepInRequest,
} from '../ports/RunInterventions.port.js';
import { type PolledInterventionWatch, watchIntervention } from './intervention-watch.js';

export const STEP_IN_TTL_MS = 24 * 60 * 60 * 1000;
export const STEP_IN_POLL_MS = 2000;
const ISO = z.iso.datetime();

export interface CrStoreRunInterventionsDeps {
  readonly store: () => ICrStore;
  readonly logger: Pick<Logger, 'warn'>;
  readonly pollMs?: number;
  // How long a request or a note is kept for its slot (24 h).
  readonly ttlMs?: number;
  readonly now?: () => Date;
  readonly newId?: () => string;
  // After a request or a note is written: the signal that something the page shows changed. Never
  // what the run reads — the run reads the store. Its failure is logged; the write stands.
  readonly wake?: (changeRequestId: string, stepKey: string) => Promise<void>;
}

export class ChangeRequestNotInStoreError extends Error {
  constructor(changeRequestId: string) {
    super(`change request ${changeRequestId} has no CR store row`);
    this.name = 'ChangeRequestNotInStoreError';
  }
}

function slotOf(read: CrRead | null, stepKey: string): CrViewIntervention | undefined {
  return read?.view.interventions?.find((slot) => slot.stepKey === stepKey);
}

function requestOf(request: CrViewRunRequest): StepInRequest {
  return {
    stepInId: request.stepInId,
    by: request.by,
    ...(request.byName !== undefined && { byName: request.byName }),
    at: request.at,
  };
}

function noteOf(note: CrViewRunNote): RunNote {
  return {
    text: note.text,
    by: note.by,
    ...(note.byName !== undefined && { byName: note.byName }),
    ...(note.from !== undefined && { from: note.from }),
    at: note.at,
  };
}

// The slots of a change request whose step key starts with one of `prefixes` + `--`; every slot
// when `prefixes` is null.
function clearOf(
  read: CrRead,
  prefixes: readonly string[] | null,
): Extract<CrChange, { kind: 'interventionsCleared' }> | null {
  const slots = (read.view.interventions ?? [])
    .filter(
      (slot) =>
        prefixes === null || prefixes.some((prefix) => slot.stepKey.startsWith(`${prefix}--`)),
    )
    .map((slot) => ({
      stepKey: slot.stepKey,
      request: slot.request,
      noteIds: slot.notes.map((note) => note.id),
    }));
  return slots.length === 0 ? null : { kind: 'interventionsCleared', slots };
}

export class CrStoreRunInterventions implements IRunInterventions {
  private readonly store: () => ICrStore;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly pollMs: number;
  private readonly ttlMs: number;
  // The watches this process holds, by slot: a write here polls them at once.
  private readonly watches = new Map<string, Set<PolledInterventionWatch>>();

  constructor(private readonly deps: CrStoreRunInterventionsDeps) {
    this.store = deps.store;
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? randomUUID;
    this.pollMs = deps.pollMs ?? STEP_IN_POLL_MS;
    this.ttlMs = deps.ttlMs ?? STEP_IN_TTL_MS;
  }

  // The time a request or note was left: its own, or now for one that names none Rogo can read.
  private stamp(at: string): string {
    return ISO.safeParse(at).success ? at : this.now().toISOString();
  }

  private live(at: string): boolean {
    return this.now().getTime() - Date.parse(at) < this.ttlMs;
  }

  async request(changeRequestId: string, stepKey: string, request: StepInRequest): Promise<void> {
    const left: CrViewRunRequest = {
      stepInId: request.stepInId,
      by: request.by,
      ...(request.byName !== undefined && { byName: request.byName }),
      at: this.stamp(request.at),
    };
    const written = await writeThroughStore(this.store(), changeRequestId, () => ({
      opId: `intervention:request:${stepKey}:${request.stepInId}`,
      change: { kind: 'interventionRequested', stepKey, request: left },
    }));
    if (written.read === null) throw new ChangeRequestNotInStoreError(changeRequestId);
    await this.wrote(changeRequestId, stepKey);
  }

  async pending(changeRequestId: string, stepKey: string): Promise<StepInRequest | null> {
    const request = slotOf(await this.store().read(changeRequestId), stepKey)?.request ?? null;
    return request === null || !this.live(request.at) ? null : requestOf(request);
  }

  async withdraw(changeRequestId: string, stepKey: string): Promise<void> {
    await writeThroughStore(this.store(), changeRequestId, (read) =>
      (slotOf(read, stepKey)?.request ?? null) === null
        ? null
        : {
            opId: `intervention:withdraw:${stepKey}`,
            change: { kind: 'interventionWithdrawn', stepKey },
          },
    );
  }

  async retireStepIn(changeRequestId: string, stepKey: string, stepInId: string): Promise<boolean> {
    const written = await writeThroughStore(this.store(), changeRequestId, (read) =>
      slotOf(read, stepKey)?.request?.stepInId === stepInId
        ? {
            opId: `intervention:retire:${stepKey}:${stepInId}`,
            change: { kind: 'interventionRetired', stepKey, stepInId },
          }
        : null,
    );
    return written.applied;
  }

  async pushNote(changeRequestId: string, stepKey: string, note: RunNote): Promise<void> {
    const left: CrViewRunNote = {
      id: this.newId(),
      text: note.text,
      by: note.by,
      ...(note.byName !== undefined && { byName: note.byName }),
      ...(note.from !== undefined && { from: note.from }),
      at: this.stamp(note.at),
    };
    const written = await writeThroughStore(this.store(), changeRequestId, () => ({
      opId: `intervention:note:${stepKey}:${left.id}`,
      change: { kind: 'runNoteLeft', stepKey, note: left },
    }));
    if (written.read === null) throw new ChangeRequestNotInStoreError(changeRequestId);
    await this.wrote(changeRequestId, stepKey);
  }

  async clearChangeRequest(changeRequestId: string): Promise<void> {
    await writeThroughStore(this.store(), changeRequestId, (read) => {
      const change = clearOf(read, null);
      return change === null ? null : { opId: 'intervention:clear', change };
    });
  }

  async clearSteps(
    changeRequestId: string,
    stepPrefixes: readonly string[],
    beforeClear?: () => Promise<void>,
  ): Promise<void> {
    if (beforeClear === undefined) {
      await writeThroughStore(this.store(), changeRequestId, (read) => {
        const change = clearOf(read, stepPrefixes);
        return change === null ? null : { opId: 'intervention:clear-steps', change };
      });
      return;
    }
    // Guarded: the slots as they are now, the caller's authority check, then a clear of only what
    // is still as it was read — a request or a note written during the check is kept.
    const read = await this.store().read(changeRequestId);
    const change = read === null ? null : clearOf(read, stepPrefixes);
    await beforeClear();
    if (change === null) return;
    await writeThroughStore(this.store(), changeRequestId, () => ({
      opId: 'intervention:clear-steps:guarded',
      change,
    }));
  }

  watch(changeRequestId: string, stepKey: string): RunInterventionWatch {
    const slot = `${changeRequestId}:${stepKey}`;
    const watch = watchIntervention(
      {
        read: () => this.pending(changeRequestId, stepKey),
        takeNotes: () => this.takeNotes(changeRequestId, stepKey),
      },
      {
        everyMs: this.pollMs,
        onError: (error) => {
          this.deps.logger.warn({ stepKey, err: error }, 'step_in.poll_failed');
        },
      },
    );
    const held = this.watches.get(slot) ?? new Set<PolledInterventionWatch>();
    held.add(watch);
    this.watches.set(slot, held);
    return {
      ...watch,
      stop: () => {
        watch.stop();
        held.delete(watch);
        if (held.size === 0) this.watches.delete(slot);
      },
    };
  }

  // Every note on the slot, oldest first, each taken once: the change that takes them is refused
  // when another watch took one first, and this one decides again.
  private async takeNotes(changeRequestId: string, stepKey: string): Promise<RunNote[]> {
    let taken: CrViewRunNote[] = [];
    await writeThroughStore(this.store(), changeRequestId, (read) => {
      const notes = slotOf(read, stepKey)?.notes ?? [];
      taken = notes;
      if (notes.length === 0) return null;
      return {
        opId: `intervention:take:${stepKey}:${notes.map((note) => note.id).join(',')}`,
        change: { kind: 'runNotesTaken', stepKey, noteIds: notes.map((note) => note.id) },
      };
    });
    const delivered: RunNote[] = [];
    for (const note of taken) {
      if (this.live(note.at)) delivered.push(noteOf(note));
      else this.deps.logger.warn({ stepKey, noteId: note.id, at: note.at }, 'step_in.note_expired');
    }
    return delivered;
  }

  private async wrote(changeRequestId: string, stepKey: string): Promise<void> {
    const held = this.watches.get(`${changeRequestId}:${stepKey}`);
    if (held !== undefined) await Promise.all([...held].map((watch) => watch.poll()));
    await this.deps.wake?.(changeRequestId, stepKey).catch((error: unknown) => {
      this.deps.logger.warn({ stepKey, err: error }, 'step_in.wake_failed');
    });
  }
}
