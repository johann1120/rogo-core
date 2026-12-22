import { type SiteWorkActivity, siteWorkActivitySchema } from '@rogo/site-api';
import { describe, expect, it } from 'vitest';
import { pictureServer } from '../../../src/agent-execution/core/assist/pictures.js';
import {
  type SiteAskActivity,
  SiteAskNotFound,
} from '../../../src/agent-execution/core/assist/site-ask-reads.js';
import type { ConversationView } from '../../../src/agent-execution/core/ports/Conversations.port.js';
import type {
  BaseMoves,
  BaseMovesResult,
  LandedCommit,
} from '../../../src/change-requests/core/ports/BaseMoves.port.js';
import { WorkActivity } from '../../../src/product/core/activity/work-activity.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const OPENER = 'site|ada';
const NOW = new Date('2026-12-18T12:00:00.000Z');
const conversation = {
  purpose: 'assist',
  askAccess: 'site',
  customerId: 'customer-1',
  id: 'conversation-1',
  sessionKey: 'session-1',
  openedBy: OPENER,
} as ConversationView;

function landed(n: number, at: Date): LandedCommit {
  return {
    sha: n.toString(16).padStart(40, '0'),
    at: at.toISOString(),
    subject: `Change ${String(n)}`,
    author: { name: n % 2 === 0 ? 'Ana' : 'Ben', email: 'x@example.com' },
    changeRequestId: null,
    functionalAreas: [],
    unclaimed: 0,
    paths: [{ path: 'src/a.ts', added: 1, removed: 0 }],
  };
}

class TwoRepositories implements BaseMoves {
  constructor(private readonly results: Map<string, BaseMovesResult>) {}
  since(repositoryId: string): Promise<BaseMovesResult> {
    return Promise.resolve(this.results.get(repositoryId) ?? { unknown: 'no_checkout' });
  }
  refresh(): Promise<void> {
    return Promise.resolve();
  }
  fetchedAt(): string | null {
    return null;
  }
}

function world(read?: (window: { since: string; until?: string }) => Promise<SiteAskActivity>) {
  const emitted: { key: string; name: string; payload: SiteWorkActivity }[] = [];
  const asked: { sub: string; window: { since: string; until?: string } }[] = [];
  let caller: string | null = OPENER;
  const minute = 60_000;
  const commits = (offset: number) =>
    Array.from({ length: 300 }, (_, i) =>
      landed(offset + i, new Date(NOW.getTime() - (600 - offset - i) * minute)),
    );
  const activity = new WorkActivity({
    org: {
      products: () =>
        Promise.resolve([
          {
            id: 'product-1',
            customerId: 'customer-1',
            name: 'Shop',
            projects: [{ id: 'project-1', productId: 'product-1', name: 'Web' }],
          },
        ]),
      repositories: () =>
        Promise.resolve([
          { id: 'repo-a', projectId: 'project-1', name: 'a', defaultBranch: 'main' },
          { id: 'repo-b', projectId: 'project-1', name: 'b', defaultBranch: 'main' },
        ]),
    },
    moves: () =>
      new TwoRepositories(
        new Map([
          ['repo-a', { head: 'a', commits: commits(0) }],
          ['repo-b', { head: 'b', commits: commits(300) }],
        ]),
      ),
    requests: () => Promise.resolve(new Map()),
    now: () => NOW,
  });
  const server = pictureServer(conversation, () => caller, {
    access: () => {
      throw new Error('Unexpected Core access');
    },
    activity: (sub, window) => {
      asked.push({ sub, window });
      return (
        read?.(window) ??
        activity.of(
          { customerId: 'customer-1', productId: 'product-1', projectIds: null },
          'me',
          window,
          EVERYONE,
        )
      );
    },
    emit: (key, name, payload) => {
      emitted.push({ key, name, payload: siteWorkActivitySchema.parse(payload) });
      return Promise.resolve();
    },
  });
  const tool = server.tools.find((entry) => entry.name === 'site_show_activity');
  if (!tool) throw new Error('No activity');
  return {
    tool,
    emitted,
    asked,
    as: (sub: string | null) => {
      caller = sub;
    },
  };
}

describe('site_show_activity', () => {
  it('refuses anyone but the person who opened the conversation', async () => {
    const w = world();
    w.as('site|bob');
    await expect(
      w.tool.handler({ since: '2026-12-15T00:00:00+01:00', title: 'This week' }, {} as never),
    ).rejects.toThrow(/not found/i);
    expect(w.asked).toEqual([]);
    expect(w.emitted).toEqual([]);
  });

  it('reads the rows again itself: rows the model passes are ignored', async () => {
    const w = world();
    await w.tool.handler(
      {
        since: '2026-12-18T00:00:00+01:00',
        title: 'Today',
        rows: [{ person: 'Mallory', at: NOW.toISOString(), what: 'Invented', size: 'L' }],
      },
      {} as never,
    );
    expect(w.asked).toEqual([{ sub: OPENER, window: { since: '2026-12-18T00:00:00+01:00' } }]);
    const [shown] = w.emitted;
    expect(shown).toMatchObject({ key: 'session-1', name: 'site.activity' });
    expect(shown?.payload.title).toBe('Today');
    expect(shown?.payload.since).toBe('2026-12-18T00:00:00+01:00');
    expect(JSON.stringify(shown)).not.toContain('Mallory');
  });

  it('keeps 500 rows of more across two repositories, newest, and says how many it cut', async () => {
    const w = world();
    const result = await w.tool.handler(
      { since: '2026-12-17T00:00:00Z', until: NOW.toISOString(), title: 'Two days' },
      {} as never,
    );
    const payload = w.emitted[0]?.payload;
    expect(payload?.rows).toHaveLength(500);
    expect(payload?.cut).toBe(100);
    expect(payload?.rows[0]?.what).toBe('Change 100');
    expect(payload?.rows.at(-1)?.what).toBe('Change 599');
    expect(payload?.totals.reduce((sum, t) => sum + t.changes, 0)).toBe(600);
    expect(payload?.until).toBe(NOW.toISOString());
    expect(result).toEqual({ shown: true, changes: 600 });
  });

  it('says not found for a window it cannot read, and refuses a missing title', async () => {
    const w = world(() => Promise.reject(new SiteAskNotFound()));
    await expect(
      w.tool.handler({ since: '2026-12-15T00:00:00Z', title: 'Week' }, {} as never),
    ).rejects.toThrow(/not found/i);
    await expect(w.tool.handler({ since: '2026-12-15T00:00:00Z' }, {} as never)).rejects.toThrow();
    expect(w.emitted).toEqual([]);
  });
});
