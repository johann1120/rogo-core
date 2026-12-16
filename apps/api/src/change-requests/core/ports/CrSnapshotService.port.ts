import type { LinkViewer } from '../../../shared/core/domain/link-viewer.js';
import type { CrSnapshot } from '../domain/snapshot.js';

export interface ICrSnapshotService {
  // `viewer` is who the snapshot is being built FOR. Required, not optional:
  // the open tickets carry a per-viewer VS Code deep link whose URI holds that
  // person's unix account, so a caller that does not know who is asking has to
  // say so with an explicit null rather than get a link for nobody.
  // _plans/vscode-remote-sessions.md Phase 4.
  getSnapshot(crId: string, viewer: LinkViewer): Promise<CrSnapshot | null>;
}

let _impl: ICrSnapshotService | undefined;

export function registerCrSnapshotService(impl: ICrSnapshotService): void {
  _impl = impl;
}

export function getCrSnapshotService(): ICrSnapshotService {
  if (!_impl) {
    throw new Error('ICrSnapshotService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetCrSnapshotService(): void {
  _impl = undefined;
}
