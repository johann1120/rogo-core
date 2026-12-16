// CLI checker for the GitHub App webhook used by manual testing against
// rogo-mvp-test. Mints an App JWT from the configured App credentials and asks
// GitHub directly whether the app-level webhook is wired correctly — so the
// manual-test-ready command can give a real ✅/❌ instead of "go check it
// yourself".
//
//   - GET /app                  → is `push` in the subscribed events?
//   - GET /app/hook/config      → does the delivery URL match the Funnel URL?
//   - GET /app/hook/deliveries  → did recent deliveries return 2xx? A 204 means
//     Rogo accepted a *signed* delivery, which also proves the shared webhook
//     secret matches (Rogo returns 401 on a bad signature). So a recent 204 is
//     end-to-end proof, not just config inspection.
//
// Prints a JSON verdict on stdout, and the same verdict as one plain line
// (`webhook: <reason>`) on stderr. Exits non-zero unless the webhook is wired
// (a correctly-configured webhook with no traffic yet still exits 0).
//
// `--redeliver`: when the last delivery failed, ask GitHub to deliver it again
// once and judge the redelivery instead. A deploy passes it — a delivery that
// failed while the deploy had the api down is a 502 that says nothing about the
// App. A duplicate push is a no-op in the handler (github-webhook.ts).
//
//   docker compose exec -T -e NODE_OPTIONS= api pnpm --filter @rogo/api exec \
//     tsx scripts/check-github-webhook.ts --expect-url https://<funnel>/api/github/webhook [--redeliver]

import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { createAppAuth } from '@octokit/auth-app';
import { Octokit } from '@octokit/rest';

import { env } from '../src/env.js';

interface Delivery {
  id: number;
  event: string;
  status: string;
  status_code: number;
  delivered_at: string;
}

interface Facts {
  hookUrl: string | null;
  urlMatches: boolean | null;
  pushSubscribed: boolean;
  recentOk: boolean | null;
}

function parse(): { expectUrl: string | undefined; redeliver: boolean } {
  const { values } = parseArgs({
    options: { 'expect-url': { type: 'string' }, redeliver: { type: 'boolean' } },
  });
  return { expectUrl: values['expect-url'], redeliver: values.redeliver === true };
}

function is404(error: unknown): boolean {
  return (error as { status?: number }).status === 404;
}

// GitHub returns webhook delivery ids as BigInt, which JSON.stringify can't
// serialize — render them as strings.
function bigintSafe(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

function emit(payload: Record<string, unknown>): void {
  console.log(JSON.stringify(payload, bigintSafe, 2));
}

async function fetchHookUrl(octokit: Octokit): Promise<string | null> {
  try {
    const cfg = await octokit.request('GET /app/hook/config');
    return (cfg.data as { url?: string }).url ?? null;
  } catch (error) {
    if (is404(error)) return null;
    throw error;
  }
}

async function fetchRecentDeliveries(octokit: Octokit): Promise<Delivery[]> {
  try {
    const dels = await octokit.request('GET /app/hook/deliveries', { per_page: 10 });
    return (dels.data as Delivery[]).map((d) => ({
      id: d.id,
      event: d.event,
      status: d.status,
      status_code: d.status_code,
      delivered_at: d.delivered_at,
    }));
  } catch (error) {
    if (is404(error)) return [];
    throw error;
  }
}

const REDELIVERY_WAIT_MS = 30_000;
const REDELIVERY_POLL_MS = 2000;

// Redeliver a failed delivery and wait for GitHub to list the attempt — a new
// delivery above the failed one. Answers the deliveries as they then stand;
// still topped by the failed one if the attempt never showed.
async function redeliver(octokit: Octokit, failed: Delivery): Promise<Delivery[]> {
  await octokit.request('POST /app/hook/deliveries/{delivery_id}/attempts', {
    delivery_id: failed.id,
  });
  const deadline = Date.now() + REDELIVERY_WAIT_MS;
  let deliveries = await fetchRecentDeliveries(octokit);
  while (deliveries[0]?.id === failed.id && Date.now() < deadline) {
    await sleep(REDELIVERY_POLL_MS);
    deliveries = await fetchRecentDeliveries(octokit);
  }
  return deliveries;
}

function deliveryOk(delivery: Delivery | null): boolean | null {
  if (delivery === null) return null;
  return delivery.status_code >= 200 && delivery.status_code < 300;
}

function computeVerdict(facts: Facts): string {
  if (facts.hookUrl === null) return 'NO_WEBHOOK';
  if (facts.urlMatches === false) return 'URL_MISMATCH';
  if (!facts.pushSubscribed) return 'PUSH_NOT_SUBSCRIBED';
  if (facts.recentOk === false) return 'LAST_DELIVERY_FAILED';
  if (facts.recentOk === null) return 'CONFIGURED_NO_DELIVERIES';
  return 'OK';
}

function when(deliveredAt: string): string {
  return `${deliveredAt.slice(0, 19).replace('T', ' ')} UTC`;
}

// What went wrong with a failed delivery, in words. GitHub reports a delivery
// it gave up on as a 500 with its own client error in `status`; the timeout is
// the common one and its raw text is a screen wide.
function deliveryFailure(delivery: Delivery): string {
  if (/deadline exceeded|timeout/i.test(delivery.status)) {
    return 'timed out — nothing answered within 10 s, so the request never got a reply';
  }
  if (delivery.status_code === 401) {
    return '401 — Rogo rejected the signature, so the App and Rogo hold different webhook secrets';
  }
  return `${String(delivery.status_code)} — ${delivery.status.slice(0, 160)}`;
}

// One line a person reads at the end of a deploy: what is wrong and what makes
// it pass. The JSON beside it is for tools.
function describe(
  verdict: string,
  facts: Facts,
  expectUrl: string | undefined,
  last: Delivery | null,
): string {
  const hookUrl = facts.hookUrl ?? '(none)';
  if (verdict === 'NO_WEBHOOK') return 'the GitHub App has no webhook configured';
  if (verdict === 'URL_MISMATCH') {
    return `the GitHub App's webhook points at ${hookUrl}, not ${expectUrl ?? '(none)'}`;
  }
  if (verdict === 'PUSH_NOT_SUBSCRIBED') return 'the GitHub App is not subscribed to push events';
  if (verdict === 'CONFIGURED_NO_DELIVERIES') {
    return `the App points at ${hookUrl} and gets push; nothing delivered yet`;
  }
  if (last === null) {
    return verdict === 'OK' ? `GitHub reaches ${hookUrl}` : 'the last delivery failed';
  }
  if (verdict === 'LAST_DELIVERY_FAILED') {
    return (
      `GitHub's last delivery (${last.event}, ${when(last.delivered_at)}) failed: ${deliveryFailure(last)}. ` +
      "This passes once a newer delivery succeeds — the next push, or Redeliver it in the App's settings → Advanced"
    );
  }
  return `GitHub reaches ${hookUrl} — last delivery ${String(last.status_code)}, ${when(last.delivered_at)}`;
}

async function main(): Promise<void> {
  const { expectUrl, redeliver: mayRedeliver } = parse();

  if (env.GITHUB_APP_ID === undefined || env.GITHUB_APP_PRIVATE_KEY === undefined) {
    const reason = 'GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY are not set in this environment';
    emit({ verdict: 'NOT_CONFIGURED', reason });
    console.error(`webhook: ${reason}`);
    process.exit(1);
  }

  const auth = createAppAuth({
    appId: env.GITHUB_APP_ID,
    privateKey: env.GITHUB_APP_PRIVATE_KEY,
  });
  const { token } = await auth({ type: 'app' });
  const octokit = new Octokit({ auth: token });

  const app = await octokit.request('GET /app');
  const events = (app.data as { events?: string[] }).events ?? [];
  const pushSubscribed = events.includes('push');

  const hookUrl = await fetchHookUrl(octokit);
  const urlMatches = expectUrl === undefined ? null : hookUrl === expectUrl;

  let recentDeliveries = await fetchRecentDeliveries(octokit);
  const first = recentDeliveries[0] ?? null;
  let redelivered: Delivery | null = null;
  if (mayRedeliver && first !== null && deliveryOk(first) === false) {
    console.error(
      `webhook: last delivery (${when(first.delivered_at)}) failed with ${String(first.status_code)} — redelivering it once`,
    );
    recentDeliveries = await redeliver(octokit, first);
    redelivered = first;
  }
  const lastDelivery = recentDeliveries[0] ?? null;
  const recentOk = deliveryOk(lastDelivery);

  const facts = { hookUrl, urlMatches, pushSubscribed, recentOk };
  const verdict = computeVerdict(facts);
  const reason = describe(verdict, facts, expectUrl, lastDelivery);

  emit({
    verdict,
    reason,
    hookUrl,
    expectedUrl: expectUrl ?? null,
    urlMatches,
    pushSubscribed,
    events,
    lastDelivery,
    redelivered,
    recentDeliveries,
  });

  // The reason again on stderr, as the one line a deploy shows: stdout stays
  // pure JSON for whatever parses it.
  console.error(`webhook: ${reason}`);

  // A wired webhook with no traffic yet is still a pass; everything else fails.
  process.exit(verdict === 'OK' || verdict === 'CONFIGURED_NO_DELIVERIES' ? 0 : 1);
}

await main();
