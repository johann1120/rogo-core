// The run retrospectives client (_plans/cr-retro/run-retrospective-service.md, 7.1): the routes it
// calls, and the session source a person's follow-up streams from.

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  askFollowUp,
  decideFinding,
  fileFinding,
  runConversationSource,
  runRetrospective,
} from './runRetrospectivesClient';

const api = { apiUrl: 'https://api', accessToken: 't' };

function stubFetch(data: unknown) {
  const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(Response.json({ data })),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('the run retrospectives client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is a session source keyed `run-analysis:<conversationId>`, reading the conversation’s events', async () => {
    const fetchMock = stubFetch({ events: [{ id: 'e1', seq: 1, kind: 'agent.text' }] });
    const source = runConversationSource(api, 'conv-1');
    expect(source.key).toBe('run-analysis:conv-1');
    expect(await source.loadEvents({ limit: 200 })).toEqual({
      events: [{ id: 'e1', seq: 1, kind: 'agent.text' }],
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api/api/runs/conversations/conv-1/session/events?limit=200',
    );
  });

  it('runs a type, asks a follow-up, decides and files', async () => {
    const fetchMock = stubFetch({});
    await runRetrospective(api, 'cr-1', { typeId: 'cost@1', note: ' why? ', offered: true });
    await askFollowUp(api, 'cr-1', 'r-1', 'Again?');
    await decideFinding(api, 'f-1', 'not_now', '');
    await fileFinding(api, 'f-1');
    const calls = fetchMock.mock.calls.map(([url, init]) => [url, init?.method, init?.body]);
    expect(calls).toEqual([
      [
        'https://api/api/change-requests/cr-1/run-retrospectives',
        'POST',
        JSON.stringify({ typeId: 'cost@1', note: 'why?', offered: true }),
      ],
      [
        'https://api/api/change-requests/cr-1/run-retrospectives/r-1/follow-ups',
        'POST',
        JSON.stringify({ question: 'Again?' }),
      ],
      [
        'https://api/api/run-findings/f-1/decision',
        'POST',
        JSON.stringify({ decision: 'not_now' }),
      ],
      ['https://api/api/run-findings/f-1/decision/file', 'POST', undefined],
    ]);
  });
});
