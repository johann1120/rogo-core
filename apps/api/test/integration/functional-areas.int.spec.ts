// `GET /api/functional-areas` and the push webhook's refresh
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1), over the
// fakes: the real functional area store reads the fake git's `branchFiles`
// (`<repoId>:<defaultBranch>`), which stand in for origin.

import { createHmac } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Repository } from '../../src/shared/core/domain/types.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const SECRET = 'test-webhook-secret'; // matches vitest.config.ts sharedEnv
const MAPPED = '00000000-0000-4000-8000-00000000aa01';
const UNMAPPED = '00000000-0000-4000-8000-00000000aa02';
const UNKNOWN = '00000000-0000-4000-8000-00000000aa03';

function seedRepo(h: TestHarness, id: string, name: string): void {
  const repo: Repository = {
    id,
    projectId: [...h.store.projects.keys()][0] ?? 'proj-1',
    name,
    description: null,
    repoUrl: `https://github.com/acme/${name}.git`,
    defaultBranch: 'develop',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: new Date('2020-01-01'),
    updatedAt: new Date('2020-01-01'),
  };
  h.store.repositories.set(id, repo);
}

function setOrigin(h: TestHarness, id: string, files: Record<string, string>): void {
  h.store.branchFiles.set(`${id}:develop`, new Map(Object.entries(files)));
}

const CODE_MAP = {
  '_rogo/policy.yaml': 'functionalArea: app\nname: App\npurpose: Everything.\n',
  'billing/_rogo/policy.yaml':
    'functionalArea: billing\nname: Billing\npurpose: Money in.\nparent: app\n',
};

describe('GET /api/functional-areas', () => {
  let h: TestHarness;

  beforeEach(() => {
    h = buildTestApp();
    seedRepo(h, MAPPED, 'mapped');
    seedRepo(h, UNMAPPED, 'unmapped');
    setOrigin(h, MAPPED, CODE_MAP);
    setOrigin(h, UNMAPPED, { 'src/index.ts': 'export {}\n' });
  });

  afterEach(() => {
    resetAllPorts();
  });

  it("returns each repository's tree, which have no code map, and the unknown ids", async () => {
    const res = await request(h.app)
      .get('/api/functional-areas')
      .query({ repositoryIds: `${MAPPED},${UNMAPPED},${UNKNOWN}` });
    expect(res.status).toBe(200);
    expect(res.body.data.unknownRepositoryIds).toEqual([UNKNOWN]);
    const [mapped, unmapped] = res.body.data.repositories;
    expect(mapped).toMatchObject({
      repositoryId: MAPPED,
      repositoryName: 'mapped',
      hasCodeMap: true,
      warnings: [],
      // Each definition with every folder naming it (step 2.2: `dir` became `dirs`).
      areas: [
        {
          id: 'app',
          name: 'App',
          parent: null,
          depth: 0,
          crossCutting: false,
          dirs: [''],
          formerly: [],
        },
        { id: 'billing', name: 'Billing', parent: 'app', depth: 1, dirs: ['billing'] },
      ],
    });
    expect(Number.isNaN(Date.parse(String(mapped.refreshedAt)))).toBe(false);
    expect(unmapped).toMatchObject({ repositoryId: UNMAPPED, hasCodeMap: false, areas: [] });
  });

  // The central list (_plans/functional-areas/functional-area-hierarchy.md, step 2.2): every
  // definition in its order, a folderless grouping node included with no folder, one folder
  // pointing at two ids listed under each, the former ids beside.
  it('serves a central list: every definition, folderless ones included, with its folders', async () => {
    setOrigin(h, MAPPED, {
      '_rogo/functional-area-list.yaml': [
        'functionalAreas:',
        '  - { id: money, name: Money, purpose: Everything paid. }',
        '  - { id: billing, name: Billing, purpose: Money in., parent: money, formerly: [invoicing] }',
        '  - { id: refunds, name: Refunds, purpose: Money back., parent: money }',
        '  - { id: shared, name: Shared, purpose: The kernel., crossCutting: true }',
        '',
      ].join('\n'),
      '_rogo/policy.yaml': 'functionalAreas: [shared]\n',
      'billing/_rogo/policy.yaml': 'functionalAreas: [billing, refunds]\n',
    });
    const res = await request(h.app).get('/api/functional-areas').query({ repositoryIds: MAPPED });
    expect(res.status).toBe(200);
    const [mapped] = res.body.data.repositories;
    expect(mapped).toMatchObject({ hasCodeMap: true, warnings: [] });
    expect(mapped.areas).toEqual([
      {
        id: 'money',
        name: 'Money',
        purpose: 'Everything paid.',
        features: [],
        dirs: [],
        parent: null,
        depth: 0,
        crossCutting: false,
        formerly: [],
      },
      {
        id: 'billing',
        name: 'Billing',
        purpose: 'Money in.',
        features: [],
        dirs: ['billing'],
        parent: 'money',
        depth: 1,
        crossCutting: false,
        formerly: ['invoicing'],
      },
      {
        id: 'refunds',
        name: 'Refunds',
        purpose: 'Money back.',
        features: [],
        dirs: ['billing'],
        parent: 'money',
        depth: 1,
        crossCutting: false,
        formerly: [],
      },
      {
        id: 'shared',
        name: 'Shared',
        purpose: 'The kernel.',
        features: [],
        dirs: [''],
        parent: null,
        depth: 0,
        crossCutting: true,
        formerly: [],
      },
    ]);
  });

  // A central list that does not parse is a map, never the permissive no-map state (step 2.2).
  it('a broken central list has a code map with no areas, and says why', async () => {
    setOrigin(h, MAPPED, { '_rogo/functional-area-list.yaml': 'functionalAreas: [\n' });
    const res = await request(h.app).get('/api/functional-areas').query({ repositoryIds: MAPPED });
    const [mapped] = res.body.data.repositories;
    expect(mapped).toMatchObject({ hasCodeMap: true, areas: [] });
    expect(mapped.warnings.length).toBeGreaterThan(0);
  });

  it('takes the ids repeated as well as comma-separated', async () => {
    const res = await request(h.app).get(
      `/api/functional-areas?repositoryIds=${MAPPED}&repositoryIds=${UNMAPPED}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.data.repositories).toHaveLength(2);
  });

  it('refuses a request with no ids, or an id that is not one', async () => {
    expect((await request(h.app).get('/api/functional-areas')).status).toBe(400);
    expect(
      (await request(h.app).get('/api/functional-areas').query({ repositoryIds: 'nope' })).status,
    ).toBe(400);
  });

  it('serves the cached map until a push to the default branch refreshes it', async () => {
    const ids = { repositoryIds: MAPPED };
    await request(h.app).get('/api/functional-areas').query(ids);
    setOrigin(h, MAPPED, {
      ...CODE_MAP,
      'payments/_rogo/policy.yaml': 'functionalArea: payments\nname: Payments\npurpose: Out.\n',
    });
    const cached = await request(h.app).get('/api/functional-areas').query(ids);
    expect(cached.body.data.repositories[0].areas.map((a: { id: string }) => a.id)).toEqual([
      'app',
      'billing',
    ]);

    // A push to a feature branch is not a change to the map.
    const push = async (ref: string): Promise<number> => {
      const body = JSON.stringify({ ref, repository: { full_name: 'acme/mapped' } });
      const res = await request(h.app)
        .post('/api/github/webhook')
        .set('content-type', 'application/json')
        .set('x-github-event', 'push')
        .set(
          'x-hub-signature-256',
          // eslint-disable-next-line sonarjs/hardcoded-secret-signatures -- a computed test HMAC, not a leaked credential
          `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`,
        )
        .send(body);
      return res.status;
    };
    expect(await push('refs/heads/feature/x')).toBe(202);
    const stillCached = await request(h.app).get('/api/functional-areas').query(ids);
    expect(stillCached.body.data.repositories[0].areas).toHaveLength(2);

    expect(await push('refs/heads/develop')).toBe(202);
    const refreshed = await request(h.app).get('/api/functional-areas').query(ids);
    expect(refreshed.body.data.repositories[0].areas.map((a: { id: string }) => a.id)).toEqual([
      'app',
      'billing',
      'payments',
    ]);
  });
});
