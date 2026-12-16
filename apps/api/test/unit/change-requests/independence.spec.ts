// Reviewer independence (review-levels Phase 4).
//
// The rule is small, and every branch of it is a decision that would
// otherwise be made by accident: what a level demands, what a same-row
// reviewer means, what a same-family reviewer means, and — the one that
// matters most — what happens when the answer is not knowable. "We could not
// tell" must never read as a pass, because that is exactly how an L3 silently
// becomes an L2 and the change gets stamped with a review it never had.

import { describe, expect, it } from 'vitest';

import type { AgentIdentity } from '../../../src/change-requests/core/domain/independence.js';
import {
  checkIndependence,
  type IndependencePolicy,
  requirementAt,
} from '../../../src/change-requests/core/domain/independence.js';
import {
  INDEPENDENCE_SETTINGS,
  independencePolicyFromFrozen,
} from '../../../src/change-requests/core/domain/independence-policy.js';

const claude: AgentIdentity = {
  id: 'a1',
  name: 'claude-code-headless',
  type: 'model',
  family: 'anthropic',
  mode: 'headless',
};
const claudeAgain: AgentIdentity = {
  id: 'a2',
  name: 'claude-reviewer',
  type: 'model',
  family: 'anthropic',
  mode: 'headless',
};
const other: AgentIdentity = {
  id: 'a3',
  name: 'dsh-qwen3-8-headless-reviewer',
  type: 'model',
  family: 'qwen',
  mode: 'headless',
};
// Model-backed but with no lineage declared — the case the family rule must
// still refuse.
const unlabelled: AgentIdentity = {
  id: 'a4',
  name: 'mystery',
  type: 'model',
  family: null,
  mode: 'headless',
};

// A person in their own editor with Claude at hand (harness-session-modes
// D8): the person is the independence, whatever family the model is.
const personWithClaude: AgentIdentity = {
  id: 'a7',
  name: 'claude-code-user-session',
  type: 'model',
  family: 'anthropic',
  mode: 'user_session',
};

// Not model-backed at all: a person, and the canned Null agent.
const person: AgentIdentity = {
  id: 'a5',
  name: 'human',
  type: 'human',
  family: null,
  mode: null,
};
const nullAgent: AgentIdentity = { id: 'a6', name: 'null', type: 'null', family: null, mode: null };

describe('the independence policy (review-independence-setting)', () => {
  const strict: IndependencePolicy = { 1: 'none', 2: 'agent', 3: 'family' };

  it('demands nothing at any level by default', async () => {
    expect(await independencePolicyFromFrozen(null)).toEqual({ 1: 'none', 2: 'none', 3: 'none' });
  });

  it('reads each level from its frozen setting', async () => {
    const frozen = {
      [INDEPENDENCE_SETTINGS[2].key]: 'agent',
      [INDEPENDENCE_SETTINGS[3].key]: 'family',
    };
    expect(await independencePolicyFromFrozen(frozen)).toEqual(strict);
  });

  it('answers the level, and holds a panel member to agent at most', () => {
    expect(requirementAt(strict, 1)).toBe('none');
    expect(requirementAt(strict, 2)).toBe('agent');
    expect(requirementAt(strict, 3)).toBe('family');
    expect(requirementAt(strict, 3, 'member')).toBe('agent');
    expect(requirementAt(strict, 3, 'consolidator')).toBe('family');
  });
});

describe('checkIndependence at L2 (agent)', () => {
  it('refuses the same agent row reviewing its own work', () => {
    expect(checkIndependence('agent', claude, claude)).toEqual({
      ok: false,
      reason: 'same_agent',
    });
  });

  it('accepts a different agent row, same family', () => {
    expect(checkIndependence('agent', claudeAgain, claude)).toEqual({ ok: true });
  });

  it('accepts an unlabelled agent — L2 asks nothing about lineage', () => {
    expect(checkIndependence('agent', unlabelled, claude)).toEqual({ ok: true });
  });
});

describe('checkIndependence at L3 (family)', () => {
  it('refuses a different row of the same family — that is a second pass', () => {
    expect(checkIndependence('family', claudeAgain, claude)).toEqual({
      ok: false,
      reason: 'same_family',
    });
  });

  it('accepts a different family', () => {
    expect(checkIndependence('family', other, claude)).toEqual({ ok: true });
  });

  it('refuses when either family is undeclared, rather than guessing', () => {
    expect(checkIndependence('family', unlabelled, claude)).toEqual({
      ok: false,
      reason: 'unknown_family',
    });
    expect(checkIndependence('family', other, unlabelled)).toEqual({
      ok: false,
      reason: 'unknown_family',
    });
  });
});

describe('an agent with no model behind it', () => {
  it('satisfies L3 on a different row alone — a person is not a model family', () => {
    expect(checkIndependence('family', person, claude)).toEqual({ ok: true });
    expect(checkIndependence('family', claude, person)).toEqual({ ok: true });
  });

  it('does the same for the canned Null agent, on a DIFFERENT row', () => {
    expect(checkIndependence('family', nullAgent, person)).toEqual({ ok: true });
  });

  it('still refuses the same row, model-backed or not', () => {
    expect(checkIndependence('family', person, person)).toEqual({
      ok: false,
      reason: 'same_agent',
    });
  });
});

// The hermetic pipeline assigns the ONE Null agent to every activity, so
// producer and validator are the same row by construction. Failing that is a
// statement about the fixture, not about assurance: the Null agent authors
// nothing, so there is no author for a reviewer to be independent of.
describe('the canned Null agent on the same row', () => {
  it('satisfies both levels — there is no author to be independent of', () => {
    expect(checkIndependence('agent', nullAgent, nullAgent)).toEqual({ ok: true });
    expect(checkIndependence('family', nullAgent, nullAgent)).toEqual({ ok: true });
  });

  it('exempts the pair when either side is Null, whichever side it is', () => {
    expect(checkIndependence('family', nullAgent, claude)).toEqual({ ok: true });
    expect(checkIndependence('family', claude, nullAgent)).toEqual({ ok: true });
  });

  // The floor this must not weaken. `same_agent` exists because an author may
  // not approve their own change — a person is exactly that case.
  it('does NOT extend to a person or a system agent reviewing itself', () => {
    expect(checkIndependence('agent', person, person)).toEqual({
      ok: false,
      reason: 'same_agent',
    });
    expect(checkIndependence('agent', claude, claude)).toEqual({
      ok: false,
      reason: 'same_agent',
    });
  });
});

describe('an unresolvable producer', () => {
  it('is a violation, never a pass — at either level', () => {
    expect(checkIndependence('agent', claude, null)).toEqual({
      ok: false,
      reason: 'unknown_family',
    });
    expect(checkIndependence('family', other, null)).toEqual({
      ok: false,
      reason: 'unknown_family',
    });
  });
});

describe("checkIndependence at L3 — a user session is the person's pass (D8)", () => {
  it('lets a person in their own Claude editor review a Claude-produced design', () => {
    expect(checkIndependence('family', personWithClaude, claude)).toEqual({ ok: true });
  });

  it('still refuses an unattended same-family pass', () => {
    expect(checkIndependence('family', claudeAgain, claude)).toEqual({
      ok: false,
      reason: 'same_family',
    });
  });

  it('a hosted auto-session is still a model pass', () => {
    const hosted: AgentIdentity = { ...personWithClaude, mode: 'auto_session' };
    expect(checkIndependence('family', hosted, claude)).toEqual({
      ok: false,
      reason: 'same_family',
    });
  });
});

// subscription-fallback D9 — a validator with a subscription chain is independent when its main is
// of another family than the producer's, or, when its main is the producer's family, when a link
// is of another; that family is then excluded from its run.
describe('independence over a subscription chain', () => {
  it('a Claude-main validator with a Codex link, reviewing Claude, passes with anthropic excluded', () => {
    expect(checkIndependence('family', claudeAgain, claude, ['openai'])).toEqual({
      ok: true,
      excludeFamilies: ['anthropic'],
    });
  });

  // four-subscription-pairs.md — judged between the assigned agents: a main of another family is
  // independent, and its fallback may run even when it is the producer's family.
  it('a validator whose main is of another family passes with nothing excluded', () => {
    expect(checkIndependence('family', other, claude, ['anthropic'])).toEqual({ ok: true });
  });

  it('fails same_family only when every link is the producer family', () => {
    expect(checkIndependence('family', claudeAgain, claude, ['anthropic'])).toEqual({
      ok: false,
      reason: 'same_family',
    });
    expect(checkIndependence('family', { ...claudeAgain, family: null }, claude, [null])).toEqual({
      ok: false,
      reason: 'unknown_family',
    });
  });

  it('an agent with no chain gets the verdict it always got', () => {
    expect(checkIndependence('family', claudeAgain, claude, [])).toEqual(
      checkIndependence('family', claudeAgain, claude),
    );
    expect(checkIndependence('family', other, claude, [])).toEqual({ ok: true });
  });

  it('the same agent row is never independent of itself, chain or not', () => {
    expect(checkIndependence('family', claude, claude, ['openai'])).toEqual({
      ok: false,
      reason: 'same_agent',
    });
  });
});
