// The L3 family rule as a configuration check (review-panels 2.3, R1): which
// types review at L3 and of which producer, and the verdict the save path
// (2.4) and system status (2.7) read for one row — a single agent or a panel.
// Only `same_family` breaks the rule; `same_agent` and `unknown_family` stay
// what they are at run time.

import { describe, expect, it } from 'vitest';
import {
  breaksFamilyRule,
  describeFamilyRuleBreak,
  type FamilyRuleRow,
  familyRuleVerdict,
  subscriptionLinkFamilies,
  validatorProducersAt,
} from '../../../src/agent-execution/core/assignments/family-rule.js';
import type { AgentIdentity } from '../../../src/change-requests/core/domain/independence.js';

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
const gpt: AgentIdentity = {
  id: 'a3',
  name: 'codex-headless-reviewer',
  type: 'model',
  family: 'openai',
  mode: 'headless',
};
const unlabelled: AgentIdentity = {
  id: 'a4',
  name: 'mystery',
  type: 'model',
  family: null,
  mode: 'headless',
};
const nullAgent: AgentIdentity = { id: 'a6', name: 'null', type: 'null', family: null, mode: null };

describe('validatorProducersAt(3)', () => {
  it('maps every L3 reviewer of the default definitions to its producer', () => {
    expect(Object.fromEntries(validatorProducersAt(3))).toEqual({
      design_review_l3: 'solution_architect',
      // mvp-rework 07 (design split): the detailed design's gate.
      detailed_design_review_l3: 'detailed_design',
      plan_review_l3: 'release_planner',
      code_review_l3: 'developer',
      local_verification: 'developer',
      // final-review-sends-fixes-to-developer 3.1: the final review's fixes are the developer's.
      cr_reviewer: 'developer',
    });
  });

  it("sets the merge gate's cr_reviewer apart from the developer, who fixes what it rejects", () => {
    for (const level of [1, 2, 3] as const) {
      expect(validatorProducersAt(level).get('cr_reviewer')).toBe('developer');
    }
  });

  it('leaves out the retired design lenses: no gate runs them at L3', () => {
    const map = validatorProducersAt(3);
    for (const type of ['design_review_security', 'design_review_ops', 'design_review_cost']) {
      expect(map.has(type), type).toBe(false);
    }
  });

  it('leaves out the L1 and L2 reviewers', () => {
    const map = validatorProducersAt(3);
    for (const type of [
      'design_review_l1',
      'design_review_l2',
      'plan_review_l2',
      'code_review_l1',
    ]) {
      expect(map.has(type)).toBe(false);
    }
  });
});

describe('subscriptionLinkFamilies', () => {
  it("reads each link's family from its profile's harness, null for an unknown profile", () => {
    expect(
      subscriptionLinkFamilies([
        { profile: 'headless-codex-gpt-6-1-sol', effort: 'high' },
        { profile: 'headless-claude-sonnet-5-5', effort: 'high' },
        { profile: 'no-such-profile', effort: 'high' },
      ]),
    ).toEqual(['openai', 'anthropic', null]);
    expect(subscriptionLinkFamilies([])).toEqual([]);
  });
});

describe('familyRuleVerdict — a single agent', () => {
  it('passes an agent of another family', () => {
    expect(
      familyRuleVerdict({
        requirement: 'family',
        producer: claude,
        row: { agent: gpt, linkFamilies: [] },
      }),
    ).toEqual({ ok: true });
  });

  it('is same_family for an agent of the producer family', () => {
    const verdict = familyRuleVerdict({
      requirement: 'family',
      producer: claude,
      row: { agent: claudeAgain, linkFamilies: [] },
    });
    expect(verdict).toEqual({ ok: false, reason: 'same_family' });
    expect(breaksFamilyRule(verdict)).toBe(true);
  });

  it('passes a same-family agent with a link of another family, as the run does', () => {
    expect(
      familyRuleVerdict({
        requirement: 'family',
        producer: claude,
        row: { agent: claudeAgain, linkFamilies: ['openai'] },
      }),
    ).toEqual({ ok: true, excludeFamilies: ['anthropic'] });
  });

  it('has nothing to say short of family', () => {
    for (const requirement of ['none', 'agent'] as const) {
      expect(
        familyRuleVerdict({
          requirement,
          producer: claude,
          row: { agent: claude, linkFamilies: [] },
        }),
      ).toEqual({ ok: true });
    }
  });

  it('keeps the canned Null exemption', () => {
    expect(
      familyRuleVerdict({
        requirement: 'family',
        producer: nullAgent,
        row: { agent: nullAgent, linkFamilies: [] },
      }),
    ).toEqual({ ok: true });
  });

  it('reports same_agent and unknown_family without breaking the family rule', () => {
    const sameAgent = familyRuleVerdict({
      requirement: 'family',
      producer: claude,
      row: { agent: claude, linkFamilies: [] },
    });
    const unknown = familyRuleVerdict({
      requirement: 'family',
      producer: claude,
      row: { agent: unlabelled, linkFamilies: [] },
    });
    const unresolved = familyRuleVerdict({
      requirement: 'family',
      producer: null,
      row: { agent: gpt, linkFamilies: [] },
    });
    expect(sameAgent).toEqual({ ok: false, reason: 'same_agent' });
    expect(unknown).toEqual({ ok: false, reason: 'unknown_family' });
    expect(unresolved).toEqual({ ok: false, reason: 'unknown_family' });
    expect(breaksFamilyRule(sameAgent)).toBe(false);
    expect(breaksFamilyRule(unknown)).toBe(false);
    expect(breaksFamilyRule(unresolved)).toBe(false);
  });
});

const panel = (members: AgentIdentity[], consolidator: AgentIdentity): FamilyRuleRow => ({
  panel: { members: members.map((agent) => ({ agent, linkFamilies: [] })), consolidator },
});

describe('familyRuleVerdict — a panel', () => {
  it('passes a panel with one member of another family', () => {
    expect(
      familyRuleVerdict({
        requirement: 'family',
        producer: claude,
        row: panel([claudeAgain, gpt], claudeAgain),
      }),
    ).toEqual({ ok: true });
  });

  it("is same_family when every member is the producer's family", () => {
    const verdict = familyRuleVerdict({
      requirement: 'family',
      producer: claude,
      row: panel([claudeAgain, claudeAgain], gpt),
    });
    expect(verdict).toEqual({ ok: false, reason: 'same_family' });
    expect(breaksFamilyRule(verdict)).toBe(true);
  });

  it('is same_agent, not a family-rule break, when the consolidator is the producer', () => {
    const verdict = familyRuleVerdict({
      requirement: 'family',
      producer: claude,
      row: panel([claudeAgain, gpt], claude),
    });
    expect(verdict).toEqual({ ok: false, reason: 'same_agent' });
    expect(breaksFamilyRule(verdict)).toBe(false);
  });

  it('has nothing to say short of family', () => {
    expect(
      familyRuleVerdict({
        requirement: 'agent',
        producer: claude,
        row: panel([claude, claudeAgain], claude),
      }),
    ).toEqual({ ok: true });
  });
});

describe('breaksFamilyRule', () => {
  it('is true for same_family only', () => {
    expect(breaksFamilyRule({ ok: true })).toBe(false);
    expect(breaksFamilyRule({ ok: true, excludeFamilies: ['anthropic'] })).toBe(false);
    expect(breaksFamilyRule({ ok: false, reason: 'same_family' })).toBe(true);
    expect(breaksFamilyRule({ ok: false, reason: 'same_agent' })).toBe(false);
    expect(breaksFamilyRule({ ok: false, reason: 'unknown_family' })).toBe(false);
  });
});

describe('describeFamilyRuleBreak', () => {
  it('names the single agent, the producer and the shared family', () => {
    expect(
      describeFamilyRuleBreak({
        requirement: 'family',
        producer: claude,
        row: { agent: claudeAgain, linkFamilies: [] },
      }),
    ).toBe(
      "validator 'claude-reviewer' vs producer 'claude-code-headless': both are model family 'anthropic'. A second pass by the same family is not an independent review — assign an agent of a different family.",
    );
  });

  it("names the panel's members, the producer and its family", () => {
    expect(
      describeFamilyRuleBreak({
        requirement: 'family',
        producer: claude,
        row: {
          panel: {
            members: [
              { agent: claudeAgain, linkFamilies: [] },
              { agent: unlabelled, linkFamilies: [] },
            ],
            consolidator: gpt,
          },
        },
      }),
    ).toBe(
      "No panel member ('claude-reviewer', 'mystery') is of a model family other than that of the producer 'claude-code-headless' (anthropic). Where the independence policy demands family, at least one member must be — add or swap in an agent of another family.",
    );
  });
});
