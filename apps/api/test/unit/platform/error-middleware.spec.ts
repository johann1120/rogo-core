// failure-logging-and-diagnosis 5.2 — the error middleware logs a 4xx at warn and a 5xx at error,
// with the method, the route as a pattern and the change request the path names; `err` carries
// the HttpError's cause (the domain or internal error it maps), and the response body is what it
// was: the cause never reaches the caller.
import express, { Router } from 'express';
import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { toHttpError } from '../../../src/change-requests/features/errors.js';
import { getLogger } from '../../../src/logger.js';
import { errorMiddleware } from '../../../src/platform/features/middleware/errors.js';
import { CrNotStartableError } from '../../../src/shared/core/domain/errors.js';
import { HttpError } from '../../../src/shared/features/_shared/httpErrors.js';
import { closeLoopbackServers, onLoopback } from '../../_helpers/loopback.js';

const CR_ID = '0b5c1e2a-3d4f-4a6b-8c9d-0e1f2a3b4c5d';

// The CR routes' shape: a router mounted at /api/change-requests with an `:id` param, so the error
// reaches the app-level middleware after Express restored `req.params` and `req.baseUrl`.
function appThrowing(error: unknown) {
  const router = Router();
  router.post('/:id/start', () => {
    throw error;
  });
  const app = express();
  app.use('/api/change-requests', router);
  app.get('/api/plain', () => {
    throw error;
  });
  app.use(errorMiddleware);
  return onLoopback(app);
}

let warn: MockInstance;
let error: MockInstance;

beforeEach(() => {
  // Outside a correlation frame getLogger() is the base logger itself, so the spies see every line.
  warn = vi.spyOn(getLogger(), 'warn');
  error = vi.spyOn(getLogger(), 'error');
});

afterEach(() => {
  warn.mockRestore();
  error.mockRestore();
  closeLoopbackServers();
});

describe('errorMiddleware', () => {
  it('logs a 4xx at warn with method, route pattern, change request and the cause', async () => {
    const domain = new CrNotStartableError(CR_ID, 'running');
    const res = await request(appThrowing(toHttpError(domain))).post(
      `/api/change-requests/${CR_ID}/start?anyway=true`,
    );

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: { code: 'CR_NOT_STARTABLE', message: domain.message, correlationId: 'unknown' },
    });
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    const [fields, message] = warn.mock.calls[0] as [Record<string, unknown>, string];
    expect(message).toBe('request failed');
    expect(fields).toMatchObject({
      status: 409,
      method: 'POST',
      route: '/api/change-requests/:id/start',
      handlerPath: '/:id/start',
      changeRequestId: CR_ID,
    });
    expect((fields['err'] as HttpError).cause).toBe(domain);
  });

  it('logs a 5xx at error, keeps the original as the cause and never shows it to the caller', async () => {
    const internal = new Error('connection terminated: db password=hunter2');
    const res = await request(appThrowing(toHttpError(internal))).post(
      `/api/change-requests/${CR_ID}/start`,
    );

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error', correlationId: 'unknown' },
    });
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
    expect(warn).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    const [fields] = error.mock.calls[0] as [Record<string, unknown>];
    expect(fields).toMatchObject({ status: 500, method: 'POST', changeRequestId: CR_ID });
    expect((fields['err'] as HttpError).cause).toBe(internal);
  });

  it('logs an error that is not an HttpError at error, without a change request off CR routes', async () => {
    const res = await request(appThrowing(new TypeError('x is undefined'))).get('/api/plain');

    expect(res.status).toBe(500);
    expect(res.body.error).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
      correlationId: 'unknown',
    });
    const [fields] = error.mock.calls[0] as [Record<string, unknown>];
    expect(fields).toMatchObject({ status: 500, method: 'GET', route: '/api/plain' });
    expect(fields).not.toHaveProperty('changeRequestId');
  });

  it('keeps the response body of a 4xx with hints and details unchanged', async () => {
    const cause = new Error('underlying refusal');
    const thrown = new HttpError(409, 'STALE', 'moved', { at: 3 }, { retriable: false, cause });
    const res = await request(appThrowing(thrown)).post(`/api/change-requests/${CR_ID}/start`);

    expect(res.body).toEqual({
      error: {
        code: 'STALE',
        message: 'moved',
        correlationId: 'unknown',
        retriable: false,
        details: { at: 3 },
      },
    });
  });
});

describe('HttpError cause', () => {
  it('is the standard Error cause, absent when none is given', () => {
    const cause = new Error('root');
    expect(new HttpError(400, 'BAD_REQUEST', 'm', undefined, { cause }).cause).toBe(cause);
    expect('cause' in new HttpError(400, 'BAD_REQUEST', 'm')).toBe(false);
  });

  it('the 500 fallback of toHttpError keeps the original, a mapped domain error too', () => {
    const internal = new Error('boom');
    const fallback = toHttpError(internal);
    expect(fallback.statusCode).toBe(500);
    expect(fallback.cause).toBe(internal);
    const domain = new CrNotStartableError(CR_ID, 'running');
    expect(toHttpError(domain).cause).toBe(domain);
  });

  it("prints through the logger's err serializer with its cause chain", () => {
    const wrapped = toHttpError(new Error('root cause text'));
    const serialized = pino.stdSerializers.errWithCause(wrapped) as unknown as {
      message: string;
      cause?: { message: string };
    };
    expect(serialized.cause?.message).toBe('root cause text');
  });
});
