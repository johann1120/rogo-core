import type { CustomerRelease } from '../ports/CustomerReleaseStore.port.js';

export const RELEASE_CHANGES_ANNOUNCED = 500;

export interface ReleaseAnnounceDeps {
  changesOf: (repositoryId: string, limit: number) => Promise<string[]>;
  changed: (changeRequestIds: readonly string[]) => Promise<void>;
  warn: (message: string, fields: Record<string, unknown>) => void;
}

export function releaseAnnouncer(deps: ReleaseAnnounceDeps): (release: CustomerRelease) => void {
  return (release) => {
    deps
      .changesOf(release.repositoryId, RELEASE_CHANGES_ANNOUNCED)
      .then((ids) => deps.changed(ids))
      .catch((error: unknown) => {
        deps.warn('customer_release.announce_failed', { err: error, releaseId: release.id });
      });
  };
}
