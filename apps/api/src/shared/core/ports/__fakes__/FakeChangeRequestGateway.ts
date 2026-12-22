// The CR workflow's published port, in memory — for a feature that consumes it
// (change request intake, work items) and never the CR side itself. It keeps
// the CRs it was asked to create, by origin, and the summaries a test seeds.
// The implementation over the CR side's own ports runs the same contract
// (`test/port-contracts/ChangeRequestGateway.contract.ts`).
//
// A summary's `state` is PipelineView's there; here it is the short form of
// its rules for what a consumer can set — a status and a pending ticket —
// unless a test seeds one.

import type { CrStatus, InFlightState } from '@rogo/api-schemas';
import type {
  ChangeRequestBrief,
  ChangeRequestGateway,
  ChangeRequestSummary,
  CompletedFacts,
  CreatedChangeRequest,
  CreateWithIntakeInput,
  RestateDraftInput,
  StartChangeRequestOptions,
} from '../../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { getOrgDirectory } from '../../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../domain/access-scope.js';
import { actorId } from '../../domain/actor.js';
import { AlreadyStartedError } from '../../domain/errors.js';

import { fakeUuid } from './store.js';

export class FakeChangeRequestGateway implements ChangeRequestGateway {
  readonly created: (CreateWithIntakeInput & { id: string; number: number })[] = [];
  readonly started: string[] = [];
  // Each start's options, by CR id: who started it and what it carried (stage 4, 7a).
  readonly starts = new Map<string, StartChangeRequestOptions>();
  // What `completedFacts` answers with, by CR id, as a test seeds it.
  readonly completed = new Map<string, CompletedFacts>();
  private readonly byId = new Map<string, ChangeRequestSummary>();
  private readonly byOrigin = new Map<string, string>();
  private readonly similarTo: ChangeRequestSummary[] = [];
  private readonly numbers = new Map<string, number>();
  private readonly ticketsPending = new Set<string>();

  // A CR the test puts in place, as if the CR side had made it.
  seed(summary: Partial<ChangeRequestSummary> & { repositoryId: string }): ChangeRequestSummary {
    const number = summary.number ?? this.nextNumber(summary.repositoryId);
    const status = summary.status ?? 'draft';
    const state = summary.state === undefined ? this.stateOf(status, null) : summary.state;
    const full: ChangeRequestSummary = {
      projection: { generation: 0, seq: 0, updatedAt: new Date(0).toISOString() },
      unreadable: null,
      id: summary.id ?? fakeUuid(),
      number,
      displayNumber: `CR-${String(number)}`,
      repositoryName: 'sample-repo',
      title: `CR ${String(number)}`,
      status,
      state,
      stage: null,
      waitingForYou: state === 'yours',
      prUrl: null,
      completedAt: null,
      updatedAt: new Date(0).toISOString(),
      startedBy: null,
      ...summary,
    };
    this.byId.set(full.id, full);
    return full;
  }

  setStatus(id: string, status: CrStatus): void {
    const summary = this.byId.get(id);
    if (summary === undefined) return;
    const state = this.stateOf(status, id);
    this.byId.set(id, {
      ...summary,
      projection:
        summary.projection === null
          ? null
          : {
              ...summary.projection,
              seq: summary.projection.seq + 1,
              updatedAt: new Date().toISOString(),
            },
      status,
      state,
      waitingForYou: state === 'yours',
      completedAt: status === 'completed' ? new Date().toISOString() : null,
    });
  }

  // A ticket opens on the CR: a person has to act while it is open.
  openTicket(id: string): void {
    this.ticketsPending.add(id);
    const summary = this.byId.get(id);
    if (summary !== undefined) this.setStatus(id, summary.status);
  }

  // What `similar` answers with.
  setSimilar(summaries: ChangeRequestSummary[]): void {
    this.similarTo.splice(0, this.similarTo.length, ...summaries);
  }

  createWithIntake(input: CreateWithIntakeInput): Promise<CreatedChangeRequest> {
    const origin = `${input.origin.feature}:${input.origin.id}:${input.origin.key}`;
    const existing = this.byOrigin.get(origin);
    if (existing !== undefined) {
      const summary = this.byId.get(existing);
      if (summary !== undefined) {
        return Promise.resolve({
          id: summary.id,
          number: summary.number,
          repositoryId: summary.repositoryId,
          created: false,
        });
      }
    }
    const summary = this.seed({ repositoryId: input.repositoryId, title: input.title });
    this.byOrigin.set(origin, summary.id);
    this.created.push({ ...input, id: summary.id, number: summary.number });
    // Its brief, as `briefs` answers it.
    this.briefTexts.set(summary.id, input.requirements);
    return Promise.resolve({
      id: summary.id,
      number: summary.number,
      repositoryId: summary.repositoryId,
      created: true,
    });
  }

  // Claimed once, as the CR side claims it.
  start(
    changeRequestId: string,
    options: StartChangeRequestOptions,
  ): Promise<{ workflowId: string; correlationId: string }> {
    const summary = this.byId.get(changeRequestId);
    if (summary !== undefined && (summary.status !== 'draft' || summary.startedBy !== null)) {
      return Promise.reject(new AlreadyStartedError(changeRequestId));
    }
    this.started.push(changeRequestId);
    this.starts.set(changeRequestId, structuredClone(options));
    if (summary !== undefined) {
      this.byId.set(changeRequestId, { ...summary, startedBy: actorId(options.by) });
    }
    this.setStatus(changeRequestId, 'design');
    return Promise.resolve({ workflowId: `cr-${changeRequestId}`, correlationId: fakeUuid() });
  }

  // What `restateDraft` was asked, by CR id, and what `cancelDraft` cancelled, with why.
  readonly restated = new Map<string, RestateDraftInput>();
  readonly cancelled = new Map<string, string>();

  restateDraft(changeRequestId: string, input: RestateDraftInput): Promise<void> {
    const summary = this.byId.get(changeRequestId);
    if (summary !== undefined && (summary.status !== 'draft' || summary.startedBy !== null)) {
      return Promise.reject(new AlreadyStartedError(changeRequestId));
    }
    this.restated.set(changeRequestId, structuredClone(input));
    this.briefTexts.set(changeRequestId, input.requirements);
    if (summary !== undefined) this.byId.set(changeRequestId, { ...summary, title: input.title });
    return Promise.resolve();
  }

  cancelDraft(changeRequestId: string, reason: string): Promise<void> {
    const summary = this.byId.get(changeRequestId);
    if (summary !== undefined && (summary.status !== 'draft' || summary.startedBy !== null)) {
      return Promise.reject(new AlreadyStartedError(changeRequestId));
    }
    this.cancelled.set(changeRequestId, reason);
    this.setStatus(changeRequestId, 'cancelled');
    return Promise.resolve();
  }

  // What `briefs` answers with, by CR id, as a test seeds it.
  readonly briefTexts = new Map<string, string>();

  async briefs(
    changeRequestIds: string[],
    viewer: Viewer,
  ): Promise<Map<string, ChangeRequestBrief>> {
    const visible = await this.visibleIds(viewer);
    return new Map(
      changeRequestIds.flatMap((id) => {
        const summary = this.byId.get(id);
        return summary === undefined || (visible && !visible.includes(summary.repositoryId))
          ? []
          : [
              [
                id,
                {
                  requirements: this.briefTexts.get(id) ?? '',
                  documentsPath: `_rogo/changes/CR-${String(summary.number)}`,
                  planPath: `_rogo/changes/CR-${String(summary.number)}/plan-file`,
                },
              ] as const,
            ];
      }),
    );
  }

  async completedFacts(
    changeRequestIds: string[],
    viewer: Viewer,
  ): Promise<Map<string, CompletedFacts>> {
    const visible = await this.visibleIds(viewer);
    return new Map(
      changeRequestIds.flatMap((id) => {
        const facts = this.completed.get(id);
        const summary = this.byId.get(id);
        return facts === undefined ||
          summary?.status !== 'completed' ||
          (visible && !visible.includes(summary.repositoryId))
          ? []
          : [[id, structuredClone(facts)] as const];
      }),
    );
  }

  private async visibleIds(viewer: Viewer) {
    const places = viewer.restrictedTo('cr.view');
    return places ? getOrgDirectory().repositoryIdsOf(undefined, undefined, places) : undefined;
  }
  async summaries(changeRequestIds: string[], viewer: Viewer): Promise<ChangeRequestSummary[]> {
    const visible = await this.visibleIds(viewer);
    return changeRequestIds.flatMap((id) => {
      const summary = this.byId.get(id);
      return summary === undefined || (visible && !visible.includes(summary.repositoryId))
        ? []
        : [summary];
    });
  }

  async search(
    input: {
      repositoryIds: string[];
      q: string;
      limit: number;
    },
    viewer: Viewer,
  ): Promise<ChangeRequestSummary[]> {
    const q = input.q.trim().toLowerCase();
    const number = /^(?:cr-)?(\d+)$/.exec(q)?.[1];
    const visible = await this.visibleIds(viewer);
    const matches = [...this.byId.values()]
      .filter((row) => !visible || visible.includes(row.repositoryId))
      .filter((summary) => input.repositoryIds.includes(summary.repositoryId))
      .filter((summary) =>
        number === undefined
          ? summary.title.toLowerCase().includes(q)
          : summary.number === Number(number),
      )
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return matches.slice(0, input.limit);
  }

  similar(
    input: {
      repositoryIds: string[];
      text: string;
      limit: number;
    },
    viewer: Viewer,
  ): Promise<ChangeRequestSummary[]> {
    return Promise.resolve(
      (viewer.restrictedTo() ? [] : this.similarTo)
        .filter((summary) => input.repositoryIds.includes(summary.repositoryId))
        .slice(0, input.limit),
    );
  }

  private stateOf(status: CrStatus, id: string | null): InFlightState | null {
    if (status === 'failed' || status === 'cancelled') return null;
    if (status === 'completed') return 'done';
    if (status === 'paused') return 'paused';
    if (id !== null && this.ticketsPending.has(id)) return 'yours';
    if (status === 'draft') return 'queued';
    return status === 'blocked' ? 'stuck' : 'moving';
  }

  private nextNumber(repositoryId: string): number {
    const next = (this.numbers.get(repositoryId) ?? 0) + 1;
    this.numbers.set(repositoryId, next);
    return next;
  }
}
