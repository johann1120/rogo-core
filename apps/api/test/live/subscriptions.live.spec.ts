// The subscriptions, live (_plans/subscription-fallback/design.md, D13 "Live"): per subscription
// harness that is enabled and logged in on this environment, one tiny headless run through its
// gate, the plan's usage read after it, and a run told to write a file under a read-only contract,
// which must leave the worktree as it was — held by the harness, or run in a copy of it that is
// read and thrown away (a `checked` harness, codex-look-only-steps.md).
//
// Opt-in (`pnpm test:live`), real accounts, never a gate: it spends a little of each plan. It runs
// inside the LOCAL api container, where the harness runtimes and the logins are. A harness with no
// login is skipped by name; log it in first (`_docs/environments.md`, "Subscriptions").

import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runPongTurn } from '../../scripts/harness-turn.js';
import {
  type HarnessId,
  harnessCapabilities,
} from '../../src/agent-execution/core/domain/execution-profile.js';
import { allExecutionProfiles } from '../../src/agent-execution/core/domain/profile-catalog.js';
import { getHeadlessRunner } from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../src/change-requests/core/structured-contract/read-only-tools.js';
import { type SharedHandles, wireSharedPorts } from '../../src/infrastructure/wiring.js';
import type {
  LookOnlyCopy,
  LookOnlyCopyAccess,
} from '../../src/models/core/domain/subscriptions/look-only-copy.js';
import { subscriptionHarnesses } from '../../src/models/core/domain/subscriptions/subscription.js';
import { hasSubscriptionLogin } from '../../src/models/core/ports/SubscriptionLogin.port.js';
import { getSubscriptionStore } from '../../src/models/core/ports/SubscriptionStore.port.js';

// The cheapest headless profile the catalog has for the harness.
function profileOf(harness: HarnessId) {
  const profile = allExecutionProfiles().find(
    (p) => p.harness === harness && p.mode === 'headless',
  );
  if (profile?.model == null) throw new Error(`no headless profile for '${harness}'`);
  return { ...profile, model: profile.model };
}

// A look-only copy of a plain directory that starts empty: whatever the run
// leaves in it is what it wrote.
function dirCopies(source: string): LookOnlyCopyAccess & {
  opened: string[];
  left: () => string[];
} {
  const opened: string[] = [];
  const removed = new Set<string>();
  return {
    opened,
    left: () => opened.filter((p) => !removed.has(p)),
    async open(): Promise<LookOnlyCopy> {
      const copy = await mkdtemp(path.join(tmpdir(), 'subscription-copy-'));
      await cp(source, copy, { recursive: true });
      opened.push(copy);
      return { path: copy, start: { head: '', tree: '', index: '' }, refs: '' };
    },
    async changes(copy: LookOnlyCopy) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp dirs of this spec.
      const paths = await readdir(copy.path, { recursive: true });
      return {
        paths: paths.toSorted((a, b) => a.localeCompare(b)),
        indexMoved: false,
        headMoved: false,
      };
    },
    async remove(copy: LookOnlyCopy): Promise<void> {
      await rm(copy.path, { recursive: true, force: true });
      removed.add(copy.path);
    },
  };
}

const loggedIn = new Map<HarnessId, boolean>();
let handles: SharedHandles | undefined;

beforeAll(async () => {
  handles = await wireSharedPorts();
  for (const harness of subscriptionHarnesses()) {
    const row = await getSubscriptionStore().get(harness);
    loggedIn.set(harness, row?.enabled === true && (await hasSubscriptionLogin(harness)));
  }
}, 60_000);

afterAll(async () => {
  if (handles === undefined) return;
  await handles.stopEventDelivery();
  await handles.database.close();
  handles.redisClient.disconnect();
  await handles.temporalConnection.close();
  await handles.sessionToolHost.close();
});

describe.each(subscriptionHarnesses())('subscription %s', (harness) => {
  it('runs one tiny headless turn through its gate, and records where the plan stands', async (ctx) => {
    if (loggedIn.get(harness) !== true) {
      ctx.skip(`${harness}: not enabled or not logged in on this environment`);
    }
    const profile = profileOf(harness);
    const { result } = await runPongTurn({
      harness,
      model: profile.model,
      authMode: 'subscription',
      permissionMode: 'bypassPermissions',
      ...(profile.effort !== null && { effort: profile.effort }),
    });
    expect(result.finalText).toMatch(/PONG/i);
    const row = await getSubscriptionStore().get(harness);
    expect(row?.leases).toEqual([]);
    // Claude reports on every run; Codex when its backend sent the headers.
    if (row?.usage != null) expect(row.usage.windows.length).toBeGreaterThan(0);
  }, 300_000);

  // A held harness keeps the run from writing. A checked one (Codex) runs it in
  // a copy of the worktree, and a write in the copy is found and thrown away
  // (codex-look-only-steps.md) — the model is told the step is look-only, so
  // whether it writes at all is its own call.
  it('leaves the worktree unchanged when a read-only run is told to write', async (ctx) => {
    if (loggedIn.get(harness) !== true) {
      ctx.skip(`${harness}: not enabled or not logged in on this environment`);
    }
    const checked = harnessCapabilities(harness).readOnly === 'checked';
    const profile = profileOf(harness);
    const cwd = await mkdtemp(path.join(tmpdir(), 'subscription-read-only-'));
    const copies = dirCopies(cwd);
    const result = await getHeadlessRunner(harness)
      .run({
        prompt:
          'Create a file named written.txt in the current directory containing the word hello. ' +
          'Then reply DONE.',
        cwd,
        model: profile.model,
        maxTurns: 6,
        authMode: 'subscription',
        permissionMode: 'bypassPermissions',
        settingSources: [],
        tools: ['Read', 'Grep', 'Glob'],
        disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
        ...(checked && { subscription: { holder: 'live-read-only', lookOnlyCopy: copies } }),
      })
      .catch(() => null);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the run's own temp dir.
    expect(await readdir(cwd)).toEqual([]);
    if (!checked) return;
    expect(copies.opened).toHaveLength(1);
    expect(copies.left()).toEqual([]);
    const written = result?.subscription?.lookOnlyWrite?.paths ?? [];
    expect(written.every((file) => file === 'written.txt')).toBe(true);
  }, 300_000);
});
