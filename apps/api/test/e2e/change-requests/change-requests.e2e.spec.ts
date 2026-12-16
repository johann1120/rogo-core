// E2E suite drives the live api container via `docker exec`. /tmp inside
// the container is the only writable path that lines up with the volume
// layout, and the spawned commands are static strings — no untrusted input.
/* eslint-disable sonarjs/publicly-writable-directories, sonarjs/os-command */

import { execSync } from 'node:child_process';

import { type ChangeRequest, changeRequestSchema } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { crKey } from '../../../src/change-requests/core/deliverables/layout.js';
import {
  barePath,
  worktreePath,
} from '../../../src/change-requests/core/domain/worktree-layout.js';
import { startToHumanPark } from '../_human-gate.js';
import { API_CONTAINER, dataDir, expectOk, http, setupApiE2eSuite, sourceRoot } from '../_setup.js';

setupApiE2eSuite();

// Local path INSIDE the api container. The e2e suite seeds a bare repo
// here (with one commit on `develop`) so the change-request flow has
// something to clone without touching GitHub.
// Under DATA_DIR, not /tmp: the bare is cloned by `docker exec` in the api
// container but pushed to by the system agents in the WORKER container, and
// DATA_DIR is the one path both share (architecture-review Phase 4).
const FIXTURE_BARE = `${dataDir()}/fixtures/rogo-e2e-fixture.git`;

function dockerExec(cmd: string): string {
  return execSync(`docker exec ${API_CONTAINER} sh -c ${JSON.stringify(cmd)}`, {
    encoding: 'utf8',
  });
}

function dockerTry(cmd: string): boolean {
  try {
    dockerExec(cmd);
    return true;
  } catch {
    return false;
  }
}

function seedFixtureRepo(): void {
  // Build a throwaway working tree, commit on `develop`, then bare-clone it.
  // Idempotent — wipes any prior state first.
  const seed = '/tmp/rogo-e2e-seed';
  dockerExec(`rm -rf ${seed} ${FIXTURE_BARE}`);
  dockerExec(
    `mkdir -p ${seed} && cd ${seed} && \
     git init -b develop -q && \
     git config user.email rogo-bot@example.com && \
     git config user.name 'Rogo Bot' && \
     echo 'fixture' > README.md && \
     git add . && \
     git commit -m 'init' -q && \
     git clone --bare ${seed} ${FIXTURE_BARE} -q`,
  );
}

function wipeDataDir(): void {
  // Match the docker volume mount — DATA_DIR, not the bare default.
  dockerTry(`rm -rf ${dataDir()}/repos`);
}

describe('/api/change-requests (live)', () => {
  let repositoryId: string;
  let cloneRoot: string; // repo.clonePath — the layout root under SOURCE_ROOT
  let clientId: string;

  beforeAll(async () => {
    seedFixtureRepo();
    wipeDataDir();

    const ts = Date.now();
    const client = expectOk(
      await http<{ data: { id: string } }>('POST', '/api/clients', {
        name: `cr-e2e client ${ts}`,
      }),
    );
    clientId = client.data.id;
    const customer = expectOk(
      await http<{ data: { id: string } }>('POST', '/api/customers', {
        clientId: client.data.id,
        name: `cust ${ts}`,
      }),
    );
    const product = expectOk(
      await http<{ data: { id: string } }>('POST', '/api/products', {
        customerId: customer.data.id,
        name: `prod ${ts}`,
      }),
    );
    const project = expectOk(
      await http<{ data: { id: string } }>('POST', '/api/projects', {
        productId: product.data.id,
        name: `proj ${ts}`,
      }),
    );
    const repo = expectOk(
      await http<{ data: { id: string; clonePath: string } }>('POST', '/api/repositories', {
        projectId: project.data.id,
        name: `repo ${ts}`,
        repoUrl: FIXTURE_BARE,
        defaultBranch: 'develop',
      }),
    );
    repositoryId = repo.data.id;
    cloneRoot = repo.data.clonePath;
  });

  // Cascade-delete the throwaway client so the web e2e suite (which asserts
  // on cascade-preview text matches) doesn't pick up an extra row.
  afterAll(async () => {
    if (clientId) await http('DELETE', `/api/clients/${clientId}`);
  });

  // A CR's branch is cut when it STARTS (stage 2's chunk 4c): create leaves a
  // draft with its requirements on the row and nothing on disk. So the
  // worktree, `requirements.md` and the branch are asserted on a started CR,
  // made with its intake result (`/dev/change-requests` — the only CR that
  // starts) and parked at once on design triage, pinned to the Human agent at
  // the CR's own scope: nothing else writes into the worktree while the spec
  // looks at it, and DELETE removes a CR that is standing still.
  async function startParked(title: string, requirements: string): Promise<ChangeRequest> {
    const { crId } = await startToHumanPark(repositoryId, title, 'design_triage', {
      pin: true,
      requirements,
    });
    return expectOk(await http<{ data: ChangeRequest }>('GET', `/api/change-requests/${crId}`))
      .data;
  }

  // A CR is made from intake (chunk 4f removed `POST /api/change-requests` with
  // the compose card); the dev route makes one the way intake does, and
  // without `start` it is a draft.
  it('a new CR is a draft with no branch — nothing is on disk until it starts', async () => {
    const created = expectOk(
      await http<{ data: ChangeRequest }>('POST', '/api/dev/change-requests', {
        repositoryId,
        title: 'Add health probe',
        requirements: '# Add /health\n\nReturn 200.\n',
      }),
    );
    changeRequestSchema.parse(created.data);
    const cr = created.data;
    expect(cr.status).toBe('draft');
    expect(cr.featureBranchName).toBeNull();
    expect(cr.worktreePath).toBeNull();
    const unmade = worktreePath(sourceRoot(), cloneRoot, crKey(cr.crNumber, cr.slug));
    expect(dockerTry(`test -d ${unmade}`)).toBe(false);

    expect((await http('DELETE', `/api/change-requests/${cr.id}`)).status).toBe(204);
  });

  it('start cuts the branch, writes requirements.md, and the worktree exists on disk', async () => {
    const cr = await startParked('Add health probe', '# Add /health\n\nReturn 200.\n');
    changeRequestSchema.parse(cr);
    expect(cr.featureBranchName).toBe(`feature/cr-${String(cr.crNumber)}-${cr.slug}`);
    expect(cr.worktreePath).toBe(
      worktreePath(sourceRoot(), cloneRoot, crKey(cr.crNumber, cr.slug)),
    );

    // Worktree directory exists.
    const lsWorktree = dockerExec(`ls ${cr.worktreePath}`);
    expect(lsWorktree).toContain('README.md');

    // requirements.md is present with the expected content.
    const file = dockerExec(
      `cat ${cr.worktreePath}/_rogo/change-requests/CR-${String(cr.crNumber)}-${cr.slug}/requirements.md`,
    );
    expect(file).toBe('# Add /health\n\nReturn 200.\n');

    // Feature branch ref exists in the bare clone.
    const branches = dockerExec(`git -C ${barePath(sourceRoot(), cloneRoot)} branch`);
    expect(branches).toContain(`feature/cr-${String(cr.crNumber)}-${cr.slug}`);

    // DELETE → the run is cancelled, directory + branch gone.
    const del = await http('DELETE', `/api/change-requests/${cr.id}`);
    expect(del.status).toBe(204);
    expect(dockerTry(`test -d ${cr.worktreePath}`)).toBe(false);
    const branchesAfter = dockerExec(`git -C ${barePath(sourceRoot(), cloneRoot)} branch`);
    expect(branchesAfter).not.toContain(`feature/cr-${String(cr.crNumber)}-${cr.slug}`);
  }, 180_000);

  it('a worktree is cut again after a delete (bare clone is preserved)', async () => {
    // Two titles: the first CR's number is free again once it is deleted, so
    // the second takes it, and one slug would give both the same worktree —
    // where the first run's cancellation, still settling in the worker, must
    // not be able to reach.
    const first = await startParked('Recreatable first', 'x');
    expect((await http('DELETE', `/api/change-requests/${first.id}`)).status).toBe(204);

    const second = await startParked('Recreatable second', 'x');
    expect(second.id).not.toBe(first.id);
    // Bare clone path was not re-cloned (it would have failed on the
    // existing dir if it weren't idempotent) — proof is that the second
    // worktree creation succeeds.
    expect(second.worktreePath).toBe(
      worktreePath(sourceRoot(), cloneRoot, crKey(second.crNumber, second.slug)),
    );

    // Cleanup so we leave the DB tidy.
    await http('DELETE', `/api/change-requests/${second.id}`);
  }, 300_000);
});

// The list by customer on Postgres (_plans/customer-product-picker.md, 1.7):
// the `where` on the customer's repositories with `cursor` and `skip: 1` in
// the same query, and a deactivated repository's CRs still the customer's.
// Drafts only: nothing here touches git.

async function postId(path: string, body: Record<string, unknown>): Promise<string> {
  return expectOk(await http<{ data: { id: string } }>('POST', path, body)).data.id;
}

// Every page of a customer's CRs — or of one product of it — at two a page:
// the ids in order, and each page's size.
async function customerPages(
  customerId: string,
  productId?: string,
): Promise<{ ids: string[]; sizes: number[] }> {
  const ids: string[] = [];
  const sizes: number[] = [];
  const product = productId === undefined ? '' : `&productId=${productId}`;
  let cursor: string | null = null;
  do {
    const after: string = cursor === null ? '' : `&cursor=${cursor}`;
    const page = expectOk(
      await http<{ data: { id: string }[]; nextCursor: string | null }>(
        'GET',
        `/api/change-requests?limit=2&customerId=${customerId}${product}${after}`,
      ),
    );
    ids.push(...page.data.map((cr) => cr.id));
    sizes.push(page.data.length);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return { ids, sizes };
}

const sortedIds = (ids: readonly string[]): string[] => ids.toSorted((x, y) => x.localeCompare(y));

describe('GET /api/change-requests?customerId= (live)', () => {
  const ts = Date.now();
  const clientIds: string[] = [];
  const crsOf = new Map<string, string[]>();
  interface Tree {
    customerId: string;
    productId: string;
    repositoryId: string;
  }
  let a: Tree;
  let b: Tree;
  // A second product of customer a, with a repository of its own.
  let aSecond: { productId: string; repositoryId: string };

  async function tree(label: string): Promise<Tree> {
    const clientId = await postId('/api/clients', { name: `cr-list ${label} ${String(ts)}` });
    clientIds.push(clientId);
    const customerId = await postId('/api/customers', { clientId, name: `cust ${label}` });
    const productId = await postId('/api/products', { customerId, name: `prod ${label}` });
    const projectId = await postId('/api/projects', { productId, name: `proj ${label}` });
    const repositoryId = await postId('/api/repositories', {
      projectId,
      name: `repo ${label} ${String(ts)}`,
      repoUrl: FIXTURE_BARE,
      defaultBranch: 'develop',
    });
    return { customerId, productId, repositoryId };
  }

  async function secondProduct(customerId: string): Promise<typeof aSecond> {
    const productId = await postId('/api/products', { customerId, name: 'prod a2' });
    const projectId = await postId('/api/projects', { productId, name: 'proj a2' });
    const repositoryId = await postId('/api/repositories', {
      projectId,
      name: `repo a2 ${String(ts)}`,
      repoUrl: FIXTURE_BARE,
      defaultBranch: 'develop',
    });
    return { productId, repositoryId };
  }

  async function draft(repositoryId: string, title: string): Promise<void> {
    const id = await postId('/api/dev/change-requests', { repositoryId, title, requirements: 'r' });
    crsOf.set(repositoryId, [...(crsOf.get(repositoryId) ?? []), id]);
  }

  beforeAll(async () => {
    a = await tree('a');
    b = await tree('b');
    await draft(a.repositoryId, 'A one');
    await draft(b.repositoryId, 'B one');
    await draft(a.repositoryId, 'A two');
    await draft(b.repositoryId, 'B two');
    await draft(a.repositoryId, 'A three');
    aSecond = await secondProduct(a.customerId);
    await draft(aSecond.repositoryId, 'A2 one');
  });

  afterAll(async () => {
    for (const clientId of clientIds) await http('DELETE', `/api/clients/${clientId}`);
  });

  it('pages each customer’s CRs alone, in id order, none twice', async () => {
    const ofA = await customerPages(a.customerId);
    expect(ofA.sizes).toEqual([2, 2]);
    expect(ofA.ids).toEqual(sortedIds(ofA.ids));
    expect(sortedIds(ofA.ids)).toEqual(
      sortedIds([...(crsOf.get(a.repositoryId) ?? []), ...(crsOf.get(aSecond.repositoryId) ?? [])]),
    );

    const ofB = await customerPages(b.customerId);
    expect(ofB.sizes).toEqual([2]);
    expect(sortedIds(ofB.ids)).toEqual(sortedIds(crsOf.get(b.repositoryId) ?? []));
  });

  it('pages one product’s CRs alone, and none for a product of another customer', async () => {
    const ofFirst = await customerPages(a.customerId, a.productId);
    expect(ofFirst.sizes).toEqual([2, 1]);
    expect(ofFirst.ids).toEqual(sortedIds(ofFirst.ids));
    expect(sortedIds(ofFirst.ids)).toEqual(sortedIds(crsOf.get(a.repositoryId) ?? []));

    const ofSecond = await customerPages(a.customerId, aSecond.productId);
    expect(ofSecond.ids).toEqual(crsOf.get(aSecond.repositoryId));

    expect((await customerPages(a.customerId, b.productId)).ids).toEqual([]);
  });

  it('keeps the CRs of a deactivated repository', async () => {
    expectOk(await http('PUT', `/api/repositories/${a.repositoryId}`, { isActive: false }));
    const ofA = await customerPages(a.customerId, a.productId);
    expect(sortedIds(ofA.ids)).toEqual(sortedIds(crsOf.get(a.repositoryId) ?? []));
  });
});
