import type { PathBlobChange } from '../../core/ports/GitService.port.js';

// `git diff-tree -r --no-renames --raw --no-abbrev -z`: `:<mode> <mode> <blob>
// <blob> <status>`, then its one path. An all-zero blob is the side the path is
// absent on.
export function parsePathBlobChangesZ(raw: string): PathBlobChange[] {
  const parts = raw.split('\0').filter((part) => part !== '');
  const out: PathBlobChange[] = [];
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const fields = (parts.at(at) ?? '').split(' ');
    out.push({
      path: parts.at(at + 1) ?? '',
      before: blobOrNull(fields.at(2) ?? ''),
      after: blobOrNull(fields.at(3) ?? ''),
    });
  }
  return out;
}

function blobOrNull(blob: string): string | null {
  return /^0+$/.test(blob) ? null : blob;
}
