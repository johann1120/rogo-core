// The Dispatcher's findings, its Next to run and a paused change request as registered
// next-actions subjects (_plans/next-actions.md 6.2). Readers read the Dispatcher's report and its
// Next to run; executors send through the operations its routes and tools call — the targeted
// start (`startOne`), the control's release, pause and resume (`IDispatcherControl`, which never
// releases a park), a permission's grant, a dismissal, and Next to run through `NextToRunService`
// (its customer lock, fresh selection, limits, claim and history), refused when the choice it
// shows changed. Each executor is fenced on its subject's version (`fencedExecutor`).

import type { ActionOffer, DispatchReport, GrantPermissionBody } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import { actorFromId } from '../../../shared/core/domain/actor.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import {
  type ActionExecutor,
  type ExecuteOutcome,
  fencedExecutor,
  getNextActions,
  type Sent,
  type SubjectReader,
  type SubjectRegistration,
} from '../../../shared/core/next-actions/index.js';
import { getDispatchService } from '../../core/DispatchService.js';
import {
  changeRequestOfProposal,
  FINDING_CATALOG,
  FINDING_KINDS,
  FINDING_SUBJECT,
  type Finding,
  type FindingKind,
  type FindingState,
  findingConsequence,
  findingIdOf,
  findingPolicy,
  findingRefOf,
  keepsAll,
  NEXT_TO_RUN_CATALOG,
  NEXT_TO_RUN_KINDS,
  NEXT_TO_RUN_SUBJECT,
  type NextToRunState,
  nextToRunPolicy,
  PAUSE_CATALOG,
  PAUSE_KINDS,
  PAUSE_SUBJECT,
  type PauseState,
  pausePolicy,
  proposalOf,
  proposalsOf,
} from '../../core/next-actions/finding.js';
import { type ControlSent, getDispatcherControl } from '../../core/ports/DispatcherControl.port.js';
import { getNextToRun } from '../../core/ports/NextToRun.port.js';

const SUBJECT = Viewer.rogo('a next action reads its subject as it is');

// What the subjects send through: the Dispatcher's operations, injected so the contract spec fakes
// them (`portDispatchOperations` is the api's).
export interface DispatchOperations {
  report(customerId: string, viewer: Viewer): Promise<DispatchReport>;
  start(
    changeRequestId: string,
    by: string,
    viewer: Viewer,
  ): Promise<{ done: boolean; reason: string | null }>;
  release(changeRequestId: string, by: string): Promise<ControlSent>;
  pause(changeRequestId: string, by: string): Promise<ControlSent>;
  paused(changeRequestId: string): Promise<boolean>;
  resume(changeRequestId: string, by: string, audit?: ActionAuditContext): Promise<ControlSent>;
  dismiss(customerId: string, key: string, by: string): Promise<void>;
  grant(body: GrantPermissionBody, by: string, viewer: Viewer): Promise<void>;
  // `approvedBy`: a person's own send (the page's click is the act's approval, as its route has it).
  nextToRun(
    customerId: string,
    mode: 'read' | 'act',
    by: string,
    viewer: Viewer,
    audit?: ActionAuditContext,
    approvedBy?: string,
  ): Promise<{ chosen: string | null; awaitingApproval?: string | null; summary: string }>;
}

export const portDispatchOperations: DispatchOperations = {
  report: (customerId, viewer: Viewer) => getDispatchService().report(customerId, viewer),
  async start(changeRequestId, by, viewer: Viewer) {
    const outcome = await getDispatchService().startOne(
      changeRequestId,
      { by: actorFromId(by) },
      viewer,
    );
    return {
      done: outcome.outcome === 'done' || outcome.outcome === 'reused',
      reason: outcome.reason ?? null,
    };
  },
  release: (changeRequestId, by) =>
    getDispatcherControl().release(changeRequestId, by, { maxImplementing: 0 }),
  pause: (changeRequestId, by) => getDispatcherControl().pause(changeRequestId, by),
  async paused(changeRequestId) {
    const resumable = await getDispatcherControl().resumable(changeRequestId);
    return resumable?.notPaused !== true;
  },
  resume: (changeRequestId, by, audit) => getDispatcherControl().resume(changeRequestId, by, audit),
  dismiss: (customerId, key, by) => getDispatchService().dismiss(customerId, key, by),
  async grant(body, by, viewer: Viewer) {
    await getDispatchService().grant(body, by, viewer);
  },
  nextToRun: (customerId, mode, by, viewer, audit, approvedBy) =>
    getNextToRun().run(
      customerId,
      {
        mode,
        by,
        ...(audit === undefined ? {} : { audit }),
        ...(approvedBy === undefined ? {} : { approvedBy }),
      },
      viewer,
    ),
};

// Every finding of the report with its key. A `next` item has no key of its own:
// `next:<changeRequestId>`, or `next:<workItemId>` for a work item waiting for intake.
export function findingsOf(report: DispatchReport): { key: string; finding: Finding }[] {
  return [
    ...report.next.map((item) => ({
      key: `next:${item.kind === 'start_intake' ? item.workItem.id : item.changeRequest.id}`,
      finding: { of: 'next' as const, item },
    })),
    ...report.outOfDate.map((item) => ({
      key: item.key,
      finding: { of: 'out_of_date' as const, item },
    })),
    ...report.overlaps.map((item) => ({
      key: item.key,
      finding: { of: 'overlap' as const, item },
    })),
  ];
}

// What it proposes is what an act must still find: the rest of its facts (a judgement's time,
// how long it waited) may move without making an offer stale.
const findingVersion = (state: FindingState): string =>
  sha256(JSON.stringify([state.key, proposalsOf(state.finding)])).slice(0, 32);

async function readFinding(
  ops: DispatchOperations,
  id: string,
  viewer: Viewer,
): Promise<FindingState | null> {
  const ref = findingRefOf(id);
  if (ref === null) return null;
  const report = await ops.report(ref.customerId, viewer);
  const found = findingsOf(report).find((finding) => finding.key === ref.key);
  return found === undefined ? null : { customerId: ref.customerId, ...found };
}

async function refusedOn(send: () => Promise<string | { refused: string }>): Promise<Sent> {
  try {
    const result = await send();
    return typeof result === 'string'
      ? { status: 'done', says: result }
      : { status: 'refused', reason: result.refused };
  } catch (error) {
    if (error instanceof Error && 'statusCode' in error)
      return { status: 'refused', reason: errorMessage(error, 'Refused.') };
    if (error instanceof Error && error.name.endsWith('RefusedError'))
      return { status: 'refused', reason: errorMessage(error, 'Refused.') };
    throw error;
  }
}

export function findingSubject(
  ops: DispatchOperations = portDispatchOperations,
): SubjectRegistration<FindingState> {
  const findingReader: SubjectReader<FindingState> = {
    async read(id) {
      const state = await readFinding(ops, id, SUBJECT);
      return state === null ? null : { state, version: findingVersion(state) };
    },
  };
  const done = new Map<string, ExecuteOutcome>();
  const currentVersion = async (id: string) => {
    const state = await readFinding(ops, id, SUBJECT);
    return state === null ? null : findingVersion(state);
  };
  const command =
    (send: (state: FindingState, by: string, kind: FindingKind, viewer: Viewer) => Promise<Sent>) =>
    (kind: FindingKind) =>
      fencedExecutor<FindingState>({
        done,
        currentVersion,
        send: ({ snapshot, caller, viewer }) => send(snapshot.state, caller.by, kind, viewer),
      });
  const opens = { execute: () => Promise.resolve({ status: 'done' as const, says: 'Open it.' }) };
  const control = command((state, by, kind, viewer) =>
    refusedOn(async () => {
      const crId =
        kind === 'start' || kind === 'release' || kind === 'pause'
          ? (proposalOf(state, kind)?.changeRequestId ?? null)
          : null;
      if (crId === null) return { refused: 'It names no change request.' };
      if (kind === 'start') {
        const outcome = await ops.start(crId, by, viewer);
        return outcome.done
          ? 'Started.'
          : { refused: outcome.reason ?? 'The Dispatcher would not start it now.' };
      }
      const sent = kind === 'release' ? await ops.release(crId, by) : await ops.pause(crId, by);
      if (!sent.sent) return { refused: sent.refused };
      return kind === 'release' ? 'Released.' : 'Paused.';
    }),
  );
  const executors: Record<string, ActionExecutor<FindingState>> = Object.fromEntries(
    FINDING_KINDS.map((kind): [string, ActionExecutor<FindingState>] => {
      if (kind === 'dismiss')
        return [
          kind,
          command((state, by) =>
            refusedOn(async () => {
              await ops.dismiss(state.customerId, state.key, by);
              return 'Dismissed until its facts change.';
            }),
          )(kind),
        ];
      if (kind === 'allow_together')
        return [
          kind,
          command((state, by, _kind, viewer) =>
            refusedOn(async () => {
              const permissions = proposalOf(state, 'allow_together')?.permissions ?? [];
              if (permissions.length === 0) return { refused: 'It names no pair to allow.' };
              for (const permission of permissions)
                await ops.grant({ customerId: state.customerId, ...permission }, by, viewer);
              return 'Allowed to run together.';
            }),
          )(kind),
        ];
      if (kind === 'start' || kind === 'release' || kind === 'pause') return [kind, control(kind)];
      return [kind, opens];
    }),
  );
  return {
    type: FINDING_SUBJECT,
    kinds: FINDING_KINDS,
    reader: findingReader,
    policy: findingPolicy,
    catalog: FINDING_CATALOG,
    consequence: findingConsequence,
    executors,
    // The change request it is about, when it names one (its first proposal's).
    auditSubject: async (id) => {
      const state = await readFinding(ops, id, SUBJECT);
      const crId = state === null ? null : changeRequestOfProposal(proposalsOf(state.finding)[0]);
      return crId === null ? {} : { changeRequestId: crId };
    },
  };
}

// ── Next to run ─────────────────────────────────────────────────────────────

async function readNextToRun(ops: DispatchOperations, customerId: string): Promise<NextToRunState> {
  const read = await ops.nextToRun(customerId, 'read', 'system:next-actions', SUBJECT);
  // The one that moves alone, else the one awaiting a person's approval (the page sends either).
  return {
    customerId,
    chosen: read.chosen ?? read.awaitingApproval ?? null,
    summary: read.summary,
  };
}

const nextToRunVersion = (state: NextToRunState): string =>
  sha256(JSON.stringify([state.chosen, state.summary])).slice(0, 32);

export function nextToRunSubject(
  ops: DispatchOperations = portDispatchOperations,
): SubjectRegistration<NextToRunState> {
  const done = new Map<string, ExecuteOutcome>();
  return {
    type: NEXT_TO_RUN_SUBJECT,
    kinds: NEXT_TO_RUN_KINDS,
    reader: {
      async read(customerId) {
        const state = await readNextToRun(ops, customerId);
        return state.chosen === null ? null : { state, version: nextToRunVersion(state) };
      },
    },
    policy: nextToRunPolicy,
    catalog: NEXT_TO_RUN_CATALOG,
    consequence: keepsAll,
    executors: {
      // The choice shown changed: refused, never a different one sent.
      run_next: fencedExecutor<NextToRunState>({
        done,
        currentVersion: async (customerId) =>
          nextToRunVersion(await readNextToRun(ops, customerId)),
        send: async ({ id, caller, audit, viewer }) => {
          const result = await ops.nextToRun(
            id,
            'act',
            caller.by,
            viewer,
            audit,
            caller.kind === 'person' ? caller.by : undefined,
          );
          return { status: 'done', says: result.summary };
        },
      }),
    },
  };
}

// A read's offer, from the read itself.
export function nextToRunOffers(read: {
  customerId: string;
  chosen: string | null;
  awaitingApproval: string | null;
  summary: string;
}): ActionOffer[] {
  const state: NextToRunState = {
    customerId: read.customerId,
    chosen: read.chosen ?? read.awaitingApproval,
    summary: read.summary,
  };
  return getNextActions().offersFrom(
    { type: NEXT_TO_RUN_SUBJECT, id: read.customerId },
    { state, version: nextToRunVersion(state) },
  ).offers;
}

// ── a paused change request ─────────────────────────────────────────────────

export function pauseSubject(
  ops: DispatchOperations = portDispatchOperations,
): SubjectRegistration<PauseState> {
  const done = new Map<string, ExecuteOutcome>();
  const versionOf = async (id: string): Promise<string | null> =>
    (await ops.paused(id)) ? `${id}:paused` : null;
  return {
    type: PAUSE_SUBJECT,
    kinds: PAUSE_KINDS,
    reader: {
      async read(id) {
        const version = await versionOf(id);
        return version === null ? null : { state: { changeRequestId: id }, version };
      },
    },
    policy: pausePolicy,
    catalog: PAUSE_CATALOG,
    consequence: keepsAll,
    executors: {
      resume: fencedExecutor<PauseState>({
        done,
        currentVersion: versionOf,
        send: async ({ id, caller, audit }) => {
          const sent = await ops.resume(id, caller.by, audit);
          return sent.sent
            ? { status: 'done', says: 'Resumed.' }
            : { status: 'refused', reason: sent.refused };
        },
      }),
    },
    auditSubject: (id) => ({ changeRequestId: id }),
  };
}

// The report with each finding's offers, built from the findings it holds (never read again).
export function withFindingOffers(report: DispatchReport): DispatchReport {
  const service = getNextActions();
  const offers = Object.fromEntries(
    findingsOf(report).map(({ key, finding }) => {
      const state: FindingState = { customerId: report.customerId, key, finding };
      const view = service.offersFrom(
        { type: FINDING_SUBJECT, id: findingIdOf(report.customerId, key) },
        { state, version: findingVersion(state) },
      );
      return [key, view.offers];
    }),
  );
  return { ...report, offers };
}

export { findingIdOf } from '../../core/next-actions/finding.js';
