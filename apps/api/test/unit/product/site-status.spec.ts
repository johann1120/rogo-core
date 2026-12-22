import { describe, expect, it } from 'vitest';
import type {
  SiteRequestGroup,
  SiteWorkPlace,
} from '../../../src/product/core/site/site-requests.js';
import { SiteStatus } from '../../../src/product/core/site/site-status.js';
import { FakeWorkStatus } from '../../../src/work-tracking/core/ports/__fakes__/FakeWorkStatus.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const CUSTOMER = 'customer-1';
const NOW = new Date('2026-09-30T12:00:00.000Z');
const DAY = 86_400_000;
const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY);
const place: SiteWorkPlace = { customerId: CUSTOMER, productId: 'product-1', projectIds: null };
const OPERATOR_WORDS = /change request|CR-|draft|R-\d/i;

function world() {
  const work = new FakeWorkStatus(() => NOW);
  const groups: SiteRequestGroup[] = [];
  const group = (
    number: string,
    title: string,
    members: { id: string; state?: SiteRequestGroup['members'][number]['state'] }[],
    projectIds: string[] = ['project-1'],
  ): SiteRequestGroup => {
    const entry: SiteRequestGroup = {
      id: members[0]?.id ?? number,
      number,
      title,
      projectIds,
      members: members.map((member) => ({ id: member.id, state: member.state ?? 'in_progress' })),
    };
    groups.push(entry);
    return entry;
  };
  const status = new SiteStatus({
    requests: () => ({ groups: () => Promise.resolve(groups) }),
    status: () => work,
  });
  return { work, group, status };
}

describe('SiteStatus', () => {
  it('names what a request waits on in product words, and a blocker the person cannot see only as earlier work', async () => {
    const { work, group, status } = world();
    const stopped = work.addItem(CUSTOMER, { title: 'Fix the loop', status: 'in_progress' });
    const failed = work.addChangeRequest(stopped, { title: 'Loop fix', status: 'failed' });
    const later = work.addItem(CUSTOMER, { title: 'Audit sessions' });
    work.changeRequestAfter(work.addChangeRequest(later, { title: 'Session audit' }), failed);
    const hidden = work.addItem(CUSTOMER, { title: 'Secret work', status: 'in_progress' });
    const hiddenFailed = work.addChangeRequest(hidden, { title: 'Secret fix', status: 'failed' });
    const other = work.addItem(CUSTOMER, { title: 'Roll out' });
    work.changeRequestAfter(work.addChangeRequest(other, { title: 'Rollout' }), hiddenFailed);
    const empty = work.addItem(CUSTOMER, { title: 'Pick a vendor' });
    const waiting = work.addItem(CUSTOMER, { title: 'Use the vendor' });
    work.addChangeRequest(waiting, { title: 'Vendor' });
    work.itemAfter(waiting, empty);
    group('12', 'Fix the loop', [{ id: stopped }]);
    group('13', 'Audit sessions', [{ id: later, state: 'todo' }]);
    group('14', 'Roll out', [{ id: other, state: 'todo' }]);
    group('15', 'Pick a vendor', [{ id: empty, state: 'todo' }]);
    group('16', 'Use the vendor', [{ id: waiting, state: 'todo' }]);

    const blocked = await status.blocked(place, 'me', EVERYONE);

    expect(blocked.requests).toEqual([
      {
        id: later,
        number: '13',
        title: 'Audit sessions',
        why: ['Waits on Request 12 Fix the loop, which was stopped.'],
      },
      {
        id: other,
        number: '14',
        title: 'Roll out',
        why: ['Waits on earlier work, which was stopped.'],
      },
      {
        id: waiting,
        number: '16',
        title: 'Use the vendor',
        why: ['Waits on Request 15 Pick a vendor, which has not started yet.'],
      },
    ]);
    expect(JSON.stringify(blocked)).not.toContain('Secret');
    expect(JSON.stringify(blocked)).not.toMatch(OPERATOR_WORDS);
  });

  it('calls a request stale only when none of its parts moved', async () => {
    const { work, group, status } = world();
    const old = work.addItem(CUSTOMER, { title: 'Old', status: 'in_progress' });
    work.addChangeRequest(old, { title: 'Old work', status: 'design', movedAt: ago(10) });
    const partOld = work.addItem(CUSTOMER, { title: 'Part old', status: 'in_progress' });
    work.addChangeRequest(partOld, { title: 'Slow', status: 'design', movedAt: ago(12) });
    const partNew = work.addItem(CUSTOMER, { title: 'Part new', status: 'in_progress' });
    work.addChangeRequest(partNew, { title: 'Fresh', status: 'design', movedAt: ago(1) });
    group('20', 'Old', [{ id: old }]);
    group('21', 'Two parts', [{ id: partOld }, { id: partNew }]);

    const stale = await status.stale(place, 'me', EVERYONE);

    expect(stale.days).toBe(7);
    expect(stale.requests).toEqual([
      { id: old, number: '20', title: 'Old', lastMovedAt: ago(10).toISOString() },
    ]);
    expect((await status.stale(place, 'me', EVERYONE, 11)).requests).toEqual([]);
    expect(JSON.stringify(stale)).not.toMatch(OPERATOR_WORDS);
  });

  it('is ready to close only when every open part is, with the lines nothing covered', async () => {
    const { work, group, status } = world();
    const ready = work.addItem(CUSTOMER, { title: 'Ready', doneWhen: ['It shows', 'It logs out'] });
    work.addChangeRequest(ready, { title: 'Show', status: 'completed', covers: ['It shows'] });
    const doneAlready = work.addItem(CUSTOMER, { title: 'Done part', status: 'done' });
    const partReady = work.addItem(CUSTOMER, { title: 'Part ready' });
    work.addChangeRequest(partReady, { title: 'Delivered', status: 'completed' });
    const partOpen = work.addItem(CUSTOMER, { title: 'Part open' });
    work.addChangeRequest(partOpen, { title: 'Going', status: 'design' });
    group('30', 'Ready', [{ id: ready }, { id: doneAlready, state: 'done' }]);
    group('31', 'Half', [{ id: partReady }, { id: partOpen }]);

    const result = await status.readyToClose(place, 'me', EVERYONE);

    expect(result.requests).toEqual([
      { id: ready, number: '30', title: 'Ready', notCovered: ['It logs out'] },
    ]);
    expect(JSON.stringify(result)).not.toMatch(OPERATOR_WORDS);
  });

  it('reads only the requests of the projects the person may see', async () => {
    const { work, group, status } = world();
    const old = work.addItem(CUSTOMER, { title: 'Old', status: 'in_progress' });
    work.addChangeRequest(old, { title: 'Old work', status: 'design', movedAt: ago(10) });
    group('40', 'Old', [{ id: old }], ['project-2']);

    expect(
      (await status.stale({ ...place, projectIds: ['project-1'] }, 'me', EVERYONE)).requests,
    ).toEqual([]);
    expect((await status.stale({ ...place, projectIds: [] }, 'me', EVERYONE)).requests).toEqual([]);
    expect((await status.stale(place, 'me', EVERYONE)).requests).toHaveLength(1);
    expect((await status.blocked({ ...place, projectIds: [] }, 'me', EVERYONE)).requests).toEqual(
      [],
    );
  });
});
