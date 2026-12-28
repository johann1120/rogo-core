// Change request intake's pure core (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "Tests" → Unit): the Null proposals pass the gate of their kind;
// the gate returns every finding at once and each rule the plan names finds
// what it should; the altitude rule notes and never refuses; `toIntakeResult`
// is an intake result every step after intake can read; the brief, the
// question judge, the prompt's parts and what changed between versions.

import { type Proposal, proposalSchema, submitAssessmentSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { renderBrief } from '../../../src/change-requests/core/cr-intake/brief.js';
import { nullPrimaryOf } from '../../../src/change-requests/core/cr-intake/contract.js';
import {
  altitudeNotes,
  formatFindings,
  gateFor,
} from '../../../src/change-requests/core/cr-intake/gate/index.js';
import { missingCitations } from '../../../src/change-requests/core/cr-intake/gate/per-cr.js';
import {
  INTAKE_KINDS,
  intakeKindExample,
  intakeKindFor,
} from '../../../src/change-requests/core/cr-intake/kinds/registry.js';
import {
  nullProposal,
  nullReworkProposal,
} from '../../../src/change-requests/core/cr-intake/null-proposals.js';
import {
  buildIntakePrompt,
  type RelatedChangeRequest,
} from '../../../src/change-requests/core/cr-intake/prompt.js';
import { changedParts } from '../../../src/change-requests/core/cr-intake/proposal-diff.js';
import { judgeQuestions } from '../../../src/change-requests/core/cr-intake/question-judge.js';
import { toIntakeResult } from '../../../src/change-requests/core/cr-intake/to-intake-result.js';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';
import {
  crOf,
  edited,
  gateContext,
  initiative,
  LEDGERLY,
  LEDGERLY_ADMIN,
  LEDGERLY_MOBILE,
  planOf,
  repositoryNames,
  type SourceKind,
  workItemOf,
} from '../../_helpers/cr-intake.js';

const INTAKE = { number: 1, workItemRef: 'RQ-22' };

const byText = (a: string, b: string): number => a.localeCompare(b);

function scenarioOf(kind: SourceKind): 'one_cr' | 'epic_two_crs' {
  return kind === 'epic' ? 'epic_two_crs' : 'one_cr';
}

function passing(kind: SourceKind): Proposal {
  return nullProposal(scenarioOf(kind), workItemOf(kind));
}

// The passing Request, its first requirement's current behaviour cited at `citation`.
function citing(citation: string): Proposal {
  return edited(passing('request'), (p) => {
    const [first] = crOf(p, 'C1').requirements;
    if (first !== undefined) first.currentBehavior = { description: 'It is so.', citation };
  });
}

// The passing Bug, its cause cited at `citation`.
function causing(citation: string): Proposal {
  return edited(passing('bug'), (p) => {
    p.notes = { reproduced: 'yes', cause: { description: 'It trims twice.', citation } };
  });
}

function rulesOf(proposal: Proposal, kind: SourceKind): string[] {
  const workItem = workItemOf(kind);
  return gateFor(intakeKindFor(workItem.kind)?.kind ?? 'request')(
    proposal,
    gateContext(workItem),
  ).map((f) => f.rule);
}

describe('the Null proposals', () => {
  for (const kind of ['request', 'bug', 'tech_debt', 'epic'] as const) {
    it(`pass the gate of a ${kind}`, () => {
      const workItem = workItemOf(kind);
      const proposal = nullProposal(scenarioOf(kind), workItem);
      const findings = gateFor(intakeKindFor(workItem.kind)?.kind ?? 'request')(
        proposal,
        gateContext(workItem),
      );
      expect(findings).toEqual([]);
    });
  }

  it('needs_epic proposes a change request in a repository the work item does not name', () => {
    const workItem = workItemOf('request');
    const proposal = nullProposal('needs_epic', workItem);
    expect(proposal.verdict.outcome).toBe('needs_epic');
    expect(proposal.changeRequests.map((cr) => cr.repositoryId)).toContain(LEDGERLY_MOBILE);
    expect(gateFor('request')(proposal, gateContext(workItem))).toEqual([]);
  });

  // _plans/high-level-design/plan.md, 5.3.
  it("an Epic's plan carries its high-level design: kinds, profile system, a change map and a flow", () => {
    const plan = planOf(passing('epic'));
    expect(plan.components.map((c) => c.kind)).toEqual(['service', 'service']);
    const hld = plan.highLevel;
    expect(hld?.profile).toEqual({ shape: 'system', scale: 'medium' });
    expect(hld?.headline).toBe('E-9 changes 2 parts in 2 repositories: Refunds');
    expect(hld?.views.map((v) => v.kind)).toEqual(['change_map', 'flow']);
    const [map] = hld?.views ?? [];
    expect(map?.kind === 'change_map' && map.components.map((c) => c.key)).toEqual(['K1', 'K2']);
    // The plan's relations are the map's links.
    expect(map?.kind === 'change_map' && map.links.map((l) => [l.from, l.to])).toEqual(
      plan.relations.map((r) => [r.from, r.to]),
    );
  });

  // 15-functional-domain-gates, 15.3: on a mapped repository the Null intake names a declared
  // primary — its first top-level, non-cross-cutting functional area — not `unmapped`; every entry
  // carries its status and why no code lands in it.
  it('names a declared primary on a mapped repository, unmapped elsewhere', async () => {
    const workItem = workItemOf('request');
    const proposal = nullProposal('one_cr', workItem, new Map([[LEDGERLY, 'sample-app']]));
    expect(proposal.changeRequests[0]?.areas).toEqual([
      {
        area: 'sample-app',
        role: 'primary',
        status: 'existing',
        reason: 'The Null intake names the top-level functional area of the repository.',
        unusedReason: 'The Null pipeline writes no code.',
      },
    ]);
    const ctx = gateContext(workItem, {
      knownAreaIds: new Map([[LEDGERLY, ['sample-app', 'arithmetic']]]),
    });
    expect(gateFor('request')(proposal, ctx)).toEqual([]);
    expect(nullProposal('one_cr', workItem).changeRequests[0]?.areas[0]?.area).toBe('unmapped');

    const index = await compileAreaIndexFromFiles(['_rogo/functional-area-list.yaml'], () =>
      Promise.resolve(
        'functionalAreas:\n  - id: styling\n    name: S\n    purpose: S.\n    crossCutting: true\n  - id: sample-app\n    name: A\n    purpose: A.\n  - id: arithmetic\n    name: B\n    purpose: B.\n    parent: sample-app\n',
      ),
    );
    expect(nullPrimaryOf(index)).toBe('sample-app');
  });

  it('a proposed change request may propose a new functional area', () => {
    const workItem = workItemOf('request');
    const proposal = edited(nullProposal('one_cr', workItem), (p) => {
      crOf(p, 'C1').areas = [
        { area: 'invoicing', role: 'primary', status: 'existing', reason: 'it shows invoices' },
        {
          area: 'vat-numbers',
          role: 'touched',
          status: 'new',
          name: 'VAT numbers',
          purpose: 'Keeps a customer VAT number.',
          parent: 'invoicing',
          reason: 'nothing in the map holds tax identities',
        },
      ];
    });
    const ctx = gateContext(workItem, { knownAreaIds: new Map([[LEDGERLY, ['invoicing']]]) });
    expect(gateFor('request')(proposal, ctx)).toEqual([]);
    const colliding = edited(proposal, (p) => {
      const [, second] = crOf(p, 'C1').areas;
      if (second !== undefined) second.area = 'invoicing';
    });
    expect(gateFor('request')(colliding, ctx).map((f) => f.rule)).toEqual([
      'map_proposal_collides',
    ]);
  });

  it('an Initiative is not a source', () => {
    expect(intakeKindFor(initiative().kind)).toBeNull();
    expect(() => nullProposal('one_cr', initiative())).toThrow(/not a work item intake shapes/);
  });
});

describe('the kind contract', () => {
  for (const kind of INTAKE_KINDS) {
    it(`${kind.kind}: its notes schema takes its own example, its prompt names it, its form's facts are carried`, () => {
      const workItem = workItemOf(kind.kind);
      expect(kind.notesSchema.safeParse(intakeKindExample(kind.kind).notes).success).toBe(true);
      expect(kind.promptSection(workItem).trim()).not.toBe('');
      expect(kind.carried(workItem).every((d) => d.source === 'carried')).toBe(true);
      expect(intakeKindExample(kind.kind).plan).toBe(kind.kind === 'epic');
    });
  }
});

describe('the gate', () => {
  it.each([12, 50, 51])('bounds a requirement with %i statements', (count) => {
    const proposal = edited(passing('request'), (p) => {
      const [first] = crOf(p, 'C1').requirements;
      if (!first) throw new Error('Missing requirement');
      first.statement = Array.from({ length: count }, () => 'x'.repeat(600));
    });
    const parsed = proposalSchema.safeParse(proposal);
    expect(parsed.success).toBe(count <= 50);
    if (parsed.success) expect(rulesOf(parsed.data, 'request')).toEqual([]);
    else
      expect(parsed.error.issues[0]?.path).toEqual([
        'changeRequests',
        0,
        'requirements',
        0,
        'statement',
      ]);
  });

  it('pins each wording and integrity finding independently', () => {
    const work = workItemOf('request');
    const check = (proposal: Proposal, over: Parameters<typeof gateContext>[1] = {}) =>
      gateFor('request')(proposal, gateContext(work, over));
    const fault = (
      change: (r: Proposal['changeRequests'][number]['requirements'][number]) => void,
    ) =>
      edited(passing('request'), (p) => {
        const [first] = crOf(p, 'C1').requirements;
        if (!first) throw new Error('Missing requirement');
        change(first);
      });
    const wording = [
      fault((r) => {
        r.statement = ['A nice view.'];
      }),
      fault((r) => {
        r.statement = ['Show the total; print the invoice.'];
      }),
      fault((r) => {
        r.title = 'Print the invoice.';
      }),
      fault((r) => {
        r.statement = ['Reduce latency.'];
        r.acceptanceCriteria = [
          { id: 'R1-AC1', shape: 'example', criterion: 'The invoice loads.' },
        ];
      }),
      fault((r) => {
        r.acceptanceCriteria = [
          { id: 'R1-AC1', shape: 'invariant', criterion: 'An invoice opens.' },
        ];
      }),
    ];
    for (const candidate of wording) expect(check(proposalSchema.parse(candidate))).toEqual([]);
    expect(wording.map((p) => check(p))).toMatchSnapshot();
    const faults = [
      check(
        edited(passing('request'), (p) => {
          const cr = crOf(p, 'C1');
          cr.requirements = cr.requirements.slice(0, 1);
          cr.covers = ['DW1'];
        }),
      ),
      check(citing('missing.ts'), { listings: new Map([[LEDGERLY, listingOf([])]]) }),
      check(
        edited(passing('request'), (p) => {
          crOf(p, 'C1').areas = [
            { area: 'ghost', role: 'primary', status: 'existing', reason: 'Invoice' },
          ];
        }),
        { knownAreaIds: new Map([[LEDGERLY, ['billing']]]) },
      ),
      check(
        fault((r) => {
          r.id = 'bad';
        }),
      ),
      check(
        fault((r) => {
          r.id = 'R2';
        }),
      ),
      check(
        fault((r) => {
          r.acceptanceCriteria = [{ id: 'R2-AC1', shape: 'example', criterion: 'Invoice opens.' }];
        }),
      ),
      check(
        fault((r) => {
          r.acceptanceCriteria = [{ id: 'R1-AC2', shape: 'example', criterion: 'Invoice opens.' }];
        }),
      ),
      check(passing('request'), { recordedDecisionIds: ['D7'] }),
    ];
    for (const findings of faults) expect(findings.length).toBeGreaterThan(0);
    expect(faults).toMatchSnapshot();
  });

  // functional-area-hierarchy 2.4: the work item keeps the id it was given; the map may have
  // renamed it since. Leaving it out of scope by either id covers the repository.
  it('epic_repository_uncovered reads a target by the id it holds or by what it became', () => {
    const workItem = workItemOf('epic', {
      functionalAreas: [
        { repositoryId: LEDGERLY, functionalAreaId: 'invoicing' },
        { repositoryId: LEDGERLY_ADMIN, functionalAreaId: 'reports' },
      ],
    });
    const ctx = gateContext(workItem, {
      targetedAreas: [
        { repositoryId: LEDGERLY, functionalAreaId: 'invoicing', became: ['invoicing'] },
        { repositoryId: LEDGERLY_ADMIN, functionalAreaId: 'reports', became: ['admin-reports'] },
      ],
    });
    const withNonGoals = (nonGoals: string[]): Proposal =>
      edited(nullProposal('epic_two_crs', workItem), (p) => {
        p.changeRequests = p.changeRequests.filter((cr) => cr.repositoryId !== LEDGERLY_ADMIN);
        planOf(p).nonGoals = nonGoals;
      });
    const uncovered = (proposal: Proposal) =>
      gateFor('epic')(proposal, ctx).find((f) => f.rule === 'epic_repository_uncovered');
    expect(uncovered(withNonGoals([]))?.message).toBe(
      `The Epic targets reports (now admin-reports) in repository ${LEDGERLY_ADMIN}, which has no change request. Propose one there, or leave the functional area out of scope: name it in the plan's nonGoals with the reason.`,
    );
    expect(uncovered(withNonGoals(['admin-reports: the next quarter']))).toBeUndefined();
    expect(uncovered(withNonGoals(['reports: the next quarter']))).toBeUndefined();
  });

  it('returns every finding at once, grouped, in one message', () => {
    const proposal = edited(passing('epic'), (p) => {
      crOf(p, 'C1').covers = ['DW1', 'DW9'];
      crOf(p, 'C2').after = ['C3'];
      p.changeRequests.reverse();
    });
    const workItem = workItemOf('epic');
    const findings = gateFor('epic')(proposal, gateContext(workItem));
    const rules = findings.map((f) => f.rule);
    expect(rules).toEqual(
      expect.arrayContaining(['done_when_unknown', 'after_unknown', 'keys_not_dense']),
    );
    const message = formatFindings(findings) ?? '';
    expect(message).toMatch(/^The proposal was not accepted: \d+ findings\./);
    expect(message).toMatch(/Fix all \d+, then re-submit\.$/);
    expect(message.indexOf('The proposal:')).toBeLessThan(message.indexOf('C1:'));
    expect(formatFindings([])).toBeNull();
  });

  it('every "Done when" line is covered, or out of scope with its reason', () => {
    const uncovered = edited(passing('request'), (p) => {
      const cr = crOf(p, 'C1');
      cr.requirements = cr.requirements.filter((r) => r.derivedFrom !== 'DW2');
      cr.covers = ['DW1'];
    });
    expect(rulesOf(uncovered, 'request')).toContain('done_when_uncovered');

    const bare = edited(uncovered, (p) => {
      crOf(p, 'C1').scope.out = ['DW2'];
    });
    const findings = gateFor('request')(bare, gateContext(workItemOf('request')));
    expect(findings.find((f) => f.rule === 'done_when_uncovered')?.message).toContain(
      'without a reason',
    );

    const reasoned = edited(uncovered, (p) => {
      crOf(p, 'C1').scope.out = ['DW2: the PDF template belongs to another team'];
    });
    expect(rulesOf(reasoned, 'request')).not.toContain('done_when_uncovered');
  });

  it('covers lists exactly what its requirements derive from', () => {
    const proposal = edited(passing('request'), (p) => {
      crOf(p, 'C1').covers = ['DW1'];
    });
    expect(rulesOf(proposal, 'request')).toContain('covers_mismatch');
  });

  it('refuses a cycle in "comes after"', () => {
    const proposal = edited(passing('epic'), (p) => {
      crOf(p, 'C1').after = ['C2'];
    });
    expect(rulesOf(proposal, 'epic')).toContain('after_cycle');
  });

  it('puts each change request in a repository of the work item; needs_epic in the customer’s', () => {
    const outside = edited(passing('request'), (p) => {
      crOf(p, 'C1').repositoryId = LEDGERLY_MOBILE;
    });
    expect(rulesOf(outside, 'request')).toContain('repository_outside');
    const needsEpic = nullProposal('needs_epic', workItemOf('request'));
    expect(rulesOf(needsEpic, 'request')).not.toContain('repository_outside');
  });

  it('one change request unless an Epic; needs_epic only on the other kinds', () => {
    const two = edited(passing('request'), (p) => {
      p.changeRequests.push({ ...crOf(p, 'C1'), key: 'C2' });
    });
    expect(rulesOf(two, 'request')).toContain('change_request_count');
    const epicNeedsEpic = edited(passing('epic'), (p) => {
      p.verdict.outcome = 'needs_epic';
    });
    expect(rulesOf(epicNeedsEpic, 'epic')).toContain('needs_epic_not_allowed');
    const noPlan = edited(passing('epic'), (p) => {
      delete p.epicPlan;
    });
    expect(rulesOf(noPlan, 'epic')).toContain('epic_plan_missing');
  });

  it('a verdict that builds nothing proposes nothing; duplicate_of names what it duplicates', () => {
    const duplicate = edited(passing('request'), (p) => {
      p.verdict = { outcome: 'duplicate_of', reason: ['RQ-11 asks for it'] };
    });
    const rules = rulesOf(duplicate, 'request');
    expect(rules).toContain('verdict_has_change_requests');
    expect(rules).toContain('duplicate_of_names_nothing');
  });

  it('every question asked lands in decisions or an open question; every decision recorded is kept', () => {
    const workItem = workItemOf('request');
    const findings = gateFor('request')(
      passing('request'),
      gateContext(workItem, { askedQuestionIds: ['Q1'], recordedDecisionIds: ['D7'] }),
    ).map((f) => f.rule);
    expect(findings).toEqual(expect.arrayContaining(['question_unaccounted', 'decision_missing']));
  });

  it('a Bug states its cause, or says it could not reproduce it and why', () => {
    const noCause = edited(passing('bug'), (p) => {
      p.notes = { reproduced: 'yes' };
    });
    expect(rulesOf(noCause, 'bug')).toContain('bug_cause_missing');
  });

  // D8–D11 (_plans/one-citation-reader-and-shared-helpers.md, 4.7): a citation is read by the
  // citation reader, as the obligation ledger reads it, and looked up in the checkout's typed
  // listing; a literal path outside the repository is missing whatever the listing holds.
  it('a citation is read as the ledger reads it, in the checkout it is about (D8–D11)', () => {
    const listing = listingOf(['README.md', 'src/a.ts']);
    expect(
      missingCitations(['src//a.ts', 'src/', 'README.md#Install', ' src/a.ts'], listing),
    ).toEqual([]);
    expect(
      missingCitations(['src/b.ts', '/etc/passwd', '../a.ts', 'a prose claim'], listing),
    ).toEqual(['src/b.ts', '/etc/passwd', '../a.ts', 'a prose claim']);
    // No checkout: nothing is checked. A listing that could not be taken: no path is, but a
    // citation that names no repo path still is.
    expect(missingCitations(['src/b.ts'])).toEqual([]);
    expect(missingCitations(['src/b.ts', '/etc/passwd'], null)).toEqual(['/etc/passwd']);

    const workItem = workItemOf('request');
    const gate = (proposal: Proposal): string[] =>
      gateFor('request')(
        proposal,
        gateContext(workItem, { listings: new Map([[LEDGERLY, listing]]) }),
      ).map((f) => f.rule);
    for (const citation of ['src//a.ts', 'src/', 'README.md#Install', ' src/a.ts']) {
      expect(gate(citing(citation))).not.toContain('citation_missing');
    }
    expect(gate(citing('src/b.ts'))).toContain('citation_missing');
  });

  it("a Bug's cause is looked up in the checkout the fix goes in", () => {
    const workItem = workItemOf('bug');
    const rules = (proposal: Proposal): string[] =>
      gateFor('bug')(
        proposal,
        gateContext(workItem, { listings: new Map([[LEDGERLY, listingOf(['src/a.ts'])]]) }),
      ).map((f) => f.rule);
    expect(rules(causing('./src/a.ts:3'))).not.toContain('bug_cause_citation_missing');
    expect(rules(causing('src/b.ts'))).toContain('bug_cause_citation_missing');
    expect(rules(causing('/src/a.ts'))).toContain('bug_cause_citation_missing');
  });

  it("an Epic's plan: the altitude rule notes and never refuses", () => {
    const proposal = edited(passing('epic'), (p) => {
      const [component] = planOf(p).components;
      if (component !== undefined) component.role = 'It lives in src/refunds/refund-service.ts';
    });
    expect(rulesOf(proposal, 'epic')).toEqual([]);
    expect(altitudeNotes(planOf(proposal)).length).toBeGreaterThan(0);
  });

  // _plans/high-level-design/plan.md, 5.2: a new Epic plan carries its high-level design and a
  // kind on every component; its views pass the shared checks.
  it("an Epic's plan: highLevel and every component's kind are required, said exactly", () => {
    const bare = edited(passing('epic'), (p) => {
      const plan = planOf(p);
      delete plan.highLevel;
      for (const component of plan.components) delete component.kind;
    });
    const workItem = workItemOf('epic');
    const findings = gateFor('epic')(bare, gateContext(workItem));
    expect(findings.map((f) => [f.where, f.rule])).toEqual([
      ['plan', 'plan_high_level_missing'],
      ['plan', 'plan_component_kind_missing'],
    ]);
    expect(findings[0]?.message).toContain('Add epicPlan.highLevel');
    expect(findings[1]?.message).toBe(
      "K1 (Part 1 of E-9), K2 (Part 2 of E-9) have no kind. Set each one's kind to its runtime role: one of ui, api, service, store, worker, integration, config.",
    );

    const oneKindless = edited(passing('epic'), (p) => {
      const [component] = planOf(p).components;
      if (component !== undefined) delete component.kind;
    });
    expect(gateFor('epic')(oneKindless, gateContext(workItem)).map((f) => f.message)).toEqual([
      "K1 (Part 1 of E-9) has no kind. Set each one's kind to its runtime role: one of ui, api, service, store, worker, integration, config.",
    ]);
  });

  it("an Epic's plan: its high-level design's views name only the plan's components, and show a change", () => {
    const proposal = edited(passing('epic'), (p) => {
      const views = planOf(p).highLevel?.views ?? [];
      const [map, flow] = views;
      if (map?.kind === 'change_map') {
        map.links.push({ from: 'K2', to: 'K7', label: 'reads', change: 'new' });
      }
      if (flow?.kind === 'flow') {
        for (const step of flow.steps) step.change = 'unchanged';
      }
    });
    const findings = gateFor('epic')(proposal, gateContext(workItemOf('epic')));
    expect(findings.map((f) => [f.where, f.rule])).toEqual([
      ['plan', 'hld_reference_unknown'],
      ['plan', 'hld_view_empty'],
    ]);
    expect(findings[0]?.message).toContain('epicPlan.highLevel.views[0].links[1].to names "K7"');
    expect(findings[0]?.message).toContain("components' keys (K1, K2)");
    expect(findings[1]?.message).toContain('epicPlan.highLevel.views[1] (flow');
    expect(formatFindings(findings)).toContain("The Epic's plan:");
  });
});

describe('toIntakeResult', () => {
  it('keeps the full Epic and rework handovers', () => {
    const workItem = workItemOf('epic');
    const epic = passing('epic');
    const rework = nullReworkProposal(workItem, [
      {
        id: 'd0000000-0000-4000-8000-000000000001',
        repositoryId: LEDGERLY,
        title: 'Refund an invoice',
      },
    ]);
    for (const proposal of [epic, rework]) {
      expect(
        proposal.changeRequests.map(({ key }) =>
          toIntakeResult({ proposal, key, workItem, intake: INTAKE }),
        ),
      ).toMatchSnapshot();
    }
  });
  for (const kind of ['request', 'bug', 'tech_debt', 'epic'] as const) {
    it(`is an intake result every step after intake can read, for a ${kind}`, () => {
      const workItem = workItemOf(kind);
      const proposal = nullProposal(scenarioOf(kind), workItem);
      for (const cr of proposal.changeRequests) {
        const result = toIntakeResult({ proposal, key: cr.key, workItem, intake: INTAKE });
        expect(submitAssessmentSchema.safeParse(result).success).toBe(true);
        expect(result.verdict.outcome).toBe('proceed');
        expect(result.requirements.map((r) => r.id)).toEqual(cr.requirements.map((r) => r.id));
      }
    });
  }

  it('carries an Epic’s design decisions down as decisions with source carried', () => {
    const workItem = workItemOf('epic');
    const proposal = nullProposal('epic_two_crs', workItem);
    const result = toIntakeResult({ proposal, key: 'C1', workItem, intake: INTAKE });
    expect(result.decisions.some((d) => d.source === 'carried')).toBe(true);
  });
});

describe('renderBrief', () => {
  it('the work item in its own words, the lines it covers, and the other change requests', () => {
    const workItem = workItemOf('epic');
    const proposal = nullProposal('epic_two_crs', workItem);
    const brief = renderBrief({ workItem, proposal, key: 'C2', repositoryNames });
    expect(brief).toContain(`From ${workItem.displayNumber}: ${workItem.title}`);
    expect(brief).toContain('A customer can be refunded');
    for (const line of crOf(proposal, 'C2').covers) expect(brief).toContain(line);
    expect(brief).toContain(crOf(proposal, 'C1').title);
  });
});

describe('the question judge', () => {
  const good = {
    question: 'Where does the VAT number go?',
    why: 'It decides the layout.',
    affects: ['C1.R1'],
    options: [
      { id: 'a', label: 'Under the address', detail: 'x', recommended: true, reason: 'Usual' },
      { id: 'b', label: 'Footer', detail: 'y' },
    ],
  };

  it('asks a question with its case', () => {
    expect(judgeQuestions([good], { answered: [], decided: [] })).toBeNull();
  });

  it('refuses a question about the shape: Request or Epic, how many change requests', () => {
    for (const question of [
      'Should this be one Request or an Epic?',
      'Split it into two change requests?',
    ]) {
      expect(judgeQuestions([{ ...good, question }], { answered: [], decided: [] })).toContain(
        'it asks about the shape',
      );
    }
  });

  it('refuses a technical question: code, paths, identifiers, a code location', () => {
    const technical = [
      { ...good, question: 'Should `InvoiceService` render it?' },
      { ...good, question: 'Change apps/web/src/invoice.tsx or the api?' },
      { ...good, why: 'renderInvoice() reads it.' },
      { ...good, question: 'Keep the vat_number_raw column?' },
      { ...good, location: 'apps/api/src/invoice.ts:12' },
      { ...good, question: 'Should the API return 404 for a deleted invoice?' },
      { ...good, why: 'It changes the database schema.' },
      {
        ...good,
        options: [{ ...good.options[0], label: 'Add a migration' }, good.options[1]],
      } as typeof good,
    ];
    for (const question of technical) {
      expect(judgeQuestions([question], { answered: [], decided: [] })).toContain(
        'it is technical',
      );
    }
  });

  it('asks a question in a product owner’s words, even one naming a table or a field', () => {
    for (const question of [
      'When someone opens a link to a deleted invoice, what should they see?',
      'Should the rest of the table show the VAT number field?',
    ]) {
      expect(judgeQuestions([{ ...good, question }], { answered: [], decided: [] })).toBeNull();
    }
  });

  it('refuses, all at once: no recommendation, no reason, answered already, decided already', () => {
    const verdict = judgeQuestions(
      [
        { ...good, options: good.options.map((o) => ({ ...o, recommended: false })) },
        {
          ...good,
          question: 'Which currency?',
          options: [{ ...good.options[0], reason: ' ' }, good.options[1]],
        } as typeof good,
        { ...good, question: 'Where does the VAT number go ?' },
        { ...good, question: 'Refunds to the card' },
      ],
      {
        answered: [{ question: 'where does the vat number go' }],
        decided: [{ decision: 'Refunds to the card' }],
      },
    );
    expect(verdict).toContain('Question 1');
    expect(verdict).toContain('mark exactly one option recommended');
    expect(verdict).toContain('give the recommended option its reason');
    expect(verdict).toContain('answered already');
    expect(verdict).toContain('decided already');
  });
});

function relatedCr(over: Partial<RelatedChangeRequest>): RelatedChangeRequest {
  return {
    repositoryName: 'ledgerly',
    displayNumber: 'CR-7',
    title: 'VAT number on customers',
    status: 'implementation',
    where: 'running',
    brief: '',
    ...over,
  };
}

describe('the prompt', () => {
  it('the process in the system prompt; the case in the first message', () => {
    const workItem = workItemOf('request');
    const prompt = buildIntakePrompt({
      base: 'BASE',
      kindSection: 'KIND',
      workItem,
      doneWhen: workItem.doneWhen,
      checkouts: [
        {
          repositoryId: workItem.repositories[0]?.id ?? '',
          name: 'ledgerly',
          path: '/checkouts/ledgerly',
          sha: 'a'.repeat(40),
          areaLines: ['- `invoicing` — Invoicing'],
          instructions: ['Read docs/invoices.md'],
        },
      ],
      carried: [{ id: 'D1', decision: 'Type', chosen: 'Feature', reason: 'The form' }],
      existing: [],
      similarWorkItems: [
        { id: 'x', displayNumber: 'RQ-11', title: 'VAT on invoices', status: 'todo' },
      ],
      similarChangeRequests: [],
      epicPlan: null,
    });
    expect(prompt.system).toBe('BASE\n\nKIND\n');
    expect(prompt.first).toContain('## The work item: RQ-22');
    expect(prompt.first).toContain('**DW1**');
    expect(prompt.first).toContain('`/checkouts/ledgerly`');
    expect(prompt.first).toContain('`invoicing` (primary)');
    expect(prompt.first).toContain('Read docs/invoices.md');
    expect(prompt.first).toContain('## Already settled');
    expect(prompt.first).toContain('work item RQ-11 "VAT on invoices"');
    expect(prompt.first).toContain('ledgerly-mobile');
    expect(prompt.first).not.toContain('## Change requests it already has');
    expect(prompt.first).not.toContain('## The work around it');
  });

  it('the work around it: what it comes after in full, in flight or not, the rest by line', () => {
    const workItem = workItemOf('request');
    const prompt = buildIntakePrompt({
      base: 'BASE',
      kindSection: 'KIND',
      workItem,
      doneWhen: workItem.doneWhen,
      checkouts: [],
      carried: [],
      existing: [],
      similarWorkItems: [],
      similarChangeRequests: [],
      epicPlan: null,
      workAround: {
        comesAfter: [
          {
            displayNumber: 'RQ-15',
            title: 'Customers have a VAT number',
            status: 'in_progress',
            sections: [{ label: 'Description', text: 'Store a VAT number per customer.' }],
            doneWhen: [{ id: 'DW1', text: 'A customer can be given a VAT number' }],
            changeRequests: [relatedCr({ brief: 'R1 The customer form takes a VAT number.' })],
          },
          {
            displayNumber: 'TD-17',
            title: 'Tidy the invoice totals',
            status: 'todo',
            sections: [],
            doneWhen: [],
            changeRequests: [],
          },
        ],
        comesBefore: [
          {
            displayNumber: 'RQ-30',
            title: 'VAT report',
            status: 'todo',
            sections: [],
            doneWhen: [],
            changeRequests: [],
          },
        ],
        openInProjects: [
          {
            displayNumber: 'BG-4',
            title: 'Invoice PDF cuts the address',
            status: 'in_progress',
            sections: [],
            doneWhen: [],
            changeRequests: [
              relatedCr({
                displayNumber: 'CR-9',
                title: 'Wrap the address',
                where: 'landed',
                status: 'completed',
              }),
            ],
          },
        ],
      },
    });
    expect(prompt.first).toContain('## The work around it');
    expect(prompt.first).toContain('### It comes after');
    expect(prompt.first).toContain('#### RQ-15 — Customers have a VAT number (in_progress)');
    expect(prompt.first).toContain('Store a VAT number per customer.');
    expect(prompt.first).toContain('- DW1 A customer can be given a VAT number');
    expect(prompt.first).toContain(
      '- ledgerly CR-7 "VAT number on customers" — in flight, not landed yet (implementation)',
    );
    expect(prompt.first).toContain('R1 The customer form takes a VAT number.');
    expect(prompt.first).toContain('No change request yet: not intaken.');
    expect(prompt.first).toContain('### Comes after it');
    expect(prompt.first).toContain('- work item RQ-30 "VAT report" — todo; no change request yet');
    expect(prompt.first).toContain('### Other open work in its projects');
    expect(prompt.first).toContain('ledgerly CR-9 "Wrap the address" — landed (completed)');
  });
});

describe('changedParts', () => {
  it('names the parts that changed, a change request added or dropped, and the plan', () => {
    const workItem = workItemOf('epic');
    const before = nullProposal('epic_two_crs', workItem);
    const after = edited(before, (p) => {
      crOf(p, 'C1').scope.in = ['More'];
      p.changeRequests = p.changeRequests.filter((cr) => cr.key !== 'C2');
      planOf(p).rollout = ['All at once'];
      p.understood = ['Changed'];
    });
    expect(changedParts(before, after).toSorted(byText)).toEqual(
      ['C1.scope', 'C2', 'plan.rollout', 'understood'].toSorted(byText),
    );
    expect(changedParts(undefined, before)).toEqual(
      expect.arrayContaining(['verdict', 'understood', 'C1', 'C2']),
    );
  });
});
