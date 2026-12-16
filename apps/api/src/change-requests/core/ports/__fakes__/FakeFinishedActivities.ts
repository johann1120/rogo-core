import type { ChangeHistory, FinishedActivities } from '../FinishedActivities.port.js';

type Seed = Pick<ChangeHistory, 'ending' | 'activities'> & Partial<ChangeHistory>;

export class FakeFinishedActivities implements FinishedActivities {
  private readonly histories = new Map<string, ChangeHistory>();

  set(changeRequestId: string, history: Seed): void {
    this.histories.set(
      changeRequestId,
      structuredClone({ startedAt: null, running: null, ...history }),
    );
  }

  of(changeRequestIds: readonly string[]): Promise<Map<string, ChangeHistory>> {
    const found = new Map<string, ChangeHistory>();
    for (const id of changeRequestIds) {
      const history = this.histories.get(id);
      if (history) found.set(id, structuredClone(history));
    }
    return Promise.resolve(found);
  }
}
