// The deployment snapshot rogo-admin writes onto an instance's box (_plans/deploy-instances.md,
// 3.1-3.2), as core reads it: the file's `version: 1` snake_case JSON, validated and renamed by
// the reader adapter. Display metadata only — no credentials, environment values, logs or
// anything that controls a machine. It never says what the running containers are: the
// DeploymentInfoService marks "Running here" from this api's own DEPLOY_SHA and the web's.

export type SnapshotUpdateState = 'current' | 'update_available' | 'divergent' | 'unknown';

export interface SnapshotRow {
  readonly buildId: string;
  readonly sha: string;
  readonly subject: string | null;
  // The admin's short description; null when the row has none (a snapshot written before the
  // admin carried one included).
  readonly summary: string | null;
  readonly builtAt: string;
  readonly position: number | null;
  readonly eligible: boolean;
  readonly latestEligible: boolean;
  // Names of the instances running it.
  readonly instances: readonly string[];
}

export interface DeploymentSnapshot {
  // When the admin computed it (ISO).
  readonly writtenAt: string;
  readonly instance: {
    readonly id: string;
    readonly name: string;
    readonly role: string;
    readonly track: string;
  };
  // The admin's last passed deploy of this instance.
  readonly deployed: { readonly sha: string | null; readonly at: string | null };
  // The admin's comparison for `deployed.sha`.
  readonly update: { readonly state: SnapshotUpdateState; readonly target: SnapshotRow | null };
  // Newest position first, all tracks.
  readonly images: readonly SnapshotRow[];
}

// What reading the file came to. `missing`: no file. `unreadable`: there, but not readable as a
// file of bounded size. `malformed`: not a version-1 snapshot (`detail` is for the log only,
// never the browser).
export type SnapshotRead =
  | { readonly kind: 'ok'; readonly snapshot: DeploymentSnapshot }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unreadable'; readonly detail: string }
  | { readonly kind: 'malformed'; readonly detail: string };

// A full git SHA, as every image is tagged and every snapshot row names one.
const FULL_SHA = /^[0-9a-f]{40}$/;

export function isFullSha(value: string | null | undefined): value is string {
  return typeof value === 'string' && FULL_SHA.test(value);
}
