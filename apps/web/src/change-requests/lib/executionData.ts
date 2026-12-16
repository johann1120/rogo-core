// The server page and Activities route share the same CR execution read as the docked view.
import { serverFetch } from '@/shared/lib/serverFetch';
import { readCrExecutionData } from './crExecutionRead';
import type { CrSnapshot } from './snapshotTypes';

export { buildLockedRuns, type CrExecutionData } from './crExecutionRead';

export async function fetchCrExecutionData(crId: string, snapshot?: CrSnapshot) {
  return readCrExecutionData(serverFetch, crId, snapshot);
}
