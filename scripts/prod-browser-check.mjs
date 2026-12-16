// Signed-in browser check for a deployed box (production-deploy.md Phase 3).
//
// scripts/prod-smoke.sh ends where a login begins: it proves the origin serves
// and that Auth0 is correctly parameterised, and nothing about whether a person
// can actually get in and use the app. This is the other half — a real browser,
// a real session, the two pages that matter:
//
//   /change-requests      the list, behind the (authed) layout
//   /change-requests?new  New request over the list, which reads the tenant
//                         and its projects server-side. The page that used to
//                         be here, /change-requests/new, broke under dc3879c
//                         (opaque access tokens) while every server-side check
//                         stayed green; the authed layout still hands every
//                         page's token to the browser.
//
// After the first-CR card check, six read-only page-height visits measure the
// shell at 1440x900; intentional floors and long flow content are named skips.
// Unexpected overflow or a render failure gets a page-height screenshot.
// /model-uses also checks the hidden intro, help, dismissal and focus return,
// saving model-uses-help.png and named model uses help: failures.
//
// and the live channel those pages depend on:
//
//   the Socket.io websocket  opened by NotificationBell in the authed layout,
//                            so every authed page raises one. Nothing else in
//                            the deploy pipeline opens a socket, which is how
//                            a verifier that rejected EVERY handshake shipped
//                            to production green (socket-auth-in-production.md).
//
// Not Playwright MCP: that server enforces its own --allowed-origins allowlist
// read once at start-up, so a freshly-added prod origin needs a session restart.
// Driving Playwright directly has no such constraint and can run from CI.
//
// AUTH — two ways in, and the script tells you which one it used:
//
//   1. A persistent browser profile (.deploy/browser-profile/<target>,
//      gitignored). Sign in once, in the window this opens; every later run is
//      unattended until Auth0 expires the session.
//   2. Credentials for a dedicated smoke user, from the file SMOKE_ENV_FILE
//      names (the box's secrets.env): SMOKE_EMAIL / SMOKE_PASSWORD. With
//      these the run never needs a human, including the first one and including
//      CI. This is the durable setup — create one user in the tenant for it.
//
// Usage:  PUBLIC_URL=… PROFILE_DIR=… [HEADLESS=1] node scripts/prod-browser-check.mjs
//         pnpm prod:browser-check -- --target mac01

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function required(name) {
  // `name` is a literal at every call site below — this is a lookup of our own
  // constants, not of anything a caller supplies.
  // eslint-disable-next-line security/detect-object-injection
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

const PUBLIC_URL = required('PUBLIC_URL').replace(/\/$/, '');
const PROFILE_DIR = required('PROFILE_DIR');
const SHOT_DIR = process.env['SHOT_DIR'] ?? path.join(REPO_ROOT, '.deploy', 'browser-check');
// Headed by default ON PURPOSE: the fallback when there are no smoke
// credentials is a human signing in, and that needs a window they can see.
const HEADLESS = process.env['HEADLESS'] === '1';
// How long to wait for that human. Zero when credentials exist — nothing to
// wait for — and zero in headless mode, where no one could act anyway.
const LOGIN_WAIT_MS = Number(process.env['LOGIN_WAIT_MS'] ?? 180_000);

// Credentials are optional and read from a file the deploy target owns, never
// from the ambient environment: an unset variable must fail loudly rather than
// silently pick up whatever happens to be exported.
function readSmokeCredentials() {
  const file = process.env['SMOKE_ENV_FILE'];
  // The paths this operator tool reads and writes are named by the operator
  // running it (SMOKE_ENV_FILE, PROFILE_DIR, SHOT_DIR), never by anything
  // remote — the fs rules below are guarding against a caller that does not
  // exist here.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  if (file === undefined || !existsSync(file)) return null;
  const vars = {};
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    // The key is whatever the regex above matched: A-Z and underscore only.
    // A value may be quoted — secrets.env quotes one whose text holds a `$`,
    // or a shell sourcing it would expand that — and the quotes are not part of it.
    if (match) vars[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  if (!vars['SMOKE_EMAIL'] || !vars['SMOKE_PASSWORD']) return null;
  return { email: vars['SMOKE_EMAIL'], password: vars['SMOKE_PASSWORD'] };
}

const results = [];
function ok(what) {
  results.push({ ok: true, what });
  console.log(`  ok    ${what}`);
}
function fail(what) {
  results.push({ ok: false, what });
  console.error(`  FAIL  ${what}`);
}

// "There was no session to use", as distinct from "the app is broken". The
// two exit the same way and must not read the same way.
const UNAUTHENTICATED = 'rogo:unauthenticated';

// Auth0's Universal Login is the only page here we do not own, so identify it
// by host rather than by any markup that is theirs to change.
function onAuth0(page) {
  return new URL(page.url()).hostname.endsWith('.auth0.com');
}

async function signIn(page, creds) {
  await page.fill('input[name="username"], input[name="email"], input[type="email"]', creds.email);
  await page.fill('input[name="password"], input[type="password"]', creds.password);
  await page.click('button[type="submit"], button[name="action"]');
  await page.waitForURL((url) => !url.hostname.endsWith('.auth0.com'), { timeout: 60_000 });
}

// Get past Auth0 by whichever route this run has, and come back to the page
// the check is actually about. Its own function because the three routes
// (credentials, a human at the window, neither) are the only branching in this
// script and they do not belong inside the page assertions.
async function ensureSignedIn(page, creds) {
  if (!onAuth0(page)) {
    ok('already signed in (profile session still valid)');
    return;
  }
  if (creds) {
    await signIn(page, creds);
    ok('signed in with smoke credentials');
  } else if (!HEADLESS && LOGIN_WAIT_MS > 0) {
    console.log(
      `\n  → Sign in in the browser window that just opened (waiting up to ${Math.round(LOGIN_WAIT_MS / 1000)}s).`,
    );
    console.log('    This is a one-time cost: the profile keeps the session for later runs.\n');
    await page.waitForURL((url) => !url.hostname.endsWith('.auth0.com'), {
      timeout: LOGIN_WAIT_MS,
    });
    ok('signed in interactively; profile now holds the session');
  } else {
    // Not a defect in the deploy — there is simply no session to use. Say
    // that, and how to stop it happening again, instead of a timeout stack
    // trace that reads like the app is broken.
    fail('no session in the profile and no smoke credentials — cannot sign in');
    console.error('        once:    pnpm prod:browser-check   (opens a window; sign in there)');
    console.error(
      '        forever: SMOKE_EMAIL + SMOKE_PASSWORD in the file SMOKE_ENV_FILE names (secrets.env on the box)',
    );
    // Thrown, not exited: the browser context is owned by main()'s finally,
    // and a process.exit() here would leak it. The marker keeps the catch
    // from reporting this a second time — it is already fully explained, and
    // it exits 2 rather than 1 so `deploy` can tell "nothing to sign in with"
    // apart from "the signed-in pages are broken".
    throw new Error(UNAUTHENTICATED);
  }
  // Auth0 returns to whatever it was interrupting; make sure that is here.
  if (!page.url().startsWith(`${PUBLIC_URL}/change-requests`)) {
    await page.goto(`${PUBLIC_URL}/change-requests`, { waitUntil: 'domcontentloaded' });
  }
}

// How long to wait for the socket.io websocket after the authed layout renders,
// and then for its verdict frame. Covers a handshake round trip to Auth0's JWKS
// on the api's first verification after a restart.
const SOCKET_TIMEOUT_MS = Number(process.env['SOCKET_TIMEOUT_MS'] ?? 30_000);

// Assert on the WEBSOCKET, not on any in-page notion of "connected": the page's
// socket is a module singleton (apps/web/src/shared/lib/socketClient.ts) that
// page.evaluate cannot reach without changing the app, and socket.io can fall
// back to polling without saying so. page.on('websocket') needs no app change.
//
// Two things about this are measured, not assumed, because both produced a
// FALSE GREEN against a deliberately broken verifier (socket-auth-in-production.md):
//
// 1. Match the socket.io URL. In dev, Next's HMR channel opens FIRST and never
//    closes, so "the first websocket, and did it survive" answers about Turbopack
//    rather than about Rogo. Only /socket.io/ is ours.
// 2. Read the socket.io PACKET TYPE, not merely "a frame arrived". A rejected
//    handshake is itself delivered over the websocket, as
//    `44{"message":"unauthorized"}` — engine.io MESSAGE + socket.io CONNECT_ERROR.
//    Anything that accepts a leading '4' therefore passes on the rejection it is
//    meant to catch.
//
// The verdict frames, as captured against the real app:
//   accepted → `40{"sid":"…"}`            socket.io CONNECT
//   rejected → `44{"message":"unauthorized"}`  socket.io CONNECT_ERROR, then close
const SOCKETIO_CONNECT = '40';
const SOCKETIO_CONNECT_ERROR = '44';

function watchForSocket(page) {
  let resolveVerdict;
  const verdict = new Promise((resolve) => {
    resolveVerdict = resolve;
  });

  page.on('websocket', (ws) => {
    if (!ws.url().includes('/socket.io/')) return; // Next's HMR channel, not ours.
    ws.on('framereceived', (frame) => {
      const payload = String(frame.payload);
      if (payload.startsWith(SOCKETIO_CONNECT)) resolveVerdict({ ok: true });
      else if (payload.startsWith(SOCKETIO_CONNECT_ERROR)) {
        resolveVerdict({ ok: false, reason: payload.slice(0, 120) });
      }
    });
    ws.on('close', () => resolveVerdict({ ok: false, reason: 'closed without connecting' }));
  });

  return async function assertSocket() {
    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), SOCKET_TIMEOUT_MS));
    const result = await Promise.race([verdict, timeout]);

    if (result === null) {
      fail(
        `no socket.io websocket reached a verdict in ${SOCKET_TIMEOUT_MS}ms — live updates are dead`,
      );
      return;
    }
    if (!result.ok) {
      fail(
        `socket.io handshake refused (${result.reason}) — live updates are dead; check \`pnpm prod:logs grep socket.auth\` for socket.auth.failed`,
      );
      return;
    }
    ok('socket connected — live updates work');
  };
}

// The list page and the authed layout around it.
async function checkRequestsPage(page) {
  await page.waitForSelector('h1:has-text("Requests")', { timeout: 30_000 });
  ok('GET /change-requests rendered the Requests page');
  // The admin pages (Org, Activities, Agents, …) sit under one Admin link since 6971b79a.
  for (const link of ['Requests', 'Work Items', 'Admin']) {
    const count = await page.locator(`header nav a:has-text("${link}")`).count();
    if (count > 0) ok(`nav has ${link}`);
    else fail(`nav is missing ${link} — the authed layout did not render`);
  }
  await page.screenshot({ path: path.join(SHOT_DIR, 'change-requests.png'), fullPage: true });
}

// Read the full tree before searching: customer rows own the product rows
// below them, and a group heading is the client keyword at access all.
async function tenantProductRows(listbox) {
  const rows = await listbox.getByRole('option').evaluateAll((options) =>
    options.map((option) => {
      const headingId = option.closest('[role="group"]')?.getAttribute('aria-labelledby');
      return {
        name: option.getAttribute('aria-label') ?? '',
        text: option.textContent ?? '',
        client: headingId
          ? (document.querySelector(`#${CSS.escape(headingId)}`)?.textContent ?? '')
          : '',
      };
    }),
  );
  const products = [];
  let customer = '';
  for (const row of rows) {
    if (row.text.endsWith('Customer')) customer = row.name;
    else if (row.text.endsWith('Product')) {
      const suffix = `, ${customer}`;
      const label = row.name.endsWith(suffix) ? row.name.slice(0, -suffix.length) : '';
      products.push({ ...row, customer, label });
    }
  }
  return products;
}

async function checkTenantSwitcher(page) {
  const trigger = page.locator('header').getByRole('button', { name: /^Customer: / });
  if ((await trigger.count()) === 0) {
    ok('tenant switcher: no product rows to check');
    return;
  }

  const listbox = page.getByRole('listbox');
  try {
    await trigger.click();
    await listbox.waitFor();
    const products = await tenantProductRows(listbox);
    if (products.length === 0) {
      ok('tenant switcher: no product rows to check');
      return;
    }

    let drawnNamesOk = true;
    for (const product of products) {
      if (product.text !== `${product.label}Product`) {
        fail(`tenant switcher: product row "${product.name}" draws more than its name`);
        drawnNamesOk = false;
      }
    }
    if (drawnNamesOk) ok('tenant switcher: product rows draw only their names');

    const first = products[0];
    const term = first.customer.trim();
    // The whole customer name is the strongest discriminator: if it occurs
    // in either other searchable name, every substring of it does too.
    if (
      term === '' ||
      first.label.toLowerCase().includes(term.toLowerCase()) ||
      first.client.toLowerCase().includes(term.toLowerCase())
    ) {
      console.log(
        '  skipped  tenant switcher: customer-keyword coverage — no customer-name-only search term',
      );
      return;
    }
    await page.getByRole('combobox').fill(term);
    if ((await listbox.getByRole('option', { name: first.name, exact: true }).count()) === 0) {
      fail(`tenant switcher: searching "${first.customer}" no longer lists "${first.name}"`);
    } else {
      ok(`tenant switcher: searching "${first.customer}" lists "${first.name}"`);
    }
  } finally {
    // Save failures as well as successes, and close even if the screenshot
    // fails. Escape never picks a row or writes a tenant preference.
    try {
      await page.screenshot({ path: path.join(SHOT_DIR, 'tenant-switcher.png'), fullPage: true });
    } finally {
      await page.keyboard.press('Escape');
      await listbox.waitFor({ state: 'hidden' });
    }
  }
}

async function checkCardRuns(card) {
  if ((await card.getByTestId('cycle-picker').count()) === 0) {
    console.log(
      '  skipped  change request page: duplicate Runs — selected step has no cycle picker',
    );
  } else if (/Runs\s*\(/.test((await card.textContent()) ?? '')) {
    fail('change request page: Runs list repeats the cycle picker');
  } else ok('change request page: cycle picker has no duplicate Runs list');
}

async function checkCardUsage(card) {
  const footer = card.locator(':scope > div.border-t');
  if ((await footer.count()) === 0) {
    console.log('  skipped  change request page: empty usage — selected run has no session footer');
    return;
  }
  const usage = (await footer.textContent()) ?? '';
  if (/0 tokens \(0 in\s*\/\s*0 out\)/.test(usage) && usage.includes('cost not reported')) {
    fail('change request page: empty session usage is still printed');
  } else ok('change request page: no empty session usage line');
}

async function checkCardAttempt(card) {
  const parts = await card.locator(':scope > div').first().locator('span').allTextContents();
  const meta = parts.join(' ');
  if (/\battempt 1\b/.test(meta)) {
    fail('change request page: step header still prints attempt 1');
  } else if (/\b(?:\d+(?:m\d+s|m|s)|not started)\b/.test(meta)) {
    ok('change request page: step header omits attempt 1');
  } else {
    console.log(
      '  skipped  change request page: attempt 1 — selected step has no run duration line',
    );
  }
}

async function checkRedoFolds(page) {
  const entries = await page.getByTestId('redo-entry').evaluateAll((rows) =>
    rows.map((row) => ({
      number:
        /^Redo\s+(\d+):/.exec(row.querySelector('summary')?.textContent?.trim() ?? '')?.[1] ?? '?',
      outcome: row.dataset['outcome'],
      open: row.querySelector('details')?.open ?? null,
    })),
  );
  if (entries.length === 0) {
    console.log('  skipped  change request page: redo folds — change request has no redo entries');
  }
  for (const entry of entries) {
    const shouldOpen = ['waiting', 'failed', 'update_conflicted'].includes(entry.outcome);
    if (
      !['waiting', 'failed', 'update_conflicted', 'applied', 'superseded'].includes(
        entry.outcome,
      ) ||
      entry.open !== shouldOpen
    ) {
      fail(
        `change request page: Redo ${entry.number} open state disagrees with outcome ${entry.outcome}`,
      );
    } else ok(`change request page: Redo ${entry.number} fold matches ${entry.outcome}`);
  }
}

// Resolve once so the card and height checks visit the same visible CR.
async function firstChangeRequestHref(page) {
  await page.goto(`${PUBLIC_URL}/change-requests`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('h1:has-text("Requests")', { timeout: 30_000 });
  return await page
    .locator('main a[href^="/change-requests/"]')
    .evaluateAll(
      (links) =>
        links
          .map((link) => link.getAttribute('href'))
          .find((value) => /^\/change-requests\/[^/?#]+$/.test(value ?? '')) ?? null,
    );
}

// Read the first CR as it arrived: no lifecycle button is pressed and no
// redo disclosure is toggled. The outcome rule is its initial open state.
async function checkChangeRequestPage(page) {
  let href = null;
  try {
    href = await firstChangeRequestHref(page);
    if (href === null) {
      ok('change request page: no change request visible to the smoke user');
      return;
    }

    // The card is server-rendered; history arrives after hydration and its read.
    const historyRead = page
      .waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          new URL(response.url()).pathname.endsWith('/redo/requests'),
        { timeout: 30_000 },
      )
      .then(async (response) => {
        if (!response.ok()) throw new Error(`redo history read returned ${response.status()}`);
        return response.json();
      });
    // Observe rejection even if navigation or the card wait fails first.
    historyRead.catch(() => {
      /* the catch below reports the read's failure */
    });
    await page.goto(`${PUBLIC_URL}${href}`, { waitUntil: 'domcontentloaded' });
    const card = page.getByTestId('step-card');
    await card.waitFor({ timeout: 30_000 });
    const history = await historyRead;
    if (!Array.isArray(history.data)) throw new Error('redo history read did not return a list');
    if (history.data.length > 0) await page.getByTestId('redo-entry').first().waitFor();
    ok('change request page: step card rendered');

    if ((await page.getByTestId('redo-step').count()) > 0) {
      fail('change request page: step card still has its own Redo button');
    } else ok('change request page: no card Redo button');
    await checkCardRuns(card);
    await checkCardUsage(card);
    await checkCardAttempt(card);
    await checkRedoFolds(page);
  } catch (error) {
    fail(`change request page: ${error instanceof Error ? error.message : String(error)}`);
    const body = (await page.locator('body').textContent()) ?? '';
    console.error(`  page: ${body.slice(0, 500)}`);
  } finally {
    await page.screenshot({ path: path.join(SHOT_DIR, 'change-request.png'), fullPage: true });
  }
  return href;
}

// Fonts and a stable document height share a ten-second budget. A loading
// page never reaches this wait: rendering has its own, failing, deadline.
async function waitForSteadyHeight(page) {
  return page.evaluate(async () => {
    let fontsReady = false;
    document.fonts.ready.then(() => {
      fontsReady = true;
    });
    const deadline = performance.now() + 10_000;
    let height = document.documentElement.scrollHeight;
    let unchangedSince = performance.now();
    while (performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const next = document.documentElement.scrollHeight;
      if (next !== height || !fontsReady) {
        height = next;
        unchangedSince = performance.now();
      } else if (performance.now() - unchangedSince >= 500) return true;
    }
    return false;
  });
}

async function measurePageHeight(page) {
  return await page.evaluate(() => {
    const root = document.documentElement;
    const main = document.querySelector('main');
    const fitted = main.querySelector('[data-slot="fitted-page"]');
    const overflow = root.scrollHeight - root.clientHeight;
    if (fitted) {
      const atFloor = [fitted, ...fitted.querySelectorAll('[data-fitted-region]')].some(
        (element) => {
          const floor = Number.parseFloat(getComputedStyle(element).minHeight);
          return floor > 0 && Math.abs(element.getBoundingClientRect().height - floor) <= 1;
        },
      );
      return { overflow, skip: atFloor ? 'at its floor' : null };
    }
    const contentBottom = Math.max(
      ...[...main.children].map((child) => child.getBoundingClientRect().bottom),
    );
    const padding = Number.parseFloat(getComputedStyle(main).paddingBottom) || 0;
    const reachesBottom = contentBottom + window.scrollY + padding >= root.scrollHeight - 1;
    return { overflow, skip: reachesBottom ? 'content longer than the window' : null };
  });
}

async function checkOnePageHeight(page, name, href) {
  let rendered = false;
  let failure = null;
  let skip = null;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${PUBLIC_URL}${href}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForSelector('main > :first-child', { timeout: 30_000 });
    rendered = true;
    if (await waitForSteadyHeight(page)) {
      const measurement = await measurePageHeight(page);
      if (measurement.overflow > 1) {
        if (measurement.skip) skip = measurement.skip;
        else failure = `is ${measurement.overflow}px taller than the window`;
      }
    } else skip = 'still changing';
  } catch {
    // A failed route must not prevent later pages or the socket verdict.
    failure = rendered ? 'could not be measured' : 'did not render';
  }
  if (failure) {
    fail(`page height: ${name} ${failure}`);
    await page
      .screenshot({ path: path.join(SHOT_DIR, `page-height-${name}.png`), fullPage: true })
      .catch(() => {
        /* a closed page cannot supply a screenshot; keep checking the rest */
      });
  } else if (skip) console.log(`  skipped  page height: ${name} - ${skip}`);
  else ok(`page height: ${name}`);
}

// Navigations and DOM reads only: no controls, lifecycle actions or data writes.
// Attribute markers belong to FittedPage, including nested stretching regions.
async function checkPageHeights(page, firstCrHref) {
  const pages = [
    ['dashboard', '/dashboard'],
    ['work-items', '/work-items'],
    ['change-requests', '/change-requests'],
    ['capabilities', '/capabilities'],
    ['org', '/org'],
    ['change-request', firstCrHref ? `${firstCrHref}?view=pipeline` : null],
  ];
  for (const [name, href] of pages) {
    if (href === null) {
      console.log(`  skipped  page height: ${name} - no change request visible to the smoke user`);
      continue;
    }
    await checkOnePageHeight(page, name, href);
  }
}

function checkModelUsesHelpResult(condition, message) {
  if (condition) ok(`model uses help: ${message}`);
  else fail(`model uses help: ${message}`);
}

// Roll back this probe and its main call together with ModelUsesView's
// purposeAsHelp opt-in and the help-specific cases in ModelUsesView.spec.tsx
// and test/e2e/models/admin/model-uses.spec.ts. The default-off shared props
// and their unit tests can stay. If staged, remove the probe first.
// Read-only: only page help and dismissal targets, never model choices or Save.
async function checkModelUsesHelp(page) {
  const intro =
    'The model each place that calls one directly asks — not through an agent — and the models tried after it when it cannot answer.';
  const action = { timeout: 5000 };
  let stage = 'did not render';
  try {
    // Let the client bundle settle before clicking the server-rendered help
    // button, whose markup is visible before its event handler is hydrated.
    await page.goto(`${PUBLIC_URL}/model-uses`, { waitUntil: 'networkidle', timeout: 30_000 });
    const heading = page.getByRole('heading', { name: 'Model uses', level: 1 });
    await heading.waitFor({ state: 'visible', timeout: 30_000 });
    checkModelUsesHelpResult(
      (await page.getByText(intro, { exact: true }).count()) === 0,
      'intro hidden by default',
    );
    const trigger = page.getByRole('button', { name: 'About this page', exact: true });
    stage = 'missing help trigger';
    await trigger.waitFor({ state: 'visible', ...action });
    checkModelUsesHelpResult(
      (await trigger.getAttribute('aria-expanded', action)) === 'false',
      'trigger starts closed',
    );
    checkModelUsesHelpResult(
      await heading.evaluate(
        (h1) => h1.nextElementSibling?.getAttribute('aria-label') === 'About this page',
        null,
        action,
      ),
      'trigger directly after h1',
    );
    stage = 'failed to open exact intro';
    await trigger.click(action);
    const panel = page.getByRole('region', { name: 'About this page', exact: true });
    await panel.waitFor({ state: 'visible', ...action });
    checkModelUsesHelpResult((await panel.textContent(action)) === intro, 'exact intro on open');
    checkModelUsesHelpResult(
      (await trigger.getAttribute('aria-controls', action)) ===
        (await panel.getAttribute('id', action)),
      'accessible panel association',
    );
    checkModelUsesHelpResult(
      (await trigger.getAttribute('aria-expanded', action)) === 'true',
      'trigger expanded on open',
    );
    const closed = async () => {
      stage = 'failed dismissal';
      await panel.waitFor({ state: 'hidden', ...action });
      await page.waitForFunction(
        () =>
          document
            .querySelector('button[aria-label="About this page"]')
            ?.getAttribute('aria-expanded') === 'false',
        null,
        action,
      );
      stage = 'failed focus return';
      await page.waitForFunction(
        () =>
          document.activeElement === document.querySelector('button[aria-label="About this page"]'),
        null,
        action,
      );
    };
    stage = 'failed Escape action';
    await page.keyboard.press('Escape');
    await closed();
    ok('model uses help: Escape dismissal and focus return');
    stage = 'failed to reopen intro';
    await trigger.click(action);
    await panel.waitFor({ state: 'visible', ...action });
    stage = 'failed outside heading click';
    await page.getByRole('heading', { name: 'Decision model' }).click(action);
    await closed();
    ok('model uses help: outside dismissal and focus return');
    stage = 'failed to reopen intro';
    await trigger.click(action);
    await panel.waitFor({ state: 'visible', ...action });
    stage = 'failed outside Model select click';
    await page.getByLabel('Model', { exact: true }).first().click(action);
    await closed();
    ok('model uses help: outside control dismissal and focus return');
    stage = 'failed to reopen intro';
    await trigger.click(action);
    await panel.waitFor({ state: 'visible', ...action });
    stage = 'failed trigger close click';
    await trigger.click(action);
    await closed();
    ok('model uses help: trigger dismissal and focus return');
  } catch {
    fail(`model uses help: ${stage}`);
  } finally {
    await page
      .screenshot({
        path: path.join(SHOT_DIR, 'model-uses-help.png'),
        fullPage: true,
        timeout: 5000,
      })
      .catch(() => {
        fail('model uses help: screenshot failed');
      });
  }
}

async function main() {
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  mkdirSync(SHOT_DIR, { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  mkdirSync(PROFILE_DIR, { recursive: true });
  const creds = readSmokeCredentials();

  console.log(`prod-browser-check: ${PUBLIC_URL}`);
  console.log(`  profile: ${PROFILE_DIR}`);
  console.log(
    `  auth:    ${creds ? 'smoke credentials' : 'persistent profile (may need a one-time sign-in)'}`,
  );

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: HEADLESS,
    viewport: { width: 1440, height: 900 },
  });
  const page = context.pages()[0] ?? (await context.newPage());
  // Server-rendered pages fail server-side, but an auth round trip that dies
  // in the browser leaves its only trace here.
  page.on('pageerror', (e) => console.error(`  page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(`  console: ${m.text()}`);
  });
  const assertSocket = watchForSocket(page);

  try {
    await page.goto(`${PUBLIC_URL}/change-requests`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });

    await ensureSignedIn(page, creds);

    await checkRequestsPage(page);
    await checkTenantSwitcher(page);

    // ── New request (/change-requests?new) ────────────────────────────────
    // Reached by clicking, not by URL: the link working is part of the claim.
    await page.click('a[href="/change-requests?new=1"]');
    await page.waitForURL(`${PUBLIC_URL}/change-requests?new=1`, { timeout: 30_000 });
    await page.waitForSelector('dialog h2:has-text("New request")', { timeout: 30_000 });
    ok('clicked New request → the New request dialog rendered');

    // New request reads the tenant and its projects server-side: a 500 here
    // with the list page fine is one of those reads failing.
    const body = await page.locator('body').textContent();
    if (/Application error|Internal Server Error|something went wrong/i.test(body)) {
      fail('the new-request page rendered an error — check `pnpm prod:logs errors`');
    } else {
      ok('New request has no server error');
    }
    await page.screenshot({ path: path.join(SHOT_DIR, 'change-requests-new.png'), fullPage: true });

    const firstCrHref = await checkChangeRequestPage(page);
    await checkPageHeights(page, firstCrHref);
    await checkModelUsesHelp(page);

    // ── the live channel ──────────────────────────────────────────────────
    // Last, so the two navigations above have given the layout every chance to
    // raise it; the watcher has been armed since before the first goto.
    await assertSocket();
  } catch (error) {
    // The unauthenticated case already said everything useful, including how
    // to fix it. Re-reporting it as a page failure would frame a missing
    // session as a broken deploy, which is the opposite of the truth.
    if (error instanceof Error && error.message === UNAUTHENTICATED) {
      await context.close();
      console.error('prod-browser-check: FAIL (unauthenticated)');
      process.exit(2);
    }
    fail(`${error instanceof Error ? error.message : String(error)}`);
    // WHERE it stopped and WHAT the page said, always. A screenshot alone
    // makes you open an image to learn the URL, and the Auth0 SDK puts the
    // real reason (invalid callback, state mismatch) in the query string of
    // the page it failed on.
    try {
      console.error(`  url:  ${page.url()}`);
      const pageText = await page.locator('body').textContent();
      const text = (pageText ?? '').trim().split('\n').slice(0, 5);
      for (const line of text) console.error(`  page: ${line}`);
    } catch {
      /* the page may be gone; the message above is still the finding */
    }
    await page
      .screenshot({ path: path.join(SHOT_DIR, 'failure.png'), fullPage: true })
      .catch(() => {
        /* a screenshot of a dead page is not worth failing the failure path over */
      });
  } finally {
    await context.close();
  }

  const failures = results.filter((r) => !r.ok).length;
  console.log(`  screenshots: ${SHOT_DIR}`);
  if (failures > 0) {
    console.error(`prod-browser-check: FAIL (${failures})`);
    process.exit(1);
  }
  console.log('prod-browser-check: PASS');
}

await main();
