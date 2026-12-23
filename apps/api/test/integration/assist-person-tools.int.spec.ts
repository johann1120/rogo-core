// Every tool a person may be offered (_plans/intake-reruns-and-ask-about-intake.md, 4.5): Ask's
// tool list is the catalog's mountable rows (`personTools`), not a hand-kept list. This diffs it
// against the CR assistant's hand-kept list as it was (`CR_ASSIST_TOOLSETS`, frozen in
// `test/fixtures/cr-assist-toolsets.json`), so a growth is seen, not silent: nothing the CR
// assistant offered is gone, what was added is named here, and the count is recorded (the per-turn
// cost of mounting every person tool is judged later: the plan's backlog).
//
// A tool added to a toolset lands in `added` below — and in every Ask — by itself; this spec is
// where that is noticed.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { personTools } from '../../src/agent-execution/core/assist/person-tools.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import type { ConversationView } from '../../src/agent-execution/core/ports/Conversations.port.js';
import CR_ASSIST_TOOLSETS from '../fixtures/cr-assist-toolsets.json' with { type: 'json' };
import PRODUCT_TOOLS from '../fixtures/product-tool-baseline.json' with { type: 'json' };
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

const key = (ref: { toolset: string; tool: string }): string => `${ref.toolset}.${ref.tool}`;

describe('Ask’s person tools (4.5)', () => {
  beforeEach(() => {
    buildTestApp();
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('keeps every tool the CR assistant offered', () => {
    const now = new Set(personTools().map((ref) => key(ref)));
    expect(CR_ASSIST_TOOLSETS.map((ref) => key(ref)).filter((tool) => !now.has(tool))).toEqual([]);
  });

  it('adds only these, and counts them', () => {
    const before = new Set(CR_ASSIST_TOOLSETS.map((ref) => key(ref)));
    const added = personTools()
      .map((ref) => key(ref))
      .filter((tool) => !before.has(tool));
    // Intended growth: the person-offered rows the hand-kept list had left out.
    expect(added).toEqual(ADDED);
    expect(CR_ASSIST_TOOLSETS).toHaveLength(97);
    expect(personTools()).toHaveLength(97 + ADDED.length);
  });

  it('on a conversation with a customer, the scope drops only the facts across customers', async () => {
    const conversation: ConversationView = {
      id: '00000000-0000-4000-8000-0000000000f1',
      purpose: 'assist',
      type: 'change_request',
      ref: null,
      customerId: TEST_IDS.customerId,
      openedBy: 'auth0|ada',
      state: 'open',
      sessionKey: 'assist:00000000-0000-4000-8000-0000000000f1',
      live: false,
    };
    const offered = await getConversationAccess().offeredTools(
      { kind: 'person', sub: 'auth0|ada' },
      conversation,
      personTools(),
    );
    const kept = new Set(offered.map((ref) => key(ref)));
    expect(
      personTools()
        .map((ref) => key(ref))
        .filter((tool) => !kept.has(tool)),
    ).toEqual(ACROSS_CUSTOMERS);
  });
});

// The person-offered rows the CR assistant's list had left out: the Dispatcher's two
// (`next_to_run`, `unblock_cr`, each an act a card asks for), and the facts across customers, which a
// conversation with a customer then drops (`ACROSS_CUSTOMERS`) — so a CR Ask is offered two more
// than before. Then Phase 5's intake and work-item tools (_plans/intake-reruns-and-ask-about-intake.md,
// 5.1–5.3), which reach every Ask by themselves: three intake acts, five intake reads, two
// work-item acts; then `answer_ask`, the person's answer to a run's question on their card — 112
// person tools, 110 offered to a CR Ask; then `note_to_run`, a note to the running step on a card.
const ADDED = [
  // stuck-gates-and-ask-code-access Phase 5 — record diagnosis and independent fixes.
  'rogo-cr.cr_record',
  'rogo-cr.cr_try_submit',
  'rogo-cr.cr_why',
  // next-actions Phase 3 — intended growth.
  'rogo-cr.next_actions',
  'rogo-cr.intake_rerun',
  'rogo-cr.intake_decide_shape',
  'rogo-cr.intake_restart',
  'rogo-cr.answer_ask',
  // agent-cr-wait-note-and-step-handoff 2.5 — a note to the running step, on a card.
  'rogo-cr.note_to_run',
  // agent-cr-wait-note-and-step-handoff 4.2 — one plan step dropped, on a card.
  'rogo-cr.skip_step',
  // plan-amend-step — one plan step changed, on a card.
  'rogo-cr.plan_amend',
  'rogo-cr.act',
  'rogo-cr.cr_hotfix',
  'rogo-cr.unblock_cr',
  'rogo-cr.next_to_run',
  'rogo-cr.explain_intake',
  'rogo-cr.intake_proposal',
  'rogo-cr.intake_logs',
  'rogo-cr.intake_transcript',
  'rogo-cr.intake_list',
  'rogo-cr.cr_run_check',
  // model-step-tools 10.1, 10.2 — the editor's answer blocks and the recorded checks.
  'rogo-cr.answer_cr_now',
  'rogo-cr.answer_cr_reviews',
  'rogo-cr.answer_cr_timing',
  'rogo-cr.answer_cr_changes',
  'rogo-cr.answer_cr_errors',
  'rogo-cr.answer_env',
  'rogo-cr.answer_waiting',
  'rogo-cr.cr_checks',
  'rogo-work.work_item_delete',
  'rogo-work.work_item_duplicate',
  'rogo-ops.subscriptions_list',
  'rogo-ops.run_costs',
  // retro-findings-tool 4.4 — every retrospective finding, across customers.
  'rogo-ops.retro_findings',
  // top-improvements-tool 7.3 — the improvement suggestions' reads, across customers (their start
  // is a card-less act: a full-access Ask's alone).
  'rogo-ops.improvements_read',
  'rogo-ops.improvements_history',
  // model-step-tools 10.2 — the settings read.
  'rogo-ops.settings_read',
  // Product/Delivery: registered reads and reversible/product acts reach every Ask.
  ...PRODUCT_TOOLS.map((name) => `product.${name}`),
];
// Offered only to a conversation with no customer (12's scope: Rogo-wide facts).
const ACROSS_CUSTOMERS = [
  'rogo-ops.subscriptions_list',
  'rogo-ops.run_costs',
  'rogo-ops.retro_findings',
  'rogo-ops.improvements_read',
  'rogo-ops.improvements_history',
];
