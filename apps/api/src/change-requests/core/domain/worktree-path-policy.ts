// A path's purpose, not the `_rogo` name, determines whether it is delivered work.
// Code-map classification and UI folding retain their separate `isRogoRecord` owner.
import path from 'node:path';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { isInsideRoot } from '../../../shared/core/domain/fs-paths.js';
import { CHANGE_REQUESTS_DIR } from '../deliverables/layout.js';
import { readRepoEnvSettings } from './repo-env.js';

export interface GeneratedPathProvenance {
  // Exact paths whose current bytes match an immutable exported revision.
  readonly exportedPaths: readonly string[];
}

const UNKNOWN_PROVENANCE: GeneratedPathProvenance = { exportedPaths: [] };

/** CR folders are the export namespace owned by the layout/exporter, including older branches. */
export function isGeneratedCrExportPath(raw: string): boolean {
  const file = normalizeRepoPath(raw);
  if (file === null) return false;
  const roots = [CHANGE_REQUESTS_DIR, '_adf/change-requests'];
  return roots.some((root) => {
    if (!file.startsWith(`${root}/`)) return false;
    const [folder, ...inside] = file.slice(root.length + 1).split('/');
    return folder?.startsWith('CR-') === true && inside.length > 0;
  });
}

export function isReviewableChange(
  raw: string,
  provenance: GeneratedPathProvenance = UNKNOWN_PROVENANCE,
): boolean {
  const file = normalizeRepoPath(raw);
  return (
    file === null || (!isGeneratedCrExportPath(file) && !provenance.exportedPaths.includes(file))
  );
}

export interface DeliveryPathPolicyInput {
  readonly worktreePath: string;
  readonly crDocsDir: string;
  readonly settings?: Record<string, unknown>;
  readonly provenance?: GeneratedPathProvenance;
}

function relativeDocs(worktreePath: string, crDocsDir: string): string | null {
  return isInsideRoot(worktreePath, crDocsDir, { rootCounts: false })
    ? path.relative(worktreePath, crDocsDir).split(path.sep).join('/')
    : null;
}

/** Delivery identity omits CR exports, proven decision exports and the checks environment. */
export function deliveryPathExclusions(input: DeliveryPathPolicyInput): string[] {
  const docs = relativeDocs(input.worktreePath, input.crDocsDir);
  const { envPath } = readRepoEnvSettings(input.settings ?? {});
  return [
    ...new Set([
      ...(docs === null ? [] : [docs]),
      ...(envPath === null ? [] : [envPath]),
      ...(input.provenance?.exportedPaths ?? []),
    ]),
  ];
}

/**
 * Verification leaves out the whole CR docs folder: every step after the checks (the code
 * review's `code-review.md`, the committer's plan progress) writes Rogo's own records
 * there, and none of them is a check input — the plan is bound by its revision.
 * Governance and decision exports sit outside that folder and stay in the key.
 */
export function verificationPathExclusions(worktreePath: string, crDocsDir: string): string[] {
  const docs = relativeDocs(worktreePath, crDocsDir);
  return docs === null ? [] : [docs];
}
