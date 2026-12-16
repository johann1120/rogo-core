// The one way Rogo learns what rogo-admin knows about this instance (_plans/deploy-instances.md,
// 3.2; Security boundary): a file the admin's agent wrote onto the box, read through this port.
// There is no network implementation and there must never be one — an instance never connects
// to the admin. Implemented by `FsDeploymentSnapshotReader`
// (platform/infrastructure/data/disk/deployment/).

import type { SnapshotRead } from './snapshot.js';

export interface DeploymentSnapshotReader {
  // Reads the snapshot as it is now. Cheap to call on every request: an unchanged file is not
  // read again. Never throws for a missing, unreadable or malformed file — it says which.
  read(): Promise<SnapshotRead>;
}
