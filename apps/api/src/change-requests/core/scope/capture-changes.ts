import type { FileDiff, IGitService } from '../../../shared/core/ports/GitService.port.js';
import { PHASE_DIFF_BYTE_CAP, type PhaseChangedFile } from '../domain/phase-changes.js';
import { isPipelineRecord } from '../domain/pipelineRecords.js';
import { exportProvenanceOf } from '../review-protocol/export-provenance.js';

export interface ChangeRange {
  readonly repositoryId: string;
  readonly changeRequestId: string;
  readonly from: string;
  readonly to: string;
}

export async function filesChangedIn(
  git: Pick<IGitService, 'changedFiles'>,
  range: ChangeRange,
): Promise<PhaseChangedFile[]> {
  const { repositoryId, changeRequestId, from, to } = range;
  const rows = await git.changedFiles(repositoryId, changeRequestId, from, to);
  const provenance = await exportProvenanceOf({ repositoryId, changeRequestId });
  return rows.map((row) => ({ ...row, pipeline: isPipelineRecord(row.path, provenance) }));
}

// The code files' diffs only — the pipeline records are counted, never
// read. Concatenated in row order, cut at the byte cap.
export async function boundedDiffOf(
  git: Pick<IGitService, 'fileDiff'>,
  range: ChangeRange,
  files: readonly PhaseChangedFile[],
): Promise<FileDiff> {
  const { repositoryId, changeRequestId, from, to } = range;
  let diff = '';
  let truncated = false;
  for (const file of files) {
    if (file.pipeline) continue;
    const one = await git.fileDiff(repositoryId, changeRequestId, from, to, file.path);
    truncated ||= one.truncated;
    const next = diff + one.diff;
    if (Buffer.byteLength(next, 'utf8') > PHASE_DIFF_BYTE_CAP) return { diff, truncated: true };
    diff = next;
  }
  return { diff, truncated };
}
