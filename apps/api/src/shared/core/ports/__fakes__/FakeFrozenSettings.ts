// Frozen settings in memory, with the Prisma adapter's semantics: one snapshot per change request,
// written once, kept as its JSON round trip. `snapshots` is public for a spec to inspect. Every
// change request id is taken to exist unless `changeRequestExists` says otherwise.

import type { FrozenSettings } from '../../../../platform/core/domain/settings/frozen.js';
import {
  FrozenSettingsRefusedError,
  type IFrozenSettings,
} from '../../../../platform/core/ports/FrozenSettings.port.js';

// What Postgres keeps of the values: a JSON round trip, frozen.
function asStored(values: FrozenSettings): FrozenSettings {
  const text = JSON.stringify(values);
  return Object.freeze(JSON.parse(text) as Record<string, unknown>);
}

export interface FakeFrozenSettingsOptions {
  readonly changeRequestExists?: (changeRequestId: string) => boolean;
}

export class FakeFrozenSettings implements IFrozenSettings {
  readonly snapshots = new Map<string, FrozenSettings>();
  private readonly exists: (changeRequestId: string) => boolean;

  constructor(options: FakeFrozenSettingsOptions = {}) {
    this.exists = options.changeRequestExists ?? (() => true);
  }

  record(changeRequestId: string, values: FrozenSettings): Promise<void> {
    if (!this.exists(changeRequestId)) {
      return Promise.reject(
        new FrozenSettingsRefusedError(changeRequestId, 'unknown_change_request'),
      );
    }
    if (this.snapshots.has(changeRequestId)) {
      return Promise.reject(new FrozenSettingsRefusedError(changeRequestId, 'already_recorded'));
    }
    this.snapshots.set(changeRequestId, asStored(values));
    return Promise.resolve();
  }

  read(changeRequestId: string): Promise<FrozenSettings | null> {
    return Promise.resolve(this.snapshots.get(changeRequestId) ?? null);
  }
}
