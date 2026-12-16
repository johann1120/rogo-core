// The history store in memory, held to the same contract as the Prisma store.

import type { ImprovementSuggestion, NewImprovementSuggestion } from '../../domain.js';
import type {
  ImprovementSuggestionStore,
  SuggestionPageCursor,
} from '../ImprovementSuggestionStore.port.js';

export class InMemoryImprovementSuggestionStore implements ImprovementSuggestionStore {
  readonly rows = new Map<string, ImprovementSuggestion>();
  private readonly leases = new Map<string, { holder: string; until: number }>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  create(suggestion: NewImprovementSuggestion): Promise<ImprovementSuggestion> {
    if (this.rows.has(suggestion.id)) {
      return Promise.reject(new Error(`improvement suggestion ${suggestion.id} exists`));
    }
    // Distinct, increasing times, as rows written one after another get.
    const createdAt = new Date(Math.max(this.now().getTime(), this.lastAt() + 1));
    const row: ImprovementSuggestion = structuredClone({ ...suggestion, createdAt });
    this.rows.set(row.id, row);
    return Promise.resolve(structuredClone(row));
  }

  get(id: string): Promise<ImprovementSuggestion | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row === undefined ? null : structuredClone(row));
  }

  byAnalysis(analysisId: string): Promise<ImprovementSuggestion | null> {
    const row = [...this.rows.values()].find((r) => r.analysisId === analysisId);
    return Promise.resolve(row === undefined ? null : structuredClone(row));
  }

  async latest(customerId: string | null): Promise<ImprovementSuggestion | null> {
    const [newest] = await this.recent(customerId, 1);
    return newest ?? null;
  }

  list(input: {
    customerId: string | null;
    limit: number;
    after?: SuggestionPageCursor;
  }): Promise<ImprovementSuggestion[]> {
    const { after } = input;
    const rows = this.newestFirst(input.customerId).filter(
      (r) => after === undefined || before(r, after),
    );
    return Promise.resolve(rows.slice(0, input.limit).map((r) => structuredClone(r)));
  }

  recent(customerId: string | null, limit: number): Promise<ImprovementSuggestion[]> {
    return Promise.resolve(
      this.newestFirst(customerId)
        .slice(0, limit)
        .map((r) => structuredClone(r)),
    );
  }

  takeLease(scopeKey: string, holder: string, ttlMs: number): Promise<boolean> {
    const at = this.now().getTime();
    const held = this.leases.get(scopeKey);
    if (held !== undefined && held.holder !== holder && held.until > at) {
      return Promise.resolve(false);
    }
    this.leases.set(scopeKey, { holder, until: at + ttlMs });
    return Promise.resolve(true);
  }

  releaseLease(scopeKey: string, holder: string): Promise<void> {
    if (this.leases.get(scopeKey)?.holder === holder) this.leases.delete(scopeKey);
    return Promise.resolve();
  }

  private newestFirst(customerId: string | null): ImprovementSuggestion[] {
    return [...this.rows.values()]
      .filter((r) => r.customerId === customerId)
      .toSorted(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
      );
  }

  private lastAt(): number {
    return Math.max(0, ...[...this.rows.values()].map((r) => r.createdAt.getTime()));
  }
}

// `row` comes after `cursor` in newest-first order.
function before(row: ImprovementSuggestion, cursor: SuggestionPageCursor): boolean {
  const at = row.createdAt.getTime();
  const from = cursor.createdAt.getTime();
  return at < from || (at === from && row.id.localeCompare(cursor.id) < 0);
}
