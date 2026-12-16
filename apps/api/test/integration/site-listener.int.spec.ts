import { createPrivateKey, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { request as httpsRequest, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';

import path from 'node:path';
import express from 'express';
import { SignJWT } from 'jose';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { SiteCallerResolver } from '../../src/organization/core/identity/site-caller.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { accessIssuer } from '../../src/organization/core/ports/AccessTokens.port.js';
import { getOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import { registerSiteCallers } from '../../src/organization/core/ports/SiteCallers.port.js';
import { CloudflareAccessTokens } from '../../src/organization/infrastructure/cloudflare/CloudflareAccessTokens.js';
import { FileAccessKeys } from '../../src/organization/infrastructure/cloudflare/FileAccessKeys.js';
import {
  SiteError,
  siteErrorMiddleware,
  siteNotFound,
  siteRoute,
} from '../../src/platform/features/middleware/site-errors.js';
import {
  createSiteServer,
  siteListenerTls,
} from '../../src/platform/infrastructure/site/site-listener.js';
import { buildSiteApp } from '../../src/server.js';
import { HttpError } from '../../src/shared/features/_shared/httpErrors.js';
import { onLoopback } from '../_helpers/loopback.js';
import { ACCESS_HEADER } from '../_helpers/site.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

const dir = path.join(import.meta.dirname, '../fixtures/site-tls');
const file = (name: string) => path.join(dir, name);
// eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixture beside the specs.
const pem = (name: string) => readFileSync(file(name));
const config = {
  ROGO_GRANTS: 'stored' as const,
  SITE_PORT: 1,
  SITE_HOST: '127.0.0.1',
  SITE_TLS_CERT_FILE: file('server.crt'),
  SITE_TLS_KEY_FILE: file('server.key'),
  SITE_TLS_CA_FILE: file('ca.crt'),
};

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((resolve) => {
    if (server)
      server.close(() => {
        resolve();
      });
    else resolve();
  });
  server = undefined;
  resetAllPorts();
});

async function listen(): Promise<number> {
  const tls = siteListenerTls(config);
  if (!tls) throw new Error('listener off');
  const started = createSiteServer(tls, buildSiteApp());
  server = started;
  await new Promise<void>((resolve) => started.listen(0, '127.0.0.1', resolve));
  return (started.address() as AddressInfo).port;
}

interface Reply {
  status: number;
  body: unknown;
  correlationId: string | undefined;
}

function call(
  port: number,
  url: string,
  client?: string,
  headers: Record<string, string> = {},
  method = 'GET',
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        host: '127.0.0.1',
        port,
        path: url,
        method,
        headers,
        ca: pem('ca.crt'),
        ...(client && { cert: pem(`${client}.crt`), key: pem(`${client}.key`) }),
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          const id = res.headers['x-correlation-id'];
          resolve({
            status: res.statusCode ?? 0,
            body: text ? (JSON.parse(text) as unknown) : null,
            correlationId: typeof id === 'string' ? id : undefined,
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const notFound = { error: { code: 'NOT_FOUND', message: 'Not found.' } };

describe('the site listener', () => {
  it('uses signed tokens for this site and refuses expired or foreign tokens', async () => {
    const people = new FakePeopleStore();
    const h = buildTestApp(people);
    const site = await h.sites.add({
      customerId: TEST_IDS.customerId,
      name: 'Acme',
      link: 'https://acme.example.com',
      accessTeam: 'acme',
      accessAudience: 'aud-acme',
      certificate: new X509Certificate(pem('site-a.crt')).fingerprint256,
    });
    const email = 'ada@example.com';
    await people.create({ name: 'Ada', identities: [{ provider: 'cloudflare', subject: email }] });
    const keys = file('access.json');
    registerSiteCallers(
      new SiteCallerResolver({
        sites: h.sites,
        people,
        directory: getOrgDirectory(),
        tokens: new CloudflareAccessTokens({ keys: FileAccessKeys(keys) }),
      }),
    );
    const port = await listen();
    const now = Math.floor(Date.now() / 1000);
    for (const [aud, exp, status] of [
      [site.accessAudience, now + 60, 200],
      [site.accessAudience, now - 60, 401],
      ['other', now + 60, 401],
    ] as const) {
      const token = await new SignJWT({ email })
        .setProtectedHeader({ alg: 'RS256', kid: 'local' })
        .setIssuer(accessIssuer(site.accessTeam))
        .setSubject('ada')
        .setIssuedAt(now - 120)
        .setAudience(aud)
        .setExpirationTime(exp)
        .sign(createPrivateKey(pem('site-a.key')));
      const reply = await call(port, '/site/v1/me', 'site-a', { [ACCESS_HEADER]: token });
      expect(reply.status).toBe(status);
    }
  });

  it('answers nothing outside /site/v1', async () => {
    const people = new FakePeopleStore();
    await people.bootstrap(['auth0|operator']);
    buildTestApp(people);
    const port = await listen();
    for (const url of [
      '/',
      '/livez',
      '/health',
      '/api/clients',
      '/api/system-status',
      '/api/people',
      '/api/github/webhook',
      '/socket.io/?EIO=4&transport=polling',
      '/site/v2/me',
      '/site/v1x/me',
      '/api/site/v1/me',
    ]) {
      for (const method of ['GET', 'POST', 'DELETE']) {
        const reply = await call(port, url, 'site-a', {}, method);
        expect(reply.status, `${method} ${url}`).toBe(404);
        expect(reply.body, `${method} ${url}`).toEqual(notFound);
      }
    }
  });

  it('takes the site from the client certificate and refuses a connection without a trusted one', async () => {
    const people = new FakePeopleStore();
    await people.bootstrap(['auth0|operator']);
    const h = buildTestApp(people);
    const fingerprint = new X509Certificate(pem('site-a.crt')).fingerprint256;
    const site = await h.sites.add({
      customerId: TEST_IDS.customerId,
      name: 'Acme',
      link: 'https://acme.example.com',
      accessTeam: 'acme',
      accessAudience: 'aud-acme',
      certificate: fingerprint,
    });
    await people.create({
      name: 'Ada',
      identities: [{ provider: 'cloudflare', subject: 'ada@example.com' }],
    });
    const token = h.siteTokens.sign({
      team: site.accessTeam,
      audience: site.accessAudience,
      email: 'ada@example.com',
    });
    const port = await listen();
    const known = await call(port, '/site/v1/nothing-here', 'site-a', { [ACCESS_HEADER]: token });
    expect(known.status).toBe(404);
    expect(known.body).toEqual(notFound);
    expect(known.correlationId).toMatch(/^corr_/);
    const other = await call(port, '/site/v1/nothing-here', 'site-b', { [ACCESS_HEADER]: token });
    expect(other.status).toBe(401);
    const anonymous = await call(port, '/site/v1/nothing-here', 'site-a');
    expect(anonymous.status).toBe(401);
    await expect(call(port, '/site/v1/nothing-here')).rejects.toThrow();
    await expect(call(port, '/site/v1/nothing-here', 'rogue')).rejects.toThrow();
  });

  it('stays off unless grants are stored and the port and all three keys are named', () => {
    expect(siteListenerTls(config)).toMatchObject({ port: 1, host: '127.0.0.1' });
    expect(siteListenerTls({ ...config, ROGO_GRANTS: 'everyone' })).toBeNull();
    for (const key of [
      'SITE_PORT',
      'SITE_TLS_CERT_FILE',
      'SITE_TLS_KEY_FILE',
      'SITE_TLS_CA_FILE',
    ] as const) {
      expect(siteListenerTls({ ...config, [key]: undefined }), key).toBeNull();
    }
  });
});

function failing(error: unknown) {
  const app = express();
  app.get('/site/v1/fails', () => {
    throw error;
  });
  app.use(siteNotFound);
  app.use(siteErrorMiddleware);
  return request(onLoopback(app)).get('/site/v1/fails');
}

describe('the site error mapping', () => {
  it.each([
    [new HttpError(404, 'NOT_FOUND', 'Work item 123 not found'), 404, 'NOT_FOUND'],
    [new HttpError(403, 'FORBIDDEN', 'cr.process required'), 403, 'NOT_ALLOWED'],
    [new HttpError(401, 'UNAUTHENTICATED', 'jwt expired'), 401, 'NOT_ALLOWED'],
    [new HttpError(400, 'BAD_REQUEST', 'title: too long', { issues: ['x'] }), 400, 'INVALID'],
    [new HttpError(409, 'STALE', 'version 3 expected'), 400, 'INVALID'],
    [new HttpError(422, 'UNPROCESSABLE', 'bad key'), 400, 'INVALID'],
    [new HttpError(429, 'RATE', 'slow down'), 429, 'LIMIT_REACHED'],
    [new HttpError(503, 'UNAVAILABLE', 'postgres at 10.0.0.4 refused'), 503, 'UNAVAILABLE'],
    [new Error('select * from secrets failed'), 503, 'UNAVAILABLE'],
    ['a thrown string', 503, 'UNAVAILABLE'],
  ] as const)('maps %s to one public shape', async (error, status, code) => {
    const reply = await failing(error);
    expect(reply.status).toBe(status);
    const body = reply.body as { error: { code: string; message: string } };
    expect(Object.keys(body)).toEqual(['error']);
    expect(Object.keys(body.error)).toEqual(['code', 'message']);
    expect(body.error.code).toBe(code);
    const text = JSON.stringify(reply.body);
    for (const internal of ['123', 'cr.process', 'jwt', 'title', 'version', 'postgres', 'secrets'])
      expect(text).not.toContain(internal);
    expect(reply.headers['cache-control']).toBe('no-store');
  });

  it('lets an owner say when a limit frees up, and nothing else', async () => {
    const reply = await failing(
      new SiteError('LIMIT_REACHED', 'You have reached today’s limit.', {
        retryAt: '2026-12-17T00:00:00.000Z',
      }),
    );
    expect(reply.status).toBe(429);
    expect(reply.body).toEqual({
      error: {
        code: 'LIMIT_REACHED',
        message: 'You have reached today’s limit.',
        retryAt: '2026-12-17T00:00:00.000Z',
      },
    });
  });

  it('names a route in the log without ids or the query', () => {
    expect(
      siteRoute(
        '/site/v1/products/00000000-0000-4000-8000-000000000003/requests/similar?text=secret+plan',
      ),
    ).toBe('/site/v1/products/:id/requests/similar');
  });
});
