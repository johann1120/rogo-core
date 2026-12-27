// What a panel may be (`panelRefusal`): each refusal is what a save returns as it is.

import { describe, expect, it } from 'vitest';

import { panelRefusal } from '../../../src/change-requests/core/domain/activity-panel.js';
import type { AgentIdentity } from '../../../src/change-requests/core/domain/agent-identity.js';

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
