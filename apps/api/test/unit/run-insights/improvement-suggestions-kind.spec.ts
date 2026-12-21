// `improvement_suggestions@1` (_plans/tech-debt-from-retros/top-improvements-tool.md, 5.1–5.3): its
// schema; its check refusing on the facts its `prepareCheck` read — a key outside the candidates,
// more than n, a key both in and out, a work item not open, a CR not in flight, a commit not after
// the candidate was last seen — and leaving "not checked" what it could not read; its context tools
// on fakes, each inside the run's customer scope; the null payload through the gate.

import { describe, expect, it } from 'vitest';

import type { ChangeRequestSummary } from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  CONTEXT_TOOL_NAMES,
  improvementContextTools,
} from '../../../src/run-insights/core/improvement-suggestions/context-tools.js';
import type {
  Candidate,
  NewImprovementSuggestion,
} from '../../../src/run-insights/core/improvement-suggestions/domain.js';
import {
  checkSuggestions,
  commitSourceOf,
  type ImprovementSuggestionsPayload,
  improvementSuggestionsKind,
  prepareSuggestionCheck,
  primerOf,
} from '../../../src/run-insights/core/improvement-suggestions/kind.js';
import { InMemoryImprovementSuggestionStore } from '../../../src/run-insights/core/improvement-suggestions/ports/__fakes__/InMemoryImprovementSuggestionStore.js';
import type { ImprovementReads } from '../../../src/run-insights/core/improvement-suggestions/reads.js';
import type { Analysis } from '../../../src/run-insights/core/run-analysis/domain/analysis.js';
import type { Asker } from '../../../src/run-insights/core/run-analysis/domain/asker.js';
import { analysisContractOf } from '../../../src/run-insights/core/run-analysis/kinds/contract.js';
import { ROGO_CODE } from '../../../src/run-insights/core/run-analysis/kinds/kind.js';
import { InMemoryRepositoryLog } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryRepositoryLog.js';
import { analysisContextTools } from '../../../src/run-insights/infrastructure/analysis-kinds.js';
import type { WorkItemSummary } from '../../../src/work-tracking/core/ports/WorkItemReader.port.js';
import type { OpenTargets } from '../../../src/work-tracking/core/ports/WorkItemsInFlight.port.js';
import { readOnlyToolContext } from '../../_helpers/session-tool-context.js';

const CUSTOMER_A = '00000000-0000-4000-8000-0000000000a1';
const CUSTOMER_B = '00000000-0000-4000-8000-0000000000b1';
const ROGO_REPO = 'repo-rogo';
const ROGO_CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const ANALYSIS = '00000000-0000-4000-8000-00000000aaaa';

function candidate(over: Partial<Candidate> = {}): Candidate {
  return {
    groupKey: 'rogo:rogo_prompt:max-turns',
    target: 'rogo_prompt',
    title: 'The developer ran out of turns',
    maxSeverity: 'major',
    findings: ['f1'],
    records: ['rec-1'],
    crs: [{ id: 'cr-1', number: 1 }],
    customers: [CUSTOMER_A],
    customerId: null,
    repositoryId: null,
    occurrences: 2,
    seenInCrs: 2,
    firstSeen: '2026-11-01T00:00:00.000Z',
    lastSeen: '2026-11-10T00:00:00.000Z',
    lastRogoShas: ['rogo-old', 'rogo-new'],
    lastTargetSha: null,
    paths: ['src/a.ts'],
    runsSinceLastSeen: 0,
    raisedAfterFix: false,
    history: { timesSuggested: 0, lastSuggestedAt: null, lastExcluded: null },
    ...over,
  };
}

const TARGET = candidate({
  groupKey: `target:${CUSTOMER_A}:repo-a:target_documents:stale-docs`,
  target: 'target_documents',
  customerId: CUSTOMER_A,
  repositoryId: 'repo-a',
  lastTargetSha: 'aaaa000',
  lastRogoShas: [],
});

function cr(over: Partial<ChangeRequestSummary>): ChangeRequestSummary {
  return {
    projection: null,
    unreadable: null,
    id: 'cr-x',
    number: 51,
    displayNumber: 'CR-51',
    repositoryId: 'repo-a',
    repositoryName: 'repo-a',
    title: 'A change',
    status: 'implementation',
    state: null,
    stage: null,
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    updatedAt: '2026-11-11T00:00:00.000Z',
    startedBy: null,
    ...over,
  };
}

function workItem(over: Partial<WorkItemSummary>): WorkItemSummary {
  return {
    id: 'wi-1',
    kind: 'tech_debt',
    displayNumber: 'TD-12',
    title: 'Docs drift',
    status: 'todo',
    createdBy: { kind: 'person' },
    createdAt: '2026-11-11T00:00:00.000Z',
    updatedAt: '2026-11-11T00:00:00.000Z',
    projects: [],
    ...over,
  };
}

interface Rig {
  reads: ImprovementReads;
  store: InMemoryImprovementSuggestionStore;
  log: InMemoryRepositoryLog;
  calls: string[];
}

function rig(
  over: {
    rogo?: boolean;
    items?: Record<string, WorkItemSummary[]>;
    open?: Record<string, OpenTargets[]>;
    crs?: ChangeRequestSummary[];
    answers?: Map<string, Analysis>;
  } = {},
): Rig {
  const store = new InMemoryImprovementSuggestionStore();
  const log = new InMemoryRepositoryLog();
  const calls: string[] = [];
  const repoCustomer = new Map([
    ['repo-a', CUSTOMER_A],
    ['repo-b', CUSTOMER_B],
    [ROGO_REPO, ROGO_CUSTOMER],
  ]);
  const items = new Map(Object.entries(over.items ?? {}));
  const open = new Map(Object.entries(over.open ?? {}));
  const crs = over.crs ?? [];
  const reads: ImprovementReads = {
    suggestions: store,
    answerOf: (id) => Promise.resolve(over.answers?.get(id) ?? null),
    workItems: {
      list: (customerId, filter) => {
        calls.push(`list:${customerId}:${filter.q ?? ''}`);
        return Promise.resolve(items.get(customerId) ?? []);
      },
    },
    inFlight: { openTargets: (customerId) => Promise.resolve(open.get(customerId) ?? []) },
    crs: {
      search: ({ repositoryIds }) =>
        Promise.resolve(crs.filter((c) => repositoryIds.includes(c.repositoryId))),
      similar: ({ repositoryIds }) =>
        Promise.resolve(crs.filter((c) => repositoryIds.includes(c.repositoryId))),
      summaries: (ids) => Promise.resolve(crs.filter((c) => ids.includes(c.id))),
    },
    log,
    customerOfRepository: (id) => Promise.resolve(repoCustomer.get(id) ?? null),
    rogoRepository: () =>
      Promise.resolve(
        over.rogo === false ? null : { repositoryId: ROGO_REPO, customerId: ROGO_CUSTOMER },
      ),
  };
  return { reads, store, log, calls };
}

async function aRun(store: InMemoryImprovementSuggestionStore, given: Candidate[], n = 3) {
  const row: NewImprovementSuggestion = {
    id: crypto.randomUUID(),
    askedBy: 'auth0|op',
    customerId: null,
    params: { n, since: '2026-10-18T00:00:00.000Z', until: null },
    candidates: { given, counted: 0 },
    analysisId: ANALYSIS,
  };
  return store.create(row);
}

function payload(over: Partial<ImprovementSuggestionsPayload> = {}): ImprovementSuggestionsPayload {
  return { top: [], excluded: [], citations: [], ...over };
}

const item = (groupKeys: string[], rank = 1) => ({
  rank,
  title: 'Raise the cap',
  why: 'Twice in two CRs.',
  groupKeys,
  suggestedChange: 'Raise it.',
  confidence: 'medium' as const,
});

const codes = (found: { code: string }[]) => found.map((f) => f.code);

type Reason = ImprovementSuggestionsPayload['excluded'][number]['reason'];
const exclusion = (groupKey: string, reason: Reason, ref: string) => ({
  groupKey,
  reason,
  ref,
  note: '',
});

describe('improvement_suggestions@1', () => {
  describe('its schema', () => {
    const kind = improvementSuggestionsKind(() => rig().reads);

    it('reads only Rogo’s source, mounts its context tools and cites the record', () => {
      expect(kind.code).toEqual(ROGO_CODE);
      expect(kind.contextTools).toEqual(['improvement-context']);
      expect(kind.tools).not.toContain('runs_find');
      expect(kind.instructions).toMatch(/never cited/);
    });

    it('takes a top and exclusions with a reason, and refuses an unknown reason or 11 items', () => {
      const good = payload({
        top: [item(['rogo:a'])],
        excluded: [{ groupKey: 'rogo:b', reason: 'covered_by_cr', ref: 'CR-9', note: '' }],
      });
      expect(kind.schema.safeParse(good).success).toBe(true);
      expect(
        kind.schema.safeParse(
          payload({
            excluded: [{ groupKey: 'x', reason: 'wontfix', ref: 'x', note: '' }] as never,
          }),
        ).success,
      ).toBe(false);
      expect(
        kind.schema.safeParse(payload({ top: Array.from({ length: 11 }, () => item(['k'])) }))
          .success,
      ).toBe(false);
      expect(kind.answerOf(good)).toMatchObject({
        text: '1. Raise the cap',
        answer: { top: good.top, excluded: good.excluded },
      });
    });

    it('the null payload passes the gate', () => {
      const contract = analysisContractOf(kind, analysisContextTools());
      const nullPayload = kind.nullPayload('q', { recordId: null, attempt: null, role: null });
      const ctx = { question: 'q', defaultRecordId: null, records: new Map() };
      expect(contract.gate(nullPayload, ctx)).toBeNull();
      expect(kind.answerOf(nullPayload).text).toBe('No improvement to suggest.');
    });
  });

  describe('its check, on the facts prepareCheck read', () => {
    it('refuses a key outside the candidates, more than n, and a key both in and out', async () => {
      const r = rig();
      await aRun(r.store, [candidate(), TARGET], 1);
      const answer = payload({
        top: [item(['rogo:rogo_prompt:max-turns']), item(['rogo:nope'], 2)],
        excluded: [
          {
            groupKey: 'rogo:rogo_prompt:max-turns',
            reason: 'covered_by_cr',
            ref: 'CR-1',
            note: '',
          },
          { groupKey: 'rogo:ghost', reason: 'covered_by_cr', ref: 'CR-1', note: '' },
        ],
      });
      const facts = await prepareSuggestionCheck(r.reads, answer, ANALYSIS);
      expect(codes(checkSuggestions(answer, facts))).toEqual([
        'group_key_unknown',
        'group_key_unknown',
        'top_over_n',
        'key_in_top_and_excluded',
        'cr_unknown',
      ]);
      // An analysis with no run row: nothing about the candidates or n is checked.
      const unread = await prepareSuggestionCheck(r.reads, answer, 'other-analysis');
      expect(codes(checkSuggestions(answer, unread))).toEqual(['key_in_top_and_excluded']);
    });

    it('holds a work item exclusion to an open one in the candidate’s customer', async () => {
      const r = rig({
        items: {
          [CUSTOMER_A]: [
            workItem({ displayNumber: 'TD-12', status: 'in_progress' }),
            workItem({ id: 'wi-2', displayNumber: 'TD-13', status: 'done' }),
          ],
          [ROGO_CUSTOMER]: [workItem({ displayNumber: 'TD-40' })],
        },
      });
      await aRun(r.store, [candidate(), TARGET]);
      const answer = payload({
        excluded: [
          exclusion(TARGET.groupKey, 'covered_by_work_item', 'TD-12'),
          exclusion(TARGET.groupKey, 'covered_by_work_item', 'TD-13'),
          exclusion(TARGET.groupKey, 'covered_by_work_item', 'TD-99'),
          // A rogo_* candidate's work is looked for in Rogo's repository's customer.
          exclusion('rogo:rogo_prompt:max-turns', 'covered_by_work_item', 'td-40'),
        ],
      });
      const facts = await prepareSuggestionCheck(r.reads, answer, ANALYSIS);
      expect(codes(checkSuggestions(answer, facts))).toEqual([
        'work_item_not_open',
        'work_item_unknown',
      ]);
      expect(r.calls).toContain(`list:${ROGO_CUSTOMER}:td-40`);
    });

    it('holds a CR exclusion to one in flight in the candidate’s repository', async () => {
      const r = rig({
        crs: [
          cr({ id: 'cr-a', displayNumber: 'CR-51', status: 'implementation' }),
          cr({ id: 'cr-b', displayNumber: 'CR-52', status: 'completed' }),
          cr({ id: 'cr-c', displayNumber: 'CR-53', repositoryId: 'repo-b' }),
        ],
      });
      await aRun(r.store, [TARGET]);
      const answer = payload({
        excluded: ['CR-51', 'CR-52', 'CR-53'].map((ref) =>
          exclusion(TARGET.groupKey, 'covered_by_cr', ref),
        ),
      });
      const facts = await prepareSuggestionCheck(r.reads, answer, ANALYSIS);
      expect(codes(checkSuggestions(answer, facts))).toEqual(['cr_not_in_flight', 'cr_unknown']);
    });

    it('holds a commit exclusion to one after the candidate was last seen', async () => {
      const r = rig();
      for (const sha of ['aaaa000', 'bbbb111', 'cccc222']) {
        r.log.add('repo-a', { sha, at: new Date(), subject: sha, paths: ['docs/a.md'] });
      }
      for (const sha of ['rogo-old', 'rogo-new', 'dddd333']) {
        r.log.add(ROGO_REPO, { sha, at: new Date(), subject: sha, paths: ['src/a.ts'] });
      }
      await aRun(r.store, [candidate(), TARGET]);
      const answer = payload({
        excluded: [
          exclusion(TARGET.groupKey, 'stopped_after_commit', 'bbbb111'),
          // The commit it was last seen at is not after it.
          exclusion(TARGET.groupKey, 'stopped_after_commit', 'aaaa000'),
          exclusion('rogo:rogo_prompt:max-turns', 'stopped_after_commit', 'dddd333'),
        ],
      });
      const facts = await prepareSuggestionCheck(r.reads, answer, ANALYSIS);
      expect(codes(checkSuggestions(answer, facts))).toEqual(['commit_not_after_last_seen']);
    });

    it('leaves "not checked" what it could not read: no Rogo repository, a clone without the SHA, a failed read', async () => {
      const r = rig({ rogo: false });
      await aRun(r.store, [candidate(), TARGET]);
      const answer = payload({
        excluded: [
          {
            groupKey: 'rogo:rogo_prompt:max-turns',
            reason: 'stopped_after_commit',
            ref: 'eeee444',
            note: '',
          },
          {
            groupKey: 'rogo:rogo_prompt:max-turns',
            reason: 'covered_by_work_item',
            ref: 'TD-1',
            note: '',
          },
          // repo-a has no clone in the fake log: null, "could not look".
          { groupKey: TARGET.groupKey, reason: 'stopped_after_commit', ref: 'ffff555', note: '' },
        ],
      });
      const facts = await prepareSuggestionCheck(r.reads, answer, ANALYSIS);
      expect(facts.refs.size).toBe(0);
      expect(checkSuggestions(answer, facts)).toEqual([]);

      const broken = rig();
      broken.reads.workItems = { list: () => Promise.reject(new Error('reader down')) };
      await aRun(broken.store, [TARGET]);
      const read = payload({
        excluded: [
          { groupKey: TARGET.groupKey, reason: 'covered_by_work_item', ref: 'TD-1', note: '' },
        ],
      });
      expect(
        checkSuggestions(read, await prepareSuggestionCheck(broken.reads, read, ANALYSIS)),
      ).toEqual([]);
    });
  });

  describe('where a candidate’s commits are read', () => {
    it('a target_* one from its target head, a rogo_* one from its newest build in Rogo’s repository', () => {
      expect(commitSourceOf(TARGET, ROGO_REPO)).toEqual({
        repositoryId: 'repo-a',
        fromSha: 'aaaa000',
      });
      expect(commitSourceOf(candidate(), ROGO_REPO)).toEqual({
        repositoryId: ROGO_REPO,
        fromSha: 'rogo-new',
      });
      expect(commitSourceOf(candidate(), null)).toBeNull();
      expect(commitSourceOf({ ...TARGET, lastTargetSha: null }, ROGO_REPO)).toBeNull();
    });

    it('the primer says so, and says when Rogo’s repository is not registered', () => {
      const withRogo = primerOf({ given: [candidate(), TARGET], counted: 4 }, 3, {
        repositoryId: ROGO_REPO,
        customerId: ROGO_CUSTOMER,
      });
      expect(withRogo).toContain('top 3 improvements from these 2 candidates (4 more');
      expect(withRogo).toContain(`"fromSha": "rogo-new"`);
      const without = primerOf({ given: [candidate()], counted: 0 }, 3, null);
      expect(without).toMatch(/not registered here/);
      expect(without).toContain('"commits": null');
    });
  });

  describe('its context tools', () => {
    const across: Asker = { kind: 'service', name: 'improvement-suggestions' };
    const pinned: Asker = {
      kind: 'service',
      name: 'improvement-suggestions',
      customerId: CUSTOMER_A,
    };
    const tools = (reads: ImprovementReads, asker: Asker) =>
      improvementContextTools(() => reads).build({ analysisId: ANALYSIS, asker, recordIds: [] });
    const call = async (
      reads: ImprovementReads,
      asker: Asker,
      name: string,
      input: Record<string, unknown>,
    ) => {
      const found = tools(reads, asker).find((t) => t.name === name);
      if (found === undefined) throw new Error(name);
      return (await found.handler(input, readOnlyToolContext())) as Record<string, unknown>;
    };

    it('declares the four it builds', () => {
      expect(tools(rig().reads, across).map((t) => t.name)).toEqual([...CONTEXT_TOOL_NAMES]);
    });

    it('open_work: a customer’s open work with what it targets; a pinned run only its own', async () => {
      const r = rig({
        open: {
          [CUSTOMER_A]: [
            {
              workItemId: 'wi-1',
              displayNumber: 'TD-12',
              kind: 'tech_debt',
              title: 'Docs drift',
              status: 'todo',
              targets: [{ repositoryId: 'repo-a', functionalAreaId: 'docs' }],
              after: [],
            },
          ],
        },
        items: { [CUSTOMER_A]: [workItem({ displayNumber: 'TD-12' })] },
      });
      expect(await call(r.reads, across, 'open_work', { customerId: CUSTOMER_A })).toEqual({
        customerId: CUSTOMER_A,
        workItems: [
          {
            id: 'wi-1',
            ref: 'TD-12',
            kind: 'tech_debt',
            title: 'Docs drift',
            status: 'todo',
            targets: [{ repositoryId: 'repo-a', functionalAreaId: 'docs' }],
          },
        ],
      });
      const searched = await call(r.reads, pinned, 'open_work', {
        customerId: CUSTOMER_A,
        q: 'docs',
      });
      expect(searched['workItems']).toEqual([
        expect.objectContaining({
          ref: 'TD-12',
          targets: [{ repositoryId: 'repo-a', functionalAreaId: 'docs' }],
        }),
      ]);
      await expect(call(r.reads, pinned, 'open_work', { customerId: CUSTOMER_B })).rejects.toThrow(
        /reads customer .* only/,
      );
    });

    it('crs_in_flight: like or matching, in flight only, each once; a pinned run its own repositories', async () => {
      const r = rig({
        crs: [
          cr({ id: 'cr-a', displayNumber: 'CR-51' }),
          cr({ id: 'cr-b', displayNumber: 'CR-52', status: 'cancelled' }),
        ],
      });
      const found = await call(r.reads, across, 'crs_in_flight', {
        repositoryIds: ['repo-a'],
        text: 'docs drift',
      });
      expect(found['changeRequests']).toEqual([
        expect.objectContaining({ ref: 'CR-51', id: 'cr-a', status: 'implementation' }),
      ]);
      await expect(
        call(r.reads, pinned, 'crs_in_flight', { repositoryIds: ['repo-b'], text: 'x y' }),
      ).rejects.toThrow(/reads customer .* only/);
    });

    it('commits_since: after a target_* candidate’s head, by path; null when the clone lacks it', async () => {
      const r = rig();
      r.log.add('repo-a', {
        sha: 'aaaa000',
        at: new Date(0),
        subject: 'seen',
        paths: ['docs/a.md'],
      });
      r.log.add('repo-a', {
        sha: 'bbbb111',
        at: new Date(1),
        subject: 'fix docs',
        paths: ['docs/a.md'],
      });
      r.log.add('repo-a', {
        sha: 'cccc222',
        at: new Date(2),
        subject: 'other',
        paths: ['src/x.ts'],
      });
      const since = await call(r.reads, pinned, 'commits_since', {
        repositoryId: 'repo-a',
        fromSha: TARGET.lastTargetSha,
        paths: ['docs'],
      });
      expect(since['commits']).toEqual([
        {
          sha: 'bbbb111',
          at: new Date(1).toISOString(),
          subject: 'fix docs',
          paths: ['docs/a.md'],
        },
      ]);
      const lacking = await call(r.reads, pinned, 'commits_since', {
        repositoryId: 'repo-a',
        fromSha: 'ffff999',
      });
      expect(lacking).toMatchObject({
        commits: null,
        says: expect.stringMatching(/does not have/),
      });
      await expect(
        call(r.reads, pinned, 'commits_since', { repositoryId: ROGO_REPO, fromSha: 'rogo-new' }),
      ).rejects.toThrow(/reads customer .* only/);
    });

    it('past_suggestions: the scope’s earlier runs with their answers, never this one', async () => {
      const earlierAnalysis = '00000000-0000-4000-8000-00000000bbbb';
      const r = rig({
        answers: new Map([
          [
            earlierAnalysis,
            {
              state: 'answered',
              answer: { top: [item(['rogo:a'])], excluded: [] },
            } as unknown as Analysis,
          ],
        ]),
      });
      await r.store.create({
        id: crypto.randomUUID(),
        askedBy: 'auth0|op',
        customerId: null,
        params: { n: 3, since: '2026-10-01T00:00:00.000Z', until: null },
        candidates: { given: [], counted: 0 },
        analysisId: earlierAnalysis,
      });
      await aRun(r.store, [candidate()]);
      const past = await call(r.reads, across, 'past_suggestions', {});
      expect(past['runs']).toEqual([
        expect.objectContaining({ state: 'answered', top: [item(['rogo:a'])], excluded: [] }),
      ]);
      // A pinned run's scope is its customer: the runs across customers are not its own.
      expect((await call(r.reads, pinned, 'past_suggestions', {}))['runs']).toEqual([]);
    });
  });
});
