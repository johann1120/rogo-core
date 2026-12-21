import type {
  HoldWrite,
  NewRequestHold,
  ReleaseWrite,
  RequestHold,
  RequestHolds,
} from '../RequestHolds.port.js';

interface Row {
  hold: RequestHold;
  holdOpId: string;
  releaseOpId: string | null;
}

const keyOf = (customerId: string, requestId: string) => `${customerId}:${requestId}`;

export class FakeRequestHolds implements RequestHolds {
  private readonly rows = new Map<string, Row>();

  of(customerId: string, requestId: string): Promise<RequestHold | null> {
    const row = this.rows.get(keyOf(customerId, requestId));
    return Promise.resolve(row?.releaseOpId === null ? structuredClone(row.hold) : null);
  }

  async ofRequests(customerId: string, requestIds: readonly string[]): Promise<RequestHold[]> {
    const holds = await Promise.all(requestIds.map((id) => this.of(customerId, id)));
    return holds
      .filter((hold): hold is RequestHold => hold !== null)
      .toSorted((a, b) => a.requestId.localeCompare(b.requestId));
  }

  hold(input: NewRequestHold): Promise<HoldWrite> {
    const key = keyOf(input.customerId, input.requestId);
    const row = this.rows.get(key);
    if (row?.releaseOpId === null) {
      return Promise.resolve({
        outcome: row.holdOpId === input.opId ? 'replayed' : 'already_held',
        hold: structuredClone(row.hold),
      });
    }
    if (row?.holdOpId === input.opId) {
      return Promise.resolve({ outcome: 'replayed', hold: structuredClone(row.hold) });
    }
    const hold: RequestHold = {
      customerId: input.customerId,
      requestId: input.requestId,
      heldBy: input.heldBy,
      heldAt: input.heldAt,
      note: input.note,
      paused: [],
    };
    this.rows.set(key, { hold: structuredClone(hold), holdOpId: input.opId, releaseOpId: null });
    return Promise.resolve({ outcome: 'held', hold });
  }

  notePaused(
    customerId: string,
    requestId: string,
    changeRequestIds: readonly string[],
  ): Promise<void> {
    const row = this.rows.get(keyOf(customerId, requestId));
    if (row?.releaseOpId === null) {
      const paused = [...new Set([...row.hold.paused, ...changeRequestIds])].toSorted((a, b) =>
        a.localeCompare(b),
      );
      row.hold = { ...row.hold, paused };
    }
    return Promise.resolve();
  }

  release(
    customerId: string,
    requestId: string,
    release: { readonly opId: string; readonly by: string; readonly at: Date },
  ): Promise<ReleaseWrite> {
    const row = this.rows.get(keyOf(customerId, requestId));
    if (row === undefined) return Promise.resolve({ outcome: 'not_held' });
    if (row.releaseOpId !== null) {
      return Promise.resolve(
        row.releaseOpId === release.opId
          ? { outcome: 'replayed', hold: structuredClone(row.hold) }
          : { outcome: 'not_held' },
      );
    }
    row.releaseOpId = release.opId;
    return Promise.resolve({ outcome: 'released', hold: structuredClone(row.hold) });
  }
}
