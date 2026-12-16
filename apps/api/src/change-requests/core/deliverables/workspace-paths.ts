import path from 'node:path';

import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type { WorkspaceDescriptor } from '../ports/Workspace.port.js';

// A stored path must already BE a repo path (`normalizeRepoPath` gives it back unchanged): no
// `\`, no empty, `.` or `..` segment, no leading or trailing `/` or whitespace, not absolute, and
// no NUL.
export function containedWorkspacePath(value: string): void {
  if (value === '' || value.includes('\0') || normalizeRepoPath(value) !== value) {
    throw new Error('Workspace paths must be contained CR-relative file paths');
  }
}
export function workspaceDirectory(cr: WorkspaceDescriptor): string {
  const directory = path.relative(
    path.resolve(cr.worktreePath),
    path.resolve(cr.worktreePath, cr.crDocsDir),
  );
  if (!/^_rogo\/change-requests\/CR-[^/]+$/.test(directory)) {
    throw new Error('Workspace must identify one CR document folder');
  }
  containedWorkspacePath(directory);
  return directory;
}
