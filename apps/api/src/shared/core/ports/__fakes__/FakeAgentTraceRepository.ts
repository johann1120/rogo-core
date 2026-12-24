// In-memory IAgentTraceRepository for the fakes-only suite. Records every turn
// (post-redaction) and every model request so integration tests can assert the
// capture seam ran and honoured G7 content-gating. `fakeUuid()` keeps ids
// deterministic.

import type { ModelRequest } from '../../../../agent-execution/core/domain/agent.js';
import type {
  AgentTurnRow,
  OwnedAgentTurnRow,
  OwnedModelRequestRow,
} from '../../../../agent-execution/core/domain/agent-trace.js';
import { agentTurnExpires } from '../../../../agent-execution/core/domain/agent-turn-retention.js';
import {
  type IAgentTraceRepository,
  type RecordAgentTurnsInput,
  type RecordedAgentSession,
  type RecordModelRequestsInput,
  type TraceOwnerInput,
  traceOwnerOf,
} from '../../../../agent-execution/core/ports/AgentTraceRepository.port.js';
import type { FeatureRunOwner } from '../../../../change-requests/core/domain/run-owner.js';

import { fakeUuid } from './store.js';

// A row's owner, as the table keeps it: a CR run's row carries its activity
// and CR exactly as it always has, a feature run's carries its owner instead.
type StoredOwner =
  | { activityRecordId: string; changeRequestId: string; owner?: undefined }
  | { activityRecordId: null; changeRequestId: null; owner: FeatureRunOwner };

type StoredCrTurn = AgentTurnRow & { owner?: undefined; createdAt: Date };
type StoredTurn =
  | StoredCrTurn
  | (OwnedAgentTurnRow & { activityRecordId: null; changeRequestId: null; createdAt: Date });

// A `model_requests` row: the request plus the keys the table joins on, and
// the model entry its run was sent for (null when none).
export type StoredModelRequest = ModelRequest & {
  id: string;
  agentSessionId: string;
  modelEntryId: string | null;
  presetVersion: string | null;
} & StoredOwner;

function storedOwner(input: TraceOwnerInput): StoredOwner {
  const owner = traceOwnerOf(input);
  return owner.kind === 'activity'
    ? { activityRecordId: owner.activityRecordId, changeRequestId: owner.changeRequestId }
    : { activityRecordId: null, changeRequestId: null, owner };
}

// Postgres orders a uuid by its bytes, which is the order of its lowercase hex.
function bySessionThenIndex(
  a: { agentSessionId: string; index: number },
  b: { agentSessionId: string; index: number },
): number {
  if (a.agentSessionId !== b.agentSessionId) return a.agentSessionId < b.agentSessionId ? -1 : 1;
  return a.index - b.index;
}

function isCrTurn(row: StoredTurn): row is StoredCrTurn {
  return row.owner === undefined;
}

function ownedBy(owner: FeatureRunOwner, feature: string, id: string): boolean {
  return owner.feature === feature && owner.id === id;
}

export class FakeAgentTraceRepository implements IAgentTraceRepository {
  public readonly rows: StoredTurn[] = [];
  public readonly requests: StoredModelRequest[] = [];

  recordRequests(input: RecordModelRequestsInput): Promise<void> {
    const owner = storedOwner(input);
    for (const request of input.requests) {
      this.requests.push({
        ...request,
        toolCalls: [...request.toolCalls],
        id: fakeUuid(),
        agentSessionId: input.agentSessionId,
        modelEntryId: request.modelEntryId ?? input.modelEntryId ?? null,
        presetVersion: request.presetVersion ?? null,
        ...owner,
      });
    }
    return Promise.resolve();
  }

  recordTurns(input: RecordAgentTurnsInput): Promise<void> {
    const owner = storedOwner(input);
    for (const t of input.turns) {
      const fields = {
        id: fakeUuid(),
        agentSessionId: input.agentSessionId,
        correlationId: input.correlationId,
        turnIndex: t.index,
        role: 'assistant',
        text: t.text ?? null,
        textBytes: t.textBytes,
        toolCalls: t.toolCalls,
        tokensInput: t.usage?.inputTokens ?? 0,
        tokensOutput: t.usage?.outputTokens ?? 0,
        flags: t.flags,
        startedAt: t.startedAt,
        endedAt: t.endedAt,
        createdAt: new Date(t.startedAt),
      };
      this.rows.push({ ...fields, ...owner });
    }
    return Promise.resolve();
  }

  forgetActivities(ids: ReadonlySet<string>): void {
    const held = (row: { activityRecordId: string | null }) =>
      row.activityRecordId === null || !ids.has(row.activityRecordId);
    const rows = this.rows.filter((row) => held(row));
    const requests = this.requests.filter((row) => held(row));
    this.rows.length = 0;
    this.rows.push(...rows);
    this.requests.length = 0;
    this.requests.push(...requests);
    for (const id of ids) this.sessions.delete(id);
  }

  // Sessions a spec says an attempt recorded (`agent_sessions`), keyed by its record's id.
  public readonly sessions = new Map<string, RecordedAgentSession>();

  latestSessionOfActivity(activityRecordId: string): Promise<RecordedAgentSession | null> {
    return Promise.resolve(this.sessions.get(activityRecordId) ?? null);
  }

  sessionsOfActivity(activityRecordId: string): Promise<RecordedAgentSession[]> {
    const session = this.sessions.get(activityRecordId);
    return Promise.resolve(session === undefined ? [] : [session]);
  }

  listTurnsForActivity(activityRecordId: string): Promise<AgentTurnRow[]> {
    return Promise.resolve(
      this.rows
        .filter(isCrTurn)
        .filter((r) => r.activityRecordId === activityRecordId)
        .toSorted((a, b) => a.turnIndex - b.turnIndex),
    );
  }

  listTurnsForCr(changeRequestId: string, limit: number): Promise<AgentTurnRow[]> {
    return Promise.resolve(
      this.rows
        .filter(isCrTurn)
        .filter((r) => r.changeRequestId === changeRequestId)
        .slice(0, limit),
    );
  }

  listTurnsByOwner(feature: string, id: string): Promise<OwnedAgentTurnRow[]> {
    const owned: OwnedAgentTurnRow[] = [];
    for (const row of this.rows) {
      if (row.owner !== undefined && ownedBy(row.owner, feature, id)) owned.push(row);
    }
    return Promise.resolve(owned);
  }

  listRequestsByOwner(feature: string, id: string): Promise<OwnedModelRequestRow[]> {
    const owned: OwnedModelRequestRow[] = [];
    for (const request of this.requests) {
      if (request.owner !== undefined && ownedBy(request.owner, feature, id)) {
        owned.push({ ...request, owner: request.owner });
      }
    }
    // Session then index, as the table orders them: a request with no recorded
    // start keeps its place.
    return Promise.resolve(owned.toSorted(bySessionThenIndex));
  }

  // What the retention reads of a turn's attempt (`attempt_captures`, the recorder's start); by
  // default neither captured nor recorded, so an old turn of any attempt goes.
  retentionOf: (activityRecordId: string) => { captured: boolean; recorded: boolean } = () => ({
    captured: false,
    recorded: false,
  });

  // As the adapter's SQL: `agentTurnExpires`.
  deleteOlderThan(before: Date): Promise<number> {
    const keep = this.rows.filter(
      (r) =>
        !agentTurnExpires(
          {
            createdAt: r.createdAt,
            activityRecordId: r.activityRecordId,
            ...(r.activityRecordId === null
              ? { captured: false, recorded: false }
              : this.retentionOf(r.activityRecordId)),
          },
          before,
        ),
    );
    const removed = this.rows.length - keep.length;
    this.rows.length = 0;
    this.rows.push(...keep);
    return Promise.resolve(removed);
  }
}
