import { describe, expect, it } from 'vitest';

import {
  type ActCall,
  type ActRoute,
  actRoute,
} from '../../../src/platform/core/agent-approvals/act-route.js';

const FLAGS = [
  'reversible',
  'personOnly',
  'ownRequest',
  'onItself',
  'cards',
  'cardEveryAct',
] as const satisfies readonly (keyof ActCall)[];

const every = (way: ActCall['way']): ActCall[] =>
  FLAGS.reduce<ActCall[]>(
    (calls, flag) => [
      ...calls.map((call) => ({ ...call, [flag]: true })),
      ...calls.map((call) => ({ ...call, [flag]: false })),
    ],
    [
      { way, decision: 'alone' },
      { way, decision: 'approval' },
    ],
  );

const where = (way: ActCall['way'], route: ActRoute): ActCall[] =>
  every(way).filter((call) => actRoute(call) === route);

describe('how an act is carried out', () => {
  it('an editor asked already: always now', () => {
    expect(where('editor', 'now')).toHaveLength(128);
  });

  it('a System follows the policy', () => {
    expect(where('system', 'now').every(({ decision }) => decision === 'alone')).toBe(true);
    expect(where('system', 'request').every(({ decision }) => decision === 'approval')).toBe(true);
    expect(where('system', 'card')).toEqual([]);
  });

  it('a step acts alone only on another change request, or withdraws its own request', () => {
    expect(where('step', 'now')).toEqual(
      every('step').filter(
        ({ decision, reversible, ownRequest, onItself }) =>
          ownRequest === true || (decision === 'alone' && !reversible && !onItself),
      ),
    );
    expect(where('step', 'card')).toEqual([]);
  });

  it('a conversation shows a card unless its access or a reversible act lets it run', () => {
    expect(where('conversation', 'request')).toEqual([]);
    expect(where('conversation', 'now').some(({ personOnly }) => personOnly)).toBe(false);
    expect(where('conversation', 'now')).toEqual(
      every('conversation').filter(
        ({ decision, reversible, personOnly, cards, cardEveryAct }) =>
          !personOnly && (!cards || (decision === 'alone' && reversible && !cardEveryAct)),
      ),
    );
  });

  it('a conversation with nothing said of its access shows a card', () => {
    expect(actRoute({ way: 'conversation', decision: 'approval' })).toBe('card');
  });
});
