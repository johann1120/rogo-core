// Model uses in memory, over entries a spec states: a choice names entries by id, and `get`
// answers them as records, leaving out a disabled one (and an id no entry has), as the Prisma
// adapter does. `beforeGet` lets a spec make the read slow, hang or fail.

import type { ModelEntryRecord } from '../../../../models/core/domain/providers/provider.js';
import type {
  IModelUses,
  ModelUse,
  ModelUseChoice,
  StoredModelUse,
} from '../../../../models/core/ports/ModelUses.port.js';

export class FakeModelUses implements IModelUses {
  readonly choices = new Map<
    string,
    ModelUseChoice & { by: string; at: Date; inactiveReason?: string }
  >();
  beforeGet: (() => Promise<void>) | null = null;

  constructor(private readonly entries: readonly ModelEntryRecord[] = []) {}

  async get(useId: string): Promise<ModelUse> {
    await this.beforeGet?.();
    const choice = this.choices.get(useId);
    if (choice === undefined) return { entry: null, fallbacks: [] };
    if (choice.inactiveReason !== undefined)
      return { entry: null, fallbacks: [], inactiveReason: choice.inactiveReason };
    const usable = (id: string): ModelEntryRecord | null => {
      const entry = this.entries.find((e) => e.id === id);
      return entry === undefined || entry.disabled ? null : entry;
    };
    return {
      entry: choice.entryId === null ? null : usable(choice.entryId),
      fallbacks: choice.fallbackEntryIds
        .map((id) => usable(id))
        .filter((e): e is ModelEntryRecord => e !== null),
    };
  }

  read(useId: string): Promise<StoredModelUse | null> {
    const choice = this.choices.get(useId);
    if (choice === undefined) return Promise.resolve(null);
    return Promise.resolve({
      ...(choice.inactiveReason === undefined ? {} : { inactiveReason: choice.inactiveReason }),
      entryId: choice.entryId,
      fallbackEntryIds: [...choice.fallbackEntryIds],
      updatedBy: choice.by,
      updatedAt: choice.at,
    });
  }

  set(useId: string, choice: ModelUseChoice, by: string): Promise<void> {
    this.choices.set(useId, {
      entryId: choice.entryId,
      fallbackEntryIds: [...choice.fallbackEntryIds],
      by,
      at: new Date(),
    });
    return Promise.resolve();
  }

  naming(entryId: string): Promise<string[]> {
    return Promise.resolve(
      [...this.choices]
        .filter(
          ([, c]) =>
            c.inactiveReason === undefined &&
            (c.entryId === entryId || c.fallbackEntryIds.includes(entryId)),
        )
        .map(([useId]) => useId)
        .toSorted((a, b) => a.localeCompare(b)),
    );
  }
}
