// The bench run API (post-deploy-bench 3.2) and the bench tools (3.3) over a fake runner: the
// contract's statuses and shapes, the token or a person with the permission the method needs, a
// System refused, and NOT_FOUND where no runner is registered (production).

import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ActorResolver } from '../../../../src/organization/core/identity/actor-resolver.js';
import { FakeSystemStore } from '../../../../src/organization/core/identity/ports/__fakes__/FakeSystemStore.js';
import { FakeGrants } from '../../../../src/organization/core/ports/__fakes__/FakeGrants.js';
import {
  registerActors,
  resetActors,
} from '../../../../src/organization/core/ports/Actors.port.js';
import {
  registerGrants,
  resetGrants,
} from '../../../../src/organization/core/ports/Grants.port.js';
import { errorMiddleware } from '../../../../src/platform/features/middleware/errors.js';
import type {
  BenchRun,
  BenchStartRequest,
} from '../../../../src/run-insights/core/bench/framework/ports.js';
import {
  type BenchRuns,
  registerBenchRuns,
  resetBenchRuns,
} from '../../../../src/run-insights/core/bench/runs/bench-runs.js';
import {
  benchAccess,
  benchRunsRouter,
  isBenchToken,
} from '../../../../src/run-insights/features/bench/bench.routes.js';
import { opsTools } from '../../../../src/run-insights/features/bot-tools/ops-tools.js';
import type { ToolCaller } from '../../../../src/shared/core/domain/actor.js';
import { closeLoopbackServers, onLoopback } from '../../../_helpers/loopback.js';
import { SEES_ALL } from '../../../_helpers/tool-call.js';

const TOKEN = 'bench-token-0123456789abcdef';

const RUN: BenchRun = {
  id: 'bench-20261108T120000-abc123',
  stack: 'develop',
  sha: 'abcdef1',
  buildId: 'build-1',
  suite: 'design',
  profile: null,
  label: 'post-deploy-abcdef1',
  status: 'running',
  verdict: null,
  decidedBy: null,
  reason: null,
  crIds: [],
  intakeIds: [],
  createdAt: '2026-11-08T12:00:00.000Z',
  startedAt: '2026-11-08T12:00:01.000Z',
  finishedAt: null,
};

class FakeRuns implements BenchRuns {
  readonly started: BenchStartRequest[] = [];
  readonly cancelled: { runId: string; reason: string }[] = [];
  private readonly keys = new Set<string>();
  start(req: BenchStartRequest): Promise<{ run: BenchRun; created: boolean }> {
    this.started.push(req);
    const created = !this.keys.has(req.idempotencyKey);
    this.keys.add(req.idempotencyKey);
    return Promise.resolve({ run: RUN, created });
  }
  get(runId: string): Promise<BenchRun | null> {
    return Promise.resolve(runId === RUN.id ? RUN : null);
  }
  list(): Promise<BenchRun[]> {
    return Promise.resolve([RUN]);
  }
  cancel(runId: string, reason: 'superseded' | 'cancelled'): Promise<BenchRun | null> {
    this.cancelled.push({ runId, reason });
    return Promise.resolve(
      runId === RUN.id
        ? { ...RUN, status: reason, verdict: 'skipped', decidedBy: `cause:${reason}` }
        : null,
    );
  }
  report(runId: string): Promise<{ json: object | null; markdown: string | null } | null> {
    return Promise.resolve(runId === RUN.id ? { json: { label: 'x' }, markdown: '# x' } : null);
  }
}

// The api's auth, as a spec stub: `x-test-sub` is the verified subject; none is a 401.
const auth: RequestHandler = (req, _res, next) => {
  const sub = req.header('x-test-sub');
  if (sub === undefined) {
    next(Object.assign(new Error('no token'), { statusCode: 401, code: 'UNAUTHENTICATED' }));
    return;
  }
  (req as unknown as { auth: { sub: string } }).auth = { sub };
  next();
};

function app() {
  const server = express();
  server.use(express.json());
  server.use('/api/dev/bench', benchAccess(auth, TOKEN), benchRunsRouter);
  server.use(errorMiddleware);
  return onLoopback(server);
}

let runs: FakeRuns;
let grants: FakeGrants;

beforeEach(() => {
  runs = new FakeRuns();
  registerBenchRuns(runs);
  grants = new FakeGrants()
    .grant('auth0|admin', 'super_admin', '*')
    .grant('auth0|viewer', 'viewer', '*');
  registerGrants(grants);
  registerActors(new ActorResolver(new FakeSystemStore()));
});

afterEach(() => {
  resetBenchRuns();
  resetGrants();
  resetActors();
  closeLoopbackServers();
});

const bearer = { authorization: `Bearer ${TOKEN}` };
const BODY = {
  suite: 'design',
  idempotencyKey: 'admin:develop:build-1',
  sha: 'abcdef1',
  buildId: 'build-1',
  digests: { api: 'sha256:a' },
};

describe('the routes', () => {
  it('starts with 201, answers a repeated key with 200 and the same run', async () => {
    const first = await request(app()).post('/api/dev/bench/runs').set(bearer).send(BODY);
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ run: RUN });
    const again = await request(app()).post('/api/dev/bench/runs').set(bearer).send(BODY);
    expect(again.status).toBe(200);
    expect(runs.started[0]).toMatchObject({
      requiredBy: 'admin',
      buildId: 'build-1',
      digests: { api: 'sha256:a' },
    });
  });

  it('refuses a body off the contract', async () => {
    const res = await request(app())
      .post('/api/dev/bench/runs')
      .set(bearer)
      .send({ suite: 'other', idempotencyKey: 'k' });
    expect(res.status).toBe(400);
  });

  it('lists, shows, reports and cancels', async () => {
    expect(
      (await request(app()).get('/api/dev/bench/runs?limit=5&status=running').set(bearer)).body,
    ).toEqual({ runs: [RUN] });
    expect((await request(app()).get(`/api/dev/bench/runs/${RUN.id}`).set(bearer)).body).toEqual({
      run: RUN,
    });
    expect(
      (await request(app()).get(`/api/dev/bench/runs/${RUN.id}/report`).set(bearer)).body,
    ).toEqual({ json: { label: 'x' }, markdown: '# x' });
    const cancel = await request(app())
      .post(`/api/dev/bench/runs/${RUN.id}/cancel`)
      .set(bearer)
      .send({ reason: 'superseded' });
    expect(cancel.body.run).toMatchObject({ status: 'superseded', verdict: 'skipped' });
    // A bare POST cancels.
    await request(app()).post(`/api/dev/bench/runs/${RUN.id}/cancel`).set(bearer);
    expect(runs.cancelled.map((c) => c.reason)).toEqual(['superseded', 'cancelled']);
    expect((await request(app()).get('/api/dev/bench/runs/bench-none').set(bearer)).status).toBe(
      404,
    );
    expect(
      (await request(app()).get('/api/dev/bench/runs/bench-none/report').set(bearer)).status,
    ).toBe(404);
  });

  it('takes a person through the api auth: rogo.view to read, rogo.admin to start', async () => {
    // A customer's viewer holds no Rogo-wide permission.
    expect(
      (await request(app()).get('/api/dev/bench/runs').set('x-test-sub', 'auth0|viewer')).status,
    ).toBe(403);
    expect(
      (
        await request(app())
          .post('/api/dev/bench/runs')
          .set('x-test-sub', 'auth0|viewer')
          .send(BODY)
      ).status,
    ).toBe(403);
    expect(
      (await request(app()).get('/api/dev/bench/runs').set('x-test-sub', 'auth0|admin')).status,
    ).toBe(200);
    expect(grants.asked.map((a) => a.sub)).toEqual(['auth0|viewer', 'auth0|viewer', 'auth0|admin']);
    expect(
      (await request(app()).post('/api/dev/bench/runs').set('x-test-sub', 'auth0|admin').send(BODY))
        .status,
    ).toBe(201);
  });

  it('a wrong token falls to the api auth, which refuses it', async () => {
    const res = await request(app())
      .get('/api/dev/bench/runs')
      .set({ authorization: 'Bearer wrong-token-0123456789' });
    expect(res.status).toBe(401);
    expect(isBenchToken(TOKEN, '')).toBe(false);
    expect(isBenchToken(undefined, TOKEN)).toBe(false);
    expect(isBenchToken(TOKEN, TOKEN)).toBe(true);
  });

  it('is a 404 where no bench is registered', async () => {
    resetBenchRuns();
    expect((await request(app()).get('/api/dev/bench/runs').set(bearer)).status).toBe(404);
  });
});

function tool(name: string) {
  const found = opsTools().find((t) => t.name === name);
  if (found === undefined) throw new Error(`no tool ${name}`);
  return found;
}

describe('the bench tools', () => {
  const editor: ToolCaller = {
    kind: 'person_via_model',
    way: 'editor',
    sub: 'auth0|admin',
    client: 'claude_code',
  };

  it('are the editor’s, never a conversation’s', () => {
    for (const name of [
      'bench_start',
      'bench_status',
      'bench_report',
      'bench_compare',
      'bench_cancel',
    ]) {
      expect(tool(name)).toMatchObject({ editorOnly: true, card: false, callers: 'any' });
    }
    expect(tool('bench_start').effect).toBe('act');
    expect(tool('bench_cancel').effect).toBe('act');
  });

  it('start through the runner as `mcp`, with a fresh key when none is given', async () => {
    const answer = (await tool('bench_start').run(editor, { suite: 'design' }, SEES_ALL)) as {
      run: { verdictRule: unknown };
    };
    expect(runs.started[0]).toMatchObject({ suite: 'design', requiredBy: 'mcp' });
    expect(runs.started[0]?.idempotencyKey).toMatch(/^mcp-/);
    // The rule is not a person: answered as `verdictRule`, out of the redaction's `decidedBy`.
    expect(answer.run).not.toHaveProperty('decidedBy');
    expect(answer.run).toHaveProperty('verdictRule', null);
  });

  it('read one run or the newest, and cancel by run id', async () => {
    expect(await tool('bench_status').run(editor, { runId: RUN.id }, SEES_ALL)).toMatchObject({
      run: { id: RUN.id },
    });
    expect(await tool('bench_status').run(editor, {}, SEES_ALL)).toMatchObject({
      runs: [{ id: RUN.id }],
    });
    expect(await tool('bench_cancel').run(editor, { runId: RUN.id }, SEES_ALL)).toMatchObject({
      run: { status: 'cancelled', verdictRule: 'cause:cancelled' },
    });
    await expect(
      tool('bench_report').run(editor, { runId: 'bench-none' }, SEES_ALL),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('answer NOT_FOUND where no bench is registered (production)', async () => {
    resetBenchRuns();
    await expect(tool('bench_status').run(editor, {}, SEES_ALL)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
