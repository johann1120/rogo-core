// `GET /api/deployment` answers for the deployment specs: an instance `prod-1` on `main`, three
// builds newest first, and helpers to say which one runs here. The newest has a summary shorter
// than its subject, the middle one a summary that is its subject, the oldest none (a snapshot
// row from before the admin carried one).

import type { DeploymentImageRow, DeploymentInfo } from '@rogo/api-schemas';

export const SHA_NEW = 'c'.repeat(40);
export const SHA_MID = 'b'.repeat(40);
export const SHA_OLD = 'a'.repeat(40);

export function row(sha: string, overrides: Partial<DeploymentImageRow> = {}): DeploymentImageRow {
  return {
    buildId: `build-${sha.slice(0, 3)}`,
    sha,
    shortSha: sha.slice(0, 7),
    subject: `Build ${sha.slice(0, 1)}`,
    summary: null,
    builtAt: '2026-10-20T10:00:00.000Z',
    position: 1,
    eligible: true,
    latestEligible: false,
    runningHere: false,
    runningAs: [],
    instances: [],
    ...overrides,
  };
}

export function deploymentInfo(overrides: Partial<DeploymentInfo> = {}): DeploymentInfo {
  const images = [
    row(SHA_NEW, {
      subject: 'feat: newest change — the detail its subject goes on with',
      summary: 'Newest change',
      position: 3,
      latestEligible: true,
    }),
    row(SHA_MID, {
      subject: 'Middle change',
      summary: 'Middle change',
      position: 2,
      instances: ['prod-2'],
    }),
    row(SHA_OLD, {
      subject: 'Oldest change',
      position: 1,
      runningHere: true,
      runningAs: ['api', 'web'],
      instances: ['prod-1'],
    }),
  ];
  return {
    instance: { name: 'prod-1', nameSource: 'config', id: 'inst-1', role: 'prod', track: 'main' },
    workingTree: false,
    running: { apiSha: SHA_OLD, webSha: SHA_OLD, webReported: true, mixed: false, known: true },
    status: 'update_available',
    unavailableReason: null,
    target: images[0] ?? null,
    lastDeploy: { sha: SHA_OLD, at: '2026-10-21T10:00:00.000Z' },
    images,
    runningOffPage: [],
    page: { number: 1, size: 20, total: images.length, hasMore: false },
    tracks: 'own',
    writtenAt: '2026-10-25T10:00:00.000Z',
    stale: false,
    ...overrides,
  };
}

// No snapshot: the name stands, nothing is compared, no rows.
export function noSnapshot(overrides: Partial<DeploymentInfo> = {}): DeploymentInfo {
  return deploymentInfo({
    instance: { name: 'prod-1', nameSource: 'config', id: null, role: null, track: null },
    status: 'unavailable',
    unavailableReason: 'no_snapshot',
    target: null,
    lastDeploy: null,
    images: [],
    runningOffPage: [
      row(SHA_OLD, {
        buildId: null,
        subject: null,
        builtAt: null,
        position: null,
        eligible: false,
        runningHere: true,
        runningAs: ['api', 'web'],
      }),
    ],
    page: { number: 1, size: 20, total: 0, hasMore: false },
    writtenAt: null,
    ...overrides,
  });
}
