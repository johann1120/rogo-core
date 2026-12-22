import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { CustomerRelease } from '../ports/CustomerReleaseStore.port.js';

export const RELEASE_CHANGES_ANNOUNCED = 500;

const ROGO = Viewer.rogo('a release announces the changes it carries');

export interface ReleaseAnnounceDeps {
  changesOf: (repositoryId: string, limit: number) => Promise<string[]>;
  changed: (changeRequestIds: readonly string[], viewer: Viewer) => Promise<void>;
  warn: (message: string, fields: Record<string, unknown>) => void;
}

export function releaseAnnouncer(deps: ReleaseAnnounceDeps): (release: CustomerRelease) => void {
  return (release) => {
    deps
      .changesOf(release.repositoryId, RELEASE_CHANGES_ANNOUNCED)
      .then((ids) => deps.changed(ids, ROGO))
      .catch((error: unknown) => {
        deps.warn('customer_release.announce_failed', { err: error, releaseId: release.id });
      });
  };
}
