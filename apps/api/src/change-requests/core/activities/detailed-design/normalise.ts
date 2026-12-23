// The detailed design's lossless repairs (`StructuredContract.normalise`, pipeline-efficiency #1),
// applied before the schema parses a submission: what the model wrote in a form that converts to
// the right one without a guess.
//
//   - a file's `path` as a repo path (`normalizeRepoPath`), the form the worktree snapshot keys it
//     by — so the status rule finds the file and the duplicate rule sees one path once; a path
//     that is not one (absolute, or using `..`) is left as sent, trimmed;
//   - a component key in the case the high-level design wrote it (`p2` → `P2`);
//   - a claim's `subject.path` as a repo path, as a file's is.
//
// Anything else is left exactly as sent, for the schema or the gate to refuse.

import { isRecord, normalizeRepoPath } from '@rogo/api-schemas/primitives';

export function normaliseDetailedDesign(raw: Record<string, unknown>): Record<string, unknown> {
  const files = repaired(raw['files'], (entry) => ({
    ...entry,
    ...pathField(entry),
    ...keysField(entry),
  }));
  const otherArtifacts = repaired(raw['otherArtifacts'], (entry) => ({
    ...entry,
    ...keysField(entry),
  }));
  return {
    ...raw,
    ...(files !== undefined && { files }),
    ...(otherArtifacts !== undefined && { otherArtifacts }),
    ...claimSubjectsRepaired(raw),
  };
}

/**
 * The payload's `claims`, each claim's `subject.path` as a repo path, as a file's is — the one
 * claim repair every doer that states claims applies (the release plan's too, verified-review-cycle
 * 11.2). `{}` when the payload has no claims list.
 */
export function claimSubjectsRepaired(raw: Record<string, unknown>): { claims?: unknown[] } {
  const claims = repaired(raw['claims'], (entry) => {
    const { subject } = entry;
    return isRecord(subject) ? { ...entry, subject: { ...subject, ...pathField(subject) } } : entry;
  });
  return claims === undefined ? {} : { claims };
}

// A `path` as a repo path; one that is not (absolute, `..`) trimmed. Nothing when it is no string.
export function withoutTestList(raw: Record<string, unknown>): Record<string, unknown> {
  const verification = repaired(raw['verification'], (entry) =>
    Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'specs' && key !== 'cases')),
  );
  return verification === undefined ? raw : { ...raw, verification };
}

function pathField(entry: Record<string, unknown>): { path?: string } {
  const path = entry['path'];
  return typeof path === 'string' ? { path: normalizeRepoPath(path) ?? path.trim() } : {};
}

// A list with each object entry repaired; undefined when the field is not a list.
function repaired(
  value: unknown,
  repair: (entry: Record<string, unknown>) => Record<string, unknown>,
): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((entry: unknown) => (isRecord(entry) ? repair(entry) : entry));
}

function keysField(entry: Record<string, unknown>): Record<string, unknown> {
  const components = entry['components'];
  if (!Array.isArray(components)) return {};
  return {
    components: components.map((key: unknown) =>
      typeof key === 'string' && /^p\d+$/u.test(key.trim()) ? key.trim().toUpperCase() : key,
    ),
  };
}
