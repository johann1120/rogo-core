// Phase 3 requirement lint (intake detailed design): deterministic quality
// findings on requirement statements — vague terms (code spans excluded),
// compound statements, and unverifiable performance claims.

import type { SubmitAssessmentInput } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { lintRequirements } from '../../../src/change-requests/core/intake/assessment/lint.js';

type Requirement = SubmitAssessmentInput['requirements'][number];

function requirement(statement: string, over?: Partial<Requirement>): Requirement {
  return {
    id: 'R1',
    type: 'functional',
    title: 'Requirement under lint',
    statement: [statement],
    acceptanceCriteria: [
      { id: 'R1-AC1', criterion: 'README.md always contains a CLI section', shape: 'invariant' },
    ],
    ...over,
  };
}

describe('lintRequirements (Phase 3 quality lint)', () => {
  it('detects vague terms as whole words', () => {
    const findings = lintRequirements([requirement('The importer is fast and user-friendly.')]);
    expect(findings).toContainEqual({
      code: 'vague_term',
      requirementId: 'R1',
      terms: ['fast', 'user-friendly'],
    });
  });

  it('excludes code spans — `fast` inside backticks is not a claim', () => {
    const findings = lintRequirements([requirement('The importer honours the `fast` flag.')]);
    expect(findings).toEqual([]);
  });

  it('flags a compound statement: two deontic verbs joined by a conjunction', () => {
    const findings = lintRequirements([
      requirement('The API must validate the input and must log every failure.'),
    ]);
    expect(findings).toEqual([{ code: 'compound', requirementId: 'R1', entry: 1 }]);
  });

  it('a single deontic verb is not compound', () => {
    expect(lintRequirements([requirement('The API must validate the input.')])).toEqual([]);
  });

  it('flags a performance claim with no number anywhere in statement or ACs', () => {
    const findings = lintRequirements([
      requirement('The search responds quickly.', {
        acceptanceCriteria: [
          { id: 'R1-AC1', criterion: 'results always appear without delay', shape: 'invariant' },
        ],
      }),
    ]);
    expect(findings).toContainEqual({ code: 'unverifiable_performance', requirementId: 'R1' });
  });

  it('a number in an acceptance criterion verifies the performance claim', () => {
    const findings = lintRequirements([
      requirement('The search responds quickly.', {
        acceptanceCriteria: [
          {
            id: 'R1-AC1',
            criterion: 'search results always appear in under 200ms',
            shape: 'invariant',
          },
        ],
      }),
    ]);
    expect(findings.filter((f) => f.code === 'unverifiable_performance')).toEqual([]);
    // 'quickly' is still vague — the lint reports every finding it sees;
    // first-finding-wins ordering is the gate's job.
    expect(findings).toContainEqual({
      code: 'vague_term',
      requirementId: 'R1',
      terms: ['quickly'],
    });
  });

  it('a clean, measurable statement produces no findings', () => {
    expect(
      lintRequirements([
        requirement('The root README documents the rogo CLI in a `## CLI` section.'),
      ]),
    ).toEqual([]);
  });
});
