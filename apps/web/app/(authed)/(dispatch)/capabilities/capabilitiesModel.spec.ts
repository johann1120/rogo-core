// The Capabilities page's model: members by repository with what is under each, a member gone
// from its code map kept and marked; the picker's options (each repository a group, its tree,
// cross-cutting left out, a repository with no code map a note, a functional area another
// capability holds — itself or on its branch — not pickable and saying by which); and what the
// dialog checks before it sends.

import type { Capability, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { chosenKeys } from '@/governance/components/functional-areas/areaTree';

import {
  API_REPO,
  codeMaps,
  oldCheckoutCapability,
  PAYMENTS,
  paymentsCapability,
  WEB_REPO,
} from './__fixtures__/capabilities';
import {
  areasUnder,
  checkDraft,
  memberKey,
  memberOptions,
  membersByRepository,
  membersLine,
  membersOf,
  takenBy,
  underWords,
} from './capabilitiesModel';

const MAPS = codeMaps();
const CAPABILITIES = [oldCheckoutCapability(), paymentsCapability()];

describe('the list', () => {
  it('groups a capability’s members by repository, each with how many functional areas are under it', () => {
    expect(membersByRepository(paymentsCapability(), MAPS)).toEqual([
      {
        repositoryId: API_REPO,
        repositoryName: 'ledgerly-api',
        members: [
          { repositoryId: API_REPO, functionalAreaId: 'payments', name: 'Payments', under: 2 },
        ],
      },
      {
        repositoryId: WEB_REPO,
        repositoryName: 'ledgerly-web',
        members: [
          {
            repositoryId: WEB_REPO,
            functionalAreaId: 'payments-ui',
            name: 'Payments UI',
            under: 1,
          },
        ],
      },
    ]);
    expect(membersLine(paymentsCapability())).toBe('2 members in 2 repositories');
    expect(underWords(0)).toBe('');
    expect(underWords(1)).toBe('and the one under it');
    expect(underWords(2)).toBe('and the 2 under it');
  });

  it('keeps a member gone from its code map, with no name and nothing under it', () => {
    expect(membersByRepository(oldCheckoutCapability(), MAPS)[0]?.members).toEqual([
      { repositoryId: WEB_REPO, functionalAreaId: 'old-checkout', name: null, under: 0 },
    ]);
    expect(membersLine(oldCheckoutCapability())).toBe('1 member in 1 repository');
  });

  it('counts everything under a functional area, at any depth', () => {
    const shop = MAPS[0]?.areas ?? [];
    expect(areasUnder(shop, 'payments')).toEqual(['refunds', 'cards']);
    expect(areasUnder(shop, 'cards')).toEqual([]);
  });
});

describe('the member picker', () => {
  it('says which capability holds a functional area, itself or on its branch', () => {
    const at = (repositoryId: string, functionalAreaId: string) =>
      takenBy(CAPABILITIES, MAPS, null, { repositoryId, functionalAreaId });
    expect(at(API_REPO, 'payments')).toBe('in Payments');
    expect(at(API_REPO, 'cards')).toBe('a branch of Payments');
    expect(at(WEB_REPO, 'checkout')).toBe('a branch of Payments');
    expect(at(WEB_REPO, 'old-checkout')).toBe('in Old checkout');
    expect(at(API_REPO, 'ledger')).toBeNull();
    // The capability being edited does not hold its own members against itself.
    expect(
      takenBy(CAPABILITIES, MAPS, PAYMENTS, { repositoryId: API_REPO, functionalAreaId: 'cards' }),
    ).toBeNull();
  });

  it('offers each repository’s tree, cross-cutting left out, taken ones not pickable', () => {
    const options = memberOptions(MAPS, CAPABILITIES, null);
    const row = (value: string) => options.find((o) => o.value === value);
    expect(options.map((o) => [o.group, o.label, o.depth ?? 0])).toEqual([
      ['ledgerly-api', 'Payments', 0],
      ['ledgerly-api', 'Refunds', 1],
      ['ledgerly-api', 'Cards', 2],
      ['ledgerly-api', 'Ledger', 0],
      ['ledgerly-web', 'Payments UI', 0],
      ['ledgerly-web', 'Checkout', 1],
      ['ledgerly-web', 'Ledger view', 0],
      ['ledgerly-site', 'No code map yet, so there are no functional areas to pick.', 0],
    ]);
    expect(row(`${API_REPO}:payments`)).toMatchObject({ disabled: true, aside: 'in Payments' });
    expect(row(`${API_REPO}:refunds`)).toMatchObject({
      disabled: true,
      aside: 'a branch of Payments',
    });
    expect(row(`${API_REPO}:ledger`)).toMatchObject({ disabled: false, aside: 'ledger' });
    expect(row(`${API_REPO}:refunds`)?.keywords).toEqual(['refunds', 'ledgerly-api', 'Payments']);
    expect(options.at(-1)).toMatchObject({ disabled: true, group: 'ledgerly-site' });
  });

  // Plan step 4.3 (functional-area-hierarchy): as the functional area picker does.
  it('folds level 3 under its level 2 until a search, and gives each row below a root its path', () => {
    const options = memberOptions(MAPS, CAPABILITIES, null);
    const row = (value: string) => options.find((o) => o.value === value);
    expect(row(`${API_REPO}:cards`)).toMatchObject({
      context: 'Payments › Refunds',
      collapsedUnder: `${API_REPO}:refunds`,
    });
    expect(row(`${API_REPO}:refunds`)).toMatchObject({ context: 'Payments' });
    expect(row(`${API_REPO}:refunds`)).not.toHaveProperty('collapsedUnder');
    expect(row(`${API_REPO}:payments`)).not.toHaveProperty('context');
    expect(row(`${WEB_REPO}:checkout`)).toMatchObject({ context: 'Payments UI' });
    expect(options.filter((o) => o.collapsedUnder !== undefined)).toHaveLength(1);
  });

  it('turns the picked keys into members, keeping one the code maps no longer know', () => {
    const gone = { repositoryId: WEB_REPO, functionalAreaId: 'old-checkout' };
    expect(
      membersOf([memberKey(gone), `${API_REPO}:ledger`, 'nowhere:at-all'], [gone], MAPS),
    ).toEqual([gone, { repositoryId: API_REPO, functionalAreaId: 'ledger' }]);
  });

  // Plan steps 2.4 and 4.3: a member saved under an id the map has since renamed counts as what
  // it became, as the api reads it.
  describe('a member saved under a former id', () => {
    const RENAMED: RepositoryFunctionalAreas[] = MAPS.map((map) =>
      map.repositoryId === API_REPO
        ? {
            ...map,
            areas: map.areas.map((a) => (a.id === 'ledger' ? { ...a, formerly: ['books'] } : a)),
          }
        : map,
    );
    const BOOKS: Capability = {
      ...paymentsCapability(),
      id: '00000000-0000-4000-8000-0000000000b1',
      name: 'Books',
      members: [
        {
          repositoryId: API_REPO,
          functionalAreaId: 'books',
          repositoryName: 'ledgerly-api',
          functionalAreaName: 'Ledger',
        },
      ],
    };
    const books = { repositoryId: API_REPO, functionalAreaId: 'books' };

    it('holds what it became against another capability', () => {
      expect(
        takenBy([BOOKS], RENAMED, null, { repositoryId: API_REPO, functionalAreaId: 'ledger' }),
      ).toBe('in Books');
      expect(
        memberOptions(RENAMED, [BOOKS], null).find((o) => o.value === `${API_REPO}:ledger`),
      ).toMatchObject({ disabled: true, aside: 'in Books' });
      // Not against itself.
      expect(
        takenBy([BOOKS], RENAMED, BOOKS.id, { repositoryId: API_REPO, functionalAreaId: 'ledger' }),
      ).toBeNull();
    });

    it('ticks what it became, and stays as saved until that is unpicked', () => {
      const keys = chosenKeys(RENAMED, [books]);
      expect(keys).toEqual([`${API_REPO}:ledger`]);
      expect(membersOf([...keys, `${WEB_REPO}:ledger`], [books], RENAMED)).toEqual([
        books,
        { repositoryId: WEB_REPO, functionalAreaId: 'ledger' },
      ]);
      expect(membersOf([], [books], RENAMED)).toEqual([]);
    });
  });
});

describe('the dialog’s own checks', () => {
  const draft = {
    name: 'Ledger',
    purpose: '',
    members: [{ repositoryId: API_REPO, functionalAreaId: 'ledger' }],
  };

  it('lets a named capability with a member go', () => {
    expect(checkDraft(draft, CAPABILITIES, null, 'Ledgerly')).toEqual({});
  });

  it('asks for a name, one not in use (any case), and a member', () => {
    expect(
      checkDraft({ ...draft, name: '  ', members: [] }, CAPABILITIES, null, 'Ledgerly'),
    ).toEqual({
      name: 'Name the capability.',
      members: 'Pick at least one functional area.',
    });
    expect(checkDraft({ ...draft, name: 'payments ' }, CAPABILITIES, null, 'Ledgerly')).toEqual({
      name: 'Ledgerly already has a capability of that name.',
    });
    // Its own name is not taken from itself.
    expect(checkDraft({ ...draft, name: 'Payments' }, CAPABILITIES, PAYMENTS, 'Ledgerly')).toEqual(
      {},
    );
  });
});
