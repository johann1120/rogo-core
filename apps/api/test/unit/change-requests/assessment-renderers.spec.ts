// Pure renderers (design §8.2): fixture payload → the six assessment
// documents; open-questions renders its deliberate empty state; the degrade
// path synthesizes unanswered asked questions.

import { describe, expect, it } from 'vitest';

import { renderAssessmentDocs } from '../../../src/change-requests/core/intake/assessment/renderers.js';

const BASE = {
  crNumber: 12,
  crSlug: 'readme-cli',
  crTitle: 'Mention the CLI in the README',
  factSheet: { repositoryName: 'sample-repo', testFileCount: 3 },
  degraded: false,
};

const PAYLOAD = {
  request: { restated: ['Add a CLI section to the root README.'], kind: 'change' as const },
  verdict: { outcome: 'proceed' as const, reason: ['clear and small'] },
  requirements: [
    {
      id: 'R1',
      type: 'functional' as const,
      title: 'README documents the CLI',
      statement: ['The root README documents the rogo CLI.'],
      acceptanceCriteria: [
        { id: 'R1-AC1', criterion: 'a `## CLI` section exists', shape: 'invariant' as const },
        {
          id: 'R1-AC2',
          criterion: 'it names the /rogo-verdict skill',
          shape: 'example' as const,
        },
      ],
      currentBehavior: {
        description: 'The root README never mentions the CLI.',
        citation: 'README.md:1',
      },
      proposedBehavior: {
        description: 'A `## CLI` section documents the rogo CLI.',
        citation: 'README.md',
      },
      rationale: 'onboarding',
    },
    {
      id: 'R2',
      type: 'nonfunctional' as const,
      nfrCategory: 'usability' as const,
      title: 'Skimmable CLI section',
      statement: ['The CLI section is skimmable in under a minute.'],
      acceptanceCriteria: [
        {
          id: 'R2-AC1',
          criterion: 'the section is at most 20 lines',
          shape: 'invariant' as const,
        },
      ],
      derivedFrom: 'CR-8/R2',
    },
  ],
  smells: [
    {
      code: 'ambiguous' as const,
      where: 'request, sentence 1',
      excerpt: 'the readme',
      suggestedRewrite: 'the root README.md — three READMEs exist',
    },
  ],
  decisions: [
    {
      id: 'd1',
      decision: 'README target',
      chosen: 'root README.md',
      reason: 'owner confirmed',
      source: 'owner' as const,
      questionId: 'q1',
    },
    {
      id: 'd2',
      decision: 'badge retention',
      chosen: 'keep',
      reason: 'suggested default accepted',
      source: 'default' as const,
    },
  ],
  scope: { in: ['README.md'], out: ['docs site'] },
  areas: [{ area: 'docs', role: 'primary' as const, reason: 'README-only change' }],
  constraints: [{ constraint: 'no new dependencies', why: ['docs-only change'] }],
  openQuestions: [],
};

describe('renderAssessmentDocs (§8.2)', () => {
  it('renders all seven documents under the assessment/ subdirectory', () => {
    const docs = renderAssessmentDocs({ ...BASE, payload: PAYLOAD });
    expect(docs.map((d) => d.relativePath)).toEqual([
      '_rogo/change-requests/CR-12-readme-cli/assessment/requirements.md',
      '_rogo/change-requests/CR-12-readme-cli/assessment/decisions.md',
      '_rogo/change-requests/CR-12-readme-cli/assessment/facts.md',
      '_rogo/change-requests/CR-12-readme-cli/assessment/scope.md',
      '_rogo/change-requests/CR-12-readme-cli/assessment/areas.md',
      '_rogo/change-requests/CR-12-readme-cli/assessment/open-questions.md',
      '_rogo/change-requests/CR-12-readme-cli/assessment/constraints.md',
    ]);
    for (const doc of docs) expect(doc.artifactType).toBe('assessment_doc');
  });

  // Intended change (15-functional-domain-gates, 15.3): areas.md is the CR functional area list,
  // rendered by its one renderer — revision 1 from the payload, or the stored history.
  it('areas.md is the functional area list: by role, with status and reasons', () => {
    const docs = renderAssessmentDocs({ ...BASE, payload: PAYLOAD });
    const areas = docs.find((d) => d.relativePath.endsWith('areas.md'))?.content ?? '';
    expect(areas).toContain('## Primary');
    expect(areas).toContain('| `docs` | existing | README-only change |');
    expect(areas).toContain('- 1. intake: added `docs`');
  });

  it('areas.md renders the stored list when it is given', () => {
    const docs = renderAssessmentDocs({
      ...BASE,
      payload: PAYLOAD,
      functionalAreaHistory: [
        {
          revision: 1,
          revisedBy: 'cr_intake',
          actor: null,
          activityRecordId: null,
          entries: [{ status: 'existing', functionalAreaId: 'docs', role: 'primary', reason: 'r' }],
          dropped: [],
          changes: { added: ['docs'], dropped: [], changed: [] },
          createdAt: '2026-10-19T00:00:00.000Z',
        },
        {
          revision: 2,
          revisedBy: 'person',
          actor: 'jo',
          activityRecordId: null,
          entries: [
            { status: 'existing', functionalAreaId: 'cli', role: 'primary', reason: 'the CLI' },
          ],
          dropped: [],
          changes: { added: ['cli'], dropped: ['docs'], changed: [] },
          createdAt: '2026-10-19T00:00:01.000Z',
        },
      ],
    });
    const areas = docs.find((d) => d.relativePath.endsWith('areas.md'))?.content ?? '';
    expect(areas).toContain('| `cli` | existing | the CLI |');
    expect(areas).toContain('- 2. a person (jo): added `cli`; dropped `docs`');
  });

  it('requirements.md states the request first, then requirements with AC, then smells', () => {
    const docs = renderAssessmentDocs({ ...BASE, payload: PAYLOAD });
    const requirements = docs[0]?.content ?? '';
    const requestIdx = requirements.indexOf('Add a CLI section');
    const r1Idx = requirements.indexOf('R1 — README documents the CLI');
    const smellIdx = requirements.indexOf('## Smells in the original request');
    expect(requestIdx).toBeGreaterThan(-1);
    expect(r1Idx).toBeGreaterThan(requestIdx);
    expect(smellIdx).toBeGreaterThan(r1Idx);
    // The title heads the row; the statement entries follow as bullets.
    expect(requirements).toContain('- The root README documents the rogo CLI.');
    expect(requirements).toContain('_Kind: change_');
    expect(requirements).toContain('**proceed** — clear and small');
    // Acceptance criteria are individually addressable, shape-tagged rows.
    expect(requirements).toContain('- **R1-AC1** (invariant) — a `## CLI` section exists');
    expect(requirements).toContain('- **R1-AC2** (example) — it names the /rogo-verdict skill');
    // Type labels: functional plain, nonfunctional carries its NFR category.
    expect(requirements).toContain('_functional_');
    expect(requirements).toContain('_nonfunctional · usability_');
    // Grounded behavior claims render with their citations.
    expect(requirements).toContain(
      'Current behavior: The root README never mentions the CLI. (README.md:1)',
    );
    expect(requirements).toContain(
      'Proposed behavior: A `## CLI` section documents the rogo CLI. (README.md)',
    );
    // Carried-over provenance.
    expect(requirements).toContain('_Derived from CR-8/R2_');
    // Smells: code, location, verbatim excerpt, and the suggested rewrite.
    expect(requirements).toContain('- **ambiguous** at request, sentence 1 — "the readme"');
    expect(requirements).toContain(
      '  - suggested rewrite: the root README.md — three READMEs exist',
    );
  });

  it('decisions.md groups by source', () => {
    const docs = renderAssessmentDocs({ ...BASE, payload: PAYLOAD });
    const decisions = docs[1]?.content ?? '';
    expect(decisions.indexOf('Answered by the owner')).toBeLessThan(
      decisions.indexOf('Assumptions — chosen without being asked'),
    );
    expect(decisions).toContain('**README target** → root README.md');
  });

  it('open-questions.md renders the deliberate empty state', () => {
    const docs = renderAssessmentDocs({ ...BASE, payload: PAYLOAD });
    expect(docs[5]?.content).toContain('None — design may proceed.');
  });

  it('degrade path: unanswered asked questions become blocking open questions', () => {
    const docs = renderAssessmentDocs({
      ...BASE,
      degraded: true,
      decisions: PAYLOAD.decisions,
      askedQuestions: [
        { id: 'q1', question: 'Which README?', answered: true },
        { id: 'q2', question: 'Keep the badge?', answered: false },
      ],
    });
    const open = docs[5]?.content ?? '';
    expect(open).toContain('Keep the badge? (asked, never answered — conversation ended)');
    expect(open).toContain('**blocking**');
    expect(open).not.toContain('Which README?');
    // Without a submit, requirements.md says so — and carries the degraded banner.
    expect(docs[0]?.content).toContain('No assessment was submitted');
    expect(docs[0]?.content).toContain('**Degraded:**');
    // Recorded decisions still render.
    expect(docs[1]?.content).toContain('**README target** → root README.md');
  });

  it('facts.md embeds the deterministic fact sheet verbatim', () => {
    const docs = renderAssessmentDocs({ ...BASE, payload: PAYLOAD });
    expect(docs[2]?.content).toContain('"repositoryName": "sample-repo"');
  });
});
