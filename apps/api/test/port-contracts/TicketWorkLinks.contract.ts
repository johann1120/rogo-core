import { describe, expect, it } from 'vitest';
import type {
  TicketWorkLink,
  TicketWorkLinks,
} from '../../src/product/core/ports/TicketWorkLinks.port.js';

const at = new Date('2026-12-20T12:00:00Z');
function reservation(key: string): TicketWorkLink {
  return {
    connectionId: 'a',
    key,
    createdAt: at,
    attemptedAt: null,
    parentItemId: '1',
    groupId: null,
    moduleItemId: '2',
    ticketId: '3',
    devItemId: null,
    proposalId: null,
    decision: null,
    workItemId: null,
    mirroredStatus: null,
    linkPosted: false,
    needsOperator: false,
    open: true,
  };
}

export function describeTicketWorkLinks(name: string, factory: () => TicketWorkLinks) {
  describe(`TicketWorkLinks — ${name}`, () => {
    it('stores top-level reservations and counts them against the same cap as children', async () => {
      const links = factory();
      const limit = { since: at, max: 1 };
      const top = { ...reservation('top'), parentItemId: null, groupId: 'new' };
      await links.change('a', top.key, () => top, limit);
      expect(await links.get('a', top.key)).toEqual(top);
      expect(await links.change('a', 'child', () => reservation('child'), limit)).toBeNull();
      expect(await links.change('a', top.key, (current) => current, limit)).toEqual(top);
    });

    it('rejects missing or conflicting destinations', async () => {
      const links = factory();
      const row = reservation('bad');
      for (const change of [{ parentItemId: null }, { groupId: 'new' }]) {
        await expect(links.change('a', row.key, () => ({ ...row, ...change }))).rejects.toThrow(
          'exactly one parent or group',
        );
      }
      expect(await links.get('a', row.key)).toBeNull();
    });

    it('reads links by proposal, work item, key and connection', async () => {
      const links = factory();
      const row: TicketWorkLink = {
        ...reservation('ticket'),
        devItemId: '4',
        proposalId: 'pr',
        decision: 'accepted',
        workItemId: 'work',
        mirroredStatus: 'Done',
        statusOperationId: 'ca7b0377-f370-44ce-b87b-07286345e391',
        linkPosted: true,
        attemptedAt: at,
      };
      expect(await links.byProposal('pr')).toBeNull();
      expect(await links.get('a', row.key)).toBeNull();
      expect(await links.change('a', row.key, () => row)).toEqual(row);
      expect(await links.get('a', row.key)).toEqual(row);
      expect(await links.get('b', row.key)).toBeNull();
      expect(await links.byProposal('pr')).toEqual(row);
      expect(await links.byWorkItem('work')).toEqual([row]);
      expect(await links.open('a')).toEqual([row]);
      expect(await links.open('b')).toEqual([]);
      await links.change('a', row.key, () => ({ ...row, open: false }));
      expect(await links.open('a')).toEqual([]);
      expect(await links.createdSince('a', at)).toBe(1);
      expect(await links.createdSince('a', new Date(at.getTime() + 1))).toBe(0);
    });

    it('serializes competing reservations for the last slot, preserving retries and connection scope', async () => {
      const links = factory();
      const limit = { since: at, max: 1 };
      const rows = await Promise.all(
        ['one', 'two'].map((key) => links.change('a', key, () => reservation(key), limit)),
      );
      const kept = rows.filter((row) => row !== null);
      expect(kept).toHaveLength(1);
      const [first] = kept;
      if (!first) throw new Error('Expected one reservation');
      expect(
        await links.change('a', first.key, () => ({ ...first, needsOperator: true }), limit),
      ).toEqual({ ...first, needsOperator: true });
      expect(await links.createdSince('a', at)).toBe(1);
      expect(
        await links.change('b', 'two', () => ({ ...reservation('two'), connectionId: 'b' }), limit),
      ).not.toBeNull();
    });

    it('holds the key across async changes and preserves the current value on a null mutation or failure', async () => {
      const links = factory();
      const row = reservation('k');
      const [first, second] = await Promise.all([
        links.change('a', 'k', async () => {
          await Promise.resolve();
          return row;
        }),
        links.change('a', 'k', (current) => {
          expect(current).toEqual(row);
          return null;
        }),
      ]);
      expect(first).toEqual(row);
      expect(second).toEqual(row);
      await expect(
        links.change('a', 'k', () => {
          throw new Error('lost');
        }),
      ).rejects.toThrow('lost');
      expect(await links.change('a', 'k', () => null)).toEqual(row);
      expect(await links.change('a', 'absent', () => null)).toBeNull();
    });
  });
}
