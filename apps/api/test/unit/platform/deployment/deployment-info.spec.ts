// DeploymentInfoService (_plans/deploy-instances.md, 3.2-3.3): "Running here" from this api's own
// DEPLOY_SHA and the web's, the comparison, the name, local paging and every unavailable case, over
// the fixture snapshots in test/fixtures/deployment/.

/* eslint-disable security/detect-non-literal-fs-filename -- this spec's fixtures */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { type DeploymentQuery, deploymentInfoSchema } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';

import {
  type DeploymentInfoConfig,
  DeploymentInfoService,
} from '../../../../src/platform/core/deployment/DeploymentInfoService.js';
import type { SnapshotRead } from '../../../../src/platform/core/deployment/snapshot.js';
import { parseSnapshot } from '../../../../src/platform/infrastructure/data/disk/deployment/FsDeploymentSnapshotReader.js';

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../fixtures/deployment',
);
const fixtureRead = (name: string): SnapshotRead =>
  parseSnapshot(readFileSync(path.join(FIXTURES, name), 'utf8'));

const A = 'a'.repeat(40); // development only, newest
const B = 'b'.repeat(40); // latest eligible on main
const C = 'c'.repeat(40); // what prod-1 was last deployed with
const D = 'd'.repeat(40); // older eligible
const E = 'e'.repeat(40); // a legacy image the snapshot has no row of

const WRITTEN = Date.parse('2026-10-25T12:30:00.000Z');
const FRESH = new Date(WRITTEN + 60_000);
const STALE = new Date(WRITTEN + 181_000);

const PROD_1: DeploymentInfoConfig = {
  instanceId: 'i-20261025000000-p001',
  instanceName: 'prod-1',
  stack: 'rogo',
  deploySha: C,
  staleAfterMs: 180_000,
};

const QUERY: DeploymentQuery = { page: 1, size: 20, tracks: 'own' };

function service(
  read: SnapshotRead,
  config: Partial<DeploymentInfoConfig> = {},
  now: Date = FRESH,
): DeploymentInfoService {
  return new DeploymentInfoService(
    { read: () => Promise.resolve(read) },
    { ...PROD_1, ...config },
    { now: () => now },
  );
}

async function info(
  read: SnapshotRead,
  config: Partial<DeploymentInfoConfig> = {},
  query: Partial<DeploymentQuery> = {},
  now: Date = FRESH,
) {
  const answer = await service(read, config, now).read({ ...QUERY, ...query });
  // Every answer is the browser's contract.
  return deploymentInfoSchema.parse(answer);
}

describe('DeploymentInfoService', () => {
  it('a healthy snapshot: the admin’s comparison for what runs, the running row highlighted', async () => {
    const answer = await info(fixtureRead('healthy.json'), {}, { webSha: C });
    expect(answer.instance).toEqual({
      name: 'prod-1',
      nameSource: 'config',
      id: 'i-20261025000000-p001',
      role: 'prod',
      track: 'main',
    });
    expect(answer.workingTree).toBe(false);
    expect(answer.running).toEqual({
      apiSha: C,
      webSha: C,
      webReported: true,
      mixed: false,
      known: true,
    });
    expect(answer.status).toBe('update_available');
    expect(answer.unavailableReason).toBeNull();
    expect(answer.target?.sha).toBe(B);
    expect(answer.writtenAt).toBe('2026-10-25T12:30:00.000Z');
    expect(answer.stale).toBe(false);
    expect(answer.lastDeploy).toEqual({ sha: C, at: '2026-10-21T09:00:00.000Z' });
    // own: the eligible rows only, the snapshot's order (newest position first).
    expect(answer.images.map((row) => row.sha)).toEqual([B, C, D]);
    const here = answer.images.find((row) => row.runningHere);
    expect(here).toMatchObject({ sha: C, shortSha: 'ccccccc', runningAs: ['api', 'web'] });
    expect(answer.images.filter((row) => row.runningHere)).toHaveLength(1);
    expect(answer.images[0]).toMatchObject({ latestEligible: true, instances: ['prod-2'] });
    expect(answer.runningOffPage).toEqual([]);
    expect(answer.page).toEqual({ number: 1, size: 20, total: 3, hasMore: false });
  });

  it('passes each row’s summary through, the update target’s too; null where it has none', async () => {
    const answer = await info(fixtureRead('healthy.json'), {}, { tracks: 'all' });
    expect(answer.images.map((row) => row.summary)).toEqual([
      'A development build not yet on main',
      'The newest build on main',
      'What prod-1 runs',
      null,
    ]);
    expect(answer.target).toMatchObject({ sha: B, summary: 'The newest build on main' });
    // A snapshot written before the admin carried a summary: every row has none, the subject stands.
    const older = await info(
      fixtureRead('local.json'),
      { instanceId: undefined, instanceName: undefined, stack: 'rogo-local', deploySha: B },
      { tracks: 'all' },
    );
    expect(older.images.map((row) => row.summary)).toEqual([null, null, null, null]);
    expect(older.images[1]).toMatchObject({ subject: 'fix: the newest build on main' });
  });

  it('tracks=all lists development builds too, which do not make production behind', async () => {
    const answer = await info(fixtureRead('healthy.json'), { deploySha: B }, { tracks: 'all' });
    expect(answer.images.map((row) => row.sha)).toEqual([A, B, C, D]);
    expect(answer.images[0]).toMatchObject({ eligible: false, instances: ['develop'] });
    // B runs, the snapshot was computed for C: B is placed as the latest eligible — current.
    expect(answer.status).toBe('current');
    expect(answer.target?.sha).toBe(B);
  });

  it('places a running build the admin did not last deploy (a rollback by hand)', async () => {
    const answer = await info(fixtureRead('healthy.json'), { deploySha: D });
    expect(answer.status).toBe('update_available');
    expect(answer.target?.sha).toBe(B);
    expect(answer.images.find((row) => row.runningHere)?.sha).toBe(D);
  });

  it('a running development-only build on prod cannot be placed on its track: unknown', async () => {
    const answer = await info(fixtureRead('healthy.json'), { deploySha: A });
    expect(answer.status).toBe('unknown');
    // own hides it, but the running row stays visible off the page.
    expect(answer.images.map((row) => row.sha)).toEqual([B, C, D]);
    expect(answer.runningOffPage.map((row) => row.sha)).toEqual([A]);
    expect(answer.runningOffPage[0]?.runningHere).toBe(true);
  });

  it('keeps the running row visible beyond the page', async () => {
    const answer = await info(fixtureRead('healthy.json'), { deploySha: D }, { size: 1 });
    expect(answer.images.map((row) => row.sha)).toEqual([B]);
    expect(answer.page).toEqual({ number: 1, size: 1, total: 3, hasMore: true });
    expect(answer.runningOffPage.map((row) => row.sha)).toEqual([D]);

    const second = await info(fixtureRead('healthy.json'), { deploySha: D }, { size: 1, page: 2 });
    expect(second.images.map((row) => row.sha)).toEqual([C]);
    expect(second.runningOffPage.map((row) => row.sha)).toEqual([D]);

    const last = await info(fixtureRead('healthy.json'), { deploySha: D }, { size: 1, page: 3 });
    expect(last.images.map((row) => row.sha)).toEqual([D]);
    expect(last.page.hasMore).toBe(false);
    expect(last.runningOffPage).toEqual([]);
  });

  it('an unknown or legacy running image stays visible as the running row, no build id', async () => {
    const answer = await info(fixtureRead('healthy.json'), { deploySha: E });
    expect(answer.status).toBe('unknown');
    expect(answer.running.known).toBe(false);
    expect(answer.runningOffPage).toEqual([
      {
        buildId: null,
        sha: E,
        shortSha: 'eeeeeee',
        subject: null,
        summary: null,
        builtAt: null,
        position: null,
        eligible: false,
        latestEligible: false,
        runningHere: true,
        runningAs: ['api'],
        instances: [],
      },
    ]);
  });

  it('mixed api and web builds are reported, never highlighted as one pair', async () => {
    const answer = await info(fixtureRead('healthy.json'), {}, { webSha: B });
    expect(answer.running).toMatchObject({ apiSha: C, webSha: B, mixed: true });
    expect(answer.status).toBe('unknown');
    expect(answer.images.some((row) => row.runningHere)).toBe(false);
    expect(answer.images.find((row) => row.sha === C)?.runningAs).toEqual(['api']);
    expect(answer.images.find((row) => row.sha === B)?.runningAs).toEqual(['web']);
  });

  it('a web that is not an image, beside an api that is, is mixed too', async () => {
    const answer = await info(fixtureRead('healthy.json'), {}, { webSha: 'dev' });
    expect(answer.running).toMatchObject({
      apiSha: C,
      webSha: null,
      webReported: true,
      mixed: true,
    });
    expect(answer.status).toBe('unknown');
  });

  it('with no web identity passed, the api alone marks the running row', async () => {
    const answer = await info(fixtureRead('healthy.json'));
    expect(answer.running).toMatchObject({ webReported: false, mixed: false });
    expect(answer.images.find((row) => row.runningHere)?.runningAs).toEqual(['api']);
  });

  it('a working tree claims no image and no comparison, but lists the rows', async () => {
    const answer = await info(
      fixtureRead('local.json'),
      { instanceId: undefined, instanceName: undefined, stack: 'rogo-local', deploySha: 'dev' },
      { webSha: 'dev' },
    );
    expect(answer.workingTree).toBe(true);
    expect(answer.status).toBe('unavailable');
    expect(answer.unavailableReason).toBe('working_tree');
    expect(answer.running).toMatchObject({ apiSha: null, webSha: null, mixed: false });
    expect(answer.images.length).toBeGreaterThan(0);
    expect(answer.images.some((row) => row.runningHere)).toBe(false);
    expect(answer.runningOffPage).toEqual([]);
    expect(answer.instance).toMatchObject({
      name: 'rogo-local',
      nameSource: 'stack',
      role: 'local',
    });
  });

  it('a short DEPLOY_SHA is a working tree too', async () => {
    const answer = await info(fixtureRead('healthy.json'), { deploySha: 'ccccccc' });
    expect(answer).toMatchObject({ workingTree: true, unavailableReason: 'working_tree' });
  });

  it('local with an actual revision supplied is still a working tree, compared as that revision', async () => {
    const answer = await info(fixtureRead('local.json'), {
      instanceId: undefined,
      instanceName: undefined,
      stack: 'rogo-local',
      deploySha: D,
    });
    expect(answer.workingTree).toBe(true);
    expect(answer.status).toBe('update_available');
    expect(answer.target?.sha).toBe(B);
  });

  it('defaults the name from ROGO_STACK and shows it with no snapshot', async () => {
    const answer = await info(
      { kind: 'missing' },
      { instanceId: undefined, instanceName: undefined, stack: 'rogo-local', deploySha: 'dev' },
    );
    expect(answer.instance).toEqual({
      name: 'rogo-local',
      nameSource: 'stack',
      id: null,
      role: null,
      track: null,
    });
    expect(answer.unavailableReason).toBe('working_tree');
  });

  it('a missing snapshot: the configured name, unavailable, the running row still shown', async () => {
    const answer = await info({ kind: 'missing' });
    expect(answer.instance).toMatchObject({ name: 'prod-1', nameSource: 'config' });
    expect(answer).toMatchObject({
      status: 'unavailable',
      unavailableReason: 'no_snapshot',
      images: [],
      writtenAt: null,
      lastDeploy: null,
      stale: false,
    });
    expect(answer.runningOffPage.map((row) => [row.sha, row.buildId])).toEqual([[C, null]]);
  });

  it('malformed and unreadable snapshots are unavailable, logged once while unchanged', async () => {
    const warn = vi.fn();
    const malformed = new DeploymentInfoService(
      { read: () => Promise.resolve(fixtureRead('malformed-version.json')) },
      PROD_1,
      { now: () => FRESH, logger: { warn } },
    );
    const first = await malformed.read(QUERY);
    await malformed.read(QUERY);
    expect(first).toMatchObject({ status: 'unavailable', unavailableReason: 'malformed_snapshot' });
    expect(first.images).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);

    const unreadable = await info({ kind: 'unreadable', detail: 'EACCES' });
    expect(unreadable.unavailableReason).toBe('unreadable_snapshot');
  });

  it('a stale snapshot claims no comparison, but keeps its rows and says when it was written', async () => {
    const answer = await info(fixtureRead('healthy.json'), {}, {}, STALE);
    expect(answer).toMatchObject({
      status: 'unavailable',
      unavailableReason: 'stale_snapshot',
      stale: true,
      writtenAt: '2026-10-25T12:30:00.000Z',
      target: null,
    });
    expect(answer.images.find((row) => row.runningHere)?.sha).toBe(C);
    // Exactly at the window it is still fresh.
    const edge = await info(fixtureRead('healthy.json'), {}, {}, new Date(WRITTEN + 180_000));
    expect(edge.stale).toBe(false);
  });

  it('another instance’s snapshot is refused, not shown', async () => {
    for (const config of [{ instanceName: 'prod-2' }, { instanceId: 'i-other' }]) {
      const answer = await info(fixtureRead('healthy.json'), config);
      expect(answer).toMatchObject({
        status: 'unavailable',
        unavailableReason: 'instance_mismatch',
        images: [],
        writtenAt: null,
      });
      expect(answer.instance.role).toBeNull();
    }
  });

  it('a divergent answer from the admin stands for what it deployed', async () => {
    const read = fixtureRead('healthy.json');
    if (read.kind !== 'ok') throw new Error('fixture');
    const divergent: SnapshotRead = {
      kind: 'ok',
      snapshot: { ...read.snapshot, update: { state: 'divergent', target: null } },
    };
    const answer = await info(divergent);
    expect(answer).toMatchObject({ status: 'divergent', target: null });
  });
});
