// The obligation ledger at every doer ↔ reviewer pair (design-review-convergence 7.2–7.6): which
// contracts declare which capability (read off STEP_TABLES, never a hard-coded list), each
// contract's adapters through the ONE composition the submit gate uses (`obligationGateFindings`,
// `judgeGate`), the hand-over — a doer's stamped list is the list every reviewer of it is shown,
// judged against and stamps — and stored payloads from before the ledger still parsing.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CompiledDocument,
  DocumentConformance,
  ObligationLedger,
  UpstreamConformance,
} from '@rogo/api-schemas';
import {
  flatLegacyView,
  storedCodeReviewSchema,
  storedDesignReviewVerdictSchema,
  storedFileChangesSchema,
  storedPlanReviewSchema,
  storedReleasePlanSchema,
  storedReviewSchema,
  submitDesignSchema,
} from '@rogo/api-schemas';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import { DesignSessionState } from '../../../src/change-requests/core/activities/solution-design/state.js';
import { contextRequirementsSchema } from '../../../src/change-requests/core/domain/context-requirement-schema.js';
import { collectPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import { STEP_TABLES } from '../../../src/change-requests/core/pipeline/step-tables.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { priorOutputDirectivesAt } from '../../../src/change-requests/core/review-protocol/roster.js';
import { protocolGateFindings } from '../../../src/change-requests/core/review-protocol/rule.js';
import type {
  LedgerCapable,
  StructuredContract,
  StructuredOutput,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  judgedGateContext,
  judgeGate,
  obligationGateFindings,
  outputOf,
  withAttestedDocumentIds,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { getStructuredContract } from '../../../src/change-requests/core/structured-contract/registry.js';
import { docsDirRelative } from '../../../src/change-requests/core/structured-contract/worktree-snapshot.js';
import { priorOutputSectionText } from '../../../src/change-requests/infrastructure/agents/execution/prior-output-prompt.js';
import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import { renderDocumentsSection } from '../../../src/governance/core/document-driven-governance/render.js';
import type { VerifiedUpstreamConformance } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  attestationContextFor,
  producerLedgersOf,
  producersOf,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import type { VerifiedDocumentConformance } from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';
import type { SubmittedBy } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import {
  ledgerContextOf,
  obligationLedgerRule,
} from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { sectionNamesOf } from '../../../src/shared/core/domain/citation/index.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures');

// A stored record, as a fixture keeps it.
function fixture(name: string): Record<string, unknown> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed fixture name
  return JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8')) as Record<string, unknown>;
}
const cr3ReleasePlan = fixture('release-plan/cr-3-release-plan.json');
const cr3Architect = fixture('prior-outputs/cr-3/solution_architect.json');

registerActivityContracts();

type AnyContract = StructuredContract & LedgerCapable<unknown, unknown>;
const contract = (id: string): AnyContract => getStructuredContract(id);

// ── capabilities, read off the step tables (7.6) ─────────────────────────────

interface GateRow {
  producer: string;
  validators: string[];
}

function gateRows(): GateRow[] {
  return Object.values(STEP_TABLES).flatMap((rows) =>
    rows.flatMap((row) => {
      if (row.kind !== 'gate_cycle') return [];
      const byLevel = Object.values(row.config.validators_by_level ?? {}).flat();
      const validators = [...new Set([...(row.config.validator_activity_types ?? []), ...byLevel])];
      return [{ producer: row.config.producer_activity_type, validators }];
    }),
  );
}

// The contract an activity type submits, or null for one with no structured review contract (a
// check such as `local_verification`).
function contractOfType(type: string): AnyContract | null {
  const id = activityTypeDefinition(type)?.structuredContract;
  return id === undefined ? null : contract(id);
}

describe('every gate pairs a doer that answers with reviewers that attest (STEP_TABLES)', () => {
  const rows = gateRows();

  it('reads at least the design, plan, code and final review gates', () => {
    expect(rows.map((row) => row.producer).toSorted(byName)).toEqual(
      [
        'detailed_design',
        // The phase code review's, and the final review's (final-review-sends-fixes-to-developer
        // 3.1): a rejected final review sends the developer a fix.
        'developer',
        'developer',
        'release_planner',
        'solution_architect',
      ].toSorted(byName),
    );
  });

  for (const row of rows) {
    // A gate whose producer is one of its validators is inert: nothing is answered.
    const inert = row.validators.includes(row.producer);
    if (!inert) {
      it(`${row.producer} (producer) declares answersObligations`, () => {
        expect(contractOfType(row.producer)?.answersObligations).toBeDefined();
      });
    }
    for (const validator of row.validators) {
      const reviewer = contractOfType(validator);
      if (reviewer === null) continue;
      it(`${validator} (validator of ${row.producer}) declares attestsObligations`, () => {
        expect(reviewer.attestsObligations).toBeDefined();
        expect(reviewer.answersObligations).toBeUndefined();
      });
    }
  }

  it('a check with no structured contract is skipped, not attested', () => {
    expect(contractOfType('local_verification')).toBeNull();
  });
});

// ── fixtures: the documents a doer is delivered ─────────────────────────────

function doc(overrides: Partial<CompiledDocument>): CompiledDocument {
  return {
    id: 'check.sample',
    title: 'A sample document',
    description: 'A test document.',
    kind: 'checklist',
    status: 'active',
    concerns: ['process'],
    activities: {},
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: '_rogo/checklists/sample.md',
    body: '## Items\n\n1. One.\n2. Two.',
    bodySections: [],
    statement: '',
    digest: '0123abcd',
    ...overrides,
  };
}

const CHECK = doc({ id: 'check.change', body: '## Items\n\n1. Launch profile.\n2. Id set.' });
const STD = doc({
  id: 'std.naming',
  kind: 'standard',
  severity: 'advisory',
  evidence: 'none',
  paths: ['src'],
  body: '## Conventions\n\n1. Kebab files.\n2. Verb functions.',
});

function profileFor(activityType: string): DocumentProfile {
  return {
    schemaVersion: 1,
    profileDigest: 'p',
    warnings: [],
    rowsOwed: true,
    entries: [CHECK, STD].map((entry) => ({ ...entry, matchedBy: [activityType] })),
  };
}

const EXISTS = new Set(['src/a.ts', 'src/b.ts']);
const pathExists = (relPath: string): boolean => EXISTS.has(relPath);

const ANSWERS: DocumentConformance[] = [
  {
    documentId: 'check.change',
    status: 'holds',
    items: [
      { n: 1, status: 'holds', locator: 'src/a.ts' },
      { n: 2, status: 'not_applicable', reason: 'no id change' },
    ],
  },
  {
    documentId: 'std.naming',
    status: 'holds',
    items: [
      { n: 1, status: 'holds' },
      { n: 2, status: 'not_followed', reason: 'the stored name is kept' },
    ],
  },
];

// ── the doers (7.3) ──────────────────────────────────────────────────────────

interface Doer {
  id: string;
  activityType: string;
  payload(rows: DocumentConformance[], created?: string): unknown;
}

const DOERS: Doer[] = [
  {
    id: 'solution_design@1',
    activityType: 'solution_architect',
    payload: (rows) => ({ documentConformance: rows }),
  },
  {
    // mvp-rework 07 (design split): the detailed design answers its list as the architect does.
    id: 'detailed_design@1',
    activityType: 'detailed_design',
    payload: (rows) => ({ documentConformance: rows }),
  },
  {
    id: 'release_plan@1',
    activityType: 'release_planner',
    payload: (rows) => ({ documentConformance: rows }),
  },
  {
    id: 'developer@1',
    activityType: 'developer',
    payload: (rows, created) => ({
      documentConformance: rows,
      fileChanges: [
        { filePath: created ?? 'src/a.ts', operation: created === undefined ? 'modify' : 'create' },
      ],
    }),
  },
];

function doerGateContext(activityType: string, submittedBy: SubmittedBy = 'agent'): unknown {
  return {
    documents: { profile: profileFor(activityType), pathExists, acceptedDecisionIds: ['dec-1'] },
    submittedBy,
  };
}

describe.each(DOERS)('$id answers its obligation list', (doer) => {
  const subject = contract(doer.id);
  const codes = (rows: DocumentConformance[], created?: string): string[] =>
    obligationGateFindings(
      subject,
      doer.payload(rows, created),
      doerGateContext(doer.activityType),
    ).map((finding) => finding.code);

  it('a complete answer passes', () => {
    expect(codes(ANSWERS)).toEqual([]);
  });

  it('a missing answer is refused', () => {
    expect(codes(ANSWERS.slice(0, 1))).toEqual(['doc_rows_missing']);
    const short = replace('check.change', {
      documentId: 'check.change',
      status: 'holds',
      items: [{ n: 1, status: 'holds', locator: 'src/a.ts' }],
    });
    expect(codes(short)).toEqual(['obligation_answer_missing']);
  });

  it('a waiver and a scoped not_applicable cover their items', () => {
    expect(
      codes(
        replace('check.change', {
          documentId: 'check.change',
          status: 'waived',
          decisionId: 'dec-1',
        }),
      ),
    ).toEqual([]);
    expect(
      codes(
        replace('std.naming', {
          documentId: 'std.naming',
          status: 'not_applicable',
          reason: 'no src',
        }),
      ),
    ).toEqual([]);
    // …but an unscoped document cannot be not_applicable as a whole.
    expect(
      codes(
        replace('check.change', {
          documentId: 'check.change',
          status: 'not_applicable',
          reason: 'x',
        }),
      ),
    ).toEqual(['doc_not_applicable_unscoped']);
  });

  it('missing evidence is refused', () => {
    const bare = replace('check.change', {
      documentId: 'check.change',
      status: 'holds',
      items: [
        { n: 1, status: 'holds' },
        { n: 2, status: 'not_applicable', reason: 'no id change' },
      ],
    });
    expect(codes(bare)).toEqual(['obligation_evidence_missing']);
  });

  it('a citation of a path that does not exist is refused', () => {
    const cited = replace('check.change', {
      documentId: 'check.change',
      status: 'holds',
      items: [
        { n: 1, status: 'holds', locator: 'src/new.ts' },
        { n: 2, status: 'not_applicable', reason: 'no id change' },
      ],
    });
    // Only the developer creates files, and a file it creates is citable.
    expect(codes(cited, doer.id === 'developer@1' ? 'src/new.ts' : undefined)).toEqual(
      doer.id === 'developer@1' ? [] : ['obligation_citation_missing'],
    );
  });

  it('stamps the list it answered on its output (7.2), the system and never the model', () => {
    const stub = { ...subject, toOutput: () => baseOutput() };
    const output = outputOf(stub, doer.payload(ANSWERS), doerGateContext(doer.activityType));
    expect(output['obligationLedger']).toEqual(
      obligationLedgerFor(profileFor(doer.activityType).entries),
    );
  });
});

// ── the deliverables a design or plan submit renders are citable (7.7) ────────

const CITABLE_DOCS = '_rogo/change-requests/CR-7-citable';
const DESIGN_BASE = nullDesignPayload('full', ['R1']);

// The answers with check.change#1 citing `locator`.
function citeAnswers(locator: string): DocumentConformance[] {
  return replace('check.change', {
    documentId: 'check.change',
    status: 'holds',
    items: [
      { n: 1, status: 'holds', locator },
      { n: 2, status: 'not_applicable', reason: 'no id change' },
    ],
  });
}

// A design whose approach narrative renders a `### Side effects` section.
function citingDesign(rows: DocumentConformance[]): unknown {
  return {
    ...DESIGN_BASE,
    approach: {
      ...DESIGN_BASE.approach,
      narrative: `${DESIGN_BASE.approach.narrative}\n\n### Side effects\n\nOne write, keyed by the CR id.`,
    },
    documentConformance: rows,
  };
}

function designRenderContext(crDocsDirRel?: string): unknown {
  return {
    ...(doerGateContext('solution_architect') as Record<string, unknown>),
    draft: new DesignSessionState('solution_design@1'),
    presentation: {
      revision: 1,
      coChange: { partners: [], commitsScanned: 0 },
      adoptedAssumptions: [],
    },
    ...(crDocsDirRel !== undefined && { crDocsDirRel }),
  };
}

function citingPlan(rows: DocumentConformance[]): unknown {
  return {
    phases: [
      { id: 'P1', steps: [{ id: 'S1' }, { id: 'S2' }] },
      { id: 'P2', steps: [] },
    ],
    documentConformance: rows,
  };
}

// A detailed design whose narrative renders a `### Side effects` section.
function citingDetail(rows: DocumentConformance[]): unknown {
  return {
    depth: 'minimal',
    summary: ['One new file.'],
    narrative: 'The detail.\n\n### Side effects\n\nOne write, keyed by the CR id.',
    diagrams: [],
    files: [
      {
        path: 'src/P1.ts',
        status: 'new',
        components: ['P1'],
        change: ['Added.'],
        satisfies: [],
        citations: [],
      },
    ],
    otherArtifacts: [],
    interfaceChanges: [],
    dataModelChanges: [],
    verification: [],
    openQuestions: [],
    documentConformance: rows,
  };
}

describe("a design or plan answer may cite the submit's own rendered document", () => {
  const DOCS = CITABLE_DOCS;
  const cite = citeAnswers;

  describe('solution_design@1', () => {
    const subject = contract('solution_design@1');
    const payload = citingDesign;
    const context = designRenderContext;
    const codes = (locator: string, crDocsDirRel: string | null = DOCS): string[] =>
      obligationGateFindings(
        subject,
        payload(cite(locator)),
        context(crDocsDirRel ?? undefined),
      ).map((finding) => finding.code);

    // one-citation-reader-and-shared-helpers 4.4: a document is declared by its path and its
    // bytes; its sections are read off them (`sectionNamesOf`), never declared beside them.
    it('declares the design documents it renders, each with its content, whose sections it has', () => {
      const files = subject.answersObligations?.citablePaths?.(payload(ANSWERS), context(DOCS));
      const design = files?.find(
        (file) => typeof file !== 'string' && file.path === `${DOCS}/design/design.md`,
      );
      if (design === undefined || typeof design === 'string') throw new Error('no design.md');
      expect(design.sections).toBeUndefined();
      expect(sectionNamesOf(design)).toEqual(expect.arrayContaining(['Approach']));
      expect(sectionNamesOf(design).some((name) => name.endsWith('Side effects'))).toBe(true);
      // The ADR files are the decision store's: nothing outside the CR docs dir.
      expect(
        files?.every((file) =>
          (typeof file === 'string' ? file : file.path).startsWith(`${DOCS}/`),
        ),
      ).toBe(true);
    });

    // in-session-doer-validation 1.2: a line of the design is checked against the bytes the
    // accepted submit writes, though nothing is on disk yet.
    it('carries the bytes each document renders — every line where the accepted submit puts it', () => {
      const ctx = context(DOCS);
      const files = subject.answersObligations?.citablePaths?.(payload(ANSWERS), ctx) ?? [];
      const rendered = subject.render(
        payload(ANSWERS),
        {
          crNumber: 7,
          crSlug: 'citable',
          crTitle: 'Citable',
          degraded: false,
          today: '2026-10-16',
        },
        ctx,
      );
      const written = rendered.find((doc) => doc.relativePath === `${DOCS}/design/design.md`);
      const cited = files.find(
        (file) => typeof file !== 'string' && file.path === `${DOCS}/design/design.md`,
      );
      const content = typeof cited === 'string' ? undefined : cited?.content;
      expect(content).toContain('### Side effects');
      // Only the title line names the CR, and it is one line either way.
      expect(content?.split('\n').slice(1)).toEqual(written?.content.split('\n').slice(1));
      expect(
        files.every((file) => typeof file !== 'string' && typeof file.content === 'string'),
      ).toBe(true);
    });

    it('a section of the design it renders resolves; one it does not render is refused', () => {
      expect(codes(`${DOCS}/design/design.md#Side effects`)).toEqual([]);
      expect(codes(`${DOCS}/design/risks.md`)).toEqual([]);
      expect(codes(`${DOCS}/design/design.md#Harness impact`)).toEqual([
        'citation_section_missing',
      ]);
    });

    it('without the docs dir nothing it renders is citable', () => {
      expect(codes(`${DOCS}/design/design.md#Side effects`, null)).toEqual([
        'obligation_citation_missing',
      ]);
    });
  });

  // mvp-rework 07 (design split): the detailed design's own document is citable by its sections,
  // the narrative's `### Side effects` among them — where the re-keyed checklists are answered.
  describe('detailed_design@1', () => {
    const subject = contract('detailed_design@1');
    const codes = (locator: string, crDocsDirRel: string | null = DOCS): string[] =>
      obligationGateFindings(subject, citingDetail(cite(locator)), {
        ...(doerGateContext('detailed_design') as Record<string, unknown>),
        highLevel: null,
        ...(crDocsDirRel !== null && { crDocsDirRel }),
      }).map((finding) => finding.code);

    it('a section of the detailed design it renders resolves; one it does not render is refused', () => {
      expect(codes(`${DOCS}/design/detailed-design.md#Side effects`)).toEqual([]);
      expect(codes(`${DOCS}/design/detailed-design.md#Files`)).toEqual([]);
      expect(codes(`${DOCS}/design/detailed-design.md#Harness impact`)).toEqual([
        'citation_section_missing',
      ]);
    });

    it('without the docs dir nothing it renders is citable', () => {
      expect(codes(`${DOCS}/design/detailed-design.md#Side effects`, null)).toEqual([
        'obligation_citation_missing',
      ]);
    });
  });

  it('the docs dir is named repo-relative, from the absolute pair a gate context is handed', () => {
    expect(docsDirRelative('/w/repo', `/w/repo/${DOCS}`)).toBe(DOCS);
    expect(docsDirRelative('/w/repo', '/w/other/_rogo')).toBeNull();
    expect(docsDirRelative('/w/repo', '/w/repo')).toBeNull();
  });

  describe('release_plan@1', () => {
    const subject = contract('release_plan@1');
    const payload = citingPlan;
    const codes = (locator: string): string[] =>
      obligationGateFindings(subject, payload(cite(locator)), {
        ...(doerGateContext('release_planner') as Record<string, unknown>),
        crDocsDirRel: DOCS,
      }).map((finding) => finding.code);

    // in-session-doer-validation 1.2: the plan file's bytes, as the renderer writes them.
    it('carries the plan file it renders — every line where the accepted submit puts it', () => {
      const plan = { ...nullReleasePlanPayload('full'), documentConformance: ANSWERS };
      const ctx = {
        ...(doerGateContext('release_planner') as Record<string, unknown>),
        crDocsDirRel: DOCS,
      };
      const [file] = subject.answersObligations?.citablePaths?.(plan, ctx) ?? [];
      const [written] = subject.render(
        plan,
        {
          crNumber: 7,
          crSlug: 'citable',
          crTitle: 'Citable',
          degraded: false,
          today: '2026-10-16',
        },
        ctx,
      );
      const content = typeof file === 'string' ? undefined : file?.content;
      expect(content).toContain('phases:');
      // Only the `cr:` line names the CR.
      const landed = written?.content.split('\n') ?? [];
      const differing = (content ?? '')
        .split('\n')
        .filter((line, index) => line !== landed.at(index));
      expect(differing).toEqual(['cr: CR-0']);
    });

    // one-citation-reader-and-shared-helpers 4.4 (decision 4): without content, the plan file
    // names the payload's phase and step ids — `P1.S1`, never the bare `S1`, which is ambiguous
    // across phases and which the reader does not read as a section of a rendered plan either.
    it('a plan its own file schema refuses stays citable, without content, by its phase and step ids', () => {
      const [file] =
        subject.answersObligations?.citablePaths?.(payload(ANSWERS), {
          ...(doerGateContext('release_planner') as Record<string, unknown>),
          crDocsDirRel: DOCS,
        }) ?? [];
      expect(file).toEqual({
        path: `${DOCS}/plan.yaml`,
        sections: ['P1', 'P1.S1', 'P1.S2', 'P2'],
      });
      expect(codes(`${DOCS}/plan.yaml#P1.S1`)).toEqual([]);
      expect(codes(`${DOCS}/plan.yaml#S1`)).toEqual(['citation_section_missing']);
    });

    it('plan.yaml resolves, by phase and by step', () => {
      expect(codes(`${DOCS}/plan.yaml`)).toEqual([]);
      expect(codes(`${DOCS}/plan.yaml#P2`)).toEqual([]);
      expect(codes(`${DOCS}/plan.yaml#P1.S2`)).toEqual([]);
      expect(codes(`${DOCS}/plan.yaml#P3`)).toEqual(['citation_section_missing']);
    });
  });
});

// ── what a doer's stored output says it checked of its own work (in-session-doer-validation 1.6) ──
//
// The contract's real `toOutput`, through `outputOf`, from the context the submit judged the
// payload with (`judgedGateContext`) — as the engine and the submit's projection store it. A
// citation into the work the submit renders resolves for the rule; the stamp reads the same
// context, so it says `checked` too. The developer's created file is
// `evidence-prepare.spec.ts`.

// The stored `documentConformance` row of `check.change`.
function storedChangeRow(output: StructuredOutput): VerifiedDocumentConformance | undefined {
  const rows = output.documentConformance as VerifiedDocumentConformance[] | undefined;
  return rows?.find((row) => row.documentId === 'check.change');
}

describe("a doer's stored output stamps a citation into its own work checked (1.6)", () => {
  const DOCS = CITABLE_DOCS;

  describe('solution_design@1', () => {
    const subject = contract('solution_design@1');
    for (const locator of [`${DOCS}/design/design.md#Side effects`, `${DOCS}/design/design.md:1`]) {
      it(`a section or a line of the design it renders: ${locator}`, async () => {
        const payload = citingDesign(citeAnswers(locator));
        const judged = await judgedGateContext(subject, payload, designRenderContext(DOCS));
        expect(obligationGateFindings(subject, payload, judged)).toEqual([]);
        const row = storedChangeRow(outputOf(subject, payload, judged));
        expect(row?.items?.map((item) => item.verified)).toEqual(['checked', 'not_checked']);
      });
    }
  });

  describe('release_plan@1', () => {
    const subject = contract('release_plan@1');
    const base = nullReleasePlanPayload('full');
    const phase = base.phases[0];
    const step = phase?.steps[0];
    const anchor = `${DOCS}/plan.yaml#${phase?.id ?? 'P1'}.${step?.id ?? 'S1'}`;
    for (const locator of [anchor, `${DOCS}/plan.yaml:1`]) {
      it(`a step or a line of the plan file it renders: ${locator}`, async () => {
        const payload = { ...base, documentConformance: citeAnswers(locator) };
        const ctx = {
          ...(doerGateContext('release_planner') as Record<string, unknown>),
          crDocsDirRel: DOCS,
          // `toOutput` computes the uncovered requirements against the universe (08).
          requirementIds: [],
        };
        const judged = await judgedGateContext(subject, payload, ctx);
        expect(obligationGateFindings(subject, payload, judged)).toEqual([]);
        const row = storedChangeRow(outputOf(subject, payload, judged));
        expect(row?.items?.map((item) => item.verified)).toEqual(['checked', 'not_checked']);
      });
    }
  });
});

// ── the reviewers (7.4–7.6) ──────────────────────────────────────────────────

interface Reviewer {
  id: string;
  producers: string[];
  approve: string;
  sendBack: string;
  conditional?: string;
  exempt: string[];
  payload(input: {
    attestations: UpstreamConformance[];
    verdict: string;
    blocking?: Blocking[];
    conditionObligation?: string;
  }): unknown;
}

// One blocking finding: the obligation it names and, where that id is on more than one list
// attested, its producer (obligation-list-review 1.2). `toHold` falls back to a sentence.
interface Blocking {
  obligationId?: string;
  activityType?: string;
  toHold?: string;
}

function blockingFields(blocking: Blocking): Blocking {
  return { toHold: 'Name the launch profile.', ...blocking };
}

const REVIEWERS: Reviewer[] = [
  {
    id: 'design_review@1',
    producers: ['solution_architect'],
    approve: 'approve',
    sendBack: 'revise',
    conditional: 'approve_with_conditions',
    exempt: [],
    payload: ({ attestations, verdict, blocking, conditionObligation }) => ({
      verdict,
      upstreamConformance: attestations,
      comments: (blocking ?? []).map((entry, index) => ({
        id: `c${String(index + 1)}`,
        kind: 'must_fix',
        sectionId: 'design#approach',
        comment: ['The launch profile is not named.'],
        ...blockingFields(entry),
      })),
      conditions:
        conditionObligation === undefined
          ? []
          : [{ id: 'cond-1', obligationId: conditionObligation }],
    }),
  },
  {
    id: 'plan_review@1',
    producers: ['release_planner'],
    approve: 'approve',
    sendBack: 'revise',
    exempt: ['defer', 'hold', 'kill'],
    payload: ({ attestations, verdict, blocking }) => ({
      verdict,
      upstreamConformance: attestations,
      comments: (blocking ?? []).map((entry, index) => ({
        id: `c${String(index + 1)}`,
        kind: 'must_fix',
        phaseId: 'P1',
        comment: ['The launch profile is not named.'],
        ...blockingFields(entry),
      })),
    }),
  },
  {
    id: 'code_review@1',
    producers: ['developer'],
    approve: 'approve',
    sendBack: 'revise',
    exempt: ['split_required'],
    payload: ({ attestations, verdict, blocking }) => ({
      verdict,
      upstreamConformance: attestations,
      findings: (blocking ?? []).map((entry, index) => ({
        id: `f${String(index + 1)}`,
        severity: 'blocking',
        file: 'src/a.ts',
        line: 1,
        finding: ['The launch profile is not named.'],
        ...blockingFields(entry),
      })),
    }),
  },
  {
    id: 'cr_review@1',
    producers: ['solution_architect', 'release_planner', 'developer'],
    approve: 'approved',
    sendBack: 'rejected',
    exempt: [],
    payload: ({ attestations, verdict, blocking }) => ({
      decision: verdict,
      upstreamConformance: attestations,
      issues: (blocking ?? []).map((entry, index) => ({
        id: `i${String(index + 1)}`,
        severity: 'blocker',
        description: ['The launch profile is not named.'],
        files: ['src/a.ts'],
        ...blockingFields(entry),
      })),
    }),
  },
];

// What a doer's output carries once stamped, as a reviewer's prior output.
function producerOutput(activityType: string): Record<string, unknown> {
  return {
    obligationLedger: obligationLedgerFor(profileFor(activityType).entries),
    documentConformance: ANSWERS,
  };
}

function priorOutputsFor(producers: readonly string[]): Record<string, Record<string, unknown>> {
  return Object.fromEntries(producers.map((type) => [type, producerOutput(type)]));
}

function reviewerGateContext(
  producers: readonly string[],
  submittedBy: SubmittedBy = 'agent',
  exists: (relPath: string) => boolean = pathExists,
): unknown {
  return {
    attestation: attestationContextFor(priorOutputsFor(producers), null, exists),
    submittedBy,
  };
}

function attestAll(
  producers: readonly string[],
  disputed: Readonly<Record<string, string>> = {},
): UpstreamConformance[] {
  const reasons = new Map(Object.entries(disputed));
  return producers.flatMap((activityType) =>
    ['check.change#1', 'check.change#2', 'std.naming#1', 'std.naming#2'].map((obligationId) => {
      const reason = reasons.get(obligationId);
      return {
        documentId: obligationId.slice(0, obligationId.indexOf('#')),
        obligationId,
        activityType,
        // A confirm carries its own evidence (in-session-doer-validation 6.1): a reason, and on
        // the producer's `holds` of `check.change#1` the reviewer's locator — the producer's own.
        ...(reason === undefined
          ? {
              assessment: 'confirmed' as const,
              reason: `checked the producer's answer to ${obligationId}`,
              ...(obligationId === 'check.change#1' && { locator: 'src/a.ts' }),
            }
          : { assessment: 'disputed' as const, reason }),
      };
    }),
  );
}

describe.each(REVIEWERS)('$id attests its producers’ lists', (reviewer) => {
  const subject = contract(reviewer.id);
  const codes = (
    input: Parameters<Reviewer['payload']>[0],
    submittedBy: SubmittedBy = 'agent',
    exists?: (relPath: string) => boolean,
  ): string[] =>
    obligationGateFindings(
      subject,
      reviewer.payload(input),
      reviewerGateContext(reviewer.producers, submittedBy, exists),
    ).map((finding) => finding.code);
  const MUST = { 'check.change#1': 'the launch profile is not named' };
  const EXPLAIN = { 'std.naming#2': 'the old name is not needed' };
  // One blocking finding per producer that disputed `obligationId`; the producer named where
  // the reviewer attests more than one list (every list here carries the same ids).
  const several = reviewer.producers.length > 1;
  const findingsFor = (obligationId: string): Blocking[] =>
    reviewer.producers.map((activityType) => ({
      obligationId,
      ...(several && { activityType }),
    }));

  it('every obligation confirmed and an approval passes', () => {
    expect(
      codes({ attestations: attestAll(reviewer.producers), verdict: reviewer.approve }),
    ).toEqual([]);
  });

  it('a missing attestation is refused', () => {
    expect(
      codes({ attestations: attestAll(reviewer.producers).slice(1), verdict: reviewer.approve }),
    ).toEqual(['attestation_missing']);
  });

  it('a confirmed answer whose citation no longer resolves is refused (stale locator)', () => {
    expect(
      codes(
        { attestations: attestAll(reviewer.producers), verdict: reviewer.approve },
        'agent',
        () => false,
      ),
    ).toEqual(['attestation_stale_locator']);
  });

  it('a disputed must on an approving verdict is refused; a send-back passes', () => {
    const attestations = attestAll(reviewer.producers, MUST);
    expect(codes({ attestations, verdict: reviewer.approve })).toEqual(['verdict_must_send_back']);
    expect(
      codes({
        attestations,
        verdict: reviewer.sendBack,
        blocking: findingsFor('check.change#1'),
      }),
    ).toEqual([]);
  });

  it('a blocking finding without an obligation is refused', () => {
    const attestations = attestAll(reviewer.producers, MUST);
    expect(
      codes({
        attestations,
        verdict: reviewer.sendBack,
        blocking: [...findingsFor('check.change#1'), {}],
      }),
    ).toEqual(['blocking_finding_off_list']);
  });

  // obligation-list-review 1.2: the finding is what the next doer is given to fix.
  it('a send-back dispute without its blocking finding, or without toHold, is refused', () => {
    const attestations = attestAll(reviewer.producers, MUST);
    expect(codes({ attestations, verdict: reviewer.sendBack })).toEqual([
      'dispute_without_blocking_finding',
    ]);
    const withoutHold = findingsFor('check.change#1').map((entry) => ({ ...entry, toHold: '' }));
    expect(codes({ attestations, verdict: reviewer.sendBack, blocking: withoutHold })).toEqual([
      'dispute_without_blocking_finding',
    ]);
  });

  if (reviewer.producers.length > 1) {
    it('a finding naming no producer joins no dispute: the id is on more than one list', () => {
      const attestations = attestAll(reviewer.producers, MUST);
      expect(
        codes({
          attestations,
          verdict: reviewer.sendBack,
          blocking: [{ obligationId: 'check.change#1' }],
        }),
      ).toEqual(['dispute_without_blocking_finding']);
    });
  }

  it('nothing disputed: a send-back is refused', () => {
    expect(
      codes({ attestations: attestAll(reviewer.producers), verdict: reviewer.sendBack }),
    ).toEqual(['verdict_without_dispute']);
  });

  if (reviewer.conditional === undefined) {
    it('a disputed explain sends the work back (no conditional verdict)', () => {
      const attestations = attestAll(reviewer.producers, EXPLAIN);
      expect(codes({ attestations, verdict: reviewer.approve })).toEqual([
        'verdict_needs_condition',
      ]);
      expect(
        codes({ attestations, verdict: reviewer.sendBack, blocking: findingsFor('std.naming#2') }),
      ).toEqual([]);
    });
  } else {
    const conditional = reviewer.conditional;
    it('a disputed explain takes the conditional verdict, a condition naming it', () => {
      const attestations = attestAll(reviewer.producers, EXPLAIN);
      expect(
        codes({ attestations, verdict: reviewer.sendBack, blocking: findingsFor('std.naming#2') }),
      ).toEqual(['verdict_needs_condition']);
      expect(codes({ attestations, verdict: conditional })).toEqual([
        'condition_names_no_obligation',
      ]);
      expect(
        codes({ attestations, verdict: conditional, conditionObligation: 'std.naming#2' }),
      ).toEqual([]);
    });
  }

  for (const verdict of reviewer.exempt) {
    it(`an exempt verdict (${verdict}) is unconstrained`, () => {
      const attestations = attestAll(reviewer.producers, MUST);
      expect(codes({ attestations, verdict, blocking: [{}] })).toEqual([]);
    });
  }

  it("a person's verdict is exempt: no verdict rule, no blocking rule, nothing owed", () => {
    expect(
      codes({ attestations: [], verdict: reviewer.sendBack, blocking: [{}] }, 'person'),
    ).toEqual([]);
  });

  it('stamps the digest of every list it attested (7.2)', () => {
    const stub = { ...subject, toOutput: () => baseOutput() };
    const output = outputOf(
      stub,
      reviewer.payload({ attestations: attestAll(reviewer.producers), verdict: reviewer.approve }),
      reviewerGateContext(reviewer.producers),
    );
    const digest = obligationLedgerFor(profileFor('x').entries).digest;
    expect(output['attestedLedgers']).toEqual(
      Object.fromEntries(reviewer.producers.map((type) => [type, digest])),
    );
  });
});

// obligation-list-review 1.2 (coordinator's decision): a plan review's exempt verdict — defer,
// hold, kill — still carries its comment: a `must_fix` saying in toHold what has to be true first.
// It names no obligation and disputes none, and no ledger or protocol rule refuses it.
describe('plan_review@1: an exempt verdict with its must_fix and nothing disputed', () => {
  const subject = contract('plan_review@1');
  const ctx = {
    uncoveredRequirementIds: [],
    requirementIds: [],
    phaseIds: ['P1'],
    documents: { profile: null, pathExists, acceptedDecisionIds: [] },
    attestation: attestationContextFor(priorOutputsFor(['release_planner']), null, pathExists),
    submittedBy: 'agent',
    reviewProtocol: {
      submittedBy: 'agent',
      threadsOn: false,
      run: { activityType: 'plan_review_l3', memberKey: null },
      round: 1,
      threads: [],
    },
    assuranceLevel: 3,
  };
  const killed = {
    verdict: 'kill',
    comments: [
      {
        id: 'c1',
        kind: 'must_fix',
        phaseId: 'P1',
        comment: ['The billing provider this plan builds on is being retired.'],
        toHold: 'A provider that stays in service is chosen first.',
      },
    ],
    acceptedOutOfScope: [],
    documentConformance: [],
    upstreamConformance: attestAll(['release_planner']),
  };

  it('a kill is accepted: its schema, its gate, the ledger and the protocol rule', () => {
    const parsed = subject.schema.safeParse(killed);
    expect(parsed.success).toBe(true);
    expect(subject.gateFindings?.(parsed.data, ctx) ?? []).toEqual([]);
    expect(obligationGateFindings(subject, parsed.data, ctx)).toEqual([]);
    expect(protocolGateFindings(subject.reviewProtocol, parsed.data, ctx)).toEqual([]);
  });

  it('its must_fix still says what has to be true first (toHold)', () => {
    const [comment] = killed.comments;
    const bare = { ...killed, comments: [{ ...comment, toHold: undefined }] };
    const parsed = subject.schema.safeParse(bare);
    expect(parsed.success).toBe(true);
    expect(
      protocolGateFindings(subject.reviewProtocol, parsed.data, ctx).map((f) => f.code),
    ).toEqual(['blocking_finding_without_to_hold']);
  });
});

// ── what a reviewer's stored output says it checked of its own locators (6.2, 6.4) ──

describe("design_review@1's stored output stamps each attestation locator", () => {
  const subject = contract('design_review@1');
  const reviewCtx = {
    documents: { profile: null, pathExists, acceptedDecisionIds: [] },
    attestation: attestationContextFor(priorOutputsFor(['solution_architect']), null, pathExists),
    submittedBy: 'agent',
    revisionId: 1,
    knownSections: [],
    mustAnswerQuestionIds: [],
    adoptedQuestionIds: [],
  };
  // The canned verdict: every owed obligation confirmed, a `holds` with its producer's locator.
  const canned = subject.nullPayload('minimal', reviewCtx) as {
    upstreamConformance: UpstreamConformance[];
  };

  async function storedRows(rows: UpstreamConformance[]): Promise<VerifiedUpstreamConformance[]> {
    const payload = { ...canned, upstreamConformance: rows };
    const judged = await judgedGateContext(subject, payload, reviewCtx);
    expect(obligationGateFindings(subject, payload, judged)).toEqual([]);
    return flatLegacyView(outputOf(subject, payload, judged))[
      'upstreamConformance'
    ] as VerifiedUpstreamConformance[];
  }

  it('a locator the gate resolved is checked; a row with no locator carries no stamp', async () => {
    const rows = await storedRows(canned.upstreamConformance);
    expect(rows.map((row) => [row.obligationId, row.locator, row.verified])).toEqual([
      ['check.change#1', 'src/a.ts', 'checked'],
      ['check.change#2', undefined, undefined],
      ['std.naming#1', undefined, undefined],
      ['std.naming#2', undefined, undefined],
    ]);
  });

  it('a line the gate could not read is stamped not_checked', async () => {
    const rows = await storedRows(
      canned.upstreamConformance.map((row) =>
        row.obligationId === 'check.change#1' ? { ...row, locator: 'src/a.ts:3' } : row,
      ),
    );
    expect(rows[0]).toMatchObject({ locator: 'src/a.ts:3', verified: 'not_checked' });
  });
});

// ── the hand-over: one list, identical for doer and every reviewer (7.2) ────

describe('the hand-over gives every reviewer of a doer the same list', () => {
  for (const row of gateRows()) {
    if (row.validators.includes(row.producer)) continue;
    const doer = contractOfType(row.producer);
    if (doer === null) continue;

    it(`${row.producer} → ${row.validators.join(', ')}`, () => {
      const doerCtx = doerGateContext(row.producer);
      const stamped = outputOf(
        { ...doer, toOutput: () => baseOutput() },
        { documentConformance: ANSWERS, fileChanges: [] },
        doerCtx,
      );
      const ledger = stamped['obligationLedger'] as ObligationLedger;
      const prior = { [row.producer]: stamped };
      const doerSection =
        renderDocumentsSection(profileFor(row.producer), row.producer, 'author') ?? '';

      for (const validator of row.validators) {
        const reviewer = contractOfType(validator);
        if (reviewer === null) continue;
        // The reviewer's profile carries the producer's list verbatim — its own documents differ.
        const reviewerProfile: DocumentProfile = {
          ...profileFor(validator),
          entries: [],
          rowsOwed: false,
          ledgersOwed: producerLedgersOf(prior),
        };
        const attestation = attestationContextFor(prior, reviewerProfile, pathExists);
        expect(attestation.shown).toEqual({ [row.producer]: ledger.digest });
        expect(producersOf(prior)[0]?.ledger?.digest).toBe(ledger.digest);
        // The same lines, in the same order, in both prompts.
        const reviewerSection =
          renderDocumentsSection(reviewerProfile, validator, 'reviewer') ?? '';
        expect(lines(reviewerSection)).toEqual(lines(doerSection));
        expect(reviewerSection).toContain('### Obligations you attest');
        expect(doerSection).toContain('### Obligations you answer');
        // …and it stamps the digest it attested: the doer's.
        const output = outputOf(
          { ...reviewer, toOutput: () => baseOutput() },
          {},
          { attestation, submittedBy: 'agent' },
        );
        expect(output['attestedLedgers']).toEqual({ [row.producer]: ledger.digest });
      }
    });
  }
});

// ── a two-phase CR: the final review attests EVERY developer phase (7.6) ─────

describe("the final review attests every phase's developer list, each under its own key", () => {
  const CR = 'cr-two-phase';
  // Phase 2 was delivered one more document than phase 1: two different lists.
  const RULE = doc({
    id: 'rule.logger',
    kind: 'rule',
    modality: 'must',
    body: '## Statement\n\nRuntime output goes through the logger.',
  });
  const phaseEntries = (phase: number): DocumentProfile['entries'] =>
    (phase === 1 ? [CHECK] : [CHECK, RULE]).map((entry) => ({
      ...entry,
      matchedBy: ['developer'],
    }));
  const phaseLedger = (phase: number): ObligationLedger => obligationLedgerFor(phaseEntries(phase));

  let reader: FakePriorOutputReader;
  beforeEach(() => {
    reader = new FakePriorOutputReader();
    registerPriorOutputReader(reader);
    for (const phase of [1, 2]) {
      reader.setForPhase(CR, 'developer', {
        phaseId: `ph-${String(phase)}`,
        phaseNumber: phase,
        recordId: `developer-ph-${String(phase)}`,
        output: {
          shape: 'structured',
          contractId: 'developer@1',
          summary: `phase ${String(phase)}`,
          payload: { fileChanges: [] },
          documents: [],
          documentConformance: phaseAnswers(phase),
          obligationLedger: phaseLedger(phase),
        },
      });
    }
    reader.set(CR, 'solution_architect', producerOutput('solution_architect'));
  });
  afterEach(() => {
    resetPriorOutputReader();
  });

  // The final reviewer's prior outputs, as its declared requirements collect them.
  async function finalReviewPriorOutputs(): Promise<Record<string, Record<string, unknown>>> {
    const into: Record<string, Record<string, unknown>> = {};
    const requirements = contextRequirementsSchema.parse(
      activityTypeDefinition('cr_reviewer')?.contextRequirements ?? [],
    );
    for (const requirement of requirements) {
      if (requirement.kind !== 'prior_output') continue;
      // The final reviewer's directives name the sides of its gate (plan-review-on-the-shared-
      // doer-reviewer-base 5.5): resolved off the final gate's row, as the gatherer does.
      for (const named of priorOutputDirectivesAt(requirement, 'cr_reviewer'))
        await collectPriorOutput(into, named, 'cr_reviewer', CR);
    }
    return into;
  }

  it('collects one producer per developer phase, each with its own stamped list', async () => {
    const prior = await finalReviewPriorOutputs();
    expect(Object.keys(prior).toSorted(byName)).toEqual(
      ['developer@phase-1', 'developer@phase-2', 'solution_architect'].toSorted(byName),
    );
    const ledgers = new Map(
      producerLedgersOf(prior).map((owed) => [owed.activityType, owed.ledger]),
    );
    expect(ledgers.get('developer@phase-1')?.digest).toBe(phaseLedger(1).digest);
    expect(ledgers.get('developer@phase-2')?.digest).toBe(phaseLedger(2).digest);
    expect(phaseLedger(1).digest).not.toBe(phaseLedger(2).digest);
  });

  it("owes every phase's obligations: attesting phase 1 alone leaves phase 2 missing", async () => {
    const prior = await finalReviewPriorOutputs();
    const context = ledgerContextOf({
      attestation: attestationContextFor(prior, null, pathExists),
    });
    // Each confirm with its reason, and on a `holds` the producer's locator (6.1).
    const LOOKED_AT = new Map([
      ['check.change#1', 'src/a.ts'],
      ['rule.logger#1', 'src/b.ts'],
    ]);
    const attest = (producer: string, ledger: ObligationLedger): UpstreamConformance[] =>
      ledger.obligations
        .filter((obligation) => obligation.level !== 'guideline')
        .map((obligation) => {
          const locator = LOOKED_AT.get(obligation.id);
          return {
            documentId: obligation.documentId,
            obligationId: obligation.id,
            activityType: producer,
            assessment: 'confirmed' as const,
            reason: `checked the answer to ${obligation.id}`,
            ...(locator !== undefined && { locator }),
          };
        });
    const design = attest(
      'solution_architect',
      producerOutput('solution_architect')['obligationLedger'] as ObligationLedger,
    );
    const phase1 = attest('developer@phase-1', phaseLedger(1));
    const phase2 = attest('developer@phase-2', phaseLedger(2));
    const judge = (attestations: UpstreamConformance[]) =>
      obligationLedgerRule({
        context,
        reviewer: {
          attestations,
          findings: [],
          verdict: 'approved',
          policy: { approving: ['approved'], sendBack: ['rejected'] },
        },
      });
    const missing = judge([...design, ...phase1]);
    expect(missing.map((finding) => finding.rule)).toEqual(['attestation_missing']);
    const owed = missing[0]?.rule === 'attestation_missing' ? missing[0].owed : [];
    expect(owed.map((item) => `${item.activityType}:${item.id}`)).toEqual([
      'developer@phase-2:check.change#1',
      'developer@phase-2:check.change#2',
      'developer@phase-2:rule.logger#1',
    ]);
    expect(judge([...design, ...phase1, ...phase2])).toEqual([]);
    // A row naming the bare type is no phase's: unknown, never silently either phase's.
    const bare = phase1.map((row) => ({ ...row, activityType: 'developer' }));
    expect(judge([...design, ...bare, ...phase1, ...phase2]).map((f) => f.rule)).toEqual([
      'attestation_unknown',
    ]);

    // The final review stamps each list it attested, by its phase key.
    const reviewer = contract('cr_review@1');
    const output = outputOf(
      { ...reviewer, toOutput: () => baseOutput() },
      { decision: 'approved', comments: ['ok'], issues: [], upstreamConformance: [] },
      { attestation: attestationContextFor(prior, null, pathExists), adoptedAssumptions: [] },
    );
    expect(output['attestedLedgers']).toEqual({
      solution_architect: obligationLedgerFor(profileFor('x').entries).digest,
      'developer@phase-1': phaseLedger(1).digest,
      'developer@phase-2': phaseLedger(2).digest,
    });
  });

  it('renders each phase list under its own heading, and each phase record by the developer view', async () => {
    const prior = await finalReviewPriorOutputs();
    const profile: DocumentProfile = {
      ...profileFor('cr_reviewer'),
      entries: [],
      rowsOwed: false,
      ledgersOwed: producerLedgersOf(prior),
    };
    const section = renderDocumentsSection(profile, 'cr_reviewer', 'reviewer') ?? '';
    expect(section).toContain('#### developer@phase-1');
    expect(section).toContain('#### developer@phase-2');
    expect(section).toContain('- `rule.logger#1` [must');
    const priorSection = priorOutputSectionText('cr_reviewer', prior) ?? '';
    expect(priorSection).toContain('### developer@phase-2 (the fields this step works from)');
    // The developer view keeps the answers and drops the payload.
    expect(priorSection).not.toContain('fileChanges');
  });
});

// ── one denial for the contract's gate and the ledger (7.6) ─────────────────

describe('judgeGate merges the contract gate and the ledger rule', () => {
  const subject = contract('release_plan@1');
  const stub = {
    ...subject,
    gate: () => 'own refusal',
    gateFindings: () => [{ code: 'own_rule', reason: 'own refusal' }],
  };

  it('the contract gate alone keeps its own prose', () => {
    expect(
      judgeGate(stub, { documentConformance: ANSWERS }, doerGateContext('release_planner')),
    ).toEqual({ reason: 'own refusal', codes: ['own_rule'] });
  });

  it('both refusing: one numbered denial, every code', () => {
    const refused = judgeGate(
      stub,
      { documentConformance: [] },
      doerGateContext('release_planner'),
    );
    expect(refused?.codes).toEqual(['own_rule', 'doc_rows_missing']);
    expect(refused?.reason).toMatch(/^This submission fails 2 checks/);
    expect(refused?.reason).toContain('1. own refusal');
  });

  it('a contract without a capability is judged by its gate alone', () => {
    const plain = { gate: () => null };
    expect(judgeGate(plain, {}, {})).toBeNull();
  });
});

describe('an attestation naming its obligation gets its document (normalise)', () => {
  it('fills documentId from obligationId, leaves a named one alone', () => {
    expect(
      withAttestedDocumentIds({
        upstreamConformance: [
          { obligationId: 'check.change#2', activityType: 'developer', assessment: 'confirmed' },
          {
            documentId: 'kept',
            obligationId: 'x#1',
            activityType: 'developer',
            assessment: 'confirmed',
          },
        ],
      }),
    ).toEqual({
      upstreamConformance: [
        {
          documentId: 'check.change',
          obligationId: 'check.change#2',
          activityType: 'developer',
          assessment: 'confirmed',
        },
        {
          documentId: 'kept',
          obligationId: 'x#1',
          activityType: 'developer',
          assessment: 'confirmed',
        },
      ],
    });
  });
});

// ── stored payloads from before the ledger still parse (7.5) ─────────────────

describe('payloads stored before the ledger still parse', () => {
  it('the solution design (CR-3) and its stored output reach a reviewer as a list-less producer', () => {
    const parsed = (contract('solution_design@1').storedSchema ?? submitDesignSchema).safeParse(
      cr3Architect['payload'],
    );
    expect(parsed.success, parsed.error?.message).toBe(true);
    const producers = producersOf({ solution_architect: cr3Architect });
    expect(producers[0]?.ledger).toBeNull();
  });

  it('the release plan (CR-3)', () => {
    const parsed = storedReleasePlanSchema.safeParse(cr3ReleasePlan);
    expect(parsed.success, parsed.error?.message).toBe(true);
  });

  it('a design review verdict with per-document rows', () => {
    const parsed = storedDesignReviewVerdictSchema.safeParse({
      verdict: 'approve_with_conditions',
      revisionId: 1,
      conditions: [{ id: 'cond-1', condition: 'Name the profile.', checkAt: 'planning' }],
      comments: [
        {
          id: 'c1',
          doc: 'design/design.md',
          sectionId: 'design#approach',
          comment: 'One string.',
          kind: 'must_fix',
        },
      ],
      mustAnswer: [{ questionId: 'tq-1', answer: 'One string.' }],
      documentConformance: [{ documentId: 'rule.x', status: 'holds', locator: 'src/a.ts' }],
      upstreamConformance: [
        { documentId: 'rule.x', activityType: 'solution_architect', assessment: 'confirmed' },
      ],
    });
    expect(parsed.success, parsed.error?.message).toBe(true);
  });

  it('a plan review verdict with per-document rows', () => {
    const parsed = storedPlanReviewSchema.safeParse({
      verdict: 'revise',
      comments: [{ id: 'c1', phaseId: 'P1', comment: 'One string.', kind: 'must_fix' }],
      acceptedOutOfScope: [],
      documentConformance: [{ documentId: 'rule.x', status: 'waived', decisionId: 'dec-1' }],
      upstreamConformance: [
        {
          documentId: 'rule.x',
          activityType: 'release_planner',
          assessment: 'disputed',
          reason: 'no',
        },
      ],
    });
    expect(parsed.success, parsed.error?.message).toBe(true);
  });

  it('a code review with string summary and finding', () => {
    const parsed = storedCodeReviewSchema.safeParse({
      verdict: 'revise',
      changedLoc: 10,
      findings: [
        {
          id: 'f1',
          file: 'src/a.ts',
          line: 3,
          quote: 'console.log(value)',
          finding: 'Writes to the console.',
          category: 'correctness',
          severity: 'blocking',
          verification: 'static_confirmed',
        },
      ],
      suppressedNitCount: 0,
      summary: 'One string.',
      documentConformance: [],
      upstreamConformance: [],
    });
    expect(parsed.success, parsed.error?.message).toBe(true);
  });

  it('a final review, as a person’s one-click verdict commits it', () => {
    const human = contract('cr_review@1').humanPayload?.({ outcome: 'rejected', comments: 'No.' });
    expect(storedReviewSchema.safeParse(human).success).toBe(true);
    const parsed = storedReviewSchema.safeParse({
      decision: 'rejected',
      comments: 'One string.',
      issues: [{ severity: 'blocker', description: 'One string.' }],
      upstreamConformance: [],
    });
    expect(parsed.success, parsed.error?.message).toBe(true);
  });

  it('a developer submission with no documentConformance', () => {
    const parsed = storedFileChangesSchema.safeParse({
      summary: 'One string.',
      fileChanges: [
        { filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: 'One string.' },
      ],
    });
    expect(parsed.success, parsed.error?.message).toBe(true);
    expect(parsed.data?.documentConformance).toBeUndefined();
  });
});

// The obligation lines of a rendered documents section.
function lines(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => line.startsWith('- `check.') || line.startsWith('- `std.'));
}

// One of the answers with a row replaced.
function replace(documentId: string, row: DocumentConformance): DocumentConformance[] {
  return ANSWERS.map((entry) => (entry.documentId === documentId ? row : entry));
}

// A developer phase's answers: phase 2 also answers the rule it alone was delivered.
function phaseAnswers(phase: number): DocumentConformance[] {
  return [
    ANSWERS[0] ?? { documentId: 'check.change', status: 'waived', decisionId: 'dec-1' },
    ...(phase === 2
      ? [{ documentId: 'rule.logger', status: 'holds' as const, locator: 'src/b.ts' }]
      : []),
  ];
}

function byName(a: string, b: string): number {
  return a.localeCompare(b);
}

function baseOutput(): StructuredOutput {
  return { shape: 'structured', summary: 's', contractId: 'c', payload: {}, documents: [] };
}
