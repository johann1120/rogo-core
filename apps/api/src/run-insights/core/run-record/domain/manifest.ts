// A run record's manifest (_plans/cr-retro/run-analysis-service.md, "The run record"): the parts
// it names by role, the code refs, the Rogo build that ran each attempt, and the gaps — what it is
// missing and why. `schemaVersion` changes only with a breaking change to this shape.

import { canonicalJson, sha256 } from './part.js';

export const MANIFEST_SCHEMA_VERSION = 1;

export type RecordKind = 'final' | 'snapshot';

// A part by the role it plays in a record: `cr`, `phases`, `attempts/<recordId>#<n>`,
// `transcripts/<sessionId>/<file>`, `code/<recordId>#<n>`, …
export interface PartRef {
  role: string;
  kind: string;
  digest: string;
}

// Something a record does not hold. `expected` gaps are the ones a run of that shape always
// has — a person's own editor ran the session, a Null agent kept no transcript, logs aged out of
// Loki — and never count as a failure of the recorder.
export interface Gap {
  role: string;
  kind: string;
  reason: string;
  expected: boolean;
  detail?: string;
}

export interface AttemptCodeRef {
  activityRecordId: string;
  attemptNumber: number;
  headAtStart: string | null;
  deliveredSha: string | null;
}

export interface CodeRefs {
  // The commit the CR's branch is built on.
  base: string | null;
  attempts: AttemptCodeRef[];
  finalHead: string | null;
  redoHeads: { ref: string; sha: string }[];
  prUrl: string | null;
}

export interface Manifest {
  schemaVersion: typeof MANIFEST_SCHEMA_VERSION;
  changeRequestId: string;
  crNumber: number;
  customerId: string | null;
  repositoryId: string | null;
  kind: RecordKind;
  asOf: string;
  crStatus: string | null;
  parts: PartRef[];
  codeRefs: CodeRefs;
  // The Rogo build that ran each attempt (`activity_records.deploy_sha`).
  rogoShas: { activityRecordId: string; deploySha: string | null }[];
  gaps: Gap[];
}

export function manifestDigest(manifest: Manifest): string {
  return sha256(canonicalJson(manifest));
}

// Parts sorted by role and gaps by role then kind, so the same record is the same manifest.
export function orderedManifest(manifest: Manifest): Manifest {
  return {
    ...manifest,
    parts: manifest.parts.toSorted((a, b) => a.role.localeCompare(b.role)),
    gaps: manifest.gaps.toSorted(
      (a, b) => a.role.localeCompare(b.role) || a.kind.localeCompare(b.kind),
    ),
  };
}
