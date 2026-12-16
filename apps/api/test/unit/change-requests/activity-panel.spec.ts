// What a panel may be (`panelRefusal`) and how far it sits from the author
// (`panelIndependence`) — review-panels 2.3.
//
// The refusals are what a save returns as they are, so each one is pinned to
// the rule it names. The independence rule is `checkIndependence` applied
// member by member: every member and the consolidator a different row from
// the producer (L2), and at L3 the panel as a whole must hold one member of
// another family — with `checkIndependence`'s own exemptions intact.

import { describe, expect, it } from 'vitest';

import {
  type AgentWithLinkFamilies,
  panelIndependence,
  panelRefusal,
} from '../../../src/change-requests/core/domain/activity-panel.js';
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
// Model-backed but with no lineage declared.
const unlabelled: AgentIdentity = {
  id: 'a6',
  name: 'mystery',
  type: 'model',
  family: null,
  mode: 'headless',
};
const claudeInEditor: AgentIdentity = {
  id: 'a8',
  name: 'claude-code-user-session',
  type: 'model',
  family: 'anthropic',
  mode: 'user_session',
};
const nullAgent: AgentIdentity = {
  id: 'a10',
  name: 'null',
  type: 'null',
  family: null,
  mode: null,
};
const systemAgent: AgentIdentity = {
  id: 'a11',
  name: 'local-verification',
  type: 'system',
  family: null,
  mode: null,
};

const seat = (
  agent: AgentIdentity,
  linkFamilies: (string | null)[] = [],
): AgentWithLinkFamilies => ({
  agent,
  linkFamilies,
});

describe('panelRefusal', () => {
  it('refuses an activity with no consolidate mode', () => {
    expect(panelRefusal('integration_review', claude, [claudeAgain, gpt])).toBe(
      "'integration_review' cannot have a panel: its contract declares no consolidate mode, so nothing could merge the members' outputs into one.",
    );
    expect(panelRefusal('refutation', claude, [claudeAgain, gpt])).toMatch(/no consolidate mode/);
  });

  // A review runs one reviewer (obligation-list-review-and-scoped-revision 5.2): no review
  // contract declares a consolidate mode, and no other contract does yet, so every panel is
  // refused on that before its members are read. The member rules behind it (two to four distinct
  // headless members, a headless consolidator) stay, dormant, for a producer panel
  // (`_plans/design-panel.md`), whose specs pin them on its own panel-capable type.
  it('refuses a panel on every review type, whatever its members', () => {
    for (const review of ['design_review_l2', 'plan_review_l2', 'code_review_l3', 'cr_reviewer']) {
      expect(panelRefusal(review, claude, [claudeAgain, gpt]), review).toMatch(
        /^'[a-z_0-9]+' cannot have a panel: its contract declares no consolidate mode/,
      );
      expect(panelRefusal(review, null, [gpt]), review).toMatch(/no consolidate mode/);
    }
  });
});

describe('panelIndependence under none', () => {
  it('passes anything, the producer itself on the panel included', () => {
    expect(panelIndependence('none', claude, [seat(claude), seat(claudeAgain)], claude)).toEqual({
      ok: true,
    });
  });
});

describe('panelIndependence under agent (per member and consolidator)', () => {
  it('passes a panel of other rows, same family included', () => {
    expect(panelIndependence('agent', claude, [seat(claudeAgain), seat(gpt)], claudeAgain)).toEqual(
      {
        ok: true,
      },
    );
  });

  it('refuses a member that is the producer', () => {
    expect(panelIndependence('agent', claude, [seat(gpt), seat(claude)], gpt)).toEqual({
      ok: false,
      reason: 'same_agent',
    });
  });

  it('refuses a consolidator that is the producer', () => {
    expect(panelIndependence('agent', claude, [seat(claudeAgain), seat(gpt)], claude)).toEqual({
      ok: false,
      reason: 'same_agent',
    });
  });

  it('treats an unresolved producer as unknown, never a pass', () => {
    expect(panelIndependence('agent', null, [seat(claudeAgain), seat(gpt)], gpt)).toEqual({
      ok: false,
      reason: 'unknown_family',
    });
  });
});

describe('panelIndependence under family (panel-wide)', () => {
  it("refuses a panel whose every member is the producer's family", () => {
    expect(
      panelIndependence('family', claude, [seat(claudeAgain), seat(claudeAgain)], gpt),
    ).toEqual({
      ok: false,
      reason: 'same_family',
    });
  });

  it('passes when one member is of another family', () => {
    expect(
      panelIndependence('family', claude, [seat(claudeAgain), seat(gpt)], claudeAgain),
    ).toEqual({
      ok: true,
    });
  });

  it("does not count a member's fallback link of another family", () => {
    expect(
      panelIndependence(
        'family',
        claude,
        [seat(claudeAgain, ['openai']), seat(claudeAgain, ['openai'])],
        gpt,
      ),
    ).toEqual({ ok: false, reason: 'same_family' });
  });

  it('still refuses a member that is the producer, even with another family on the panel', () => {
    expect(panelIndependence('family', claude, [seat(claude), seat(gpt)], gpt)).toEqual({
      ok: false,
      reason: 'same_agent',
    });
  });

  it('is unknown_family when every member lacks a family, same_family when any shares it', () => {
    expect(panelIndependence('family', claude, [seat(unlabelled)], gpt)).toEqual({
      ok: false,
      reason: 'unknown_family',
    });
    expect(panelIndependence('family', claude, [seat(unlabelled), seat(claudeAgain)], gpt)).toEqual(
      {
        ok: false,
        reason: 'same_family',
      },
    );
    expect(panelIndependence('family', unlabelled, [seat(claudeAgain), seat(gpt)], gpt)).toEqual({
      ok: false,
      reason: 'unknown_family',
    });
  });

  it('keeps the canned Null exemption, on either side', () => {
    expect(
      panelIndependence('family', nullAgent, [seat(nullAgent), seat(nullAgent)], nullAgent),
    ).toEqual({
      ok: true,
    });
    expect(
      panelIndependence('family', claude, [seat(claudeAgain), seat(nullAgent)], nullAgent),
    ).toEqual({
      ok: true,
    });
    expect(panelIndependence('agent', nullAgent, [seat(nullAgent), seat(gpt)], nullAgent)).toEqual({
      ok: true,
    });
  });

  it('keeps the not-model-backed exemption', () => {
    expect(
      panelIndependence('family', claude, [seat(claudeAgain), seat(systemAgent)], gpt),
    ).toEqual({
      ok: true,
    });
    expect(
      panelIndependence('family', claudeInEditor, [seat(claudeAgain), seat(claude)], gpt),
    ).toEqual({
      ok: true,
    });
  });
});
