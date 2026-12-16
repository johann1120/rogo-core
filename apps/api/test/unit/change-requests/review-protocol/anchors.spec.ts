// The review protocol's anchors read by the citation reader (_plans/one-citation-reader-and-shared-
// helpers.md, 4.5): `fileOfAnchor` is `parseLocator`'s path; the plan, design and detailed-design
// `partsAt` read an anchor as the reader does (`parseLocator`) and match it by the reader's one
// rule (`matchName`, `sectionSlug`); the failed list's files go through `normalizeRepoPath`.
//
//   D1    `plan.yaml#P1.S5` names the step the gate and the judge read it as
//   D12   a non-Latin heading names its own section or narrative sub-part, not any other
//         non-Latin one (`slugify` gave them all `unnamed`)
//   bare  a bare heading, a spaced name and a path-less `#X` each name a heading; a file with no
//         `#` and a `path:line` name none

import { sectionSlug } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';

import { nullDetailedDesignPayload } from '../../../../src/change-requests/core/activities/detailed-design/null-payload.js';
import { detailedDesignProtocol } from '../../../../src/change-requests/core/activities/detailed-design/review-protocol.js';
import type { SubmitDetailedDesignInput } from '../../../../src/change-requests/core/activities/detailed-design/schema.js';
import { developerProtocol } from '../../../../src/change-requests/core/activities/developer/review-protocol.js';
import type { SubmitFileChangesInput } from '../../../../src/change-requests/core/activities/developer/schema.js';
import { releasePlanProtocol } from '../../../../src/change-requests/core/activities/release-plan/review-protocol.js';
import type { SubmitReleasePlanInput } from '../../../../src/change-requests/core/activities/release-plan/schema.js';
import { nullDesignPayload } from '../../../../src/change-requests/core/activities/solution-design/null-payload.js';
import { solutionDesignProtocol } from '../../../../src/change-requests/core/activities/solution-design/review-protocol.js';
import type { SubmitDesignInput } from '../../../../src/change-requests/core/activities/solution-design/schema.js';
import { fileOfAnchor } from '../../../../src/change-requests/core/review-protocol/adapter.js';
import { filesNamedIn } from '../../../../src/change-requests/core/review-protocol/failed-list.js';
import { slugify } from '../../../../src/shared/core/domain/slug.js';

// ── fixtures ─────────────────────────────────────────────────────────────────

function step(id: string) {
  return {
    id,
    title: `Step ${id}`,
    does: [`Do ${id}.`],
    files: ['src/a.ts'],
    doneMeans: ['Holds.'],
  };
}

function phase(id: string, steps: readonly string[]) {
  return {
    id,
    title: `Phase ${id}`,
    delivers: ['Something.'],
    files: [{ path: 'src/a.ts', status: 'existing' }],
    satisfies: ['R1'],
    steps: steps.map((stepId) => step(stepId)),
  };
}

// Only `phases` is read by `partsAt`.
const PLAN = {
  summary: ['Two phases.'],
  phases: [phase('P1', ['S1', 'S5']), phase('P2', ['S1', 'S4'])],
} as unknown as SubmitReleasePlanInput;

function planPartsAt(anchor: string): string[] {
  return releasePlanProtocol.partsAt?.(anchor, PLAN) ?? ['no partsAt'];
}

// A narrative with two non-Latin `###` sub-parts — both `unnamed` by `slugify` — and an ASCII one.
const NARRATIVE = [
  'Lead text.',
  '',
  '### Обзор',
  '',
  'Overview.',
  '',
  '### Риски',
  '',
  'Risks.',
  '',
  '#### Detail',
  '',
  'Deeper.',
  '',
  '### Side effects',
  '',
  'None.',
].join('\n');

const DESIGN: SubmitDesignInput = (() => {
  const payload = nullDesignPayload('full', ['R1']);
  return { ...payload, approach: { ...payload.approach, narrative: NARRATIVE } };
})();

function designPartsAt(anchor: string, payload: SubmitDesignInput = DESIGN): string[] {
  return solutionDesignProtocol.partsAt?.(anchor, payload) ?? ['no partsAt'];
}

const DETAILED: SubmitDetailedDesignInput = {
  ...nullDetailedDesignPayload('full', {
    highLevel: null,
    triage: { depth: 'full', requiredAnalyses: [] },
  }),
  narrative: NARRATIVE,
};

function detailedPartsAt(anchor: string, payload = DETAILED): string[] {
  return detailedDesignProtocol.partsAt?.(anchor, payload) ?? ['no partsAt'];
}

// ── fileOfAnchor ─────────────────────────────────────────────────────────────

describe('fileOfAnchor: the citation reader’s path', () => {
  it.each([
    ['src/a.ts:14', 'src/a.ts'],
    ['src/a.ts:12-20', 'src/a.ts'],
    ['src/a.ts:L12', 'src/a.ts'],
    ['src/a.ts — the handler', 'src/a.ts'],
    ['src/a.spec.ts—stops', 'src/a.spec.ts'],
    ['./docs/x.md#Heading', 'docs/x.md'],
    [String.raw`src\a.ts`, 'src/a.ts'],
    ['src//a.ts', 'src/a.ts'],
    ['`src/a.ts`:3', 'src/a.ts'],
    ['docs/Phase 1 - Setup.md', 'docs/Phase 1 - Setup.md'],
    ['LICENSE', 'LICENSE'],
  ])('%j names %j', (anchor, file) => {
    expect(fileOfAnchor(anchor)).toBe(file);
  });

  it.each([
    ['', 'empty'],
    ['.', 'the root'],
    ['stops on the third turn', 'a bare test name'],
    ['/etc/passwd', 'an absolute path'],
    ['../x.ts', 'a path out of the repository'],
    ['#P2.S3', 'a section with no path'],
  ])('%j (%s) names no file', (anchor) => {
    expect(fileOfAnchor(anchor)).toBeNull();
  });

  it('the developer’s anchor names its file, and a test name names nothing', () => {
    const report = { fileChanges: [] } as unknown as SubmitFileChangesInput;
    expect(developerProtocol.partsAt?.('./src/a.ts:14 — x', report)).toEqual(['src/a.ts']);
    expect(developerProtocol.partsAt?.('stops on the third turn', report)).toEqual([]);
  });
});

// ── the plan (D1) ────────────────────────────────────────────────────────────

describe('planPartsAt: the reader’s match rule (D1)', () => {
  it.each([
    ['docs/plan.yaml#P1.S5', ['P1.S5']],
    ['_rogo/change-requests/CR-12-x/plan.yaml#P1.S5', ['P1.S5']],
    ['plan.yaml#P1', ['P1', 'P1.*']],
    ['plan.md#P2', ['P2', 'P2.*']],
    ['#P2.S4', ['P2.S4']],
    ['P2', ['P2', 'P2.*']],
    ['P1.S5', ['P1.S5']],
    ['`P1.S5`', ['P1.S5']],
    ['p1.s5', ['P1.S5']],
    ['plan.yaml#p2', ['P2', 'P2.*']],
    ['P1 — the first phase', ['P1', 'P1.*']],
  ])('%j names %j', (anchor, parts) => {
    expect(planPartsAt(anchor)).toEqual(parts);
  });

  it.each([
    ['plan.yaml#S5', 'a bare step id: ambiguous across phases'],
    ['S1', 'a bare step id two phases share'],
    ['plan.yaml#P1.S11', 'a step the plan does not have'],
    ['docs/plan.yaml', 'the file with no `#`'],
    ['docs/plan.yaml:12', 'a line of the file'],
    ['the first phase', 'a name that is no id'],
    ['', 'nothing'],
  ])('%j (%s) names none', (anchor) => {
    expect(planPartsAt(anchor)).toEqual([]);
  });
});

// ── the designs (D12, bare names) ────────────────────────────────────────────

describe('designPartsAt: the reader’s locator and match rule', () => {
  it.each([
    ['design#approach', ['approach', 'narrative *']],
    ['design.md#Approach', ['approach', 'narrative *']],
    ['_rogo/change-requests/CR-5-x/design/design.md#Approach', ['approach', 'narrative *']],
    ['`design.md#Approach`', ['approach', 'narrative *']],
    ['/work/cr-5/design/design.md#Approach', ['approach', 'narrative *']],
    ['risks.md#Risk register', ['risks']],
    ['design.md#Components ##', ['component *']],
    // The interfaces between components, each a part by its id (design-levels-adoption 5.1).
    ['design.md#Interfaces', ['interface *']],
  ])('%j names %j', (anchor, parts) => {
    expect(designPartsAt(anchor)).toEqual(parts);
  });

  it('a bare heading, a spaced name and a path-less `#` name a heading in every document', () => {
    expect(designPartsAt('Approach')).toEqual(['approach', 'narrative *']);
    expect(designPartsAt('risk-register')).toEqual(['risks']);
    expect(designPartsAt('Risk register')).toEqual(['risks']);
    expect(designPartsAt('"Risk register"')).toEqual(['risks']);
    expect(designPartsAt('#Not addressed')).toEqual(['notAddressed']);
    // `Coverage` is a section of design.md and of traceability.md: both.
    // `verification` is the detailed design's (design-levels-adoption 5.2): no part of either.
    expect(designPartsAt('Coverage')).toEqual([
      'component *',
      'notAddressed',
      'derivedRequirements',
    ]);
  });

  it.each([
    ['design.md', 'a file with no `#`'],
    ['design.md#', 'an empty heading'],
    ['design.md:40', 'a line'],
    ['nope.md#Approach', 'a document the design does not render'],
    ['decisions.md#Approach', 'a heading another document does not have'],
    ['', 'nothing'],
    // The interface and data-model changes, the analyses and the verification are the detailed
    // design's (design-levels-adoption 5.2): a section that renders them names no part — a design
    // stored with them carries them from its base, unedited.
    ['risks.md#Threat model (STRIDE)', 'an analysis'],
    ['threat-model-stride', 'an analysis, by its slug'],
    ['traceability.md#Verification', 'the verification'],
    ['design.md#Interface changes', 'a design stored before interfaces'],
  ])('%j (%s) names none', (anchor) => {
    expect(designPartsAt(anchor)).toEqual([]);
  });

  it('a heading of the approach’s narrative names the sub-part that holds it', () => {
    expect(designPartsAt('design.md#Side effects')).toEqual(['narrative side-effects']);
    expect(designPartsAt('Side effects')).toEqual(['narrative side-effects']);
    // A deeper heading names the sub-part it sits in.
    expect(designPartsAt('design.md#Detail')).toEqual(['narrative unnamed-2']);
    // Only design.md renders the narrative.
    expect(designPartsAt('risks.md#Side effects')).toEqual([]);
  });

  it('a non-Latin heading names its own narrative sub-part, never another (D12)', () => {
    expect(designPartsAt('design.md#Риски')).toEqual(['narrative unnamed-2']);
    expect(designPartsAt('design.md#Обзор')).toEqual(['narrative unnamed']);
    expect(designPartsAt('Риски')).toEqual(['narrative unnamed-2']);
    // No rendered section has a non-Latin heading, and no sub-part holds this one.
    expect(designPartsAt('design.md#Затраты')).toEqual([]);
  });

  it('a heading two sub-parts hold names both', () => {
    const twice = {
      ...DESIGN,
      approach: { ...DESIGN.approach, narrative: '### Same\n\na\n\n### Same\n\nb' },
    };
    expect(designPartsAt('design.md#Same', twice)).toEqual(['narrative same', 'narrative same-2']);
  });
});

describe('detailedDesignPartsAt: the reader’s locator and match rule', () => {
  it.each([
    ['detailed-design#files', ['file *']],
    ['detailed-design.md#Files', ['file *']],
    ['design/detailed-design.md#Other artifacts', ['artifact *']],
    ['Areas beyond the high-level design', ['file *', 'artifact *']],
    ['#Open questions', ['openQuestions']],
    ['design/detailed-design.md#Side effects', ['narrative side-effects']],
  ])('%j names %j', (anchor, parts) => {
    expect(detailedPartsAt(anchor)).toEqual(parts);
  });

  it('a non-Latin heading names its own narrative sub-part, never another (D12)', () => {
    expect(detailedPartsAt('detailed-design.md#Риски')).toEqual(['narrative unnamed-2']);
    expect(detailedPartsAt('detailed-design.md#Обзор')).toEqual(['narrative unnamed']);
    expect(detailedPartsAt('Риски')).toEqual(['narrative unnamed-2']);
    // `slugify` read every non-Latin heading as `unnamed`, the first such sub-part.
    expect(detailedPartsAt('detailed-design.md#Риски')).not.toContain('narrative unnamed');
  });

  it('a heading no sub-part holds yet names the sub-part it would be', () => {
    expect(detailedPartsAt('detailed-design.md#Rollback plan')).toEqual([
      'narrative rollback-plan',
    ]);
    expect(detailedPartsAt('detailed-design.md#Затраты')).toEqual(['narrative затраты']);
  });

  it.each([
    ['design#approach', 'another document’s section'],
    ['detailed-design.md', 'a file with no `#`'],
    ['detailed-design.md#', 'an empty heading'],
    ['src/a.ts:12', 'a path and a line'],
    ['', 'nothing'],
  ])('%j (%s) names none', (anchor) => {
    expect(detailedPartsAt(anchor)).toEqual([]);
  });
});

describe('the section keys: `sectionSlug` is `slugify` for every heading the designs render', () => {
  // The `## ` headings `solution-design/renderers.ts` and `detailed-design/renderers.ts` write.
  const RENDERED = [
    'High-level design',
    'Context',
    'Goals',
    'Non-goals',
    'Approach',
    'Components',
    'Map proposal',
    'Functional areas',
    'Interface changes',
    'Data model changes',
    'Assumptions',
    'Coverage',
    'Open questions',
    'Do nothing',
    'Alternatives considered',
    'One-way doors',
    'Two-way doors',
    'Risk register',
    'Threat model (STRIDE)',
    'Failure matrix',
    'Capacity math',
    'Not addressed',
    'Verification',
    'Summary',
    'Coverage state',
    'Narrative',
    'Files',
    'Other artifacts',
    'Analyses',
    'Diagrams',
    'Areas beyond the high-level design',
  ];

  it.each(RENDERED)('%j', (heading) => {
    expect(sectionSlug(heading)).toBe(slugify(heading));
  });
});

// ── the failed list's files ──────────────────────────────────────────────────

describe('filesNamedIn: `normalizeRepoPath` and its own token filters', () => {
  it('reads `./`, `\\` and `//` as the one repo path, and drops a line and a full stop', () => {
    const output = String.raw`FAIL ./src/a.spec.ts:12:4 — expected; see src\b.ts and src//c.ts.`;
    expect(filesNamedIn(output)).toEqual(['src/a.spec.ts', 'src/b.ts', 'src/c.ts']);
  });

  it('leaves out absolute, `..`, top-level and node_modules paths', () => {
    const output = '/abs/src/a.ts ../x/b.ts README.md node_modules/x/y.js src/ok.ts https://h/x.ts';
    expect(filesNamedIn(output)).toEqual(['src/ok.ts']);
  });
});
