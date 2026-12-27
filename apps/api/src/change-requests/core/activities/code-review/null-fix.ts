import { isRecord, isRogoRecord } from '@rogo/api-schemas/primitives';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import { getChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import { type NullRevisionRun, priorPayload } from '../../structured-contract/index.js';
import { developerLevel } from '../developer/level.js';

export const CANNED_FIX_LINE = '// Fixed by the hermetic code review.';
const FALLBACK_FILE = 'README.md';

export async function cannedFix(run: NullRevisionRun): Promise<Record<string, unknown>> {
  const file = deliveredFileOf(run) ?? FALLBACK_FILE;
  const before = await contentOf(run.changeRequestId, file);
  await getGitService().writeFile(run.worktreePath, file, `${before}${CANNED_FIX_LINE}\n`);
  return { summary: [`Fixed ${file} during the review.`] };
}

async function contentOf(changeRequestId: string, file: string): Promise<string> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (cr === null) throw new Error(`no change request ${changeRequestId}`);
  return (await getGitService().readFile(cr.repositoryId, cr.id, file)) ?? '';
}

function deliveredFileOf(run: NullRevisionRun): string | undefined {
  const { fileChanges } = priorPayload(run.priorOutputs, developerLevel.doer);
  if (!Array.isArray(fileChanges)) return undefined;
  return fileChanges.flatMap((change: unknown) => fixableFileOf(change)).at(0);
}

function fixableFileOf(change: unknown): string[] {
  if (!isRecord(change) || change['operation'] === 'delete') return [];
  const file = change['filePath'];
  return typeof file === 'string' && !isRogoRecord(file) ? [file] : [];
}
