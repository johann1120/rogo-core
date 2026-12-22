import { describe, expect, it, vi } from 'vitest';
import { SiteAskNotFound } from '../../../agent-execution/core/assist/site-ask-reads.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { GrantPlace, Place } from '../../../shared/core/domain/permission.js';
import { FakeBaseMoves } from '../../../shared/core/ports/__fakes__/FakeBaseMoves.js';
import { FakeOrgDirectory } from '../../../shared/core/ports/__fakes__/FakeOrgDirectory.js';
import type { RequestRow } from '../../../work-tracking/core/ports/RequestReads.port.js';
import { coreActivity } from './core-activity.js';
import { HIDDEN_REQUEST_WORK } from './work-activity.js';

const customerId = 'customer';
const productId = 'product';
const conversation = {
  id: 'conversation',
  purpose: 'assist',
  customerId,
  ref: { kind: 'work_item', subjectId: 'work' },
};
const window = { since: '2026-01-01T00:00:00Z', until: '2026-01-10T00:00:00Z' };
const at = new Date('2026-01-04T00:00:00Z');

function setup() {
  const org = new FakeOrgDirectory({
    clients: [],
    customers: [{ id: customerId, name: 'Shop', clientId: 'client' }],
    products: [
      {
        id: productId,
        name: 'Store',
        customerId,
        projects: ['a', 'b'].map((id) => ({ id, name: id, productId })),
      },
      {
        id: 'other',
        name: 'Other',
        customerId,
        projects: [{ id: 'c', name: 'c', productId: 'other' }],
      },
    ],
    repositories: ['a', 'b', 'c'].map((id) => ({
      id,
      name: id,
      defaultBranch: 'main',
      projectId: id,
    })),
  });
  const moves = new FakeBaseMoves();
  for (const id of ['a', 'b', 'c']) {
    moves.addRepository(id, { at: new Date(0) });
    moves.land(id, ['src/a.ts'], at, id);
  }
  moves.merge('a', [['src/fix.ts']], at, 'visible');
  moves.merge('a', [['src/another.ts']], at, 'hidden');
  const row: RequestRow = {
    id: 'work',
    kind: 'request',
    number: 'RQ-1',
    title: 'Visible',
    text: '',
    createdBy: { id: 'creator', name: 'Sam', me: false },
    createdAt: at.toISOString(),
    updatedAt: at.toISOString(),
    completedAt: null,
    state: 'done',
    projectIds: ['a'],
    changeRequestIds: ['visible'],
  };
  const current = vi.fn(() =>
    Promise.resolve([
      row,
      { ...row, title: 'Hidden', projectIds: ['a', 'b'], changeRequestIds: ['hidden'] },
    ]),
  );
  const placeOf = vi.fn<() => Promise<Place | null>>().mockResolvedValue({ customerId, productId });
  const placesWith = vi.fn<() => GrantPlace[]>().mockReturnValue([{ kind: 'project', id: 'a' }]);
  const owner = vi.fn(() => Promise.resolve({ customerId, projectIds: ['a', 'b'] }));
  const intake = vi.fn(() => Promise.resolve({ customerId, workItemId: 'work' }));
  const mount = coreActivity({
    org,
    moves: () => moves,
    requests: { current },
    placeOf,
    owner,
    intake,
    viewer: (sub) => Promise.resolve(Viewer.person(sub, { personId: 'writer', placesWith })),
  });
  return { mount, placeOf, placesWith, current, owner, intake };
}

describe('Core Ask activity', () => {
  it('rechecks work.view projects and request visibility on every call and keeps the product boundary', async () => {
    const { mount, placesWith, current } = setup();
    const read = await mount(conversation);
    if (!read) throw new Error('Missing activity');
    const result = await read('person', window);
    expect(placesWith).toHaveBeenCalledWith('work.view');
    expect(current).toHaveBeenCalledWith(
      { customerId, projectIds: ['a'], me: 'writer' },
      new Date(window.since),
      expect.any(Viewer),
    );
    expect(result.rows.map((row) => row.what)).toEqual(['a', 'Visible', HIDDEN_REQUEST_WORK]);
    expect(result.rows[1]).toMatchObject({ request: 'RQ-1', requestedBy: 'Sam' });
    expect(result.totals).toMatchObject([
      { person: 'Rogo', changes: 2 },
      { person: 'Seed', changes: 1 },
    ]);
    placesWith.mockReturnValue([{ kind: 'customer', id: customerId }]);
    const all = await read('person', window);
    expect(all.rows.map((row) => row.what)).toEqual(['a', 'Visible', 'Hidden', 'b']);
    placesWith.mockReturnValue([]);
    await expect(read('person', window)).rejects.toBeInstanceOf(SiteAskNotFound);
  });
  it('requires one product for all work item and intake projects', async () => {
    const { mount, placeOf, owner, intake } = setup();
    placeOf.mockResolvedValue({ customerId });
    expect(await mount(conversation)).toBeTypeOf('function');
    const aboutIntake = { ...conversation, ref: { kind: 'intake', subjectId: 'intake' } };
    expect(await mount(aboutIntake)).toBeTypeOf('function');
    expect(intake).toHaveBeenCalledWith('intake');
    expect(owner).toHaveBeenLastCalledWith('work');
    owner.mockResolvedValue({ customerId, projectIds: ['a', 'c'] });
    expect(await mount(aboutIntake)).toBeNull();
    expect(await mount(conversation)).toBeNull();
    expect(await mount({ ...conversation, ref: { kind: 'ask' } })).toBeNull();
  });
  it('uses the registered subject place for CR and product starts and refuses changed scope or invalid windows', async () => {
    const { mount, placeOf } = setup();
    for (const kind of ['product', 'project', 'area', 'idea', 'cr']) {
      const read = await mount({ ...conversation, ref: { kind, subjectId: 'subject' } });
      expect(read).toBeTypeOf('function');
    }
    const read = await mount(conversation);
    if (!read) throw new Error('Missing activity');
    await expect(read('person', { ...window, since: window.until })).rejects.toBeInstanceOf(
      SiteAskNotFound,
    );
    placeOf.mockResolvedValue({ customerId: 'another', productId });
    expect(await mount(conversation)).toBeNull();
    await expect(read('person', window)).rejects.toBeInstanceOf(SiteAskNotFound);
    expect(await mount({ ...conversation, askAccess: 'site' })).toBeNull();
  });
});
