// The CR's preview, as `preview_deploy` last recorded it (preview-deploy
// plan, Phase 3): a live URL, a skip note ("not deployed" — no
// `_rogo/deploy.yaml` in the repo), or null before the step has run at all.

import { runTreeReader } from './runTree';
import type { CrSnapshot } from './snapshotTypes';

export type PreviewDeploy = { readonly url: string } | { readonly skipped: string };

export function derivePreviewUrl(snapshot: CrSnapshot): PreviewDeploy | null {
  // The current run's deploy (`runTree.ts`): an earlier run's preview is gone.
  const record = runTreeReader(snapshot)
    .currentRunRecords(null)
    .findLast((r) => r.activityType === 'preview_deploy');
  const output = record?.outputData;
  if (output === null || output === undefined) return null;
  const url = output['previewUrl'];
  if (typeof url === 'string') return { url };
  const skipped = output['skipped'];
  return typeof skipped === 'string' ? { skipped } : null;
}
