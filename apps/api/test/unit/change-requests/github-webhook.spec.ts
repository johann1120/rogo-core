import { createHmac } from 'node:crypto';

import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import {
  githubWebhookHandler,
  verifyGithubSignature,
} from '../../../src/change-requests/features/github/github-webhook.js';
import { env } from '../../../src/env.js';
import { getLogger } from '../../../src/logger.js';
import { closeLoopbackServers, onLoopback } from '../../_helpers/loopback.js';

const SECRET = 'topsecret-webhook-key';
const sign = (body: Buffer, secret = SECRET): string =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

describe('verifyGithubSignature', () => {
  const body = Buffer.from('{"ref":"refs/heads/feature/cr-x"}');

  it('accepts a correct signature', () => {
    expect(verifyGithubSignature(body, sign(body), SECRET)).toBe(true);
  });

  it('rejects a signature made with the wrong secret', () => {
    expect(verifyGithubSignature(body, sign(body, 'wrong'), SECRET)).toBe(false);
  });

  it('rejects when the body was tampered after signing', () => {
    const sig = sign(body);
    expect(verifyGithubSignature(Buffer.from('{"ref":"tampered"}'), sig, SECRET)).toBe(false);
  });

  it('rejects a missing signature header', () => {
    expect(verifyGithubSignature(body, undefined, SECRET)).toBe(false);
  });

  it('rejects a malformed (wrong-length) signature without throwing', () => {
    expect(verifyGithubSignature(body, 'sha256=abc', SECRET)).toBe(false);
  });
});

function webhookApp() {
  const app = express();
  app.post('/hook', express.raw({ type: '*/*' }), githubWebhookHandler);
  return onLoopback(app);
}

// failure-logging-and-diagnosis 5.3 — a rejected delivery is logged at warn with GitHub's delivery
// id and event name, so the delivery can be found in the App's "Recent Deliveries"; the signature
// and the secret never reach the log.
describe('githubWebhookHandler rejections', () => {
  const DELIVERY = '72d3162e-cc78-11e3-81ab-4c9367dc0958';
  const original = env.GITHUB_WEBHOOK_SECRET;
  let warn: MockInstance;

  const setSecret = (value: string | undefined) => {
    (env as { GITHUB_WEBHOOK_SECRET?: string | undefined }).GITHUB_WEBHOOK_SECRET = value;
  };
  const loggedLines = () => warn.mock.calls.map((call) => JSON.stringify(call));

  beforeEach(() => {
    warn = vi.spyOn(getLogger(), 'warn');
  });

  afterEach(() => {
    warn.mockRestore();
    setSecret(original);
    closeLoopbackServers();
  });

  it('logs the 501 of an unconfigured webhook with the delivery id', async () => {
    setSecret(undefined);
    const res = await request(webhookApp())
      .post('/hook')
      .set('x-github-delivery', DELIVERY)
      .set('x-github-event', 'push')
      .send('{}');
    expect(res.status).toBe(501);
    expect(res.body).toEqual({ error: { code: 'WEBHOOK_NOT_CONFIGURED' } });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ delivery: DELIVERY, event: 'push', status: 501 }),
      'github.webhook.rejected',
    );
  });

  it('logs the 401 of a bad signature with the delivery id, never the signature or the secret', async () => {
    setSecret(SECRET);
    const body = Buffer.from('{"ref":"refs/heads/main"}');
    const badSignature = sign(body, 'not-the-secret');
    const res = await request(webhookApp())
      .post('/hook')
      .set('content-type', 'application/json')
      .set('x-github-delivery', DELIVERY)
      .set('x-github-event', 'push')
      .set('x-hub-signature-256', badSignature)
      .send(body.toString('utf8'));
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: { code: 'INVALID_SIGNATURE' } });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        delivery: DELIVERY,
        event: 'push',
        status: 401,
        signaturePresent: true,
      }),
      'github.webhook.rejected',
    );
    for (const line of loggedLines()) {
      expect(line).not.toContain(badSignature);
      expect(line).not.toContain(SECRET);
    }
  });

  it('logs the 400 of a body that is not JSON with the delivery id and the parse error', async () => {
    setSecret(SECRET);
    const body = Buffer.from('not json');
    const res = await request(webhookApp())
      .post('/hook')
      .set('content-type', 'text/plain')
      .set('x-github-delivery', DELIVERY)
      .set('x-github-event', 'push')
      .set('x-hub-signature-256', sign(body))
      .send(body.toString('utf8'));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { code: 'INVALID_JSON' } });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        delivery: DELIVERY,
        event: 'push',
        status: 400,
        err: expect.any(SyntaxError),
      }),
      'github.webhook.rejected',
    );
    for (const line of loggedLines()) expect(line).not.toContain(sign(body));
  });
});
