// The editor bridge's answers (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.5): each renderer on
// the typed fixtures gives exact text; the same input twice gives the same bytes; no line holds an
// age; the causes whose `says` carries an age (`quiet`, `not_picked_up`, `paused_long`) give the
// same block at two read times apart from `read at`; a number naming several change requests, or
// none, says which; and `compose` makes exactly the reads each answer needs, naming the tool and the
// api's commit when the api does not offer one or answers in a shape the bridge does not read.

import type { CrAuditResult } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { comparable, extractBlock } from '../../../scripts/skills-verify/compare.js';
import {
  type AnswerContext,
  foundBlock,
} from '../../../src/change-requests/core/agent-interface/answers/block.js';
import {
  ANSWER_SKILLS,
  ANSWER_TOOL_NAMES,
} from '../../../src/change-requests/core/agent-interface/answers/compose.js';
import {
  renderCrChanges,
  renderCrErrors,
  renderCrNow,
  renderCrReviews,
  renderCrTiming,
  sessionLines,
} from '../../../src/change-requests/core/agent-interface/answers/cr.js';
import {
  type GitFacts,
  renderEnv,
  renderWaiting,
} from '../../../src/change-requests/core/agent-interface/answers/env.js';
import { answerTools } from '../../../src/platform/features/mcp/editor/answers/compose.js';
import {
  BridgeToolError,
  type Upstream,
} from '../../../src/platform/features/mcp/editor/bridge.js';
import type { EditorProfile } from '../../../src/platform/features/mcp/editor/profiles.js';
import {
  AGED_CAUSES,
  API_SHA,
  CR_ID,
  crChanges,
  crDocuments,
  crLogs,
  crTiming,
  crTranscriptAgent,
  crTranscriptAgentEnded,
  crTranscriptSystemStep,
  deployed,
  deployment,
  EXPLAINED_CAUSES,
  type ExplainedCause,
  explainCrAt,
  explainCrFailure,
  explainCrVerifying,
  foundMany,
  foundNone,
  foundOne,
  listCrs,
  READ_AT,
  READ_AT_LATER,
  subscriptionsList,
  systemStatus,
  WEB_URL,
  whatsWaiting,
} from '../../_helpers/editor-answer-fixtures.js';

const ctxAt = (readAt: string): AnswerContext => ({
  env: 'prod',
  readAt,
  apiSha: API_SHA,
  webUrl: WEB_URL,
});
const CTX = ctxAt(READ_AT);
function onlyMatch() {
  const [match] = foundOne.matches;
  if (match === undefined) throw new Error('foundOne has its match');
  return match;
}
const MATCH = onlyMatch();
const PAGE = `${WEB_URL}/change-requests/${CR_ID}`;
const READ_LINE = 'read at     2026-10-18T22:14Z · api 1d6a1aa';

const GIT: GitFacts = {
  clone: '/src/rogo-mvp',
  branches: [
    { branch: 'origin/develop', head: '1d6a1aa', contains: true },
    { branch: 'origin/main', head: '0aa1bb2', contains: false },
  ],
};

const logsFor = (kind: ExplainedCause) =>
  kind === 'step_failed' || kind === 'quiet' ? crLogs : null;

function crNowAt(kind: ExplainedCause, readAt: string): string {
  return renderCrNow(
    { match: MATCH, explained: explainCrAt(kind, readAt), logs: logsFor(kind) },
    ctxAt(readAt),
  );
}

// Every renderer on its fixtures, for the checks every block holds to.
function everyBlock(readAt: string): string[] {
  const ctx = ctxAt(readAt);
  return [
    ...EXPLAINED_CAUSES.map((kind) => crNowAt(kind, readAt)),
    renderCrReviews(
      {
        match: MATCH,
        explained: explainCrAt('gate_parked', readAt),
        documents: crDocuments,
        timing: crTiming,
      },
      ctx,
    ),
    renderCrTiming({ match: MATCH, timing: crTiming, audit: null }, ctx),
    renderCrChanges(
      { match: MATCH, changes: crChanges, explained: explainCrAt('moving', readAt) },
      ctx,
    ),
    renderCrErrors({ match: MATCH, logs: crLogs }, ctx),
    renderEnv(
      { deployed, deployment, status: systemStatus, subscriptions: subscriptionsList, git: GIT },
      ctx,
    ),
    renderWaiting({ waiting: whatsWaiting, inFlight: listCrs }, ctx),
    foundBlock('cr-now', ctx, 5, null, foundMany),
    foundBlock('cr-now', ctx, 99, null, foundNone),
  ];
}

// env-now's `deployed` line for one deployment read, the other reads the fixtures.
function deployedLine(reads: Pick<Parameters<typeof renderEnv>[0], 'deployment'>) {
  return renderEnv(
    { deployed, status: systemStatus, subscriptions: subscriptionsList, git: GIT, ...reads },
    CTX,
  )
    .split('\n')
    .find((l) => l.startsWith('deployed'));
}

describe('the answer renderers', () => {
  it('cr-now, parked at a gate: the block, line by line', () => {
    expect(crNowAt('gate_parked', READ_AT).split('\n')).toEqual([
      '── rogo cr-now · prod · CR-5 ──',
      'CR-5        Add a ledger',
      'repository  rogo-mvp-test',
      'status      blocked',
      'state       yours',
      'step        Solution architect (cycle 2 of 3)',
      'since       2026-10-18T17:02Z',
      'says        parked at Design review after cycle 2',
      'waits on    gate_parked · design_review_l3 · cycle 2',
      'next        override_gate (also explain_cr, cr_documents)',
      'pr          —',
      'errors      —',
      `open        ${PAGE}`,
      READ_LINE,
      '── end ──',
    ]);
  });

  it('cr-now, a failed step: the error lines grouped', () => {
    const lines = crNowAt('step_failed', READ_AT).split('\n');
    expect(lines).toContain('says        failed at Developer (phase 1 of 2) (attempt 3)');
    expect(lines).toContain(
      'errors      3 lines (cr_logs): worker · activity.failed: unmapped functional area ×3',
    );
    expect(lines).toContain('waits on    step_failed · developer · phase 1');
  });

  it('cr-now, moving: nothing waits, the pull request named', () => {
    const lines = crNowAt('moving', READ_AT).split('\n');
    expect(lines).toContain('says        moving at Developer (phase 1 of 2)');
    expect(lines).toContain('waits on    —');
    expect(lines).toContain('pr          https://github.com/johann1120/rogo-mvp-test/pull/41');
  });

  it('cr-reviews: the problem, each review document and attempt', () => {
    const text = renderCrReviews(
      {
        match: MATCH,
        explained: explainCrAt('gate_parked'),
        documents: crDocuments,
        timing: crTiming,
      },
      CTX,
    );
    expect(text.split('\n')).toEqual([
      '── rogo cr-reviews · prod · CR-5 ──',
      'CR-5        Add a ledger',
      'repository  rogo-mvp-test',
      'status      blocked',
      'problem     blocked at design_review_l3 (overridable)',
      'reason      The design review asked for changes three times.',
      'documents:',
      '  design_review_l3  cycle 1  _rogo/cr/review-l3-1.md',
      '  design_review_l3  cycle 2  _rogo/cr/review-l3-2.md',
      'attempts:',
      '  design_review_l3  cycle 1  attempt 1  completed  1 submit (0 rejected)',
      `open        ${PAGE}`,
      READ_LINE,
      '── end ──',
    ]);
  });

  it('cr-timing: wall, tokens, cost and each activity', () => {
    expect(
      renderCrTiming({ match: MATCH, timing: crTiming, audit: null }, CTX).split('\n'),
    ).toEqual([
      '── rogo cr-timing · prod · CR-5 ──',
      'CR-5        Add a ledger',
      'repository  rogo-mvp-test',
      'status      blocked',
      'wall        41m 0s (critical path 35m 0s, agent loops 30m 0s)',
      'tokens      412000 in · 18400 out',
      'cost        $0.83 (timing)',
      'activities:',
      '  solution_architect  cycle 1  attempt 1  completed  21m 0s  31 turns  2 submits (1 rejected)',
      '  design_review_l3  cycle 1  attempt 1  completed  14m 0s  12 turns  1 submit (0 rejected)',
      'intake      —',
      `open        ${PAGE}`,
      READ_LINE,
      '── end ──',
    ]);
  });

  // tokens-and-cost-everywhere 5.5: an estimate is marked and named wherever it contributes, and nowhere else.
  describe('cr-timing: the estimated part', () => {
    const [architect, review] = crTiming.activities;
    if (architect === undefined || review === undefined) throw new Error('fixture activities');
    const split = {
      ...crTiming,
      totals: { ...crTiming.totals, costEstimatedUsd: 0.42 },
      activities: [
        { ...architect, costUsd: 0.42, costEstimated: true, costEstimatedUsd: 0.42 },
        { ...review, costUsd: 0.41, costEstimated: false, costEstimatedUsd: 0 },
      ],
    };
    const lines = (timing: typeof crTiming, audit: CrAuditResult | null = null) =>
      renderCrTiming({ match: MATCH, timing, audit }, CTX).split('\n');

    it('marks the total and each estimated activity, and names the estimated part', () => {
      expect(lines(split).slice(6, 10)).toEqual([
        'cost        ~$0.83 (timing; $0.42 of it estimated (API-equivalent, list price))',
        'activities:',
        '  solution_architect  cycle 1  attempt 1  completed  21m 0s  31 turns  2 submits (1 rejected)  ~$0.42',
        '  design_review_l3  cycle 1  attempt 1  completed  14m 0s  12 turns  1 submit (0 rejected)  $0.41',
      ]);
    });

    it('says nothing estimated when no estimate contributes', () => {
      const charged = {
        ...split,
        totals: { ...split.totals, costEstimatedUsd: 0 },
        activities: split.activities.map((a) => ({
          ...a,
          costEstimated: false,
          costEstimatedUsd: 0,
        })),
      };
      const text = lines(charged).join('\n');
      expect(text).toContain('cost        $0.83 (timing)');
      expect(text).not.toContain('~');
      expect(text).not.toContain('estimated');
    });

    it('marks an unpriced activity’s known estimate as a lower bound, never as charged', () => {
      const unpriced = {
        ...split,
        activities: [
          { ...architect, costUsd: null, costEstimated: true, costEstimatedUsd: 0.02 },
          { ...review, costUsd: null, costEstimated: false, costEstimatedUsd: 0 },
        ],
      };
      expect(lines(unpriced).slice(8, 10)).toEqual([
        '  solution_architect  cycle 1  attempt 1  completed  21m 0s  31 turns  2 submits (1 rejected)  unpriced (≥ ~$0.02 estimated)',
        '  design_review_l3  cycle 1  attempt 1  completed  14m 0s  12 turns  1 submit (0 rejected)  unpriced',
      ]);
    });

    it('from the run audit: the estimate named, subscription sessions said unpriced', () => {
      const audit = {
        says: 'audited',
        changeRequestId: CR_ID,
        audit: {
          state: 'audited',
          audit: { cost: { costUsd: 0.83, unpricedSessions: 1, subscriptionSessions: 2 } },
        },
      } as unknown as CrAuditResult;
      expect(lines(split, audit)[6]).toBe(
        'cost        ~$0.83 (run audit; $0.42 of it estimated (API-equivalent, list price), 1 unpriced, 2 unpriced on a subscription)',
      );
    });
  });

  it('cr-changes: the range and each file, pipeline files said', () => {
    const text = renderCrChanges(
      { match: MATCH, changes: crChanges, explained: explainCrAt('moving') },
      CTX,
    );
    expect(text.split('\n').slice(4, 10)).toEqual([
      'pr          https://github.com/johann1120/rogo-mvp-test/pull/41',
      'range       a1b2c3d..e4f5a6b',
      'files       3 (2 code, 1 pipeline)',
      '  A  src/ledger.ts  +120 -0',
      '  M  src/index.ts  +4 -1',
      '  A  _rogo/cr/plan.yaml  +40 -0  (pipeline)',
    ]);
  });

  it('cr-errors: grouped by service, level and message, first and last time', () => {
    const lines = renderCrErrors({ match: MATCH, logs: crLogs }, CTX).split('\n');
    expect(lines).toContain('read        3 warn/error lines');
    expect(lines).toContain(
      '  worker  error  ×3  2026-10-18T21:31Z..2026-10-18T21:33Z  activity.failed: unmapped functional area',
    );
  });

  it('env-now: the deployed commit against the clone, the checks, the slots', () => {
    const text = renderEnv(
      { deployed, deployment, status: systemStatus, subscriptions: subscriptionsList, git: GIT },
      CTX,
    );
    expect(text.split('\n')).toEqual([
      '── rogo env-now · prod ──',
      // The running build's own row (off the page, older than the newest): its date and summary.
      'deployed    1d6a1aa · 2026-10-17 · Label the deployed commit (queue rogo-v12, api 0.1.0)',
      'clone       /src/rogo-mvp (as last fetched)',
      'develop     origin/develop at 1d6a1aa, holds the deployed commit',
      'main        origin/main at 0aa1bb2, does not hold the deployed commit',
      'status      degraded',
      '  ok    assignments.global  (blocking)',
      '  FAIL  providers  splash: no answer in 5 s',
      'slots:',
      '  claude_code  logged in, enabled, 1 of 2 leased, five_hour 41% used, resets 2026-10-18T23:00Z',
      '  codex  not logged in, enabled, 0 of 1 leased, cooling down until 2026-10-19T02:00Z (needs_login)',
      READ_LINE,
      '── end ──',
    ]);
    // A person without `rogo.view` is not offered `deployed`: said, not guessed.
    const unoffered = renderEnv(
      { deployed: null, deployment: null, status: systemStatus, subscriptions: null, git: GIT },
      CTX,
    );
    expect(unoffered).toContain('deployed    not offered to you (rogo.view)');
    expect(unoffered).toContain('slots       —');
  });

  it('env-now: the deployed line is the bare short SHA when the image history cannot label it', () => {
    const today = 'deployed    1d6a1aa (queue rogo-v12, api 0.1.0)';
    // No read (an api from before it, or not offered).
    expect(deployedLine({ deployment: null })).toBe(today);
    // A snapshot with no build of the deployed commit (none written, another instance's, a commit
    // the admin never built): the service lists it as a running row with no build id.
    const [running] = deployment.runningOffPage;
    if (running === undefined) throw new Error('the fixture has its running row');
    const unknownImage = { ...running, buildId: null, subject: null, summary: null, builtAt: null };
    expect(deployedLine({ deployment: { ...deployment, runningOffPage: [unknownImage] } })).toBe(
      today,
    );
    expect(deployedLine({ deployment: { ...deployment, runningOffPage: [] } })).toBe(today);
    // A build with no summary (a snapshot from before the admin carried one): its date alone.
    expect(
      deployedLine({
        deployment: { ...deployment, runningOffPage: [{ ...running, summary: null }] },
      }),
    ).toBe('deployed    1d6a1aa · 2026-10-17 (queue rogo-v12, api 0.1.0)');
  });

  it('waiting-now: what waits on a person, and the rest in flight', () => {
    expect(renderWaiting({ waiting: whatsWaiting, inFlight: listCrs }, CTX).split('\n')).toEqual([
      '── rogo waiting-now · prod ──',
      'yours       1',
      '  CR-5  blocked  gate_parked  since 2026-10-18T17:02Z  next override_gate  Add a ledger',
      'in flight   2 (1 moving, 1 yours)',
      '  CR-5  implementation  moving  since 2026-10-18T22:10Z  Add a ledger',
      READ_LINE,
      '── end ──',
    ]);
  });

  it('a number naming several change requests lists them and asks which; none shows the newest', () => {
    expect(foundBlock('cr-now', CTX, 5, null, foundMany).split('\n')).toEqual([
      '── rogo cr-now · prod · CR-5 ──',
      'found       2 change requests numbered 5',
      '  CR-5  rogo-mvp-test  blocked  Add a ledger',
      '  CR-5  ledgerly  completed  Fix the invoice total',
      'ask         which repository',
      READ_LINE,
      '── end ──',
    ]);
    expect(foundBlock('cr-now', CTX, 99, 'ledgerly', foundNone).split('\n')).toEqual([
      '── rogo cr-now · prod · CR-99 ──',
      'found       none in ledgerly in prod',
      'newest:',
      '  ledgerly  CR-12',
      '  rogo-mvp-test  CR-7',
      READ_LINE,
      '── end ──',
    ]);
  });

  it('the same input twice gives the same bytes', () => {
    expect(everyBlock(READ_AT)).toEqual(everyBlock(READ_AT));
  });

  it('no line holds an age or a relative time', () => {
    for (const text of everyBlock(READ_AT)) {
      expect(text).not.toMatch(/\b(ago|minutes?|hours?|days?)\b|\bfor \d/);
      // Every block is whole, as skills:verify reads it.
      expect(extractBlock(text)).not.toBeNull();
    }
  });

  it.each(AGED_CAUSES)('%s: two reads half an hour apart differ only in `read at`', (kind) => {
    // The upstream sentence does move: the fixture is built at each read time.
    expect(explainCrAt(kind, READ_AT).says).not.toBe(explainCrAt(kind, READ_AT_LATER).says);
    const first = extractBlock(crNowAt(kind, READ_AT)) ?? [];
    const later = extractBlock(crNowAt(kind, READ_AT_LATER)) ?? [];
    expect(first).not.toEqual(later);
    expect(comparable(first)).toEqual(comparable(later));
  });
});

// A fake api: each read tool answers its fixture; every call recorded.
function fakeUpstream(
  answers: Record<string, unknown>,
  offered: readonly string[] = Object.keys(answers),
): Upstream & { calls: { tool: string; args: Record<string, unknown> }[] } {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const table = new Map(Object.entries(answers));
  return {
    calls,
    offered: new Set(offered),
    request: () => Promise.reject(new Error('no answer makes a plain request')),
    call: (tool, args) => {
      calls.push({ tool, args });
      if (!offered.includes(tool)) {
        return Promise.reject(
          new BridgeToolError('NOT_OFFERED', `The api does not offer ${tool} to you`),
        );
      }
      return Promise.resolve(table.get(tool));
    },
  };
}

const PROFILE: EditorProfile = {
  env: 'prod',
  apiUrl: 'https://api.test',
  webUrl: WEB_URL,
  auth: { mode: 'none' },
};

function tools() {
  const all = answerTools({
    profile: PROFILE,
    now: () => new Date(READ_AT),
    apiSha: () => Promise.resolve(API_SHA),
    git: () => Promise.resolve(GIT),
  });
  return new Map(all.map((tool) => [tool.name, tool]));
}

function tool(name: string) {
  const found = tools().get(name);
  if (found === undefined) throw new Error(`no ${name}`);
  return found;
}

describe('composing the answers', () => {
  it('serves one answer per skill, by name', () => {
    expect([...tools().keys()].toSorted((a, b) => a.localeCompare(b))).toEqual(
      [...ANSWER_TOOL_NAMES].toSorted((a, b) => a.localeCompare(b)),
    );
    expect(Object.values(ANSWER_SKILLS)).toEqual([
      'cr-now',
      'cr-reviews',
      'cr-timing',
      'cr-changes',
      'cr-errors',
      'env-now',
      'waiting-now',
    ]);
  });

  it('answer_cr_now: find_cr, then explain_cr; the logs only for a failed or quiet step', async () => {
    const parked = fakeUpstream({ find_cr: foundOne, explain_cr: explainCrAt('gate_parked') });
    const text = await tool('answer_cr_now').run({ number: 5 }, parked);
    expect(text).toBe(crNowAt('gate_parked', READ_AT));
    expect(parked.calls).toEqual([
      { tool: 'find_cr', args: { number: 5 } },
      { tool: 'explain_cr', args: { changeRequestId: CR_ID } },
    ]);

    const failed = fakeUpstream({
      find_cr: foundOne,
      explain_cr: explainCrAt('step_failed'),
      cr_logs: crLogs,
    });
    await tool('answer_cr_now').run({ number: 5, repository: 'rogo-mvp-test' }, failed);
    expect(failed.calls.map((c) => c.tool)).toEqual(['find_cr', 'explain_cr', 'cr_logs']);
    expect(failed.calls[0]?.args).toEqual({ number: 5, repository: 'rogo-mvp-test' });
    expect(failed.calls[2]?.args).toEqual({ changeRequestId: CR_ID, limit: 5 });
  });

  it('a number naming several, or none: the block says which, and nothing more is read', async () => {
    const many = fakeUpstream({ find_cr: foundMany });
    expect(await tool('answer_cr_timing').run({ number: 5 }, many)).toBe(
      foundBlock('cr-timing', CTX, 5, null, foundMany),
    );
    expect(many.calls.map((c) => c.tool)).toEqual(['find_cr']);
    const none = fakeUpstream({ find_cr: foundNone });
    expect(await tool('answer_cr_errors').run({ number: 99 }, none)).toContain(
      'found       none in prod',
    );
  });

  it('the other change request answers read what their renderer needs', async () => {
    const api = fakeUpstream({
      find_cr: foundOne,
      explain_cr: explainCrAt('gate_parked'),
      cr_documents: crDocuments,
      cr_timing: crTiming,
      cr_changes: crChanges,
      cr_logs: crLogs,
      cr_audit: { says: 'none', changeRequestId: CR_ID, audit: { state: 'not_recorded' } },
    });
    expect(await tool('answer_cr_reviews').run({ number: 5 }, api)).toBe(
      renderCrReviews(
        {
          match: MATCH,
          explained: explainCrAt('gate_parked'),
          documents: crDocuments,
          timing: crTiming,
        },
        CTX,
      ),
    );
    expect(await tool('answer_cr_timing').run({ number: 5 }, api)).toBe(
      renderCrTiming({ match: MATCH, timing: crTiming, audit: null }, CTX),
    );
    expect(await tool('answer_cr_changes').run({ number: 5 }, api)).toContain(
      'files       3 (2 code, 1 pipeline)',
    );
    expect(await tool('answer_cr_errors').run({ number: 5 }, api)).toBe(
      renderCrErrors({ match: MATCH, logs: crLogs }, CTX),
    );
  });

  it('answer_env and answer_waiting: the environment reads, the git facts', async () => {
    const api = fakeUpstream({
      deployed,
      deployment,
      system_status: systemStatus,
      subscriptions_list: subscriptionsList,
      whats_waiting: whatsWaiting,
      list_crs: listCrs,
    });
    const env = await tool('answer_env').run({}, api);
    expect(env).toBe(
      renderEnv(
        { deployed, deployment, status: systemStatus, subscriptions: subscriptionsList, git: GIT },
        CTX,
      ),
    );
    // The running row is older than the newest on the page: the line is its own.
    expect(env).toContain(
      'deployed    1d6a1aa · 2026-10-17 · Label the deployed commit (queue rogo-v12, api 0.1.0)',
    );
    expect(env).not.toContain('The newest build on main');
    expect(api.calls.slice(0, 2)).toEqual([
      { tool: 'deployed', args: {} },
      { tool: 'deployment', args: { size: 1 } },
    ]);
    expect(await tool('answer_waiting').run({ customerId: 'c-1' }, api)).toBe(
      renderWaiting({ waiting: whatsWaiting, inFlight: listCrs }, CTX),
    );
    expect(api.calls.slice(-2)).toEqual([
      { tool: 'whats_waiting', args: { customerId: 'c-1' } },
      { tool: 'list_crs', args: { customerId: 'c-1' } },
    ]);
    // Without `rogo.view`: `deployed` is not offered, and the block says so instead of failing.
    const viewer = fakeUpstream({ system_status: systemStatus }, ['system_status']);
    expect(await tool('answer_env').run({}, viewer)).toContain('not offered to you');
    expect(viewer.calls.map((c) => c.tool)).toEqual(['system_status']);

    // An api from before the deployment read: today's line, the queue and api version as they are.
    const older = fakeUpstream({
      deployed,
      system_status: systemStatus,
      subscriptions_list: subscriptionsList,
    });
    const before = await tool('answer_env').run({}, older);
    expect(before).toBe(
      renderEnv(
        {
          deployed,
          deployment: null,
          status: systemStatus,
          subscriptions: subscriptionsList,
          git: GIT,
        },
        CTX,
      ),
    );
    expect(before).toContain('deployed    1d6a1aa (queue rogo-v12, api 0.1.0)');
    expect(older.calls.map((c) => c.tool)).not.toContain('deployment');
  });

  it('a tool the api does not offer, or an answer in another shape, names the tool and the commit', async () => {
    const old = fakeUpstream({}, []);
    await expect(tool('answer_cr_now').run({ number: 5 }, old)).rejects.toThrow(
      new BridgeToolError('NOT_OFFERED', `The api does not offer find_cr to you (api ${API_SHA})`),
    );
    const drifted = fakeUpstream({ find_cr: { matches: 'none' } });
    await expect(tool('answer_cr_now').run({ number: 5 }, drifted)).rejects.toThrow(
      /find_cr answered in a shape this bridge does not read \(api 1d6a1aa\)/,
    );
    await expect(tool('answer_cr_now').run({ number: 0 }, drifted)).rejects.toThrow(
      /`number` is a change request number/,
    );
  });
});

// Baseline (_plans/failure-logging-and-diagnosis.md, 0.2): every cr-now and cr-errors block as it
// reads before Phase 6 changes them on purpose (6.3: cr-errors groups by `err.type` / message and
// shows an example, a failed attempt logged twice appears once; 6.4: cr-now's `says` names the
// terminal failure's activity and inner message). Today cr-now never prints `problem.reason`, and
// cr-errors groups by service, level and `msg` only.
describe('the cr-now and cr-errors blocks, baseline', () => {
  const HEAD = ['CR-5        Add a ledger', 'repository  rogo-mvp-test'];
  const wrap = (skill: string, body: string[]): string[] => [
    `── rogo ${skill} · prod · CR-5 ──`,
    ...HEAD,
    ...body,
    `open        ${PAGE}`,
    READ_LINE,
    '── end ──',
  ];
  const ERRORS_3 =
    'errors      3 lines (cr_logs): worker · activity.failed: unmapped functional area ×3';
  const failedExplain = explainCrAt('step_failed');

  it.each([
    [
      'quiet',
      [
        'status      implementation',
        'state       stuck',
        'step        Developer (phase 1 of 2)',
        'since       2026-10-18T22:02Z',
        'says        no progress at Developer (phase 1 of 2)',
        'waits on    quiet · developer',
        'next        explain_cr (also cr_logs, cr_events)',
        'pr          —',
        ERRORS_3,
      ],
    ],
    [
      'not_picked_up',
      [
        'status      implementation',
        'state       stuck',
        'step        Code review L1 (phase 1 of 2)',
        'since       2026-10-18T21:59Z',
        'says        a step at Code review L1 (phase 1 of 2) no worker has picked up',
        'waits on    not_picked_up · code_review_l1 · phase 1',
        'next        recover_cr (also explain_cr)',
        'pr          —',
        'errors      —',
      ],
    ],
    [
      'paused_long',
      [
        'status      paused',
        'state       paused',
        'step        Developer (phase 1 of 2)',
        'since       2026-10-18T19:40Z',
        'says        paused at Developer (phase 1 of 2)',
        'waits on    paused_long · developer · phase 1',
        'next        resume_cr (also explain_cr)',
        'pr          —',
        'errors      —',
      ],
    ],
    [
      'step_failed',
      [
        'status      failed',
        'state       stuck',
        'step        Developer (phase 1 of 2)',
        'since       2026-10-18T21:31Z',
        // The problem's reason ("The run ended before calling submit (turn ceiling).") is not shown.
        'says        failed at Developer (phase 1 of 2) (attempt 3)',
        'waits on    step_failed · developer · phase 1',
        'next        retry_step (also explain_cr, cr_timing)',
        'pr          —',
        ERRORS_3,
      ],
    ],
    [
      'moving',
      [
        'status      implementation',
        'state       moving',
        'step        Developer (phase 1 of 2)',
        'since       2026-10-18T22:10Z',
        'says        moving at Developer (phase 1 of 2)',
        'waits on    —',
        'next        —',
        'pr          https://github.com/johann1120/rogo-mvp-test/pull/41',
        'errors      —',
      ],
    ],
  ] as const)('cr-now, %s: the whole block', (kind, body) => {
    expect(crNowAt(kind, READ_AT).split('\n')).toEqual(wrap('cr-now', [...body]));
  });

  it('cr-now, a failed change request not in flight: the problem kind and step, never its reason', () => {
    const problem = failedExplain.problem;
    if (problem === null) throw new Error('the fixture has its problem');
    const notInFlight = {
      ...failedExplain,
      facts: null,
      changeRequest: null,
      // A terminal failure's problem names no activity today (`problem.ts`).
      problem: { ...problem, kind: 'failed' as const, activityType: null },
    };
    expect(
      renderCrNow({ match: MATCH, explained: notInFlight, logs: null }, CTX).split('\n'),
    ).toEqual(
      wrap('cr-now', [
        'status      failed',
        'state       —',
        'since       2026-10-18T21:31Z',
        'says        failed at its last step',
        'pr          —',
        'errors      —',
      ]),
    );
    const named = {
      ...notInFlight,
      problem: { ...notInFlight.problem, activityType: 'developer' },
    };
    expect(renderCrNow({ match: MATCH, explained: named, logs: null }, CTX)).toContain(
      'says        failed at developer\n',
    );
    const cancelled = { ...notInFlight, status: 'cancelled', problem: null };
    expect(
      renderCrNow({ match: MATCH, explained: cancelled, logs: null }, CTX).split('\n'),
    ).toEqual(
      wrap('cr-now', [
        'status      cancelled',
        'state       —',
        'since       —',
        'says        cancelled, not in flight',
        'pr          —',
        'errors      —',
      ]),
    );
  });

  // _plans/cr-diagnosis-finds-the-cause.md 2.4: `run` and `cause` under `says`, in a failed
  // change request not in flight too; absent or null, the block is the one above.
  it('cr-now, not in flight: the run and cause lines under says, only when sent', () => {
    const problem = failedExplain.problem;
    if (problem === null) throw new Error('the fixture has its problem');
    const notInFlight = {
      ...failedExplain,
      facts: null,
      changeRequest: null,
      problem: { ...problem, kind: 'failed' as const, activityType: null },
    };
    const told = {
      ...notInFlight,
      problem: {
        ...notInFlight.problem,
        causeChain: [
          { name: 'AbortError', message: 'Interrupted' },
          { name: 'Error', message: 'connection reset\nat socket' },
        ],
      },
      attempt: {
        activityRecordId: 'ar-1',
        harness: 'dsh',
        model: null,
        stopReason: null,
        turns: null,
        turnsRecorded: 4,
        submits: 2,
        rejectedSubmits: 1,
        costUsd: null,
        failedAfterRun: false,
      },
    };
    expect(renderCrNow({ match: MATCH, explained: told, logs: null }, CTX).split('\n')).toEqual(
      wrap('cr-now', [
        'status      failed',
        'state       —',
        'since       2026-10-18T21:31Z',
        'says        failed at its last step',
        'run         no stop reason · 4 turns · 2 submits (1 rejected)',
        'cause       connection reset',
        'pr          —',
        'errors      —',
      ]),
    );
    const nulls = {
      ...notInFlight,
      attempt: null,
      problem: { ...notInFlight.problem, causeChain: null },
    };
    expect(renderCrNow({ match: MATCH, explained: nulls, logs: null }, CTX)).toBe(
      renderCrNow({ match: MATCH, explained: notInFlight, logs: null }, CTX),
    );
  });

  // run-logging-and-error-handling 2.11: the innermost cause's evidence under its `cause` line,
  // its lines indented, bounded at 1 KB with a row saying it was cut.
  it('cr-now: the evidence under the cause, its lines indented, cut at 1 KB with a note', () => {
    const problem = failedExplain.problem;
    if (problem === null) throw new Error('the fixture has its problem');
    const notInFlight = {
      ...failedExplain,
      facts: null,
      changeRequest: null,
      attempt: null,
      problem: {
        ...problem,
        kind: 'failed' as const,
        activityType: null,
        causeChain: [
          { name: 'ObligationJudgeUnavailableError', message: 'the judge replied in prose' },
        ],
        evidence: 'I think the answer\n\nsupports the rule.',
      },
    };
    const lines = renderCrNow({ match: MATCH, explained: notInFlight, logs: null }, CTX).split(
      '\n',
    );
    const at = lines.indexOf('cause       the judge replied in prose');
    expect(lines.slice(at, at + 3)).toEqual([
      'cause       the judge replied in prose',
      'evidence    I think the answer',
      '  supports the rule.',
    ]);

    const long = `${'x'.repeat(1500)}TELLING`;
    const cut = renderCrNow(
      {
        match: MATCH,
        explained: { ...notInFlight, problem: { ...notInFlight.problem, evidence: long } },
        logs: null,
      },
      CTX,
    );
    expect(cut).toContain(`evidence    ${'x'.repeat(1024)}\n`);
    expect(cut).not.toContain('TELLING');
    expect(cut).toContain(
      "  … cut at 1024 of 1507 characters; explain_cr's problem.evidence has it whole\n",
    );

    const none = { ...notInFlight, problem: { ...notInFlight.problem, evidence: null } };
    expect(renderCrNow({ match: MATCH, explained: none, logs: null }, CTX)).not.toContain(
      'evidence',
    );
  });

  it('cr-now, the errors line: unavailable, and none', () => {
    const unavailable = { ...crLogs, status: 'unavailable' as const, reason: 'no ids', lines: [] };
    expect(
      renderCrNow({ match: MATCH, explained: failedExplain, logs: unavailable }, CTX),
    ).toContain('\nerrors      unavailable (cr_logs)\n');
    expect(
      renderCrNow({ match: MATCH, explained: failedExplain, logs: { ...crLogs, lines: [] } }, CTX),
    ).toContain('\nerrors      none (cr_logs)\n');
  });

  it('cr-errors: the whole block; the status is find_cr’s, not explain_cr’s', () => {
    expect(renderCrErrors({ match: MATCH, logs: crLogs }, CTX).split('\n')).toEqual(
      wrap('cr-errors', [
        'status      blocked',
        'read        3 warn/error lines',
        'groups:',
        '  worker  error  ×3  2026-10-18T21:31Z..2026-10-18T21:33Z  activity.failed: unmapped functional area',
      ]),
    );
  });

  // Changed on purpose by 6.3 (_plans/failure-logging-and-diagnosis.md): the baseline merged two
  // different `err.message` values under one msg into one group, and showed the SDK's "Activity
  // failed" line for the same attempt as a group of its own. Now each error is its own group with
  // one example message beneath it, and the SDK line for an attempt our interceptor logged is
  // left out (both stay in the logs).
  it('cr-errors: grouped by service, level, msg and error; a failed attempt once; a non-JSON line is unknown and cut', () => {
    const lines = [
      JSON.stringify({
        time: '2026-10-18T21:31:00.000Z',
        service: 'worker',
        level: 'warn',
        msg: 'activity.attempt.failed',
        activityType: 'executeActivityFn',
        stepActivityType: 'developer',
        attempt: 3,
        changeRequestId: CR_ID,
        err: { type: 'ApplicationFailure', message: 'heartbeat timeout' },
      }),
      // The SDK's line for the same failed attempt: left out of the answer.
      JSON.stringify({
        time: '2026-10-18T21:31:05.000Z',
        service: 'worker',
        level: 'warn',
        msg: 'Activity failed',
        workflowId: `cr-${CR_ID}`,
        changeRequestId: CR_ID,
        activityType: 'executeActivityFn',
        attempt: 3,
        err: { type: 'ApplicationFailure', message: 'heartbeat timeout' },
      }),
      JSON.stringify({
        time: '2026-10-18T21:32:00.000Z',
        service: 'api',
        level: 'error',
        message: 'uses message',
      }),
      '2026-10-18T21:33:00.000Z [WARN] Activity failed { workflowId: "cr-x", attempt: 3 }',
      // Another inner error under the same msg: a group of its own, its message shown.
      JSON.stringify({
        time: '2026-10-18T21:34:00.000Z',
        service: 'worker',
        level: 'warn',
        msg: 'activity.attempt.failed',
        activityType: 'executeActivityFn',
        attempt: 1,
        changeRequestId: CR_ID,
        err: { type: 'Other', message: 'different inner' },
      }),
    ];
    const logs = { ...crLogs, status: 'truncated' as const, lines };
    expect(renderCrErrors({ match: MATCH, logs }, CTX).split('\n')).toEqual(
      wrap('cr-errors', [
        'status      blocked',
        'read        5 warn/error lines (truncated); 1 SDK "Activity failed" line shown with its attempt',
        'groups:',
        '  worker  warn  ×1  2026-10-18T21:31Z..2026-10-18T21:31Z  activity.attempt.failed  [ApplicationFailure]',
        '    heartbeat timeout',
        '  api  error  ×1  2026-10-18T21:32Z..2026-10-18T21:32Z  uses message',
        '  unknown  ?  ×1  —..—  2026-10-18T21:33:00.000Z [WARN] Activity failed { workflowId: "cr-x", attempt: 3 }',
        '  worker  warn  ×1  2026-10-18T21:34Z..2026-10-18T21:34Z  activity.attempt.failed  [Other]',
        '    different inner',
      ]),
    );
  });

  it('cr-errors, unavailable: says so, without the reason', () => {
    const logs = { ...crLogs, status: 'unavailable' as const, reason: 'no ids', lines: [] };
    expect(renderCrErrors({ match: MATCH, logs }, CTX).split('\n')).toEqual(
      wrap('cr-errors', ['status      blocked', 'read        unavailable', 'groups      —']),
    );
  });

  it('answer_cr_errors reads find_cr, then cr_logs with no limit (the tool’s default); a moving CR’s cr-now reads no logs', async () => {
    const api = fakeUpstream({ find_cr: foundOne, cr_logs: crLogs });
    await tool('answer_cr_errors').run({ number: 5 }, api);
    expect(api.calls).toEqual([
      { tool: 'find_cr', args: { number: 5 } },
      { tool: 'cr_logs', args: { changeRequestId: CR_ID } },
    ]);
    const moving = fakeUpstream({ find_cr: foundOne, explain_cr: explainCrAt('moving') });
    await tool('answer_cr_now').run({ number: 5 }, moving);
    expect(moving.calls.map((c) => c.tool)).toEqual(['find_cr', 'explain_cr']);
  });
});

// The `groups:` rows of a cr-errors block over `lines`.
function groupsOf(lines: string[]): string[] {
  const text = renderCrErrors({ match: MATCH, logs: { ...crLogs, lines } }, CTX).split('\n');
  return text.slice(
    text.indexOf('groups:') + 1,
    text.findIndex((l) => l.startsWith('open')),
  );
}
const at = (minute: number): string => `2026-10-18T21:${String(minute).padStart(2, '0')}:00.000Z`;
const says = (text: string): string | undefined =>
  text.split('\n').find((l) => l.startsWith('says'));
const now = (explained: ReturnType<typeof explainCrFailure>): string =>
  renderCrNow({ match: MATCH, explained, logs: null }, CTX);

const ours = (minute: number, attempt: number, message: string) =>
  JSON.stringify({
    time: at(minute),
    service: 'worker',
    level: 'warn',
    msg: 'activity.attempt.failed',
    activityType: 'executeActivityFn',
    stepActivityType: 'developer',
    attempt,
    changeRequestId: CR_ID,
    activityRecordId: 'ar-0007',
    failureKind: 'application',
    err: { type: 'HarnessCrashed', message, stack: 'HarnessCrashed: …\n    at x' },
  });
// The SDK's line through the runtime logger: the workflow id, no step, the error under `err`.
const sdk = (minute: number, attempt: number, message: string, workflowId = `cr-${CR_ID}`) =>
  JSON.stringify({
    time: at(minute),
    service: 'worker',
    level: 'warn',
    msg: 'Activity failed',
    sdkComponent: 'activity',
    workflowId,
    activityType: 'executeActivityFn',
    activityId: '7',
    attempt,
    durationMs: 1200,
    err: { type: 'HarnessCrashed', message },
  });

// 6.3 (_plans/failure-logging-and-diagnosis.md): `answer_cr_errors` groups by the error, not only
// the message, prints one example's message per group, and shows each failed attempt once.
describe('cr-errors groups by the error and shows each failed attempt once (6.3)', () => {
  it('a failed attempt logged by both lines appears once; another attempt’s SDK line stays', () => {
    const lines = [
      ours(31, 1, 'harness exited 137'),
      sdk(31, 1, 'harness exited 137'),
      ours(32, 2, 'harness exited 137'),
      sdk(32, 2, 'harness exited 137'),
      // Attempt 3: only the SDK saw it (an older worker) — it is the only witness, so it is shown.
      sdk(33, 3, 'harness exited 137'),
    ];
    const text = renderCrErrors({ match: MATCH, logs: { ...crLogs, lines } }, CTX);
    expect(text).toContain(
      '\nread        5 warn/error lines; 2 SDK "Activity failed" lines shown with its attempt\n',
    );
    expect(groupsOf(lines)).toEqual([
      '  worker  warn  ×2  2026-10-18T21:31Z..2026-10-18T21:32Z  activity.attempt.failed  [HarnessCrashed]',
      '    harness exited 137',
      '  worker  warn  ×1  2026-10-18T21:33Z..2026-10-18T21:33Z  Activity failed  [HarnessCrashed]',
      '    harness exited 137',
    ]);
  });

  it('the SDK line is matched on the workflow’s change request, and kept for another change request', () => {
    const otherCr = 'cr-11111111-2222-4333-8444-555555555555';
    const lines = [ours(31, 1, 'boom'), sdk(31, 1, 'boom', otherCr)];
    expect(groupsOf(lines)).toEqual([
      '  worker  warn  ×1  2026-10-18T21:31Z..2026-10-18T21:31Z  activity.attempt.failed  [HarnessCrashed]',
      '    boom',
      '  worker  warn  ×1  2026-10-18T21:31Z..2026-10-18T21:31Z  Activity failed  [HarnessCrashed]',
      '    boom',
    ]);
  });

  it('groups by err.type and the first line of err.message; one example message, on one line', () => {
    const line = (minute: number, err: unknown) =>
      JSON.stringify({ time: at(minute), service: 'api', level: 'error', msg: 'step.failed', err });
    const lines = [
      line(31, { type: 'ZodError', message: 'bad payload\nat path plan.phases' }),
      // The same first line, a different tail: the same group.
      line(32, { type: 'ZodError', message: 'bad payload\nat path plan.title' }),
      // The same message, another type: its own group.
      line(33, { type: 'TypeError', message: 'bad payload' }),
      // An older line: the error as a string under `error`.
      JSON.stringify({
        time: at(34),
        service: 'api',
        level: 50,
        msg: 'step.failed',
        error: 'connect ECONNREFUSED',
      }),
      // An older line: the error object under `error`, its name as the type.
      JSON.stringify({
        time: at(35),
        service: 'api',
        level: 'error',
        msg: 'step.failed',
        error: { name: 'Error', message: 'disk full' },
      }),
    ];
    expect(groupsOf(lines)).toEqual([
      '  api  error  ×2  2026-10-18T21:31Z..2026-10-18T21:32Z  step.failed  [ZodError]',
      '    bad payload ⏎ at path plan.phases',
      '  api  error  ×1  2026-10-18T21:33Z..2026-10-18T21:33Z  step.failed  [TypeError]',
      '    bad payload',
      '  api  error  ×1  2026-10-18T21:34Z..2026-10-18T21:34Z  step.failed',
      '    connect ECONNREFUSED',
      '  api  error  ×1  2026-10-18T21:35Z..2026-10-18T21:35Z  step.failed  [Error]',
      '    disk full',
    ]);
  });

  it('a Temporal server line groups by its msg: its JSON (`ts`, `wf-id`), or logfmt', () => {
    const json = (minute: number) =>
      JSON.stringify({
        level: 'warn',
        ts: at(minute),
        msg: 'Blob data size exceeds the warning limit.',
        'wf-id': `cr-${CR_ID}`,
        'blob-size-violation-operation': 'RespondActivityTaskCompleted',
        'logging-call-at': 'blob_size.go:42',
      });
    const logfmt = `time=${at(33)} level=warn msg="Blob data size exceeds the warning limit." service=temporal wf-id=cr-${CR_ID}`;
    expect(groupsOf([json(31), json(32), logfmt])).toEqual([
      '  temporal  warn  ×3  2026-10-18T21:31Z..2026-10-18T21:33Z  Blob data size exceeds the warning limit.',
      // A line with no error shows its first example's own fields instead.
      '    blob-size-violation-operation=RespondActivityTaskCompleted',
    ]);
  });

  // The oversized-result reproduction (Phase 3): the Temporal server names its role as `service`,
  // and the worker's size line says what was too big in its fields, not in an error.
  it('a server role is named under temporal, and a line without an error shows its fields', () => {
    const lines = [
      JSON.stringify({
        level: 'warn',
        ts: at(31),
        msg: 'Blob data size exceeds the warning limit.',
        service: 'frontend',
        'wf-id': `cr-${CR_ID}`,
        'wf-size': 3_003_378,
        'logging-call-at': 'blob_size.go:42',
      }),
      JSON.stringify({
        level: 'error',
        time: at(31),
        service: 'rogo-api',
        changeRequestId: CR_ID,
        msg: 'activity.payload.size',
        activityType: 'executeActivityFn',
        stepActivityType: 'design_triage',
        direction: 'result',
        bytes: 3_003_344,
        largestFields: [{ field: 'result', bytes: 3_003_300 }],
      }),
    ];
    expect(groupsOf(lines)).toEqual([
      '  temporal/frontend  warn  ×1  2026-10-18T21:31Z..2026-10-18T21:31Z  Blob data size exceeds the warning limit.',
      '    wf-size=3003378',
      '  rogo-api  error  ×1  2026-10-18T21:31Z..2026-10-18T21:31Z  activity.payload.size',
      '    activityType=executeActivityFn stepActivityType=design_triage direction=result bytes=3003344 largestFields=[{"field":"result","bytes":3003300}]',
    ]);
  });

  it('cr-now’s errors line names each group’s error', () => {
    const lines = [ours(31, 1, 'harness exited 137'), sdk(31, 1, 'harness exited 137')];
    expect(
      renderCrNow(
        { match: MATCH, explained: explainCrAt('step_failed'), logs: { ...crLogs, lines } },
        CTX,
      ),
    ).toContain(
      '\nerrors      2 lines (cr_logs): worker · activity.attempt.failed (HarnessCrashed: harness exited 137)\n',
    );
  });
});

// 6.4 (_plans/failure-logging-and-diagnosis.md): cr-now names the terminal failure's step, kind,
// type and inner message, and the attempt the workflow is retrying with why the last one failed.
// A change request whose evidence predates it (all nulls) keeps today's text.
describe('cr-now names the failure’s cause, step and type (6.4)', () => {
  it('a terminal failure not in flight: activity, kind, type and the inner message', () => {
    const explained = explainCrFailure(
      {
        kind: 'failed',
        reason: 'Complete result exceeds size limit.\n  at RespondActivityTaskCompleted',
        failureKind: 'server',
        failureType: 'ServerFailure',
        timeoutType: null,
      },
      { inFlight: false },
    );
    expect(says(now(explained))).toBe(
      'says        failed — server failure at developer (ServerFailure): Complete result exceeds size limit.',
    );
  });

  it('a step failed in flight: the cause, then the failure; a timeout says its type', () => {
    const explained = explainCrFailure({
      kind: 'failed',
      reason: 'activity StartToClose timeout',
      failureKind: 'timeout',
      failureType: null,
      timeoutType: 'START_TO_CLOSE',
    });
    expect(says(now(explained))).toBe(
      'says        failed at Developer (phase 1 of 2) (attempt 3) — timeout failure at developer (START_TO_CLOSE): activity StartToClose timeout',
    );
  });

  it('blocked on an error: the reason is the cause', () => {
    const explained = explainCrFailure(
      {
        kind: 'blocked',
        reason: 'Complete result exceeds size limit.',
        failureKind: 'server',
        failureType: 'ServerFailure',
        timeoutType: null,
      },
      { inFlight: false },
    );
    expect(says(now(explained))).toBe(
      'says        blocked — server failure at developer (ServerFailure): Complete result exceeds size limit.',
    );
  });

  it('the attempt the workflow retries, and why the last one failed', () => {
    const explained = explainCrFailure(
      {
        kind: 'failed',
        reason: 'harness exited 137',
        failureKind: 'application',
        failureType: 'HarnessCrashed',
        timeoutType: null,
      },
      {
        inFlight: true,
        pendingActivity: {
          activityType: 'executeActivityFn',
          attempt: 4,
          lastFailure: {
            message: 'harness exited 137\nstderr: killed',
            type: 'HarnessCrashed',
            failureKind: 'application',
          },
        },
      },
    );
    const lines = now(explained).split('\n');
    expect(lines).toContain(
      'says        failed at Developer (phase 1 of 2) (attempt 3) — application failure at developer (HarnessCrashed): harness exited 137',
    );
    expect(lines[lines.findIndex((l) => l.startsWith('next')) + 1]).toBe(
      'retrying    executeActivityFn attempt 4 after application failure (HarnessCrashed): harness exited 137',
    );
  });

  it('old evidence (all nulls) and a first attempt keep today’s text: no reason, no retrying line', () => {
    const old = {
      kind: 'failed',
      failureKind: null,
      failureType: null,
      timeoutType: null,
    } as const;
    const reason = 'The run ended before calling submit (turn ceiling).';
    const inFlight = now(
      explainCrFailure(
        { ...old, reason },
        {
          inFlight: true,
          pendingActivity: { activityType: 'executeActivityFn', attempt: 1, lastFailure: null },
        },
      ),
    );
    expect(says(inFlight)).toBe('says        failed at Developer (phase 1 of 2) (attempt 3)');
    expect(inFlight).not.toContain(reason);
    expect(inFlight).not.toContain('retrying');
    expect(says(now(explainCrFailure({ ...old, reason }, { inFlight: false })))).toBe(
      'says        failed at developer',
    );
  });
});

// Baseline (_plans/cr-assist-tool-limits.md, 0.2): the `answer_cr_now` and `answer_cr_reviews`
// blocks as they read before that plan changes their reads — `cr_transcript` (3.2 gives a system
// step its own variant and a renderer branch; today a running `local_verification` attempt is
// picked like an agent step and reads `no_session`), `explain_cr` (4 adds `freshness`) and
// `cr_documents` (2.1 pages a read by `path`; the answer reads the index, without one). A later
// phase changes only the expectations it names.
const crBlock = (skill: string, body: string[]): string[] => [
  `── rogo ${skill} · prod · CR-5 ──`,
  'CR-5        Add a ledger',
  'repository  rogo-mvp-test',
  ...body,
  `open        ${PAGE}`,
  READ_LINE,
  '── end ──',
];
// The agent attempt's session: the newest 12 of its 13 entries, the entry with no time without
// one, a text cut at its first line's 160 characters, a tool result at 120.
const agentSession = (state: 'running' | 'ended'): string[] => [
  `session     developer · ${state} · claude_code · started 2026-10-18T22:10Z · last wrote 2026-10-18T22:13Z · 13 entries, 6 tool calls, 1 errored`,
  'transcript (newest 12):',
  `  22:10Z  assistant  "I'll start by reading the plan." · Read _rogo/cr/plan.yaml`,
  '  22:10Z  user  result phases:',
  '  22:11Z  assistant  Grep ledger src/',
  '  22:11Z  user  result src/index.ts:4: // ledger goes here',
  '  22:11Z  assistant  Write src/ledger.ts',
  '  22:11Z  user  result File written',
  '  22:12Z  assistant  Bash pnpm check',
  "  22:12Z  user  result ERROR src/ledger.ts(12,3): error TS2322: Type 'number' is not assignable to type 'Money'.",
  '  22:13Z  assistant  "The typecheck failed on the ledger total: the amount is a number where the entry wants a Money value, the amount is a number where the entry wants a Money valu…" · Edit src/ledger.ts',
  '  22:13Z  user  result Edited',
  '  assistant  "Running the check again." · Bash pnpm check',
  '  22:13Z  user  result all stages passed',
];

describe('the cr-now and cr-reviews blocks and their reads, baseline (cr-assist-tool-limits 0.2)', () => {
  const PR = 'pr          https://github.com/johann1120/rogo-mvp-test/pull/41';
  const ERRORS_3 =
    'errors      3 lines (cr_logs): worker · activity.failed: unmapped functional area ×3';
  const MOVING_HEAD = [
    'status      implementation',
    'state       moving',
    'step        Developer (phase 1 of 2)',
    'since       2026-10-18T22:10Z',
    'says        moving at Developer (phase 1 of 2)',
    'waits on    —',
    'next        —',
  ];
  const FAILED_HEAD = [
    'status      failed',
    'state       stuck',
    'step        Developer (phase 1 of 2)',
    'since       2026-10-18T21:31Z',
    'says        failed at Developer (phase 1 of 2) (attempt 3)',
    'waits on    step_failed · developer · phase 1',
    'next        retry_step (also explain_cr, cr_timing)',
  ];
  // While a system step runs: moving at Local verification; its own log lines show which check it
  // is on (cr-assist-tool-limits 3.2; was "transcript not readable: no session row …").
  const VERIFYING = crBlock('cr-now', [
    'status      implementation',
    'state       moving',
    'step        Local verification (phase 1 of 2)',
    'since       2026-10-18T22:12Z',
    'says        moving at Local verification (phase 1 of 2)',
    'waits on    —',
    'next        —',
    'session     local_verification · running · system step · started 2026-10-18T22:12Z · in_progress',
    'log (newest 3):',
    '  22:12Z  verification.command.started lint',
    '  22:12Z  verification.command lint 0',
    '  22:12Z  verification.command.started typecheck',
    PR,
    'errors      —',
  ]);

  it('cr-now, an agent step running: the session line and its newest 12 entries, before pr', () => {
    expect(
      renderCrNow(
        {
          match: MATCH,
          explained: explainCrAt('moving'),
          logs: null,
          transcript: crTranscriptAgent,
        },
        CTX,
      ).split('\n'),
    ).toEqual(crBlock('cr-now', [...MOVING_HEAD, ...agentSession('running'), PR, 'errors      —']));
  });

  it('cr-now, a system step running: picked like an agent step, its own log lines shown (3.2)', () => {
    expect(
      renderCrNow(
        {
          match: MATCH,
          explained: explainCrVerifying(),
          logs: null,
          transcript: crTranscriptSystemStep,
        },
        CTX,
      ).split('\n'),
    ).toEqual(VERIFYING);
  });

  it('cr-now, an ended attempt: shown when the logs are read (a failed step), left out otherwise', () => {
    expect(
      renderCrNow(
        {
          match: MATCH,
          explained: explainCrAt('step_failed'),
          logs: crLogs,
          transcript: crTranscriptAgentEnded,
        },
        CTX,
      ).split('\n'),
    ).toEqual(
      crBlock('cr-now', [...FAILED_HEAD, ...agentSession('ended'), 'pr          —', ERRORS_3]),
    );
    // A parked gate reads no logs: the ended session is not shown, the block is the one without it.
    expect(
      renderCrNow(
        {
          match: MATCH,
          explained: explainCrAt('gate_parked'),
          logs: null,
          transcript: crTranscriptAgentEnded,
        },
        CTX,
      ),
    ).toBe(crNowAt('gate_parked', READ_AT));
  });

  it.each([
    [
      'no_attempt',
      'session     attempt · ended · started — · transcript not readable: no agent attempt',
    ],
    [
      'no_session',
      'session     local_verification · ended · started 2026-10-18T22:12Z · transcript not readable: no session row names its harness and session',
    ],
    [
      'harness_keeps_none',
      'session     local_verification · ended · dsh · started 2026-10-18T22:12Z · transcript not readable: its harness keeps no transcript Rogo reads',
    ],
    [
      'not_found',
      'session     local_verification · ended · dsh · started 2026-10-18T22:12Z · transcript not readable: the transcript file is not there',
    ],
  ] as const)('the session line when the transcript is not readable: %s', (unreadable, expected) => {
    // An attempt read as a session (no `system`), not readable.
    const ended = { ...crTranscriptSystemStep, running: false, unreadable, system: null };
    // No attempt: nothing named. No session: no harness. Otherwise the session row names one.
    let transcript: typeof ended = { ...ended, harness: 'dsh', sessionId: 'dsh-session-1' };
    if (unreadable === 'no_session') transcript = ended;
    if (unreadable === 'no_attempt') {
      transcript = { ...ended, activityRecordId: null, activityType: null, startedAt: null };
    }
    expect(sessionLines(transcript)).toEqual([expected]);
  });

  it('a system step’s session lines: ended with its error, logs unreadable, no lines yet (3.2)', () => {
    const system = crTranscriptSystemStep.system;
    if (system == null) throw new Error('no system');
    expect(
      sessionLines({
        ...crTranscriptSystemStep,
        running: false,
        system: {
          ...system,
          status: 'failed',
          completedAt: '2026-10-18T22:20:00.000Z',
          errorMessage: 'typecheck failed\nmore',
          logsUnavailable: 'LOKI_URL is not set',
          logLines: [],
        },
      }),
    ).toEqual([
      'session     local_verification · ended · system step · started 2026-10-18T22:12Z · ended 2026-10-18T22:20Z · failed',
      'error       typecheck failed',
      'log         not readable: LOKI_URL is not set',
    ]);
    expect(
      sessionLines({ ...crTranscriptSystemStep, system: { ...system, logLines: ['plain text'] } }),
    ).toEqual([
      'session     local_verification · running · system step · started 2026-10-18T22:12Z · in_progress',
      'log (newest 1):',
      '  plain text',
    ]);
    expect(
      sessionLines({ ...crTranscriptSystemStep, system: { ...system, logLines: [] } }).at(-1),
    ).toBe('log         —');
  });

  it('answer_cr_now reads cr_transcript last, by the change request alone, when offered', async () => {
    const moving = fakeUpstream({
      find_cr: foundOne,
      explain_cr: explainCrAt('moving'),
      cr_transcript: crTranscriptAgent,
    });
    expect((await tool('answer_cr_now').run({ number: 5 }, moving)).split('\n')).toEqual(
      crBlock('cr-now', [...MOVING_HEAD, ...agentSession('running'), PR, 'errors      —']),
    );
    expect(moving.calls).toEqual([
      { tool: 'find_cr', args: { number: 5 } },
      { tool: 'explain_cr', args: { changeRequestId: CR_ID } },
      { tool: 'cr_transcript', args: { changeRequestId: CR_ID } },
    ]);

    const failed = fakeUpstream({
      find_cr: foundOne,
      explain_cr: explainCrAt('step_failed'),
      cr_logs: crLogs,
      cr_transcript: crTranscriptAgentEnded,
    });
    expect((await tool('answer_cr_now').run({ number: 5 }, failed)).split('\n')).toEqual(
      crBlock('cr-now', [...FAILED_HEAD, ...agentSession('ended'), 'pr          —', ERRORS_3]),
    );
    expect(failed.calls).toEqual([
      { tool: 'find_cr', args: { number: 5 } },
      { tool: 'explain_cr', args: { changeRequestId: CR_ID } },
      { tool: 'cr_logs', args: { changeRequestId: CR_ID, limit: 5 } },
      { tool: 'cr_transcript', args: { changeRequestId: CR_ID } },
    ]);

    const verifying = fakeUpstream({
      find_cr: foundOne,
      explain_cr: explainCrVerifying(),
      cr_transcript: crTranscriptSystemStep,
    });
    expect((await tool('answer_cr_now').run({ number: 5 }, verifying)).split('\n')).toEqual(
      VERIFYING,
    );
  });

  it('answer_cr_now and answer_cr_reviews: a field explain_cr adds that the bridge does not read changes no line', async () => {
    // Phase 4's `freshness`: the schema keeps it, the renderers read only `says`, so the blocks are as without.
    const fresher = {
      ...explainCrAt('gate_parked'),
      freshness: {
        projected: { generation: 0, seq: 1 },
        live: { generation: 0, seq: 3 },
        behind: true,
        projectedAt: READ_AT,
        read: 'read',
      },
    };
    const api = fakeUpstream({
      find_cr: foundOne,
      explain_cr: fresher,
      cr_documents: crDocuments,
      cr_timing: crTiming,
    });
    expect(await tool('answer_cr_now').run({ number: 5 }, api)).toBe(
      crNowAt('gate_parked', READ_AT),
    );
    expect(await tool('answer_cr_reviews').run({ number: 5 }, api)).toBe(
      renderCrReviews(
        {
          match: MATCH,
          explained: explainCrAt('gate_parked'),
          documents: crDocuments,
          timing: crTiming,
        },
        CTX,
      ),
    );
  });

  const DOCUMENTS = [
    'documents:',
    '  design_review_l3  cycle 1  _rogo/cr/review-l3-1.md',
    '  design_review_l3  cycle 2  _rogo/cr/review-l3-2.md',
  ];
  const ATTEMPTS = [
    'attempts:',
    '  design_review_l3  cycle 1  attempt 1  completed  1 submit (0 rejected)',
  ];

  it.each([
    [
      'step_failed',
      [
        'status      failed',
        'problem     failed at developer',
        'reason      The run ended before calling submit (turn ceiling).',
      ],
    ],
    ['moving', ['status      implementation', 'problem     —', 'reason      —']],
  ] as const)('cr-reviews, %s: the whole block', (kind, head) => {
    expect(
      renderCrReviews(
        { match: MATCH, explained: explainCrAt(kind), documents: crDocuments, timing: crTiming },
        CTX,
      ).split('\n'),
    ).toEqual(crBlock('cr-reviews', [...head, ...DOCUMENTS, ...ATTEMPTS]));
  });

  it('cr-reviews, no review documents and no timing: each says none', () => {
    expect(
      renderCrReviews(
        {
          match: MATCH,
          explained: explainCrAt('gate_parked'),
          documents: { ...crDocuments, documents: [] },
          timing: null,
        },
        CTX,
      ).split('\n'),
    ).toEqual(
      crBlock('cr-reviews', [
        'status      blocked',
        'problem     blocked at design_review_l3 (overridable)',
        'reason      The design review asked for changes three times.',
        'documents   —',
        'attempts    —',
      ]),
    );
  });

  it('answer_cr_reviews reads explain_cr, the documents index (no path), then cr_timing when offered', async () => {
    const api = fakeUpstream({
      find_cr: foundOne,
      explain_cr: explainCrAt('gate_parked'),
      cr_documents: crDocuments,
      cr_timing: crTiming,
    });
    await tool('answer_cr_reviews').run({ number: 5 }, api);
    expect(api.calls).toEqual([
      { tool: 'find_cr', args: { number: 5 } },
      { tool: 'explain_cr', args: { changeRequestId: CR_ID } },
      { tool: 'cr_documents', args: { changeRequestId: CR_ID } },
      { tool: 'cr_timing', args: { changeRequestId: CR_ID } },
    ]);

    const untimed = fakeUpstream(
      { find_cr: foundOne, explain_cr: explainCrAt('gate_parked'), cr_documents: crDocuments },
      ['find_cr', 'explain_cr', 'cr_documents'],
    );
    const text = await tool('answer_cr_reviews').run({ number: 5 }, untimed);
    expect(untimed.calls.map((c) => c.tool)).toEqual(['find_cr', 'explain_cr', 'cr_documents']);
    expect(text.split('\n')).toEqual(
      crBlock('cr-reviews', [
        'status      blocked',
        'problem     blocked at design_review_l3 (overridable)',
        'reason      The design review asked for changes three times.',
        ...DOCUMENTS,
        'attempts    —',
      ]),
    );
  });
});
