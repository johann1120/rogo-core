import type { RequestHandler } from 'express';
import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { getLogger } from '../../src/logger.js';
import { buildExpressApp } from '../../src/server.js';
import { closeLoopbackServers, onLoopback } from '../_helpers/loopback.js';

const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJwZXJzb24ifQ.c2lnbmF0dXJlLXZhbHVl';
const COOKIE = 'opaque-session-cookie';
const HEALTH = 'opaque-machine-secret';

const refuse: RequestHandler = (_req, res) => {
  res.setHeader('set-cookie', `renewed=${COOKIE}`);
  res.status(401).json({});
};

let write: MockInstance;
let level: string;
let lines: string[];

beforeEach(() => {
  lines = [];
  level = getLogger().level;
  getLogger().level = 'info';
  const stream = (getLogger() as unknown as Record<symbol, { write: (line: string) => void }>)[
    pino.symbols.streamSym
  ];
  if (stream === undefined) throw new Error('the logger has no stream');
  write = vi.spyOn(stream, 'write').mockImplementation((line) => {
    lines.push(line);
  });
});

afterEach(() => {
  write.mockRestore();
  getLogger().level = level;
  closeLoopbackServers();
});

describe('the api request log', () => {
  it('names the request and never carries a credential', async () => {
    await request(onLoopback(buildExpressApp({ authMiddleware: refuse })))
      .get(`/api/work-items?q=kiosk&token=${JWT}`)
      .set('authorization', `Bearer ${JWT}`)
      .set('cookie', `__session__0=${COOKIE}`)
      .set('x-health-token', HEALTH)
      .set('user-agent', 'spec');

    const entry = lines
      .map((line) => JSON.parse(line) as { req?: unknown; res?: unknown })
      .find((line) => line.req !== undefined);

    expect(entry).toMatchObject({
      req: {
        method: 'GET',
        url: '/api/work-items?q=kiosk&token=[REDACTED]',
        headers: { 'user-agent': 'spec' },
      },
      res: { statusCode: 401 },
    });
    for (const secret of [JWT, COOKIE, HEALTH]) expect(lines.join('\n')).not.toContain(secret);
  });
});
