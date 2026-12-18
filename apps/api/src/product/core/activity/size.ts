export type WorkSize = 'S' | 'M' | 'L';

export interface CountedPath {
  path: string;
  added: number;
  removed: number;
}

export const SMALL_BELOW = 50;
export const MEDIUM_BELOW = 400;

const EXCLUDED_FILES = new Set(['pnpm-lock.yaml', 'package-lock.json']);
const EXCLUDED_FOLDERS = new Set(['dist', 'vendor', '__snapshots__']);

export function countsTowardSize(path: string): boolean {
  const segments = path.split('/');
  const name = segments.at(-1) ?? '';
  if (EXCLUDED_FILES.has(name) || name.endsWith('.lock') || name.includes('.min.')) return false;
  return !segments.slice(0, -1).some((segment) => EXCLUDED_FOLDERS.has(segment));
}

export function changedLines(paths: readonly CountedPath[]): number {
  return paths
    .filter((entry) => countsTowardSize(entry.path))
    .reduce((sum, entry) => sum + entry.added + entry.removed, 0);
}

export function sizeOf(paths: readonly CountedPath[]): WorkSize {
  const lines = changedLines(paths);
  if (lines < SMALL_BELOW) return 'S';
  return lines < MEDIUM_BELOW ? 'M' : 'L';
}
