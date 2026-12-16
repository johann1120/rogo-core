// A request's ids on every line it causes (run-logging-and-error-handling 0.3): after auth the
// caller joins the frame as `actor`; a change request's path adds `changeRequestId`, and an
// unrelated `:id` path — or a CR path segment that is not an id — adds none.
import express, { type RequestHandler, Router } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import type { RunIds } from '../../../src/logger.js';
import { correlationIdMiddleware } from '../../../src/platform/features/middleware/correlationId.js';
import {
  actorFrameMiddleware,
  subjectFrame,
} from '../../../src/platform/features/middleware/run-frame.js';
import { currentRunIds } from '../../../src/run-context.js';
import { closeLoopbackServers, onLoopback } from '../../_helpers/loopback.js';

const CR = '0b9f4f3e-6a4e-4c41-9d1c-6f8e2b3a1c55';
const OTHER = '7c2d1e0f-1111-4222-8333-444455556666';

const setActor: RequestHandler = (req, _res, next) => {
  (req as unknown as { actor: unknown }).actor = { kind: 'person', sub: 'auth0|person-1' };
  next();
};

// What a service called by the route would see: the frame's ids.
async function idsSeenAt(path: string): Promise<Record<string, unknown>> {
  const api = Router();
  api.use('/change-requests/:id', subjectFrame('changeRequestId'));
  api.use('/work-items/:id', subjectFrame('workItemId'));
  const service = async (): Promise<RunIds> => {
    await Promise.resolve();
    return currentRunIds();
  };
  api.get('/change-requests/:id', async (_req, res) => {
    res.json(await service());
  });
  api.get('/change-requests/agent-interface/:tool', async (_req, res) => {
    res.json(await service());
  });
  api.get('/systems/:id', async (_req, res) => {
    res.json(await service());
  });
  api.get('/work-items/:id', async (_req, res) => {
    res.json(await service());
  });
  const app = express();
  app.use(correlationIdMiddleware, setActor, actorFrameMiddleware);
  app.use('/api', api);
  const response = await request(onLoopback(app)).get(path).expect(200);
  return response.body as Record<string, unknown>;
}

afterEach(() => {
  closeLoopbackServers();
});

describe('the request frame', () => {
  it("carries the CR's id and the actor under a change request's route", async () => {
    const ids = await idsSeenAt(`/api/change-requests/${CR}`);
    expect(ids).toMatchObject({ changeRequestId: CR, actor: 'auth0|person-1' });
    expect(ids['correlationId']).toEqual(expect.stringMatching(/^corr_/));
  });

  it('carries no changeRequestId under an unrelated :id route', async () => {
    const ids = await idsSeenAt(`/api/systems/${OTHER}`);
    expect(ids).not.toHaveProperty('changeRequestId');
    expect(ids['actor']).toBe('auth0|person-1');
  });

  it('opens no CR frame for a path segment that is not an id', async () => {
    const ids = await idsSeenAt('/api/change-requests/agent-interface/explain_cr');
    expect(ids).not.toHaveProperty('changeRequestId');
  });

  it("names a work item's id as workItemId", async () => {
    const ids = await idsSeenAt(`/api/work-items/${OTHER}`);
    expect(ids).toMatchObject({ workItemId: OTHER });
    expect(ids).not.toHaveProperty('changeRequestId');
  });
});
