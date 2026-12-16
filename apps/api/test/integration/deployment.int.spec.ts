// `GET /api/deployment` (_plans/deploy-instances.md, 3.2-3.3, Phase 3 verification): the real
// route, auth and file adapter over the fixture snapshots in test/fixtures/deployment/ — healthy,
// missing, malformed, stale, an unknown image, unauthenticated, a working tree, the ROGO_STACK
// name and mixed api/web builds. The body names no path and no address.

/* eslint-disable security/detect-non-literal-fs-filename -- temp files this spec makes */

import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { type DeploymentInfo, deploymentInfoSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type DeploymentInfoConfig,
  DeploymentInfoService,
  registerDeploymentInfo,
  resetDeploymentInfo,
} from '../../src/platform/core/deployment/DeploymentInfoService.js';
import { authJwtMiddleware } from '../../src/platform/features/middleware/auth.js';
import { FsDeploymentSnapshotReader } from '../../src/platform/infrastructure/data/disk/deployment/FsDeploymentSnapshotReader.js';
import { buildExpressApp } from '../../src/server.js';
import { onLoopback } from '../_helpers/loopback.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/deployment',
);
const PERSON = { 'x-test-user': 'tester' };
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const E = 'e'.repeat(40);
const WRITTEN = Date.parse('2026-10-25T12:30:00.000Z');

const PROD_1: DeploymentInfoConfig = {
  instanceId: 'i-20261025000000-p001',
  instanceName: 'prod-1',
  stack: 'rogo',
  deploySha: C,
  staleAfterMs: 180_000,
};

describe('GET /api/deployment', () => {
  let h: TestHarness;
  let dir: string;
  let file: string;

  beforeEach(() => {
    h = buildTestApp();
    dir = mkdtempSync(path.join(tmpdir(), 'rogo-deployment-route-'));
    file = path.join(dir, 'admin', 'deployment.json');
  });

  afterEach(() => {
    resetDeploymentInfo();
    resetAllPorts();
    rmSync(dir, { recursive: true, force: true });
  });

  function serve(
    fixture: string | null,
    config: Partial<DeploymentInfoConfig> = {},
    now = new Date(WRITTEN + 60_000),
  ): void {
    if (fixture !== null) {
      // The admin folder as the bind shows it to the api.
      mkdirSync(path.dirname(file), { recursive: true });
      copyFileSync(path.join(FIXTURES, fixture), file);
    }
    registerDeploymentInfo(
      new DeploymentInfoService(
        new FsDeploymentSnapshotReader(file),
        { ...PROD_1, ...config },
        {
          now: () => now,
        },
      ),
    );
  }

  async function get(query: Record<string, string> = {}): Promise<DeploymentInfo> {
    const res = await request(h.app).get('/api/deployment').query(query).set(PERSON);
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    // Never a path, never an address.
    expect(text).not.toContain(dir);
    expect(text).not.toContain('/run/rogo');
    expect(text).not.toMatch(/https?:\/\//);
    return deploymentInfoSchema.parse((res.body as { data: unknown }).data);
  }

  it('healthy: the instance, its comparison and the running row', async () => {
    serve('healthy.json');
    const answer = await get({ webSha: C });
    expect(answer.instance).toMatchObject({ name: 'prod-1', role: 'prod', track: 'main' });
    expect(answer.status).toBe('update_available');
    expect(answer.target?.sha).toBe(B);
    expect(answer.images.find((row) => row.runningHere)?.sha).toBe(C);
    expect(answer.tracks).toBe('own');
  });

  it('pages and filters as asked', async () => {
    serve('healthy.json');
    const answer = await get({ page: '2', size: '1', tracks: 'all' });
    expect(answer.page).toEqual({ number: 2, size: 1, total: 4, hasMore: true });
    expect(answer.images.map((row) => row.sha)).toEqual([B]);
    expect(answer.runningOffPage.map((row) => row.sha)).toEqual([C]);
  });

  it('refuses a query it does not know', async () => {
    serve('healthy.json');
    for (const query of [{ size: '500' }, { tracks: 'some' }, { webSha: 'a b' }, { other: '1' }]) {
      const res = await request(h.app).get('/api/deployment').query(query).set(PERSON);
      expect(res.status).toBe(400);
    }
  });

  it('missing: the name stays, update status unavailable', async () => {
    serve(null);
    const answer = await get();
    expect(answer.instance.name).toBe('prod-1');
    expect(answer).toMatchObject({ status: 'unavailable', unavailableReason: 'no_snapshot' });
  });

  it('malformed: unavailable, never up to date', async () => {
    serve('malformed-version.json');
    expect(await get()).toMatchObject({
      status: 'unavailable',
      unavailableReason: 'malformed_snapshot',
    });
    serve('not-json.txt');
    expect((await get()).unavailableReason).toBe('malformed_snapshot');
  });

  it('stale: unavailable, rows kept', async () => {
    serve('healthy.json', {}, new Date(WRITTEN + 3_600_000));
    const answer = await get();
    expect(answer).toMatchObject({ status: 'unavailable', unavailableReason: 'stale_snapshot' });
    expect(answer.stale).toBe(true);
    expect(answer.images.length).toBe(3);
  });

  it('an unknown image stays visible as the running row', async () => {
    serve('healthy.json', { deploySha: E });
    const answer = await get();
    expect(answer.status).toBe('unknown');
    expect(answer.runningOffPage).toMatchObject([{ sha: E, buildId: null, runningHere: true }]);
  });

  it('a working tree with the ROGO_STACK name', async () => {
    serve('local.json', {
      instanceId: undefined,
      instanceName: undefined,
      stack: 'rogo-local',
      deploySha: 'dev',
    });
    const answer = await get({ webSha: 'dev' });
    expect(answer.instance).toMatchObject({ name: 'rogo-local', nameSource: 'stack' });
    expect(answer).toMatchObject({
      workingTree: true,
      status: 'unavailable',
      unavailableReason: 'working_tree',
    });
    expect(answer.images.length).toBeGreaterThan(0);
  });

  it('mixed api and web builds: reported, not one verified pair', async () => {
    serve('healthy.json');
    const answer = await get({ webSha: B });
    expect(answer.running).toMatchObject({ apiSha: C, webSha: B, mixed: true });
    expect(answer.status).toBe('unknown');
    expect(answer.images.some((row) => row.runningHere)).toBe(false);
  });

  it('answers 401 with no token', async () => {
    serve('healthy.json');
    const app = onLoopback(buildExpressApp({ authMiddleware: authJwtMiddleware }));
    const res = await request(app).get('/api/deployment');
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.body)).not.toContain('prod-1');
  });
});
