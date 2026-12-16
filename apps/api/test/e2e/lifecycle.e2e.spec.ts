// Phase 10 — CR lifecycle controls against the live stack (P10-D14): cancel
// (worktree kept for the failed grace, so it can be redone) and pause→resume, both made DETERMINISTIC by parking the
// run on a human ticket. Assigning `developer` (a phase step) to the Human
// agent guarantees the CR halts inside the implementation phase, giving a
// reliable window to pause/cancel — no racing an all-Null run to completion.
// Blocker-recovery + the projector mapping are covered by the fakes-suite
// (notification-projector.int.spec.ts) since seeded Null agents never reject.
/* eslint-disable sonarjs/publicly-writable-directories, sonarjs/os-command */

import { execSync } from 'node:child_process';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deliverDeveloperResult } from './_human-gate.js';
import {
  API_CONTAINER,
  dataDir,
  expectOk,
  http,
  PG_CONTAINER,
  setupApiE2eSuite,
} from './_setup.js';

setupApiE2eSuite();

// Under DATA_DIR, not /tmp: the bare is cloned by `docker exec` in the api
// container but pushed to by the system agents in the WORKER container, and
// DATA_DIR is the one path both share (architecture-review Phase 4).
const FIXTURE_BARE = `${dataDir()}/fixtures/rogo-lifecycle-fixture.git`;

function dockerExec(container: string, cmd: string): string {
  return execSync(`docker exec ${container} sh -c ${JSON.stringify(cmd)}`, { encoding: 'utf8' });
}

function psql(sql: string): string {
  return dockerExec(PG_CONTAINER, `psql -U rogo -d rogo -tA -c "${sql}"`).trim();
}

function seedFixtureRepo(): void {
  const seed = '/tmp/rogo-lifecycle-seed';
  dockerExec(API_CONTAINER, `rm -rf ${seed} ${FIXTURE_BARE}`);
  dockerExec(
    API_CONTAINER,
    `mkdir -p ${seed} && cd ${seed} && git init -b develop -q && \
     git config user.email rogo-bot@example.com && git config user.name 'Rogo Bot' && \
     echo 'fixture' > README.md && git add . && git commit -m init -q && \
     git clone --bare ${seed} ${FIXTURE_BARE} -q`,
  );
}

interface Agent {
  id: string;
  type: string;
}
interface OpenTicket {
  id: string;
  kind: string;
  activityType: string;
  phaseId: string | null;
  // The step folder the producer delivers into — `deliverDeveloperResult`
  // commits `result.json` there.
  stepKey: string | null;
}

async function humanAgentId(): Promise<string> {
  const res = expectOk(await http<{ data: Agent[] }>('GET', '/api/agents?limit=100'));
  const agent = res.data.find((a) => a.type === 'human');
  if (!agent) throw new Error('human agent not seeded');
  return agent.id;
}

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs: number): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (v !== null) return v;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`condition not met within ${String(timeoutMs)}ms`);
}

async function waitForStatus(crId: string, targets: string[], timeoutMs: number): Promise<string> {
  return waitFor(() => {
    const status = psql(`SELECT status FROM change_requests.change_requests WHERE id='${crId}'`);
    return Promise.resolve(targets.includes(status) ? status : null);
  }, timeoutMs);
}

async function waitForDeveloperTicket(crId: string): Promise<OpenTicket> {
  return waitFor(async () => {
    const open = expectOk(
      await http<{ data: OpenTicket[] }>('GET', `/api/change-requests/${crId}/tickets/open`),
    );
    return open.data.find((t) => t.activityType === 'developer') ?? null;
  }, 120_000);
}

describe('CR lifecycle controls (pause/resume/cancel)', () => {
  let repositoryId: string;
  let clientId: string;

  beforeAll(async () => {
    seedFixtureRepo();
    const ts = Date.now();
    const client = expectOk(
      await http<{ data: { id: string } }>('POST', '/api/clients', { name: `life ${ts}` }),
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
      await http<{ data: { id: string } }>('POST', '/api/repositories', {
        projectId: project.data.id,
        name: `repo ${ts}`,
        repoUrl: FIXTURE_BARE,
        defaultBranch: 'develop',
      }),
    );
    repositoryId = repo.data.id;

    // Park every run inside the implementation phase on a human `developer`
    // ticket — the deterministic control window.
    const agentId = await humanAgentId();
    expect(
      (
        await http('PUT', '/api/activity-assignments', {
          activityType: 'developer',
          agentId,
          scopeLevel: 'repository',
          scopeId: repositoryId,
        })
      ).status,
    ).toBeLessThan(300);
  });

  afterAll(async () => {
    if (clientId) await http('DELETE', `/api/clients/${clientId}`);
  });

  // Made with its intake result (`/dev/change-requests`): from stage 2's chunk
  // 4c that is the only CR that starts.
  async function startCr(title: string): Promise<string> {
    const created = expectOk(
      await http<{ data: { id: string } }>('POST', '/api/dev/change-requests', {
        repositoryId,
        title,
        requirements: `# ${title}\n`,
      }),
    );
    const crId = created.data.id;
    expect((await http('POST', `/api/change-requests/${crId}/start`)).status).toBe(202);
    return crId;
  }

  it('cancel (parked in implementation) → cancelled + worktree kept', async () => {
    const crId = await startCr('cancel me');
    await waitForDeveloperTicket(crId); // halted inside the phase

    const worktreePath = psql(
      `SELECT worktree_path FROM change_requests.change_requests WHERE id='${crId}'`,
    );
    expect((await http('POST', `/api/change-requests/${crId}/cancel`)).status).toBe(202);

    const final = await waitForStatus(crId, ['cancelled', 'completed', 'failed'], 120_000);
    expect(final).toBe('cancelled');

    if (worktreePath) {
      // A cancelled CR keeps its worktree and branch for the failed grace
      // (one-redo-always-available 1.5): the terminal cleanup no longer removes it, so it
      // is still there once the workflow has had time to finish its terminal step.
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const exists = dockerExec(
        API_CONTAINER,
        `test -d ${JSON.stringify(worktreePath)} && echo yes || echo no`,
      ).trim();
      expect(exists).toBe('yes');
    }
  }, 240_000);

  it('pause (mid-phase) → paused → resume → completed', async () => {
    const crId = await startCr('pause me');
    const ticket = await waitForDeveloperTicket(crId);

    // Pause while parked, then release the human step. The cooperative gate at
    // the next phase step observes the pause and flips the CR to `paused`.
    //
    // Released by COMMITTING the result, not by the resolve endpoint: `developer`
    // carries the `developer@1` contract, and a structured producer step's
    // deliverable is a filled-in form the resolve endpoint has no field for.
    // Committing it is what a real developer does — see `deliverDeveloperResult`.
    expect((await http('POST', `/api/change-requests/${crId}/pause`)).status).toBe(202);
    await deliverDeveloperResult(crId, ticket);

    const paused = await waitForStatus(crId, ['paused'], 60_000);
    expect(paused).toBe('paused');

    // Resume must reach the still-parked phase child (CR status is `paused`).
    expect((await http('POST', `/api/change-requests/${crId}/resume`)).status).toBe(202);
    const final = await waitForStatus(crId, ['completed', 'failed', 'cancelled'], 180_000);
    expect(final).toBe('completed');
    // mvp-rework 07 (design split): the run went through the detailed design and its review.
    expect(
      psql(
        `SELECT COUNT(*)::text FROM change_requests.activity_records WHERE change_request_id='${crId}' AND (activity_type='detailed_design' OR activity_type LIKE 'detailed_design_review_%')`,
      ),
    ).not.toBe('0');
  }, 300_000);
});
