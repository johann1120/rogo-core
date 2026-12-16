// Phase 3 submit gate (intake detailed design): the ordered rule list in
// gate.ts. Each case trips exactly one rule and asserts BOTH the typed
// finding (the rule's check) and the exact corrective deny text
// (renderGateFinding / submitGateReason). Rules 1–3 keep their pre-Phase-3
// texts, pinned in assessment-tools.spec.ts.

import type { SubmitAssessmentInput } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type {
  GateContext,
  GateRule,
} from '../../../src/change-requests/core/intake/assessment/gate.js';
import {
  GATE_RULES,
  renderGateFinding,
  submitGateReason,
} from '../../../src/change-requests/core/intake/assessment/gate.js';
import { AssessmentSessionState } from '../../../src/change-requests/core/intake/assessment/state.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';

type Requirement = SubmitAssessmentInput['requirements'][number];

function requirement(id: string, over?: Partial<Requirement>): Requirement {
  return {
    id,
    type: 'functional',
    title: `README mentions the CLI (${id})`,
    statement: [`The root README mentions the rogo CLI (${id}).`],
    acceptanceCriteria: [
      { id: `${id}-AC1`, criterion: 'README.md always contains a CLI section', shape: 'invariant' },
    ],
    ...over,
  };
}

function payload(over?: Partial<SubmitAssessmentInput>): SubmitAssessmentInput {
  return {
    request: { restated: ['Update the README to mention the CLI.'], kind: 'change' },
    verdict: { outcome: 'proceed', reason: ['small, well-understood change'] },
    requirements: [requirement('R1')],
    smells: [],
    decisions: [],
    scope: { in: ['README.md'], out: [] },
    areas: [
      {
        area: 'unmapped',
        role: 'primary',
        status: 'existing' as const,
        reason: 'fixture repo declares no map',
      },
    ],
    constraints: [],
    openQuestions: [],
    ...over,
  };
}

function ctx(over?: Partial<GateContext>): GateContext {
  return { payload: payload(), state: new AssessmentSessionState(), ...over };
}

// One requirement carrying a current-behavior citation (citation rule).
function cited(citation: string): SubmitAssessmentInput {
  return payload({
    requirements: [
      requirement('R1', { currentBehavior: { description: 'No CLI section exists.', citation } }),
    ],
  });
}

function rule(name: string): GateRule {
  const found = GATE_RULES.find((r) => r.name === name);
  if (!found) throw new Error(`no gate rule named ${name}`);
  return found;
}

describe('gate rules — typed findings + exact deny texts', () => {
  it('the baseline fixture passes the whole gate', () => {
    expect(submitGateReason(ctx())).toBeNull();
  });

  it('rid_form: a non-canonical requirement id', () => {
    const bad = ctx({ payload: payload({ requirements: [requirement('REQ-9')] }) });
    const finding = rule('rid-form').check(bad);
    expect(finding).toEqual({ rule: 'rid_form', bad: ['REQ-9'] });
    if (finding === null) return;
    const text =
      "Requirement ids must be 'R<n>' (R1, R2, …) — invalid: REQ-9. Rename them to the canonical form, then re-submit.";
    expect(renderGateFinding(finding)).toBe(text);
    expect(submitGateReason(bad)).toBe(text);
  });

  it('rid_duplicate: the same id twice', () => {
    const bad = ctx({
      payload: payload({ requirements: [requirement('R1'), requirement('R1')] }),
    });
    const finding = rule('rid-form').check(bad);
    expect(finding).toEqual({ rule: 'rid_duplicate', duplicated: ['R1'] });
    if (finding === null) return;
    const text =
      'Requirement ids must be unique — duplicated: R1. Give every requirement its own id, then re-submit.';
    expect(renderGateFinding(finding)).toBe(text);
    expect(submitGateReason(bad)).toBe(text);
  });

  it('rid_reused: a retired id below the high-water mark bounces; persisting + new ids pass', () => {
    // Amend history: first submit R1+R2 (high water 2), then R1 alone — R2
    // is retired.
    const state = new AssessmentSessionState();
    state.recordSubmission(payload({ requirements: [requirement('R1'), requirement('R2')] }));
    state.recordSubmission(payload({ requirements: [requirement('R1')] }));
    expect(state.ridHighWater()).toBe(2);

    const reusing = ctx({
      state,
      payload: payload({ requirements: [requirement('R1'), requirement('R2')] }),
    });
    const finding = rule('rid-stable').check(reusing);
    expect(finding).toEqual({ rule: 'rid_reused', reused: ['R2'], highWater: 2 });
    if (finding === null) return;
    const text =
      'Requirement id(s) R2 were retired in an earlier submit and must never be reused. Keep persisting requirements on their existing ids and continue new ones from R3, then re-submit.';
    expect(renderGateFinding(finding)).toBe(text);
    expect(submitGateReason(reusing)).toBe(text);

    // Persisting R1 on its existing id plus a new R3 past the mark is fine.
    const stable = ctx({
      state,
      payload: payload({ requirements: [requirement('R1'), requirement('R3')] }),
    });
    expect(rule('rid-stable').check(stable)).toBeNull();
    expect(submitGateReason(stable)).toBeNull();
  });

  it('ac_prefix: an AC id under the wrong requirement', () => {
    const bad = ctx({
      payload: payload({
        requirements: [
          requirement('R1', {
            acceptanceCriteria: [
              { id: 'R2-AC1', criterion: 'README.md always has the section', shape: 'invariant' },
            ],
          }),
        ],
      }),
    });
    const finding = rule('acceptance-criteria').check(bad);
    expect(finding).toEqual({ rule: 'ac_prefix', requirementId: 'R1', bad: ['R2-AC1'] });
    if (finding === null) return;
    const text =
      "Acceptance criterion ids under R1 must start with 'R1-AC' — invalid: R2-AC1. Fix the ids, then re-submit.";
    expect(renderGateFinding(finding)).toBe(text);
    expect(submitGateReason(bad)).toBe(text);
  });

  it('ac_sparse: AC numbering with a gap', () => {
    const bad = ctx({
      payload: payload({
        requirements: [
          requirement('R1', {
            acceptanceCriteria: [
              { id: 'R1-AC1', criterion: 'README.md always has the section', shape: 'invariant' },
              {
                id: 'R1-AC3',
                criterion: 'the section always names the command',
                shape: 'invariant',
              },
            ],
          }),
        ],
      }),
    });
    const finding = rule('acceptance-criteria').check(bad);
    expect(finding).toEqual({
      rule: 'ac_sparse',
      requirementId: 'R1',
      ids: ['R1-AC1', 'R1-AC3'],
    });
    if (finding === null) return;
    const text =
      'Acceptance criterion ids under R1 must be dense — R1-AC1, R1-AC2, … in order (got R1-AC1, R1-AC3). Renumber them, then re-submit.';
    expect(renderGateFinding(finding)).toBe(text);
    expect(submitGateReason(bad)).toBe(text);
  });

  it('ac_invariant_phrasing: an invariant with no never/always-family phrasing bounces; adding one passes', () => {
    const bad = ctx({
      payload: payload({
        requirements: [
          requirement('R1', {
            acceptanceCriteria: [
              { id: 'R1-AC1', criterion: 'the CLI section renders', shape: 'invariant' },
            ],
          }),
        ],
      }),
    });
    const finding = rule('acceptance-criteria').check(bad);
    expect(finding).toEqual({
      rule: 'ac_invariant_phrasing',
      requirementId: 'R1',
      ids: ['R1-AC1'],
    });
    if (finding === null) return;
    const text =
      "Invariant-shaped acceptance criteria must read as invariants (never/always phrasing) — rewrite R1-AC1 as a rule that always holds (or mark them shape 'example'), then re-submit.";
    expect(renderGateFinding(finding)).toBe(text);
    expect(submitGateReason(bad)).toBe(text);

    const rephrased = ctx({
      payload: payload({
        requirements: [
          requirement('R1', {
            acceptanceCriteria: [
              { id: 'R1-AC1', criterion: 'the CLI section always renders', shape: 'invariant' },
            ],
          }),
        ],
      }),
    });
    expect(submitGateReason(rephrased)).toBeNull();
  });

  it('citation_missing: existing file passes, missing file bounces, no worktree skips', () => {
    const listing = listingOf(['README.md']);
    expect(submitGateReason(ctx({ payload: cited('README.md:3'), listing }))).toBeNull();

    const missing = ctx({ payload: cited('ghost.md'), listing });
    const finding = rule('citations').check(missing);
    expect(finding).toEqual({ rule: 'citation_missing', citations: ['ghost.md'] });
    if (finding === null) return;
    const text =
      "Cited path(s) do not exist in the worktree: ghost.md. A currentBehavior citation must name a file that exists today, as a bare path or path:line — no prose, no parentheses ('package.json', not 'package.json (license field)'). A file the change will CREATE belongs in proposedBehavior, which is not required to exist. Fix the citations, then re-submit.";
    expect(renderGateFinding(finding)).toBe(text);
    expect(submitGateReason(missing)).toBe(text);

    // No worktree (unit tests, sandbox) — the rule is skipped entirely.
    expect(submitGateReason(ctx({ payload: cited('ghost.md') }))).toBeNull();
  });

  // "Add a LICENSE file" is a legitimate request, and the file it asks for
  // cannot exist yet. Requiring the PROPOSED state to be on disk made every
  // create-a-file CR permanently unsubmittable.
  it('citation_missing: proposedBehavior may cite a file the change will create', () => {
    const listing = listingOf(['package.json']);

    const addLicense = ctx({
      payload: payload({
        requirements: [
          requirement('R1', {
            currentBehavior: { description: 'No license is declared.', citation: 'package.json' },
            proposedBehavior: {
              description: 'A LICENSE file grants the terms.',
              citation: 'LICENSE',
            },
          }),
        ],
      }),
      listing,
    });
    expect(submitGateReason(addLicense)).toBeNull();
  });

  // Containment still applies to BOTH sides — "not required to exist" is not
  // "may point anywhere on the machine".
  it('citation_missing: a proposedBehavior citation escaping the worktree still bounces', () => {
    const listing = listingOf(['package.json']);

    const escaping = ctx({
      payload: payload({
        requirements: [
          requirement('R1', {
            currentBehavior: { description: 'No license is declared.', citation: 'package.json' },
            proposedBehavior: { description: 'Written elsewhere.', citation: '../../etc/passwd' },
          }),
        ],
      }),
      listing,
    });
    expect(rule('citations').check(escaping)).toEqual({
      rule: 'citation_missing',
      citations: ['../../etc/passwd'],
    });
  });

  // D8–D11 (_plans/one-citation-reader-and-shared-helpers.md, 4.7): the
  // citation reader names the path, as the obligation ledger reads it — `//`
  // collapsed, a trailing `/` a directory, a `#Section` not part of the path,
  // the text trimmed — and the listing says whether it is there.
  it('citation_missing: a citation is read as the ledger reads it (D8–D11)', () => {
    const listing = listingOf(['README.md', 'src/a.ts']);
    for (const citation of ['src//a.ts', 'src/', 'README.md#Install', ' src/a.ts']) {
      expect(rule('citations').check(ctx({ payload: cited(citation), listing }))).toBeNull();
    }
    expect(rule('citations').check(ctx({ payload: cited('src//b.ts'), listing }))).toEqual({
      rule: 'citation_missing',
      citations: ['src//b.ts'],
    });
  });

  it('citation_missing: a literal path outside the repository, or none, is missing', () => {
    const listing = listingOf(['README.md']);
    for (const citation of ['/etc/passwd', String.raw`C:\x\a.ts:12`, '../x.ts', 'a/../README.md']) {
      expect(rule('citations').check(ctx({ payload: cited(citation), listing }))).toEqual({
        rule: 'citation_missing',
        citations: [citation],
      });
    }
    expect(
      rule('citations').check(ctx({ payload: cited('README.md (the intro)'), listing })),
    ).toEqual({ rule: 'citation_missing', citations: ['README.md (the intro)'] });
  });

  // "We could not look" is never a miss: a listing that could not be taken,
  // or a directory the walk skipped, checks no path — but a citation that
  // names no repo path is refused without looking.
  it('citation_missing: what the listing cannot tell about is not checked', () => {
    expect(rule('citations').check(ctx({ payload: cited('ghost.md'), listing: null }))).toBeNull();
    expect(rule('citations').check(ctx({ payload: cited('/etc/passwd'), listing: null }))).toEqual({
      rule: 'citation_missing',
      citations: ['/etc/passwd'],
    });
    const skipped = listingOf(['README.md'], { node_modules: 'directory' }, ['node_modules']);
    expect(
      rule('citations').check(ctx({ payload: cited('node_modules/x/index.js'), listing: skipped })),
    ).toBeNull();
  });

  it('rules run in order: an areas violation reports before a rid_form violation', () => {
    const both = ctx({
      payload: payload({
        requirements: [requirement('REQ-9')],
        areas: [
          { area: 'unmapped', role: 'touched', status: 'existing' as const, reason: 'no primary' },
        ],
      }),
    });
    expect(submitGateReason(both)).toBe(
      "areas must name at least one PRIMARY functional area (got 0). Mark the functional area(s) the change is really about 'primary' and the rest 'touched', then re-submit.",
    );
  });
});

// Step 4.1 (_plans/functional-areas/functional-area-hierarchy.md): a map at any depth knows
// hundreds of ids (Rogo's central list: 287). The finding keeps all of them; the text, which goes
// back to the model on every bounce, names at most 20 — the closest to what was written.
describe('area_unknown on a map of more than 20 ids', () => {
  const KNOWN = [
    'invoicing',
    'invoice-pdf',
    'invoice-fonts',
    'dashboard',
    'getting-paid',
    ...Array.from({ length: 300 }, (_, i) => `filler-node-${String(i)}`),
  ];

  function named(...ids: string[]): GateContext {
    return ctx({
      payload: payload({
        areas: ids.map((area, i) => ({
          area,
          role: i === 0 ? ('primary' as const) : ('touched' as const),
          status: 'existing' as const,
          reason: 'r',
        })),
      }),
      knownAreaIds: KNOWN,
    });
  }

  it('keeps every known id on the finding and names the closest, most shared words first', () => {
    const finding = rule('areas').check(named('invoices-pdf-rendering'));
    expect(finding).toEqual({
      rule: 'area_unknown',
      unknown: ['invoices-pdf-rendering'],
      known: KNOWN,
    });
    if (finding === null) return;
    expect(renderGateFinding(finding)).toBe(
      "Unknown functional area id(s): invoices-pdf-rendering. Use ids from the code map's functional areas (the closest to what you named: invoice-pdf, invoicing, invoice-fonts) or 'unmapped', then re-submit.",
    );
  });

  it('names none when nothing is close', () => {
    expect(submitGateReason(named('invoicing', 'zebra'))).toBe(
      "Unknown functional area id(s): zebra. Use ids from the code map's functional areas or 'unmapped', then re-submit.",
    );
  });

  it('names at most 20, in the map order among equals', () => {
    const reason = submitGateReason(named('filler-node')) ?? '';
    const closest = /the closest to what you named: ([^)]*)\)/.exec(reason)?.[1]?.split(', ');
    expect(closest).toEqual(Array.from({ length: 20 }, (_, i) => `filler-node-${String(i)}`));
    expect(reason.length).toBeLessThan(600);
  });
});

function withAreas(areas: SubmitAssessmentInput['areas'], known?: string[]): GateContext {
  return ctx({ payload: payload({ areas }), knownAreaIds: known });
}

// The CR functional area list (15-functional-domain-gates, 15.3): intake's entries are revision 1,
// so each says whether it is existing or new; `area_unknown` judges the existing ones only, and a
// new one must not collide with the map.
describe('the area rule on the functional area list', () => {
  const KNOWN = ['invoicing', 'invoice-pdf'];
  const ROUNDING = {
    area: 'rounding',
    role: 'touched' as const,
    status: 'new' as const,
    name: 'Rounding',
    purpose: 'Rounds invoice totals.',
    parent: 'invoicing',
    reason: 'a capability of its own',
  };
  const PRIMARY = {
    area: 'invoicing',
    role: 'primary' as const,
    status: 'existing' as const,
    reason: 'r',
  };

  it('functional_area_status_missing: an entry with no status, or a new one with no definition', () => {
    const finding = rule('areas').check(
      withAreas([
        { area: 'invoicing', role: 'primary', reason: 'r' },
        { area: 'rounding', role: 'touched', status: 'new', reason: 'r' },
      ]),
    );
    expect(finding).toEqual({
      rule: 'functional_area_status_missing',
      entries: ['invoicing: no status', 'rounding: new with no name or purpose'],
    });
    if (finding === null) return;
    expect(renderGateFinding(finding)).toContain("Give each `status: 'existing'`");
  });

  it('a new entry passes though the map does not declare it; an existing unknown one does not', () => {
    expect(rule('areas').check(withAreas([PRIMARY, ROUNDING], KNOWN))).toBeNull();
    expect(
      rule('areas').check(
        withAreas([PRIMARY, { ...ROUNDING, status: 'existing' as const }], KNOWN),
      ),
    ).toEqual({ rule: 'area_unknown', unknown: ['rounding'], known: KNOWN });
  });

  it('map_proposal_collides: a new id the map declares, unmapped, or one also listed', () => {
    expect(
      rule('areas').check(withAreas([PRIMARY, { ...ROUNDING, area: 'invoice-pdf' }], KNOWN)),
    ).toEqual({ rule: 'map_proposal_collides', ids: ['invoice-pdf'] });
    expect(
      rule('areas').check(withAreas([PRIMARY, { ...ROUNDING, area: 'unmapped' }], KNOWN)),
    ).toEqual({ rule: 'map_proposal_collides', ids: ['unmapped'] });
    const finding = rule('areas').check(
      withAreas([PRIMARY, { ...ROUNDING, area: 'invoicing', role: 'touched' }]),
    );
    expect(finding).toEqual({ rule: 'map_proposal_collides', ids: ['invoicing'] });
    if (finding === null) return;
    expect(renderGateFinding(finding)).toContain("Mark a declared functional area 'existing'");
  });

  it('with no map, a new entry passes and only a duplicate or unmapped collides', () => {
    expect(rule('areas').check(withAreas([PRIMARY, ROUNDING]))).toBeNull();
  });
});
