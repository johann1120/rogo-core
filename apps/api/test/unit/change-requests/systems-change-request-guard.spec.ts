// The system guard for a route keyed by a change request, and the bypass stack's way of acting
// as a system (_plans/cr-retro/detailed-design.md §5.2, step 0.6). A System asks about a CR's run
// at `/runs/:crId/questions` (_plans/cr-retro/run-analysis-service.md, 8.1): the CR's customer,
// the system's and the one the body names must all be the same.

import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ChangeRequestGateway,
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { changeRequestSubjectResolvers } from '../../../src/change-requests/core/subject-customers.js';
import {
  type IOrgDirectory,
  registerOrgDirectory,
  resetOrgDirectory,
} from '../../../src/organization/core/ports/OrgDirectory.port.js';
import {
  registerSubjectResolvers,
  resetSubjectCustomers,
} from '../../../src/platform/core/ports/SubjectCustomers.port.js';
import { authBypassMiddleware } from '../../../src/platform/features/middleware/authBypass.js';
import { allowsSystems } from '../../../src/platform/features/middleware/systems.js';
import type { Actor } from '../../../src/shared/core/domain/actor.js';
import { closeLoopbackServers, onLoopback } from '../../_helpers/loopback.js';

const MINE = 'cust-mine';
const THEIRS = 'cust-theirs';

const SYSTEM: Actor = {
  kind: 'system',
  systemId: 'sys-1',
  name: 'Postmortems',
  customerId: MINE,
};

function appAs(actor: Actor) {
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as unknown as { actor: Actor }).actor = actor;
    next();
  });
  app.post(
    '/runs/:crId/questions',
    allowsSystems({ changeRequest: (req) => req.params['crId'] as string }),
    (_req: Request, res: Response) => {
      res.status(201).json({ ok: true });
    },
  );
  // Express recognises an error handler by its four arguments.
  app.use(
    (
      error: { statusCode?: number; code?: string },
      _req: Request,
      res: Response,
      _n: NextFunction,
    ) => {
      res.status(error.statusCode ?? 500).json({ code: error.code });
    },
  );
  // Bound to 127.0.0.1 before supertest sees it (test/_helpers/loopback.ts).
  return onLoopback(app);
}

beforeEach(() => {
  // The CR's customer is read through `SubjectCustomers` (12-authorize-by-permissions, B2), over
  // the gateway and the org directory registered here.
  registerSubjectResolvers(changeRequestSubjectResolvers());
  registerChangeRequestGateway({
    summaries: vi.fn((ids: string[]) =>
      Promise.resolve(
        ids
          .filter((id) => id === 'cr-mine' || id === 'cr-theirs')
          .map((id) => ({ id, repositoryId: id === 'cr-mine' ? 'repo-mine' : 'repo-theirs' })),
      ),
    ),
  } as unknown as ChangeRequestGateway);
  registerOrgDirectory({
    placeOf: vi.fn((_kind: string, repositoryId: string) =>
      Promise.resolve({ customerId: repositoryId === 'repo-mine' ? MINE : THEIRS }),
    ),
  } as unknown as IOrgDirectory);
});

afterEach(() => {
  resetChangeRequestGateway();
  resetOrgDirectory();
  resetSubjectCustomers();
  closeLoopbackServers();
});

function post(actor: Actor, crId: string, body: Record<string, unknown>) {
  return request(appAs(actor)).post(`/runs/${crId}/questions`).send(body);
}

function subjectFor(headers: Record<string, string>) {
  const app = express();
  app.use(authBypassMiddleware);
  app.get('/', (req: Request, res: Response) => {
    res.json((req as unknown as { auth: unknown }).auth);
  });
  return request(onLoopback(app)).get('/').set(headers);
}

describe('allowsSystems({ changeRequest })', () => {
  it("lets a system post on its own customer's change request", async () => {
    expect((await post(SYSTEM, 'cr-mine', { customerId: MINE })).status).toBe(201);
  });

  it("refuses a change request of another customer, even naming the system's customer", async () => {
    const res = await post(SYSTEM, 'cr-theirs', { customerId: MINE });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('OUTSIDE_CUSTOMER');
  });

  it('refuses a body that names no customer, or another one', async () => {
    expect((await post(SYSTEM, 'cr-mine', {})).body.code).toBe('OUTSIDE_CUSTOMER');
    expect((await post(SYSTEM, 'cr-mine', { customerId: THEIRS })).body.code).toBe(
      'OUTSIDE_CUSTOMER',
    );
  });

  it('refuses a change request that does not exist like one of another customer', async () => {
    expect((await post(SYSTEM, 'cr-gone', { customerId: MINE })).body.code).toBe(
      'OUTSIDE_CUSTOMER',
    );
  });

  it('lets a person through untouched', async () => {
    const res = await post({ kind: 'person', sub: 'ops@example.com' }, 'cr-theirs', {});
    expect(res.status).toBe(201);
  });
});

describe('authBypassMiddleware — x-rogo-dev-system', () => {
  it('makes the request the named client’s machine token', async () => {
    const res = await subjectFor({ 'x-rogo-dev-system': 'postmortems-shyfox-dev' });
    expect(res.body).toEqual({ sub: 'postmortems-shyfox-dev@clients' });
  });

  it('ignores a value that is not a client id', async () => {
    const res = await subjectFor({ 'x-rogo-dev-system': 'a b@clients' });
    expect(res.body).toEqual({ sub: 'dev-bypass-user' });
  });
});
