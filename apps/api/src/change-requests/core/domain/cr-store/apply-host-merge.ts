import type { CrChange } from './changes.js';
import { CrChangeRefusedError, type CrDocument } from './document.js';
export function hostMergeObserved(
  doc: CrDocument,
  change: Extract<CrChange, { kind: 'hostMergeObserved' }>,
): CrDocument {
  const lifecycle = doc.view.progress?.state.lifecycle;
  if (lifecycle?.kind !== 'terminal' || lifecycle.outcome !== 'completed')
    throw new CrChangeRefusedError(change.kind, 'only a completed change request can be shipped');
  if (doc.view.hostMerge !== undefined) return doc;
  return { ...doc, view: { ...doc.view, hostMerge: { sha: change.sha, at: change.at } } };
}
