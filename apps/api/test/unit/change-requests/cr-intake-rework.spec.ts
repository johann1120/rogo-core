// Reworking an Epic's plan, the pure part (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9b, "Tests" → The kind): the rework strategy's prompt section and the prompt's rework part; the
// strategy picked by (kind, purpose); the Null host's rework proposal passes the rework's gate;
// and each finding of the rework rules — a draft unaccounted, one named twice, a started or closed
// one restated or dropped, an id not the Epic's, `affected` naming a draft or a closed one, a
// shaping proposal using a rework's parts, a proceed rework without its `rework` part.

import type { Proposal } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { gateFor } from '../../../src/change-requests/core/cr-intake/gate/index.js';
import { reworkRules } from '../../../src/change-requests/core/cr-intake/gate/rework.js';
import type { IntakeGateContext } from '../../../src/change-requests/core/cr-intake/gate/rules.js';
import { bugKind } from '../../../src/change-requests/core/cr-intake/kinds/bug.js';
import { epicKind } from '../../../src/change-requests/core/cr-intake/kinds/epic.js';
import { epicReworkKind } from '../../../src/change-requests/core/cr-intake/kinds/epic-rework.js';
import { intakeStrategy } from '../../../src/change-requests/core/cr-intake/kinds/registry.js';
import { requestKind } from '../../../src/change-requests/core/cr-intake/kinds/request.js';
import {
  nullProposal,
  nullReworkProposal,
} from '../../../src/change-requests/core/cr-intake/null-proposals.js';
import {
  buildIntakePrompt,
  type ReworkPromptInput,
} from '../../../src/change-requests/core/cr-intake/prompt.js';
import {
  crOf,
  edited,
  gateContext,
  LEDGERLY,
  LEDGERLY_ADMIN,
  workItemOf,
} from '../../_helpers/cr-intake.js';

// The Epic's change requests, by where they are.
const RUNNING = 'd0000000-0000-4000-8000-000000000001';
const DRAFT = 'd0000000-0000-4000-8000-000000000002';
const OTHER_DRAFT = 'd0000000-0000-4000-8000-000000000003';
const CLOSED = 'd0000000-0000-4000-8000-000000000004';
// Not one of the Epic's.
const STRANGER = 'd0000000-0000-4000-8000-000000000099';

const epic = workItemOf('epic');

// Every change request of the Epic that goes on kept as it is: a running one in the Epic's first
// repository, a draft in its second.
function kept(): Proposal {
  return nullReworkProposal(epic, [
    { id: RUNNING, repositoryId: LEDGERLY, title: 'Refund an invoice' },
    { id: DRAFT, repositoryId: LEDGERLY_ADMIN, title: 'List the refunds' },
  ]);
}

// A draft and a running change request, unless told otherwise.
const DEFAULT_REWORK: NonNullable<IntakeGateContext['rework']> = {
  drafts: [DRAFT],
  running: [RUNNING],
  closed: [],
};

function reworkContext(
  rework: NonNullable<IntakeGateContext['rework']> = DEFAULT_REWORK,
): IntakeGateContext {
  return gateContext(epic, { rework });
}

function reworkRulesOf(proposal: Proposal, ctx: IntakeGateContext = reworkContext()): string[] {
  return reworkRules(proposal, ctx).map((f) => f.rule);
}

describe('the rework strategy', () => {
  it('an Epic with purpose rework is epic_rework; every other kind keeps its own', () => {
    expect(intakeStrategy('epic', 'rework')).toBe(epicReworkKind);
    expect(intakeStrategy('epic', 'shape')).toBe(epicKind);
    expect(intakeStrategy('bug', 'rework')).toBe(bugKind);
    expect(intakeStrategy('request', 'rework')).toBe(requestKind);
  });

  it('stays an Epic: its plan is recorded as an Epic’s, its rules are an Epic’s and the rework’s', () => {
    expect(epicReworkKind.kind).toBe('epic');
    expect(epicReworkKind.gateRules).toEqual([...epicKind.gateRules, reworkRules]);
    expect(epicReworkKind.carried(epic)).toEqual(epicKind.carried(epic));
  });

  it('its prompt section is an Epic’s, then how to rework the plan', () => {
    const section = epicReworkKind.promptSection(epic);
    expect(section.startsWith(epicKind.promptSection(epic))).toBe(true);
    expect(section).toContain('## Reworking the plan of E-9');
    expect(section).toContain('existing: { changeRequestId, action }');
    expect(section).toContain('keep');
    expect(section).toContain('restate');
    expect(section).toContain('rework.drop');
    expect(section).toContain('rework.affected');
    expect(section).toContain('Never drop or restate a started one.');
    // The shaping Epic is told none of it.
    expect(epicKind.promptSection(epic)).not.toContain('rework');
  });
});

describe('the prompt’s rework part', () => {
  const rework: ReworkPromptInput = {
    reason: 'Refunds go back to the card, not to a credit note.',
    changeRequests: [
      {
        id: RUNNING,
        displayNumber: 'CR-3',
        repositoryName: 'ledgerly',
        title: 'Refund an invoice',
        where: 'running',
        status: 'implementation',
        brief: 'Refund an invoice in full.',
        documents: [{ path: '_rogo/changes/CR-3/design/design.md', content: 'Credit notes.' }],
      },
      {
        id: DRAFT,
        displayNumber: 'CR-4',
        repositoryName: 'ledgerly-admin',
        title: 'List the refunds',
        where: 'draft',
        status: 'draft',
        brief: 'x'.repeat(5000),
        documents: [],
      },
    ],
    landed: [
      {
        repositoryName: 'ledgerly',
        commits: [{ sha: 'a'.repeat(40), subject: 'Card refunds', functionalAreas: ['invoicing'] }],
        unknown: null,
      },
      { repositoryName: 'ledgerly-admin', commits: [], unknown: 'could not be read (no checkout)' },
    ],
  };

  const prompt = (input: ReworkPromptInput | null) =>
    buildIntakePrompt({
      base: 'BASE',
      kindSection: epicReworkKind.promptSection(epic),
      workItem: epic,
      doneWhen: epic.doneWhen,
      checkouts: [],
      carried: [],
      existing: [],
      similarWorkItems: [],
      similarChangeRequests: [],
      epicPlan: null,
      rework: input,
    });

  it('says why, each change request with where it is, and what landed since the plan', () => {
    const { system, first } = prompt(rework);
    expect(system).toContain('## Reworking the plan of E-9');
    expect(first).toContain('## Why the plan is reworked\n\nRefunds go back to the card');
    expect(first).toContain(
      `### ledgerly CR-3 "Refund an invoice" — running (implementation), id ${RUNNING}`,
    );
    expect(first).toContain('#### _rogo/changes/CR-3/design/design.md\n\nCredit notes.');
    expect(first).toContain(
      `### ledgerly-admin CR-4 "List the refunds" — draft (draft), id ${DRAFT}`,
    );
    // A long brief is clipped.
    expect(first).not.toContain('x'.repeat(3000));
    expect(first).toContain(`${'x'.repeat(2999)}…`);
    expect(first).toContain('## What landed since the plan was written');
    expect(first).toContain('- ledgerly: 1 commit(s)');
    expect(first).toContain(`  - ${'a'.repeat(12)} "Card refunds" — invoicing`);
    expect(first).toContain('- ledgerly-admin: could not be read (no checkout)');
  });

  it('is left out of every other intake', () => {
    expect(prompt(null).first).not.toContain('## Why the plan is reworked');
  });
});

describe('the rework’s gate', () => {
  it('accepts the Null host’s rework of an Epic with two kept change requests', () => {
    expect(gateFor('epic', 'rework')(kept(), reworkContext())).toEqual([]);
  });

  // _plans/high-level-design/plan.md, 5.2 and 5.3: a rework's plan carries its high-level design
  // as a new Epic's does, and the Null host's carries one built the same way.
  it('the reworked plan carries its high-level design; without one it is refused', () => {
    const plan = kept().epicPlan;
    expect(plan?.components.every((c) => c.kind !== undefined)).toBe(true);
    expect(plan?.highLevel?.profile).toEqual({ shape: 'system', scale: 'medium' });
    expect(plan?.highLevel?.views.map((v) => v.kind)).toEqual(['change_map', 'flow']);

    const bare = edited(kept(), (p) => {
      if (p.epicPlan === undefined) return;
      delete p.epicPlan.highLevel;
      for (const component of p.epicPlan.components) delete component.kind;
    });
    expect(gateFor('epic', 'rework')(bare, reworkContext()).map((f) => f.rule)).toEqual([
      'plan_high_level_missing',
      'plan_component_kind_missing',
    ]);
  });

  it('a rework kept to one change request draws a change map only: a flow needs two components', () => {
    const one = nullReworkProposal(epic, [
      { id: RUNNING, repositoryId: LEDGERLY, title: 'Refund an invoice' },
    ]);
    const hld = one.epicPlan?.highLevel;
    expect(hld?.profile).toEqual({ shape: 'system', scale: 'small' });
    expect(hld?.views.map((v) => v.kind)).toEqual(['change_map']);
    // Its views pass the shared checks; the one finding is the Epic's second repository, which
    // no kept change request covers.
    expect(
      gateFor('epic', 'rework')(
        one,
        reworkContext({ drafts: [], running: [RUNNING], closed: [] }),
      ).map((f) => f.rule),
    ).toEqual(['epic_repository_uncovered']);
  });

  it('runs the rework rules on top of an Epic’s', () => {
    const rules = gateFor('epic', 'rework')(
      kept(),
      reworkContext({ drafts: [DRAFT, OTHER_DRAFT], running: [RUNNING], closed: [] }),
    ).map((f) => f.rule);
    expect(rules).toEqual(['rework_draft_unaccounted']);
  });

  it('every draft is kept, restated or dropped', () => {
    const ctx = reworkContext({ drafts: [DRAFT, OTHER_DRAFT], running: [RUNNING], closed: [] });
    const findings = reworkRules(kept(), ctx);
    expect(findings.map((f) => f.rule)).toEqual(['rework_draft_unaccounted']);
    expect(findings[0]?.message).toContain(OTHER_DRAFT);
    expect(findings[0]?.message).not.toContain(DRAFT);
    expect(findings[0]?.where).toBe('proposal');

    const dropped = edited(kept(), (p) => {
      p.rework = { drop: [{ changeRequestId: OTHER_DRAFT, why: 'Not needed' }], affected: [] };
    });
    expect(reworkRulesOf(dropped, ctx)).toEqual([]);

    const restated = edited(kept(), (p) => {
      const cr = crOf(p, 'C2');
      cr.existing = { changeRequestId: DRAFT, action: 'restate' };
    });
    expect(reworkRulesOf(restated)).toEqual([]);
  });

  it('a change request is named once', () => {
    const twice = edited(kept(), (p) => {
      p.rework = { drop: [{ changeRequestId: DRAFT, why: 'Not needed' }], affected: [] };
    });
    const findings = reworkRules(twice, reworkContext());
    expect(findings.map((f) => f.rule)).toEqual(['rework_named_twice']);
    expect(findings[0]?.message).toContain(`${DRAFT} is named more than once`);

    const keptTwice = edited(kept(), (p) => {
      crOf(p, 'C1').existing = { changeRequestId: DRAFT, action: 'keep' };
    });
    expect(reworkRulesOf(keptTwice)).toContain('rework_named_twice');
  });

  it('a started change request is never restated or dropped', () => {
    const restated = edited(kept(), (p) => {
      crOf(p, 'C1').existing = { changeRequestId: RUNNING, action: 'restate' };
    });
    const findings = reworkRules(restated, reworkContext());
    expect(findings.map((f) => f.rule)).toEqual(['rework_started_changed']);
    expect(findings[0]?.message).toContain(`${RUNNING} has started`);

    const dropped = edited(kept(), (p) => {
      p.changeRequests = p.changeRequests.filter((cr) => cr.key !== 'C1');
      p.rework = { drop: [{ changeRequestId: RUNNING, why: 'Not needed' }], affected: [] };
    });
    expect(reworkRulesOf(dropped)).toEqual(['rework_started_changed']);
  });

  it('a closed change request is kept or left out, never restated or dropped', () => {
    const ctx = reworkContext({ drafts: [DRAFT], running: [RUNNING], closed: [CLOSED] });
    // Left out: fine.
    expect(reworkRulesOf(kept(), ctx)).toEqual([]);
    const restated = edited(kept(), (p) => {
      p.changeRequests.push({
        ...structuredClone(crOf(p, 'C2')),
        key: 'C3',
        existing: { changeRequestId: CLOSED, action: 'restate' },
      });
    });
    expect(reworkRulesOf(restated, ctx)).toEqual(['rework_started_changed']);
    const dropped = edited(kept(), (p) => {
      p.rework = { drop: [{ changeRequestId: CLOSED, why: 'Done already' }], affected: [] };
    });
    expect(reworkRulesOf(dropped, ctx)).toEqual(['rework_started_changed']);
  });

  it('names only the Epic’s own change requests', () => {
    const carried = edited(kept(), (p) => {
      p.changeRequests.push({
        ...structuredClone(crOf(p, 'C2')),
        key: 'C3',
        existing: { changeRequestId: STRANGER, action: 'keep' },
      });
    });
    const findings = reworkRules(carried, reworkContext());
    expect(findings.map((f) => f.rule)).toEqual(['rework_not_the_epics']);
    expect(findings[0]?.message).toContain(`${STRANGER} is not`);

    const dropped = edited(kept(), (p) => {
      p.rework = { drop: [{ changeRequestId: STRANGER, why: 'Not needed' }], affected: [] };
    });
    expect(reworkRulesOf(dropped)).toEqual(['rework_not_the_epics']);
  });

  it('affected names only a started change request that still runs', () => {
    const ctx = reworkContext({ drafts: [DRAFT], running: [RUNNING], closed: [CLOSED] });
    const running = edited(kept(), (p) => {
      p.rework = { drop: [], affected: [{ changeRequestId: RUNNING, what: 'Refund to the card' }] };
    });
    expect(reworkRulesOf(running, ctx)).toEqual([]);

    for (const id of [DRAFT, CLOSED, STRANGER]) {
      const wrong = edited(kept(), (p) => {
        p.rework = { drop: [], affected: [{ changeRequestId: id, what: 'Something' }] };
      });
      const findings = reworkRules(wrong, ctx);
      expect(findings.map((f) => f.rule)).toEqual(['rework_affected_not_running']);
      expect(findings[0]?.message).toContain(id);
    }
  });

  it('a proceed rework carries its rework part, even empty', () => {
    const missing = edited(kept(), (p) => {
      delete p.rework;
    });
    expect(reworkRulesOf(missing)).toEqual(['rework_missing']);
    expect(gateFor('epic', 'rework')(missing, reworkContext()).map((f) => f.rule)).toEqual([
      'rework_missing',
    ]);
  });

  it('a shaping intake uses neither rework nor existing', () => {
    const shaping = nullProposal('epic_two_crs', epic);
    expect(gateFor('epic')(shaping, gateContext(epic))).toEqual([]);

    const withRework = edited(shaping, (p) => {
      p.rework = { drop: [], affected: [] };
    });
    expect(gateFor('epic')(withRework, gateContext(epic)).map((f) => f.rule)).toEqual([
      'rework_outside_a_rework',
    ]);

    const withExisting = edited(shaping, (p) => {
      crOf(p, 'C1').existing = { changeRequestId: DRAFT, action: 'keep' };
    });
    expect(gateFor('epic')(withExisting, gateContext(epic)).map((f) => f.rule)).toEqual([
      'rework_outside_a_rework',
    ]);

    // A Request's too.
    const request = workItemOf('request');
    const oneCr = edited(nullProposal('one_cr', request), (p) => {
      crOf(p, 'C1').existing = { changeRequestId: DRAFT, action: 'keep' };
    });
    expect(gateFor('request')(oneCr, gateContext(request)).map((f) => f.rule)).toEqual([
      'rework_outside_a_rework',
    ]);
  });
});
