// GitHub webhook ingress (Track A — _plans/github-webhook-ingress.md).
// Receives `push` events delivered to Rogo (exposed publicly via Tailscale
// Funnel), so an interactive Claude Code on the web session that pushed its
// work + a verdict file resumes the parked CR.
//
// Flow: verify the delivery → filter to `push` → the repository + pushed ref
// resolve to the CR that recorded that branch → wake the reconciler for that
// CR. The reconciler
// reads git (never the GitHub API), so a duplicate delivery is a no-op and a
// missed one is covered by the timer pass (git-derived done-ness).
//
// The route is mounted in server.ts with `express.raw()` BEFORE the global
// `express.json()` and the auth middleware: the HMAC is over the raw body
// bytes, and GitHub authenticates by signature, not Auth0.

import { createHmac, timingSafeEqual } from 'node:crypto';

import type { Request, Response } from 'express';
import { env } from '../../../env.js';
import { refreshAreasForPush } from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { getLogger } from '../../../logger.js';
import { githubDeployment } from '../../core/customer-releases/github-deployment.js';
import { changeRequestForPush, reconcileChangeRequest } from '../../core/reconcile/index.js';

interface PushPayload {
  ref?: string;
  repository?: { full_name?: string };
}

// Validate a GitHub delivery: X-Hub-Signature-256 = `sha256=` + HMAC-SHA256 of
// the raw body keyed with the shared secret, compared in constant time.
// Spec: https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
export function verifyGithubSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader) return false;
  const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const got = Buffer.from(signatureHeader);
  const want = Buffer.from(expected);
  // timingSafeEqual throws on length mismatch — guard first (length is not secret).
  if (got.length !== want.length) return false;
  return timingSafeEqual(got, want);
}

// Which delivery a rejection was, for the warn line: GitHub's delivery id (it finds the delivery in
// the App's "Recent Deliveries") and the event name. Never the signature header or the secret.
function deliveryFields(req: Request): { delivery: string | null; event: string | null } {
  return {
    delivery: req.header('x-github-delivery') ?? null,
    event: req.header('x-github-event') ?? null,
  };
}

export async function githubWebhookHandler(req: Request, res: Response): Promise<void> {
  const secret = env.GITHUB_WEBHOOK_SECRET;
  // Presence check, not a secret comparison — the actual signature compare uses
  // timingSafeEqual in verifyGithubSignature.
  // eslint-disable-next-line security/detect-possible-timing-attacks
  if (secret === undefined) {
    // Feature off until a secret is configured on both Rogo and the GitHub App.
    getLogger().warn(
      { ...deliveryFields(req), status: 501, reason: 'GITHUB_WEBHOOK_SECRET is not set' },
      'github.webhook.rejected',
    );
    res.status(501).json({ error: { code: 'WEBHOOK_NOT_CONFIGURED' } });
    return;
  }

  // express.raw() leaves the body as a Buffer; fall back for any other parser.
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {}));
  if (!verifyGithubSignature(raw, req.header('x-hub-signature-256'), secret)) {
    getLogger().warn(
      {
        ...deliveryFields(req),
        status: 401,
        reason: 'signature does not match',
        signaturePresent: req.header('x-hub-signature-256') !== undefined,
      },
      'github.webhook.rejected',
    );
    res.status(401).json({ error: { code: 'INVALID_SIGNATURE' } });
    return;
  }

  const event = req.header('x-github-event');
  const delivery = req.header('x-github-delivery') ?? null;
  if (event !== 'push' && event !== 'deployment_status') {
    // Acknowledge but ignore non-push events.
    res.status(204).end();
    return;
  }

  let payload: PushPayload;
  try {
    payload = JSON.parse(raw.toString('utf8')) as PushPayload;
  } catch (error) {
    getLogger().warn(
      { ...deliveryFields(req), status: 400, reason: 'body is not JSON', err: error },
      'github.webhook.rejected',
    );
    res.status(400).json({ error: { code: 'INVALID_JSON' } });
    return;
  }

  if (event === 'deployment_status') {
    await githubDeployment(payload, env.GITHUB_RELEASE_TARGETS);
    res.status(204).end();
    return;
  }
  const ref = payload.ref ?? '';
  // A push to a default branch may change the code map: refresh that
  // repository's functional areas at once rather than at the next interval.
  // Logged, not surfaced, like the reconcile below.
  await refreshAreasForPush(payload.repository?.full_name, ref).catch((error: unknown) => {
    getLogger().warn({ ref, error }, 'github.webhook.areas_refresh_failed');
  });
  const crId = await changeRequestForPush(payload.repository?.full_name, ref);
  getLogger().info(
    { delivery, ref, repo: payload.repository?.full_name, changeRequestId: crId },
    'github.webhook.push',
  );
  if (crId === null) {
    // Not a CR branch — nothing of ours to reconcile.
    res.status(202).json({ received: true, crId: null, reconciled: 0 });
    return;
  }

  // The push is only a wake-up: the reconciler fast-forwards the CR worktree
  // from origin and evaluates every pending step of that CR from what is now
  // committed. Failures are logged, not surfaced — GitHub only needs a timely
  // 2xx, and the timer pass covers anything missed.
  let reconciled = 0;
  try {
    const result = await reconcileChangeRequest(crId, { sync: true });
    reconciled = result.done;
  } catch (error) {
    getLogger().warn({ changeRequestId: crId, err: error }, 'github.webhook.reconcile_failed');
  }
  res.status(202).json({ received: true, crId, reconciled });
}
