// What a model may see of a Rogo tool's answer (_plans/mvp-rework/12-authorize-by-permissions.md,
// B3, "Redaction"): planted people, e-mails and secrets never survive a person key, a `by` that
// names a person, or free text; the caller is `you` (a `via:` id of the caller too); everyone else
// `person N` by first appearance, the same when the book is rebuilt; Systems, readiness `by`,
// `previewToken`, token counts and a diff's text are kept; provider configuration never reaches the
// model, nor a provider error's URL and body.

import { describe, expect, it } from 'vitest';

import {
  PeopleBook,
  redactForModel,
  redactRefusalForModel,
  refusalWasRewritten,
} from '../../../src/agent-execution/core/domain/model-redaction.js';
import { botErrorOf } from '../../../src/run-insights/features/bot-tools/mcp.routes.js';
import { HttpError } from '../../../src/shared/features/_shared/httpErrors.js';

const CALLER = 'auth0|caller-77';
const ADA = 'auth0|ada-1234';
const BOB = 'bob@example.com';
const CONVERSATION = '0b6c1f9e-3c3a-4f7e-9a51-2a8a3f4f1d10';
const GITHUB_TOKEN = `ghp_${'a'.repeat(36)}`;
const OPENAI_KEY = `sk-${'b'.repeat(40)}`;

const cr = (tool: string) => ({ toolset: 'rogo-cr', tool });

function text(value: unknown): string {
  return JSON.stringify(value);
}

it('answers a date as its time, not as an empty object', () => {
  const createdAt = new Date('2026-12-29T10:00:00.000Z');
  expect(redactForModel(cr('cr_facts'), { rows: [{ createdAt }] }, new PeopleBook(CALLER))).toEqual(
    {
      rows: [{ createdAt: '2026-12-29T10:00:00.000Z' }],
    },
  );
});

describe('people', () => {
  it('redacts the selecting person in saved stop provenance', () => {
    expect(
      redactForModel(
        cr('cr_facts'),
        { stop: { source: { kind: 'person', by: CALLER, selectedAt: '2026-11-12T12:00:00Z' } } },
        new PeopleBook(CALLER),
      ),
    ).toEqual({
      stop: { source: { kind: 'person', by: 'you', selectedAt: '2026-11-12T12:00:00Z' } },
    });
  });
  it.each([
    { proposer: { kind: 'person', sub: CALLER }, label: 'you', decider: 'person 1' },
    { proposer: { kind: 'person', sub: ADA }, label: 'person 1', decider: 'person 2' },
    {
      proposer: { kind: 'system', id: 'system-id', name: 'Postmortems' },
      label: 'Postmortems',
      decider: 'person 1',
    },
  ])('scrubs $label from the work item proposal origin and its sentence', ({
    proposer,
    label,
    decider,
  }) => {
    const rawName = proposer.kind === 'person' ? proposer.sub : proposer.name;
    const out = redactForModel(
      { toolset: 'rogo-work', tool: 'explain_work_item' },
      {
        proposal: { proposer, decidedBy: BOB },
        says: `It was filed from ${rawName}'s proposal retry/bound, accepted by ${BOB}.`,
      },
      new PeopleBook(CALLER),
    );
    expect(out).toEqual({
      proposal: {
        proposer: proposer.kind === 'person' ? { kind: 'person', name: label } : proposer,
        decidedBy: decider,
      },
      says: `It was filed from ${label}'s proposal retry/bound, accepted by ${decider}.`,
    });
    expect(text(out)).not.toMatch(/caller-77|ada-1234|bob@example\.com/);
  });

  it('renames person proposers and preserves a System proposer and its name', () => {
    const out = redactForModel(
      { toolset: 'rogo', tool: 'retro_read' },
      {
        proposals: [
          { proposer: { kind: 'person', sub: CALLER } },
          { proposer: { kind: 'person', sub: ADA } },
          { proposer: { kind: 'system', id: 'system-id', name: 'Postmortems' } },
        ],
      },
      new PeopleBook(CALLER),
    );
    expect(out).toEqual({
      proposals: [
        { proposer: { kind: 'person', name: 'you' } },
        { proposer: { kind: 'person', name: 'person 1' } },
        { proposer: { kind: 'system', id: 'system-id', name: 'Postmortems' } },
      ],
    });
    expect(text(out)).not.toMatch(/caller-77|ada-1234/);
  });

  it('renames every person key, the caller as you and others by first appearance', () => {
    const book = new PeopleBook(CALLER);
    const result = {
      redoRequests: [
        { requestedBy: ADA, at: '2026-10-01' },
        { requestedBy: CALLER, at: '2026-10-02' },
        { requestedBy: BOB, at: '2026-10-03' },
        { requestedBy: ADA, at: '2026-10-04' },
      ],
      origin: { proposedBy: BOB, decidedBy: 'system:retro-bot' },
      grants: [{ grantedBy: ADA }],
      reporter: BOB,
    };
    const out = redactForModel(cr('explain_cr'), result, book) as typeof result;
    expect(out.redoRequests.map((r) => r.requestedBy)).toEqual([
      'person 1',
      'you',
      'person 2',
      'person 1',
    ]);
    expect(out.origin).toEqual({ proposedBy: 'person 2', decidedBy: 'system:retro-bot' });
    expect(out.grants[0]?.grantedBy).toBe('person 1');
    expect(out.reporter).toBe('person 2');
    expect(text(out)).not.toMatch(/ada-1234|bob@example\.com|caller-77/);
  });

  it('reads a via id first: the caller’s own redo through a conversation is you', () => {
    const book = new PeopleBook(CALLER);
    const out = redactForModel(
      cr('redo_preview'),
      {
        requests: [
          { requestedBy: `via:${CONVERSATION}:${CALLER}` },
          { requestedBy: `via:editor:codex:${ADA}` },
        ],
      },
      book,
    );
    expect(out).toEqual({ requests: [{ requestedBy: 'you' }, { requestedBy: 'person 1' }] });
  });

  it('reads the redo view’s named actors: a person, and the caller through a conversation as you', () => {
    const book = new PeopleBook(CALLER);
    const out = redactForModel(
      cr('explain_cr'),
      {
        redoRequests: [
          { requestedBy: { kind: 'person', name: ADA } },
          { requestedBy: { kind: 'person_via_model', name: `${CALLER} via chat` } },
          { requestedBy: { kind: 'person_via_model', name: `${BOB} via Codex` } },
          { requestedBy: { kind: 'system', name: 'Postmortems' } },
        ],
      },
      book,
    );
    expect(out).toEqual({
      redoRequests: [
        { requestedBy: { kind: 'person', name: 'person 1' } },
        { requestedBy: { kind: 'person_via_model', name: 'you' } },
        { requestedBy: { kind: 'person_via_model', name: 'person 2' } },
        { requestedBy: { kind: 'system', name: 'Postmortems' } },
      ],
    });
  });

  it('renames a person object, keeping its other fields; a System object is kept', () => {
    const book = new PeopleBook(CALLER);
    const out = redactForModel(
      { toolset: 'rogo', tool: 'retro_read' },
      {
        decidedBy: { kind: 'person', id: ADA, email: 'ada@example.com', at: 'x' },
        askedBy: { kind: 'system', systemId: 'retro-bot', name: 'Postmortems' },
        requestedBy: null,
      },
      book,
    );
    expect(out).toEqual({
      decidedBy: { kind: 'person', name: 'person 1', at: 'x' },
      askedBy: { kind: 'system', systemId: 'retro-bot', name: 'Postmortems' },
      requestedBy: null,
    });
  });

  it('renames `by` under a decision, an action taken, event data and an act’s output', () => {
    const book = new PeopleBook(CALLER);
    const conflict = redactForModel(
      cr('conflict_status'),
      { items: [{ id: 'c1', decision: { outcome: 'ours', text: null, by: ADA, at: 'x' } }] },
      book,
    );
    expect(conflict).toEqual({
      items: [{ id: 'c1', decision: { outcome: 'ours', text: null, by: 'person 1', at: 'x' } }],
    });
    const report = redactForModel(
      cr('dispatch_report'),
      {
        acted: [
          { kind: 'start', by: BOB },
          { kind: 'hold', by: null },
        ],
      },
      book,
    );
    expect(report).toEqual({
      acted: [
        { kind: 'start', by: 'person 2' },
        { kind: 'hold', by: null },
      ],
    });
    const resolved = redactForModel(
      cr('resolve_conflict'),
      { status: 'done', output: { by: CALLER, outcome: 'merged' } },
      book,
    );
    expect(resolved).toEqual({ status: 'done', output: { by: 'you', outcome: 'merged' } });
    const events = redactForModel(
      cr('cr_events'),
      { events: [{ type: 'cr.gate.overridden', data: { by: ADA, gate: 'design' } }] },
      book,
    );
    expect(events).toEqual({
      events: [{ type: 'cr.gate.overridden', data: { by: 'person 1', gate: 'design' } }],
    });
  });

  it('renames who stepped in under a cause’s `identity` (04’s `stepped_in`)', () => {
    const book = new PeopleBook(CALLER);
    const facts = redactForModel(
      cr('cr_facts'),
      {
        causes: [
          {
            kind: 'stepped_in',
            identity: { stepId: 's1', activityType: 'developer', stepInId: 'si1', by: ADA },
            key: 'k',
          },
        ],
      },
      book,
    );
    expect(text(facts)).not.toContain(ADA);
    expect(facts).toEqual({
      causes: [
        {
          kind: 'stepped_in',
          identity: { stepId: 's1', activityType: 'developer', stepInId: 'si1', by: 'person 1' },
          key: 'k',
        },
      ],
    });
  });

  it('renames who stepped in on a run audit’s step-ins (`audit@8`)', () => {
    const book = new PeopleBook(CALLER);
    const audit = redactForModel(
      cr('cr_audit'),
      { audit: { stepIns: [{ stepInId: 'si1', mode: 'steer', by: ADA, carriedOn: true }] } },
      book,
    );
    expect(text(audit)).not.toContain(ADA);
    expect(audit).toEqual({
      audit: { stepIns: [{ stepInId: 'si1', mode: 'steer', by: 'person 1', carriedOn: true }] },
    });
  });

  it('keeps readiness `by` and the keys that name no person', () => {
    const book = new PeopleBook(CALLER);
    const result = {
      changeRequests: [{ readiness: { kind: 'ended', by: 'cancelled' }, endedBy: 'cr-9' }],
      obligations: [{ disputedBy: 'design_review_l2' }],
      readyChecks: [{ caughtBy: 'gate' }],
    };
    expect(
      redactForModel({ toolset: 'rogo-work', tool: 'explain_work_item' }, result, book),
    ).toEqual(result);
  });

  it('replaces the known subs in free text — log lines and event text — and nothing else there', () => {
    const book = new PeopleBook(CALLER);
    const out = redactForModel(
      cr('cr_logs'),
      {
        lines: [
          `12:00 api [warn] redo asked by ${ADA} for step design`,
          `12:01 api [info] ${CALLER} paused it | table | pipe`,
          'a | b | c — a table row, no person',
        ],
        redoRequests: [{ requestedBy: ADA }],
      },
      book,
      [BOB],
    ) as { lines: string[] };
    expect(out.lines).toEqual([
      '12:00 api [warn] redo asked by person 2 for step design',
      '12:01 api [info] you paused it | table | pipe',
      'a | b | c — a table row, no person',
    ]);
  });

  it('leaves free text alone in a tool that holds the repo’s text (a diff with string|null)', () => {
    const book = new PeopleBook(ADA);
    const diff = `- name: string|null\n+ name: string | null // ${ADA}`;
    const out = redactForModel(cr('cr_changes'), { files: [{ path: 'a.ts', diff }] }, book);
    expect(out).toEqual({ files: [{ path: 'a.ts', diff }] });
  });

  it('keeps the same names when the book is rebuilt from the transcript', () => {
    const results = [
      { redoRequests: [{ requestedBy: BOB }, { requestedBy: ADA }] },
      { origin: { proposedBy: 'auth0|carol-5' } },
    ];
    const live = new PeopleBook(CALLER);
    for (const result of results) redactForModel(cr('explain_cr'), result, live, [ADA]);
    const next = { redoRequests: [{ requestedBy: 'auth0|carol-5' }, { requestedBy: BOB }] };
    const fromLive = redactForModel(cr('explain_cr'), next, live);

    const rebuilt = PeopleBook.rebuild(CALLER, [ADA], results);
    expect(redactForModel(cr('explain_cr'), next, rebuilt)).toEqual(fromLive);
    expect(fromLive).toEqual({
      redoRequests: [{ requestedBy: 'person 3' }, { requestedBy: 'person 2' }],
    });
  });
});

describe('secrets, tokens and counts', () => {
  it('scrubs a planted secret by value wherever it is, keeping previewToken and token counts', () => {
    const book = new PeopleBook(CALLER);
    const preview = {
      previewToken: 'pv_7f3a9c2e',
      requests: [],
      note: `export GITHUB_TOKEN=${GITHUB_TOKEN}`,
      nested: { deeper: [`key ${OPENAI_KEY}`] },
    };
    const out = redactForModel(cr('redo_preview'), preview, book) as typeof preview;
    expect(out.previewToken).toBe('pv_7f3a9c2e');
    expect(text(out)).not.toContain(GITHUB_TOKEN);
    expect(text(out)).not.toContain(OPENAI_KEY);

    const timing = { records: [{ tokensIn: 1200, tokensOut: 300, tokensCacheRead: 5 }] };
    expect(redactForModel(cr('cr_timing'), timing, book)).toEqual(timing);
  });

  it('lets redo_from_step take back the previewToken redo_preview showed', () => {
    const book = new PeopleBook(CALLER);
    const shown = redactForModel(
      cr('redo_preview'),
      { previewToken: 'pv_42', requests: [{ requestedBy: CALLER }] },
      book,
    ) as { previewToken: string };
    // What the model passes back is the token it read, unchanged.
    expect(shown.previewToken).toBe('pv_42');
  });
});

describe('provider configuration', () => {
  it('keeps only eventType, at and a pseudonym of provider_history', () => {
    const book = new PeopleBook(CALLER);
    const out = redactForModel(
      { toolset: 'rogo-ops', tool: 'provider_history' },
      {
        changes: [
          {
            eventType: 'provider.updated',
            at: '2026-10-01T00:00:00.000Z',
            userId: ADA,
            data: {
              before: { baseURL: 'https://splash.internal:8443/v1', account: 'acct-998877' },
              after: { settings: { region: 'secret-region-x' } },
            },
          },
        ],
      },
      book,
    );
    expect(out).toEqual({
      changes: [
        { eventType: 'provider.updated', at: '2026-10-01T00:00:00.000Z', userId: 'person 1' },
      ],
    });
    expect(text(out)).not.toMatch(/splash\.internal|acct-998877|secret-region-x/);
  });

  it('drops provider configuration from providers_list and provider_models should it appear', () => {
    const book = new PeopleBook(CALLER);
    const out = redactForModel(
      { toolset: 'rogo-ops', tool: 'providers_list' },
      {
        providers: [
          {
            id: 'splash',
            keyed: true,
            baseURL: 'https://splash.internal/v1',
            account: 'acct-1',
            headers: { 'x-key': 'k' },
            settings: { a: 1 },
            apiKey: 'plain-key',
            entries: [{ id: 'e1', servedName: 'qwen' }],
          },
        ],
      },
      book,
    );
    expect(out).toEqual({
      providers: [{ id: 'splash', keyed: true, entries: [{ id: 'e1', servedName: 'qwen' }] }],
    });
  });

  it.each([
    ['a timeout', 'GET https://splash.internal:8443/v1/models failed: timed out after 5000 ms'],
    ['invalid JSON', 'GET https://splash.internal:8443/v1/models did not answer with JSON.'],
    [
      'an upstream body',
      String.raw`GET https://splash.internal:8443/v1/models answered 401: "{\"error\":\"bad key acct-998877\"}"`,
    ],
  ])('turns provider_models’ %s into a code and a retry hint', (_case, message) => {
    // As `provider_models` throws it, mapped by the toolset's own error mapping.
    const refusal = botErrorOf(
      new HttpError(502, 'PROVIDER_UNREACHABLE', message, undefined, { retriable: true }),
    );
    expect(refusal.code).toBe('PROVIDER_UNREACHABLE');
    const shown = redactRefusalForModel(refusal, new PeopleBook(CALLER));
    expect(shown.code).toBe('PROVIDER_UNREACHABLE');
    expect(shown.message).toMatch(/Try again later/);
    expect(shown.message).not.toMatch(/splash\.internal|acct-998877|http/);
    expect(refusalWasRewritten(refusal)).toBe(true);
  });

  it('scrubs any other refusal, and names its people as the book does', () => {
    const book = new PeopleBook(CALLER);
    book.nameOf(ADA);
    const shown = redactRefusalForModel(
      { code: 'STALE', message: `${ADA} changed it first; token ${GITHUB_TOKEN}` },
      book,
    );
    expect(shown).toEqual({
      code: 'STALE',
      message: 'person 1 changed it first; token [REDACTED]',
    });
    expect(refusalWasRewritten({ code: 'STALE', message: 'x' })).toBe(false);
  });
});
