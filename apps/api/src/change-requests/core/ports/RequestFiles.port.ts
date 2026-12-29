import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { RecordedActor } from '../../../shared/core/domain/actor.js';
import { DomainError } from '../../../shared/core/domain/errors.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';

export class NoRequestFilesError extends DomainError {
  constructor(
    readonly code: 'NO_WORK_ITEM' | 'NOT_STARTED' | 'ENDED',
    message: string,
  ) {
    super(message);
    this.name = 'NoRequestFilesError';
  }
}

export interface RunningWithoutFiles {
  readonly changeRequestId: string;
  readonly number: number;
  readonly fileIds: readonly string[];
}

export interface FilesRefreshed {
  readonly files: readonly { readonly id: string; readonly filename: string }[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export interface RequestFiles {
  recordAtStart(changeRequestId: string, by: RecordedActor): Promise<void>;
  refresh(changeRequestId: string, by: RecordedActor): Promise<FilesRefreshed>;
  place(cr: ChangeRequestFolder): Promise<void>;
  release(changeRequestId: string): Promise<void>;
  lacking(
    workItemId: string,
    fileIds: readonly string[],
    viewer: Viewer,
  ): Promise<RunningWithoutFiles[]>;
}

export type ChangeRequestFolder = Pick<ChangeRequest, 'id' | 'crNumber' | 'slug' | 'worktreePath'>;

let implementation: RequestFiles | undefined;

export function registerRequestFiles(files: RequestFiles): void {
  implementation = files;
}

export function getRequestFiles(): RequestFiles {
  if (implementation === undefined) throw new Error('RequestFiles not wired');
  return implementation;
}

export function resetRequestFiles(): void {
  implementation = undefined;
}

export async function lackingSaid(
  workItemId: string,
  fileIds: readonly string[],
  viewer: Viewer,
): Promise<string> {
  const running = await getRequestFiles().lacking(workItemId, fileIds, viewer);
  if (running.length === 0) return '';
  const named = running.map((cr) => `CR-${String(cr.number)} (${cr.changeRequestId})`).join(', ');
  return ` Already running without it: ${named}. cr_files_refresh gives it to the next step.`;
}
