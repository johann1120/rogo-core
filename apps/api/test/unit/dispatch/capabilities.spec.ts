// One functional area across repositories, the pure part and the service
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 10, "Tests" → Rules): one capability per
// functional area; a parent in one capability refuses its child in another, and the reverse; a
// member counts with its children (`capabilityOf`, the functional area index's count); a
// repository of another customer refused; a member gone from the code map kept and marked; the
// suggestions — an id in two repositories and in no capability.

import { describe, expect, it } from 'vitest';
import { CapabilityService } from '../../../src/dispatch/core/capabilities/CapabilityService.js';
import { CapabilityRefusedError } from '../../../src/dispatch/core/capabilities/errors.js';
import { FakeCapabilityStore } from '../../../src/dispatch/core/capabilities/ports/__fakes__/FakeCapabilityStore.js';
import {
  type CapabilityTree,
  capabilityOf,
  checkMembers,
  onOneBranch,
  type Trees,
} from '../../../src/dispatch/core/capabilities/rules.js';
import {
  areaIndex,
  capabilityCount,
  capabilityTouches,
} from '../../../src/dispatch/core/in-flight/area-index.js';
import type { CapabilityMapEntry } from '../../../src/dispatch/core/ports/CapabilityMap.port.js';
import type { AreaTree } from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import type { OrgRepository } from '../../../src/organization/core/ports/OrgDirectory.port.js';
import {
  areaTree,
  CUSTOMER,
  OTHER_CUSTOMER,
  PROJECT,
  REPO,
  REPO_B,
} from '../../_helpers/dispatch.js';

// Another customer's repository.
const THEIRS = '00000000-0000-4000-8000-00000000e009';

// The shop: `payments` with `refunds` under it and `cards` under that; `ledger` beside it;
// `shared` cut across.
const SHOP = areaTree([
  { id: 'payments' },
  { id: 'refunds', parent: 'payments' },
  { id: 'cards', parent: 'refunds' },
  { id: 'ledger' },
  { id: 'shared', crossCutting: true },
]);
// The books: `payments-ui` with `checkout` under it; `ledger` and `shared` again.
const BOOKS = areaTree([
  { id: 'payments-ui' },
  { id: 'checkout', parent: 'payments-ui' },
  { id: 'ledger' },
  { id: 'shared', crossCutting: true },
]);

// Functional-area-hierarchy 2.2: the rules read each repository's tree as the store builds it
// (parents and former ids), walked by the code map's one traversal — no longer a bare parent map.
const TREES: Trees = new Map([
  [REPO, SHOP],
  [REPO_B, BOOKS],
]);

function entry(id: string, members: [string, string][]): CapabilityMapEntry {
  return {
    id,
    name: id,
    members: members.map(([repositoryId, functionalAreaId]) => ({
      repositoryId,
      functionalAreaId,
    })),
  };
}

// What `checkMembers` refuses these members with, beside those capabilities; null for nothing.
function clashOf(
  members: { repositoryId: string; functionalAreaId: string }[],
  others: CapabilityMapEntry[],
): string | null {
  try {
    checkMembers(members, others, TREES);
    return null;
  } catch (error) {
    if (error instanceof CapabilityRefusedError) return error.refusal;
    throw error;
  }
}

async function refusal(run: () => Promise<unknown>): Promise<CapabilityRefusedError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof CapabilityRefusedError) return error;
    throw error;
  }
  throw new Error('it was not refused');
}

describe('the rules', () => {
  it('two functional areas are on one branch when one is the other, above it or under it', () => {
    const shop = TREES.get(REPO);
    expect(onOneBranch(shop, 'payments', 'payments')).toBe(true);
    expect(onOneBranch(shop, 'payments', 'cards')).toBe(true);
    expect(onOneBranch(shop, 'cards', 'payments')).toBe(true);
    expect(onOneBranch(shop, 'refunds', 'ledger')).toBe(false);
    // An area gone from the code map is on no branch but its own.
    expect(onOneBranch(shop, 'gone', 'payments')).toBe(false);
  });

  it('a functional area counts in one capability', () => {
    const others = [entry('money', [[REPO, 'payments']])];
    let error: unknown;
    try {
      checkMembers([{ repositoryId: REPO, functionalAreaId: 'payments' }], others, TREES);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(CapabilityRefusedError);
    expect((error as CapabilityRefusedError).refusal).toBe('IN_ANOTHER_CAPABILITY');
    expect((error as CapabilityRefusedError).detail.members).toEqual([
      { repositoryId: REPO, functionalAreaId: 'payments' },
    ]);
    // The same id in another repository is another functional area.
    expect(clashOf([{ repositoryId: REPO_B, functionalAreaId: 'payments' }], others)).toBeNull();
  });

  it('a parent in one capability refuses its child in another, at any depth', () => {
    const others = [entry('money', [[REPO, 'payments']])];
    for (const child of ['refunds', 'cards']) {
      expect(clashOf([{ repositoryId: REPO, functionalAreaId: child }], others)).toBe(
        'IN_ANOTHER_CAPABILITY',
      );
    }
  });

  it('a child in one capability refuses its parent in another', () => {
    const others = [entry('card-refunds', [[REPO, 'cards']])];
    for (const parent of ['refunds', 'payments']) {
      expect(clashOf([{ repositoryId: REPO, functionalAreaId: parent }], others)).toBe(
        'IN_ANOTHER_CAPABILITY',
      );
    }
  });

  it('a sibling, or an area of another branch, is free', () => {
    const others = [entry('money', [[REPO, 'refunds']])];
    expect(
      clashOf(
        [
          { repositoryId: REPO, functionalAreaId: 'ledger' },
          { repositoryId: REPO_B, functionalAreaId: 'payments-ui' },
        ],
        others,
      ),
    ).toBeNull();
  });

  it('names every member that clashes, and only those', () => {
    const others = [entry('money', [[REPO, 'payments']]), entry('books', [[REPO_B, 'checkout']])];
    let error: unknown;
    try {
      checkMembers(
        [
          { repositoryId: REPO, functionalAreaId: 'cards' },
          { repositoryId: REPO, functionalAreaId: 'ledger' },
          { repositoryId: REPO_B, functionalAreaId: 'payments-ui' },
        ],
        others,
        TREES,
      );
    } catch (caught) {
      error = caught;
    }
    expect((error as CapabilityRefusedError).detail.members).toEqual([
      { repositoryId: REPO, functionalAreaId: 'cards' },
      { repositoryId: REPO_B, functionalAreaId: 'payments-ui' },
    ]);
    expect((error as CapabilityRefusedError).message).toContain('cards, payments-ui are already');
  });

  it('a functional area counts in the capability of a member that is it or above it', () => {
    const money = entry('money', [
      [REPO, 'payments'],
      [REPO_B, 'payments-ui'],
    ]);
    const capabilities = [money, entry('books', [[REPO_B, 'ledger']])];
    expect(capabilityOf(capabilities, TREES, REPO, 'payments')?.id).toBe('money');
    expect(capabilityOf(capabilities, TREES, REPO, 'cards')?.id).toBe('money');
    expect(capabilityOf(capabilities, TREES, REPO_B, 'checkout')?.id).toBe('money');
    expect(capabilityOf(capabilities, TREES, REPO_B, 'ledger')?.id).toBe('books');
    // Above a member is not under it; the same id in another repository is another area.
    expect(
      capabilityOf([entry('refunds', [[REPO, 'refunds']])], TREES, REPO, 'payments'),
    ).toBeNull();
    expect(capabilityOf(capabilities, TREES, REPO, 'ledger')).toBeNull();
  });
});

// Functional-area-hierarchy 2.4: an id the central list renamed or split still counts, for every
// functional area it became. `payments` was `money-in`; `pay-out` split into `refunds` and `ledger`.
describe('the rules, with former ids', () => {
  const RENAMED: CapabilityTree = {
    areas: [
      { id: 'payments', parent: null, formerly: ['money-in'] },
      { id: 'refunds', parent: 'payments', formerly: ['pay-out'] },
      { id: 'cards', parent: 'refunds', formerly: [] },
      { id: 'ledger', parent: null, formerly: ['pay-out'] },
    ],
  };
  const trees: Trees = new Map([[REPO, RENAMED]]);

  it('a member stored under a former id is on the branch of the area it became', () => {
    expect(onOneBranch(RENAMED, 'money-in', 'cards')).toBe(true);
    expect(onOneBranch(RENAMED, 'cards', 'money-in')).toBe(true);
    // A split id is on the branch of each of its parts, and of nothing beside them.
    expect(onOneBranch(RENAMED, 'pay-out', 'ledger')).toBe(true);
    expect(onOneBranch(RENAMED, 'pay-out', 'payments')).toBe(true);
    expect(onOneBranch(RENAMED, 'money-in', 'ledger')).toBe(false);
  });

  it('refuses a child beside a capability holding its parent under a former id', () => {
    let error: unknown;
    try {
      checkMembers(
        [{ repositoryId: REPO, functionalAreaId: 'cards' }],
        [entry('money', [[REPO, 'money-in']])],
        trees,
      );
    } catch (caught) {
      error = caught;
    }
    expect((error as CapabilityRefusedError).refusal).toBe('IN_ANOTHER_CAPABILITY');
  });

  it('a functional area counts in the capability of a member named by its former id', () => {
    const money = entry('money', [[REPO, 'money-in']]);
    expect(capabilityOf([money], trees, REPO, 'cards')?.id).toBe('money');
    expect(capabilityOf([money], trees, REPO, 'money-in')?.id).toBe('money');
    expect(capabilityOf([money], trees, REPO, 'ledger')).toBeNull();
  });
});

describe('the functional area index, asked of a capability', () => {
  it('counts distinct work touching any member or anything under one, in every repository', () => {
    const index = areaIndex(
      [
        {
          workItemId: 'w1',
          targets: [{ repositoryId: REPO, functionalAreaId: 'payments' }],
        },
        // The same id in the other repository is not a member.
        { workItemId: 'w2', targets: [{ repositoryId: REPO_B, functionalAreaId: 'ledger' }] },
      ],
      [
        {
          id: 'cr1',
          repositoryId: REPO_B,
          areas: {
            declared: ['payments-ui'],
            changed: [{ areaId: 'checkout', files: 2, undeclared: false }],
            unclaimed: 0,
          },
        },
        {
          id: 'cr2',
          repositoryId: REPO,
          areas: { declared: ['cards'], changed: [], unclaimed: 0 },
        },
      ],
    );
    const trees = new Map([
      [REPO, SHOP.areas],
      [REPO_B, BOOKS.areas],
    ]);
    const areasOf = (id: string) => trees.get(id) ?? [];
    const members = [
      { repositoryId: REPO, functionalAreaId: 'payments' },
      { repositoryId: REPO_B, functionalAreaId: 'payments-ui' },
    ];
    // w1 targets payments; cr1 declared and changed under payments-ui, counted once; cr2 declared
    // cards, under payments.
    expect(capabilityCount(index, members, areasOf)).toBe(3);
    expect(
      capabilityCount(index, [{ repositoryId: REPO_B, functionalAreaId: 'checkout' }], areasOf),
    ).toBe(1);
    expect(
      capabilityCount(index, [{ repositoryId: REPO, functionalAreaId: 'ledger' }], areasOf),
    ).toBe(0);

    // The row's chips: every touch with the repository and functional area it touches, each
    // functional area once when a member sits under another member of the same capability.
    const placed = [
      {
        kind: 'work_item',
        id: 'w1',
        how: 'targets',
        repositoryId: REPO,
        functionalAreaId: 'payments',
      },
      {
        kind: 'change_request',
        id: 'cr2',
        how: 'declared',
        repositoryId: REPO,
        functionalAreaId: 'cards',
      },
      {
        kind: 'change_request',
        id: 'cr1',
        how: 'declared',
        repositoryId: REPO_B,
        functionalAreaId: 'payments-ui',
      },
      {
        kind: 'change_request',
        id: 'cr1',
        how: 'changed',
        files: 2,
        undeclared: false,
        repositoryId: REPO_B,
        functionalAreaId: 'checkout',
      },
    ];
    expect(capabilityTouches(index, members, areasOf)).toEqual(placed);
    expect(
      capabilityTouches(
        index,
        [...members, { repositoryId: REPO, functionalAreaId: 'refunds' }],
        areasOf,
      ),
    ).toEqual(placed);
  });
});

describe('CapabilityService', () => {
  const repositories = new Map<string, OrgRepository[]>([
    [
      CUSTOMER,
      [
        { id: REPO, projectId: PROJECT, name: 'shop', defaultBranch: 'main' },
        { id: REPO_B, projectId: PROJECT, name: 'books', defaultBranch: 'main' },
      ],
    ],
    [OTHER_CUSTOMER, [{ id: THEIRS, projectId: PROJECT, name: 'theirs', defaultBranch: 'main' }]],
  ]);

  function serviceOf(
    trees = new Map<string, AreaTree>([
      [REPO, SHOP],
      [REPO_B, BOOKS],
    ]),
  ) {
    const store = new FakeCapabilityStore();
    const service = new CapabilityService({
      store,
      org: { repositoriesOfCustomer: (id) => Promise.resolve(repositories.get(id) ?? []) },
      tree: (id) => Promise.resolve(trees.get(id) ?? null),
    });
    return { store, service, trees };
  }

  const money = {
    customerId: CUSTOMER,
    name: 'Money',
    purpose: 'Taking payments',
    members: [
      { repositoryId: REPO, functionalAreaId: 'payments' },
      { repositoryId: REPO_B, functionalAreaId: 'payments-ui' },
    ],
  };

  it('makes a capability of the customer’s repositories and publishes it as the map', async () => {
    const { service } = serviceOf();
    const made = await service.create(money, 'auth0|jo');
    expect(made).toMatchObject({
      name: 'Money',
      purpose: 'Taking payments',
      createdBy: 'auth0|jo',
    });
    expect(await service.of(CUSTOMER)).toEqual([
      { id: made.id, name: 'Money', members: money.members },
    ]);
    expect(await service.of(OTHER_CUSTOMER)).toEqual([]);
  });

  it('refuses a member in a repository of another customer', async () => {
    const { service, store } = serviceOf();
    const refused = await refusal(() =>
      service.create(
        { ...money, members: [...money.members, { repositoryId: THEIRS, functionalAreaId: 'x' }] },
        'auth0|jo',
      ),
    );
    expect(refused.refusal).toBe('OUTSIDE_CUSTOMER');
    expect(refused.detail.members).toEqual([{ repositoryId: THEIRS, functionalAreaId: 'x' }]);
    expect(store.rows.size).toBe(0);
  });

  it('refuses a member on the branch of another capability’s, and lets a capability keep its own', async () => {
    const { service } = serviceOf();
    const made = await service.create(money, 'auth0|jo');
    const child = await refusal(() =>
      service.create(
        {
          customerId: CUSTOMER,
          name: 'Refunds',
          purpose: null,
          members: [{ repositoryId: REPO, functionalAreaId: 'refunds' }],
        },
        'auth0|jo',
      ),
    );
    expect(child.refusal).toBe('IN_ANOTHER_CAPABILITY');
    // Its own members are not another capability's.
    const renamed = await service.update(made.id, { ...money, name: 'Payments' });
    expect(renamed).toMatchObject({ id: made.id, name: 'Payments', members: money.members });
  });

  it('refuses a name the customer has, and an update of another customer’s capability', async () => {
    const { service } = serviceOf();
    const made = await service.create(money, 'auth0|jo');
    const taken = await refusal(() =>
      service.create(
        { ...money, members: [{ repositoryId: REPO, functionalAreaId: 'ledger' }] },
        'auth0|jo',
      ),
    );
    expect(taken.refusal).toBe('NAME_TAKEN');
    const notFound = await refusal(() =>
      service.update(made.id, { ...money, customerId: OTHER_CUSTOMER, members: [] }),
    );
    expect(notFound.refusal).toBe('NOT_FOUND');
    expect((await refusal(() => service.delete(OTHER_CUSTOMER, made.id))).refusal).toBe(
      'NOT_FOUND',
    );
    await service.delete(CUSTOMER, made.id);
    expect(await service.of(CUSTOMER)).toEqual([]);
  });

  it('names each member, and keeps one gone from the code map with no name', async () => {
    const { service, trees } = serviceOf();
    await service.create(money, 'auth0|jo');
    // The books renamed payments-ui.
    trees.set(REPO_B, areaTree([{ id: 'payments-web' }, { id: 'ledger' }]));
    const { capabilities } = await service.page(CUSTOMER);
    expect(capabilities).toHaveLength(1);
    expect(capabilities[0]).toMatchObject({
      name: 'Money',
      purpose: 'Taking payments',
      createdBy: 'auth0|jo',
      members: [
        {
          repositoryId: REPO,
          functionalAreaId: 'payments',
          repositoryName: 'shop',
          functionalAreaName: 'payments',
        },
        {
          repositoryId: REPO_B,
          functionalAreaId: 'payments-ui',
          repositoryName: 'books',
          functionalAreaName: null,
        },
      ],
    });
    expect(capabilities[0]?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // A repository with no code map known names none of its members either.
    trees.delete(REPO);
    const again = await service.page(CUSTOMER);
    expect(again.capabilities[0]?.members[0]?.functionalAreaName).toBeNull();
  });

  // Functional-area-hierarchy 2.4: a member stored under an id the central list renamed is named
  // as the functional area it became (no rewrite of the store), and is not suggested again.
  it('names a member stored under a former id after the functional area it became', async () => {
    const { service, trees } = serviceOf();
    await service.create(money, 'auth0|jo');
    trees.set(
      REPO_B,
      areaTree([{ id: 'payments-web', formerly: ['payments-ui'] }, { id: 'ledger' }]),
    );
    const { capabilities } = await service.page(CUSTOMER);
    expect(capabilities[0]?.members[1]).toMatchObject({
      functionalAreaId: 'payments-ui',
      functionalAreaName: 'payments-web',
    });
  });

  it('suggests each id in two or more repositories and in no capability, never a cross-cutting one', async () => {
    const { service } = serviceOf();
    const before = await service.page(CUSTOMER);
    expect(before.suggestions).toEqual([
      {
        functionalAreaId: 'ledger',
        name: 'ledger',
        members: [
          { repositoryId: REPO, functionalAreaId: 'ledger', repositoryName: 'shop' },
          { repositoryId: REPO_B, functionalAreaId: 'ledger', repositoryName: 'books' },
        ],
      },
    ]);
    // Once one of them is in a capability, the id is in one repository only.
    await service.create(
      {
        customerId: CUSTOMER,
        name: 'Books',
        purpose: null,
        members: [{ repositoryId: REPO, functionalAreaId: 'ledger' }],
      },
      'auth0|jo',
    );
    expect((await service.page(CUSTOMER)).suggestions).toEqual([]);
  });
});
