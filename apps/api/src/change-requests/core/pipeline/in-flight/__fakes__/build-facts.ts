// One change request's facts, built by hand, for the rule and derivation
// specs: a started CR at design with nothing recorded unless a spec says
// otherwise. `StaticPipelineFacts` serves a list of them as the batch reader.

import { randomUUID } from 'node:crypto';

import type { UnreadableChangeRequest } from '@rogo/api-schemas';

import type { EventLogRow } from '../../../../../shared/core/domain/event-log.js';
import type { WorkflowEventType } from '../../../domain/workflow.js';
import { buildDefaultDefinition } from '../../CodeWorkflowDefinitionService.js';
import type {
  ChangeRequestFacts,
  HostMerge,
  PipelineFactsReader,
  RecordFacts,
  TicketFacts,
  UnmergedOptions,
} from '../facts.js';
import { nameHostMerges } from '../host-merges.js';
import { NO_CHANGES } from '../work-files.js';

import { unmergedOf } from './FakePipelineFacts.js';

const T0 = new Date('2026-09-28T09:00:00Z');

export function at(minutes: number): Date {
  return new Date(T0.getTime() + minutes * 60_000);
}

export function crFacts(overrides: Partial<ChangeRequestFacts> = {}): ChangeRequestFacts {
  return {
    id: randomUUID(),
    number: 41,
    repositoryId: '00000000-0000-4000-8000-000000000005',
    title: 'Record payments against invoices',
    status: 'design',
    declaredAreas: [],
    definition: { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') },
    assuranceLevelPin: null,
    createdAt: at(0),
    startedAt: at(1),
    completedAt: null,
    pausedAt: null,
    startedBy: null,
    prUrl: null,
    briefSha: null,
    baseSha: null,
    startSha: null,
    records: [],
    phases: [],
    tickets: [],
    parks: [],
    costUsd: 0,
    changedFiles: [],
    changeEvidence: NO_CHANGES,
    ...overrides,
  };
}

// A record as the executor writes it: its step key names the step, the
// activity and the round; `in_progress` while it runs.
export function recordFacts(
  activityType: string,
  stepKey: string | null,
  overrides: Partial<RecordFacts> = {},
): RecordFacts {
  return {
    id: randomUUID(),
    activityType,
    status: 'success',
    mode: 'agent',
    stepKey,
    cycle: null,
    phaseId: null,
    agentName: 'dsh qwen3',
    correlationId: 'corr-1',
    errorMessage: null,
    outputData: null,
    startedAt: at(2),
    completedAt: at(3),
    lastProgressAt: null,
    createdAt: at(2),
    ...overrides,
  };
}

export function ticketFacts(
  kind: TicketFacts['kind'],
  activityType: string,
  overrides: Partial<TicketFacts> = {},
): TicketFacts {
  return {
    id: randomUUID(),
    kind,
    activityType,
    phaseId: null,
    stepKey: null,
    assigneeUserId: null,
    createdAt: at(5),
    ...overrides,
  };
}

// A `cr.blocked` or `cr.gate.max_cycles` row as the archiver keeps it: a phase
// event's phase in `entityId`, the CR's id otherwise.
export function eventRow(
  changeRequestId: string,
  eventType: WorkflowEventType,
  occurredAt: Date,
  eventData: Record<string, unknown>,
  phaseId: string | null = null,
): EventLogRow {
  return {
    id: randomUUID(),
    eventType,
    changeRequestId,
    correlationId: 'corr-1',
    occurredAt,
    entityType: 'change_request',
    entityId: phaseId ?? changeRequestId,
    eventData,
    createdAt: occurredAt,
  };
}

// The batch reader over facts a spec hands it.
export class StaticPipelineFacts implements PipelineFactsReader {
  constructor(
    readonly facts: ChangeRequestFacts[],
    private readonly typical: Map<string, number> = new Map(),
    private readonly unreadableRows: UnreadableChangeRequest[] = [],
  ) {}

  unreadable(repositoryIds: string[]): Promise<UnreadableChangeRequest[]> {
    return Promise.resolve(
      this.unreadableRows.filter((cr) => repositoryIds.includes(cr.repositoryId)),
    );
  }

  history({
    repositoryIds,
    cursor,
    limit,
  }: {
    repositoryIds: string[];
    cursor?: string;
    limit: number;
  }) {
    const rows = this.facts
      .filter(
        (cr) =>
          repositoryIds.includes(cr.repositoryId) &&
          ['completed', 'failed', 'cancelled'].includes(cr.status),
      )
      .toSorted(
        (a, b) =>
          (b.completedAt ?? b.createdAt).getTime() - (a.completedAt ?? a.createdAt).getTime() ||
          b.id.localeCompare(a.id),
      );
    const start = cursor === undefined ? 0 : rows.findIndex((cr) => cr.id === cursor) + 1;
    const page = rows.slice(start, start + limit + 1);
    return Promise.resolve({
      facts: page.slice(0, limit),
      nextCursor: page.length > limit ? (page[limit - 1]?.id ?? null) : null,
    });
  }
  open(input: {
    repositoryIds: string[];
    doneSince: Date;
    unmerged?: UnmergedOptions;
  }): Promise<ChangeRequestFacts[]> {
    const { unmerged } = input;
    return Promise.resolve(
      this.facts.filter(
        (cr) =>
          input.repositoryIds.includes(cr.repositoryId) &&
          cr.status !== 'failed' &&
          cr.status !== 'cancelled' &&
          (cr.status !== 'completed' ||
            (cr.completedAt ?? at(0)) >= input.doneSince ||
            (unmerged !== undefined && unmergedOf(cr, unmerged))),
      ),
    );
  }

  byIds(changeRequestIds: string[]): Promise<ChangeRequestFacts[]> {
    return Promise.resolve(this.facts.filter((cr) => changeRequestIds.includes(cr.id)));
  }

  mergedBy(repositoryId: string, shas: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const cr of this.facts.filter((f) => f.repositoryId === repositoryId)) {
      const sha = cr.records.findLast((r) => r.activityType === 'cr_closer')?.outputData?.[
        'mergeSha'
      ];
      if (typeof sha === 'string' && shas.includes(sha)) out.set(sha, cr.id);
    }
    return Promise.resolve(out);
  }

  // By the pull request URL each CR's facts carry; these facts hold no branch.
  mergedOnHost(repositoryId: string, merges: readonly HostMerge[]): Promise<Map<string, string>> {
    return Promise.resolve(
      nameHostMerges(
        merges,
        this.facts
          .filter((f) => f.repositoryId === repositoryId)
          .map((f) => ({ id: f.id, prUrl: f.prUrl, featureBranchName: null })),
      ),
    );
  }

  typicalDurations(): Promise<Map<string, number>> {
    return Promise.resolve(this.typical);
  }
}
