import { sectionRange, splitLines } from '@rogo/api-schemas/primitives';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { requirementsPathRel } from '../deliverables/index.js';
import { PARALLEL_HEADING } from '../deliverables/requirements-brief.js';
import { getCrDocumentRetention } from '../ports/CrDocumentRetention.port.js';
import {
  type ParallelWork,
  parallelWorkConfigured,
  parallelWorkForDesign,
} from '../ports/ParallelWork.port.js';
import { getProducedDocumentRepository } from '../ports/ProducedDocumentRepository.port.js';

const ROGO = Viewer.rogo('a change request run reads what its steps need');

export { PARALLEL_HEADING } from '../deliverables/requirements-brief.js';

export function renderParallelWork(work: readonly ParallelWork[]): string {
  if (work.length === 0) return '';
  return [
    PARALLEL_HEADING,
    '',
    'Build on this work where possible and avoid changing the same code.',
    '',
    ...work.flatMap((cr) => [
      `### ${cr.displayNumber}: ${cr.title}`,
      '',
      `What it changes: ${cr.changes}`,
      cr.degree === null
        ? `Overlap ${cr.status ?? 'pending'}: ${cr.reason}`
        : `Overlap degree ${String(cr.degree)}: ${cr.reason}`,
      `Files: ${filesOf(cr.files)}.`,
      ...(cr.prUrl === null ? [] : [`PR: ${cr.prUrl}`]),
      '',
    ]),
  ]
    .join('\n')
    .trimEnd();
}

export function withParallelWork(requirements: string, work: readonly ParallelWork[]): string {
  const range = sectionRange(requirements, PARALLEL_HEADING.slice(3), { levels: [2] });
  if (range === null && work.length === 0) return requirements;
  const lines = splitLines(requirements);
  const kept =
    range === null
      ? requirements
      : [...lines.slice(0, range.start - 1), ...lines.slice(range.end)].join('\n');
  const section = renderParallelWork(work);
  return section === '' ? kept.trimEnd() : `${kept.trimEnd()}\n\n${section}\n`;
}

// The retained document is the source; writing exports its new immutable revision into the
// worktree. Never a commit (_plans/cr-lands-as-one-commit.md 1.1).
export async function refreshParallelWork(cr: ChangeRequest): Promise<void> {
  if (cr.worktreePath === null || !parallelWorkConfigured()) return;
  const work = await parallelWorkForDesign(cr.id, ROGO);
  const path = requirementsPathRel(cr.crNumber, cr.slug);
  const document = await getProducedDocumentRepository().latest(cr.id, path);
  const before = document?.content ?? cr.requirements ?? '';
  const content = withParallelWork(before, work);
  if (content === before) return;
  await getCrDocumentRetention().write({
    changeRequestId: cr.id,
    activityRecordId: null,
    worktreePath: cr.worktreePath,
    path,
    content,
  });
}

function filesOf(files: readonly string[]): string {
  if (files.length === 0) return 'not yet fully known';
  return files.map((path) => `\`${path}\``).join(', ');
}
