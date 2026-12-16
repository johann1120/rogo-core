// A change request's frozen settings (_plans/settings-registry/settings-registry.md, 1.3 and
// Phase 3): where the values taken at its start are kept, and how activities, the api and hosted
// sessions read them back by change-request id. Workflow code never reads a setting live.
//
// Written once: the values never change after start, and redo and resume reuse them. A change
// request with nothing recorded (one started before the freeze existed) reads null, and
// `frozenValue` then answers the code defaults.

import type { FrozenSettings } from '../domain/settings/frozen.js';

// Why a record was refused: the change request already has its values (they stay as they were),
// or there is no such change request.
export type FrozenSettingsRefusal = 'already_recorded' | 'unknown_change_request';

export class FrozenSettingsRefusedError extends Error {
  constructor(
    readonly changeRequestId: string,
    readonly reason: FrozenSettingsRefusal,
  ) {
    super(
      reason === 'already_recorded'
        ? `Change request ${changeRequestId} already has its frozen settings; they never change after start`
        : `Change request ${changeRequestId} not found`,
    );
    this.name = 'FrozenSettingsRefusedError';
  }
}

export interface IFrozenSettings {
  // Keeps `values` as this change request's frozen settings. Refused with
  // FrozenSettingsRefusedError when it already has some — the first values stay — and when the
  // change request does not exist.
  record(changeRequestId: string, values: FrozenSettings): Promise<void>;
  // The values recorded at its start; null when none were (or the change request is unknown).
  read(changeRequestId: string): Promise<FrozenSettings | null>;
}

let _impl: IFrozenSettings | undefined;

export function registerFrozenSettings(impl: IFrozenSettings): void {
  _impl = impl;
}

export function getFrozenSettings(): IFrozenSettings {
  if (!_impl) {
    throw new Error('IFrozenSettings not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetFrozenSettings(): void {
  _impl = undefined;
}
