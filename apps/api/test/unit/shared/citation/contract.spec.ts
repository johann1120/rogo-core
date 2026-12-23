// The contract spec (_plans/one-citation-reader-and-shared-helpers.md, 3.6): every file a doer's
// submit makes citable (`answersObligations.citablePaths`) is one the citation reader can read, at
// the places a doer is told to cite. The anchors are listed here by hand, from what each renderer
// writes and what the planner's and the architect's prompts name — never read back off
// `sectionsOf`, so a reader that stopped seeing a section fails here. Each anchor goes through the
// gate's acceptance and the judge's read together: the gate (`obligationGateFindings`, the one
// composition the submit gate runs) accepts it as a work-answered `must` `cite_file` answer, the
// reader's `lookup` finds the place in the bytes the submit writes, and `excerptOf` cuts something
// from it — the CR-12 loop was the gate accepting `plan.yaml#P1.S5` and the judge finding nothing.
//
// The gate and the reader agree on every anchor here, refusals included: since 4.1/4.4 the gate
// reads a `#section` of rendered work through the reader. Two cases name what the gate answered
// before that (a bare plan step id, a heading chain) — a gate that drifts from the reader again
// fails here.
//
// The payloads: the stored CR-3 plan and design (`test/fixtures/prior-outputs/cr-3`), read by
// their contract's schema as the engine reads a submit, the plan also re-id'd to the `P1.S5` form;
// the canned detailed design (no stored one exists); the developer's canned report.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type {
  CompiledDocument,
  SubmitDesignInput,
  SubmitReleasePlanInput,
} from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { nullDetailedDesignPayload } from '../../../../src/change-requests/core/activities/detailed-design/null-payload.js';
import { nullFileChangesPayload } from '../../../../src/change-requests/core/activities/developer/null-payload.js';
import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import { DesignSessionState } from '../../../../src/change-requests/core/activities/solution-design/state.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerAssurancePinResolver,
  resetAssurancePinResolver,
} from '../../../../src/change-requests/core/ports/AssurancePinResolver.port.js';
import type {
  LedgerCapable,
  StructuredContract,
} from '../../../../src/change-requests/core/structured-contract/index.js';
import {
  listStructuredContracts,
  obligationGateFindings,
  resetStructuredContracts,
} from '../../../../src/change-requests/core/structured-contract/index.js';
import { getStructuredContract } from '../../../../src/change-requests/core/structured-contract/registry.js';
import { OBLIGATION_EXCERPT_MAX_CHARS } from '../../../../src/governance/core/obligation-ledger/excerpt-bound.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../../src/governance/core/ports/DecisionMemory.port.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../../../src/governance/core/ports/DocumentCatalog.port.js';
import {
  excerptOf,
  type LookupNeed,
  type LookupResult,
  lookup,
  parseLocator,
  type WrittenFile,
} from '../../../../src/shared/core/domain/citation/index.js';
import { FakeArtifactPersister } from '../../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAssurancePinResolver } from '../../../../src/shared/core/ports/__fakes__/FakeAssurancePinResolver.js';
import { FakeCoChangeIndex } from '../../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeDocumentCatalog } from '../../../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { createInMemoryStore } from '../../../../src/shared/core/ports/__fakes__/store.js';
import {
  CITABLE_DOCS,
  citationProfile,
  citationRule,
  citingAnswer,
  reIdPlan,
} from '../../../_helpers/citation-fixtures.js';

const PRIOR_OUTPUTS = fileURLToPath(
  new URL('../../../fixtures/prior-outputs/cr-3/', import.meta.url),
);

type AnyContract = StructuredContract & LedgerCapable<unknown, unknown>;
type Payload = Record<string, unknown>;

// ── the registry, initialised as the conformance suite does ──────────────────
//
// An uninitialised registry lists no contract (`registry.ts`), and a spec over an empty list proves
// nothing — so the contracts are registered here, explicitly, and counted.

let contracts: StructuredContract[] = [];

beforeEach(() => {
  resetStructuredContracts();
  registerActivityContracts();
  registerDecisionMemory(new FakeDecisionMemory());
  registerDocumentCatalog(new FakeDocumentCatalog());
  registerCoChangeIndex(new FakeCoChangeIndex());
  const store = createInMemoryStore();
  store.changeRequests.set('cr-12', { id: 'cr-12', title: 'Citable' } as never);
  registerArtifactPersister(new FakeArtifactPersister(store));
  registerAssurancePinResolver(new FakeAssurancePinResolver(store));
  contracts = listStructuredContracts();
});

afterEach(() => {
  resetArtifactPersister();
  resetAssurancePinResolver();
  resetCoChangeIndex();
  resetDecisionMemory();
  resetDocumentCatalog();
  resetStructuredContracts();
});

function contract(id: string): AnyContract {
  return getStructuredContract(id);
}

// ── the doers and their gate contexts ────────────────────────────────────────

const DOCS = CITABLE_DOCS;
// Nothing is on disk: every citation accepted here is accepted as the work the submit renders.
const NOTHING_ON_DISK = (): boolean => false;
const SIDE_EFFECTS = '### Side effects\n\nOne write, keyed by the CR id.';

interface Doer {
  readonly id: string;
  // A designer's or a planner's answers are answered in its work; the developer's are not.
  readonly answeredInWork: boolean;
  // The context its `buildGateContext` hands the ledger rule and its renderer.
  readonly context: (profileRule: CompiledDocument) => Payload;
}

function ledgerFields(activityType: string, profileRule: CompiledDocument): Payload {
  return {
    documents: {
      profile: citationProfile(activityType, [profileRule]),
      pathExists: NOTHING_ON_DISK,
      acceptedDecisionIds: [],
    },
    submittedBy: 'agent',
  };
}

const PLANNER: Doer = {
  id: 'release_plan@1',
  answeredInWork: true,
  context: (profileRule) => ({
    ...ledgerFields('release_planner', profileRule),
    crDocsDirRel: DOCS,
  }),
};

const ARCHITECT: Doer = {
  id: 'solution_design@1',
  answeredInWork: true,
  context: (profileRule) => ({
    ...ledgerFields('solution_architect', profileRule),
    crDocsDirRel: DOCS,
    draft: new DesignSessionState('solution_design@1'),
    presentation: {
      revision: 1,
      coChange: { partners: [], commitsScanned: 0 },
      adoptedAssumptions: [],
    },
  }),
};

const DETAILER: Doer = {
  id: 'detailed_design@1',
  answeredInWork: true,
  context: (profileRule) => ({
    ...ledgerFields('detailed_design', profileRule),
    crDocsDirRel: DOCS,
    highLevel: null,
  }),
};

const DEVELOPER: Doer = {
  id: 'developer@1',
  answeredInWork: false,
  context: (profileRule) => ledgerFields('developer', profileRule),
};

function ruleOf(doer: Doer): CompiledDocument {
  return citationRule('rule.cited', 'cite_file', doer.answeredInWork);
}

// ── the payloads ─────────────────────────────────────────────────────────────

// A stored CR-3 payload, read by its contract's schema as the engine reads a submit (a stored plan
// predates `createsFunctionalAreas`, which the schema defaults).
function storedPayload(doer: Doer, file: string): unknown {
  const stored = JSON.parse(readFileSync(path.join(PRIOR_OUTPUTS, file), 'utf8')) as {
    payload: unknown;
  };
  return contract(doer.id).schema.parse(stored.payload);
}

// CR-3's plan: phases `server-core` (sc-1…sc-10), `web-ui` (wu-1…wu-4), `closeout` (co-1, co-2).
function cr3Plan(): SubmitReleasePlanInput {
  return storedPayload(PLANNER, 'release_planner.json') as SubmitReleasePlanInput;
}

// The same plan re-id'd: P1 (S1…S10), P2 (S1…S4), P3 (S1, S2).
function cr3PlanReIded(): SubmitReleasePlanInput {
  return reIdPlan(cr3Plan());
}

// CR-3's design (depth full, five alternatives, eleven verification rows), its approach narrative
// ending in a `### Side effects` section — where a work-answered checklist is answered.
function cr3Design(): SubmitDesignInput {
  const design = storedPayload(ARCHITECT, 'solution_architect.json') as SubmitDesignInput;
  return {
    ...design,
    approach: { ...design.approach, narrative: `${design.approach.narrative}\n\n${SIDE_EFFECTS}` },
  };
}

// The canned detailed design, its narrative ending in a `### Side effects` section.
function cannedDetail(): Payload {
  const detail = nullDetailedDesignPayload('full', {
    highLevel: null,
    triage: { depth: 'full', requiredAnalyses: [] },
  });
  return { ...detail, narrative: `${detail.narrative}\n\n${SIDE_EFFECTS}` };
}

// The developer's canned report: it creates `src/change.ts` and `src/change.spec.ts`.
function cannedReport(): Payload {
  return nullFileChangesPayload('full');
}

// ── the gate and the reader on one locator ───────────────────────────────────

function answering(doer: Doer, payload: Payload, locator: string): Payload {
  return { ...payload, documentConformance: citingAnswer(ruleOf(doer).id, locator) };
}

// The gate's finding codes on `payload` answering the rule with `locator`; `[]` is acceptance.
function gateCodes(doer: Doer, payload: Payload, locator: string): string[] {
  return obligationGateFindings(
    contract(doer.id),
    answering(doer, payload, locator),
    doer.context(ruleOf(doer)),
  ).map((finding) => finding.code);
}

// What the submit writes, as the reader holds it: a bare path is a file with no content.
function written(doer: Doer, payload: Payload): WrittenFile[] {
  const files = contract(doer.id).answersObligations?.citablePaths?.(
    payload,
    doer.context(ruleOf(doer)),
  );
  return (files ?? []).map((file) => (typeof file === 'string' ? { path: file } : file));
}

// The reader's answer for `locator` over what the submit that cites it writes.
function read(
  doer: Doer,
  payload: Payload,
  locator: string,
  need: LookupNeed = 'excerpt',
): LookupResult {
  return lookup(
    parseLocator(locator),
    { written: written(doer, answering(doer, payload, locator)) },
    { need, evidenceKind: 'cite_file' },
  );
}

// One anchor a doer is told to cite: the file, the section's name, and the first line of the
// section as the submit writes it.
interface Anchor {
  readonly locator: string;
  readonly path: string;
  readonly section: string;
  readonly firstLine: string;
}

// The gate accepts it, the reader finds the section in the written bytes, and the excerpt starts at
// the section's own first line.
function expectCitable(doer: Doer, payload: Payload, anchor: Anchor): void {
  const { locator } = anchor;
  expect(gateCodes(doer, payload, locator), locator).toEqual([]);
  const found = read(doer, payload, locator);
  expect(found, locator).toMatchObject({
    found: true,
    kind: 'file',
    path: anchor.path,
    via: 'written',
    place: { how: 'section', section: { name: anchor.section } },
  });
  const excerpt = found.found === true ? excerptOf(found, OBLIGATION_EXCERPT_MAX_CHARS) : null;
  expect(excerpt, locator).not.toBeNull();
  expect(excerpt?.split('\n')[0]?.trim(), locator).toBe(anchor.firstLine);
}

// The gate refuses it as a section the file does not render, and the reader answers `no_section`.
function expectRefused(doer: Doer, payload: Payload, locator: string, section: string): void {
  expect(gateCodes(doer, payload, locator), locator).toEqual(['citation_section_missing']);
  expect(read(doer, payload, locator, 'place'), locator).toMatchObject({
    found: false,
    why: 'no_section',
    section,
  });
}

// ── the registry ─────────────────────────────────────────────────────────────

describe('the contracts the reader is checked against', () => {
  it('registers thirteen contracts, four of them doers whose submit makes files citable', () => {
    expect(contracts).toHaveLength(13);
    expect(
      contracts
        .filter((entry) => (entry as AnyContract).answersObligations?.citablePaths !== undefined)
        .map((entry) => entry.id)
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['detailed_design@1', 'developer@1', 'release_plan@1', 'solution_design@1']);
  });

  it('makes eleven files citable: the plan file, seven design documents, the detailed design and the developer’s two', () => {
    const counts = [
      [PLANNER, written(PLANNER, cr3Plan())],
      [ARCHITECT, written(ARCHITECT, cr3Design())],
      [DETAILER, written(DETAILER, cannedDetail())],
      [DEVELOPER, written(DEVELOPER, cannedReport())],
    ] as const;
    expect(counts.map(([doer, files]) => [doer.id, files.length])).toEqual([
      ['release_plan@1', 1],
      ['solution_design@1', 7],
      ['detailed_design@1', 1],
      ['developer@1', 2],
    ]);
    expect(counts.reduce((sum, [, files]) => sum + files.length, 0)).toBe(11);
  });
});

// ── release_plan@1 ───────────────────────────────────────────────────────────

describe('release_plan@1 — the plan file, by phase and by step', () => {
  const PLAN = `${DOCS}/plan.yaml`;

  it('makes the plan file citable with the bytes it renders', () => {
    const files = written(PLANNER, cr3Plan());
    expect(files.map((file) => file.path)).toEqual([PLAN]);
    expect(files[0]?.content).toContain('phases:');
  });

  it('CR-3’s phases and steps, by their own ids', () => {
    const plan = cr3Plan();
    for (const [anchor, section, id] of [
      ['#server-core', 'server-core', 'server-core'],
      ['#server-core.sc-5', 'server-core.sc-5', 'sc-5'],
      ['#closeout.co-2', 'closeout.co-2', 'co-2'],
    ] as const) {
      expectCitable(PLANNER, plan, {
        locator: `${PLAN}${anchor}`,
        path: PLAN,
        section,
        firstLine: `- id: ${id}`,
      });
    }
  });

  it('the re-id’d plan: P1.S5 (the CR-12 loop), a phase, a step of the second phase', () => {
    const plan = cr3PlanReIded();
    for (const [anchor, section, id] of [
      ['#P1.S5', 'P1.S5', 'S5'],
      ['#P1', 'P1', 'P1'],
      ['#P2.S4', 'P2.S4', 'S4'],
      ['#P3.S2', 'P3.S2', 'S2'],
    ] as const) {
      expectCitable(PLANNER, plan, {
        locator: `${PLAN}${anchor}`,
        path: PLAN,
        section,
        firstLine: `- id: ${id}`,
      });
    }
  });

  it('a step the plan does not have is refused by both', () => {
    expectRefused(PLANNER, cr3PlanReIded(), `${PLAN}#P1.S11`, 'P1.S11');
    expectRefused(PLANNER, cr3PlanReIded(), `${PLAN}#P4`, 'P4');
    expectRefused(PLANNER, cr3Plan(), `${PLAN}#server-core.sc-11`, 'server-core.sc-11');
  });

  // The D1 family: a bare step id is no section — it can name a step of any phase (decision 4).
  // Before 4.1/4.4 the gate accepted it (`planCitablePaths` declared the bare ids).
  it('a bare step id is refused by both', () => {
    expectRefused(PLANNER, cr3PlanReIded(), `${PLAN}#S5`, 'S5');
    expectRefused(PLANNER, cr3Plan(), `${PLAN}#sc-5`, 'sc-5');
  });
});

// ── solution_design@1 ────────────────────────────────────────────────────────

describe('solution_design@1 — the seven design documents, by section', () => {
  const DESIGN = `${DOCS}/design`;

  it('makes the seven documents it renders citable, each with its bytes', () => {
    const files = written(ARCHITECT, cr3Design());
    expect(files.map((file) => file.path)).toEqual(
      [
        'design.md',
        'alternatives.md',
        'decisions.md',
        'risks.md',
        'traceability.md',
        'open-questions.md',
        'review-summary.md',
      ].map((name) => `${DESIGN}/${name}`),
    );
    expect(files.every((file) => typeof file.content === 'string')).toBe(true);
  });

  it('each document’s sections, the narrative’s `### Side effects` among them', () => {
    const design = cr3Design();
    for (const [file, section, level] of [
      ['design.md', 'Context', '##'],
      ['design.md', 'Goals', '##'],
      ['design.md', 'Approach', '##'],
      ['design.md', 'Components', '##'],
      ['design.md', 'Assumptions', '##'],
      ['design.md', 'Side effects', '###'],
      ['decisions.md', 'One-way doors', '##'],
      ['risks.md', 'Risk register', '##'],
      ['traceability.md', 'Coverage', '##'],
      ['alternatives.md', 'Alternatives considered', '##'],
      ['open-questions.md', 'Open questions', '##'],
      ['review-summary.md', 'Coverage state', '##'],
    ] as const) {
      expectCitable(ARCHITECT, design, {
        locator: `${DESIGN}/${file}#${section}`,
        path: `${DESIGN}/${file}`,
        section,
        firstLine: `${level} ${section}`,
      });
    }
  });

  it('the `#` title (D3) and a section it does not render are refused by both', () => {
    const design = cr3Design();
    const content = written(ARCHITECT, design).find(
      (file) => file.path === `${DESIGN}/design.md`,
    )?.content;
    const title = content?.split('\n')[0]?.replace(/^#\s+/, '').trim() ?? '';
    expect(title.startsWith('Design')).toBe(true);
    expectRefused(ARCHITECT, design, `${DESIGN}/design.md#${title}`, title);
    expectRefused(ARCHITECT, design, `${DESIGN}/design.md#Design`, 'Design');
    expectRefused(ARCHITECT, design, `${DESIGN}/design.md#Harness impact`, 'Harness impact');
  });

  // Before 4.1 the gate matched the whole fragment's slug against each heading, and refused this.
  it('a heading chain names the section at its end', () => {
    expectCitable(ARCHITECT, cr3Design(), {
      locator: `${DESIGN}/design.md#Approach > Side effects`,
      path: `${DESIGN}/design.md`,
      section: 'Side effects',
      firstLine: '### Side effects',
    });
  });
});

// ── detailed_design@1 ────────────────────────────────────────────────────────

describe('detailed_design@1 — the detailed design, by section', () => {
  const DETAIL = `${DOCS}/design/detailed-design.md`;

  it('makes the one document it renders citable, with its bytes', () => {
    const files = written(DETAILER, cannedDetail());
    expect(files.map((file) => file.path)).toEqual([DETAIL]);
    expect(typeof files[0]?.content).toBe('string');
  });

  it('its sections, the narrative’s `### Side effects` among them', () => {
    const detail = cannedDetail();
    for (const [section, level] of [
      ['Summary', '##'],
      ['Narrative', '##'],
      ['Files', '##'],
      ['Verification', '##'],
      ['Open questions', '##'],
      ['Side effects', '###'],
    ] as const) {
      expectCitable(DETAILER, detail, {
        locator: `${DETAIL}#${section}`,
        path: DETAIL,
        section,
        firstLine: `${level} ${section}`,
      });
    }
  });

  it('a section it does not render is refused by both', () => {
    expectRefused(DETAILER, cannedDetail(), `${DETAIL}#Harness impact`, 'Harness impact');
  });
});

// ── developer@1 ──────────────────────────────────────────────────────────────

// Its citable paths are bare: the files it reports creating, with no content the gate holds.
describe('developer@1 — the files it creates, by path alone', () => {
  it('makes the files it creates citable, bare', () => {
    expect(
      contract(DEVELOPER.id).answersObligations?.citablePaths?.(
        cannedReport(),
        DEVELOPER.context(ruleOf(DEVELOPER)),
      ),
    ).toEqual(['src/change.ts', 'src/change.spec.ts']);
  });

  it('each exists: the gate accepts it, the reader finds it written', () => {
    for (const file of ['src/change.ts', 'src/change.spec.ts']) {
      expect(gateCodes(DEVELOPER, cannedReport(), file), file).toEqual([]);
      expect(read(DEVELOPER, cannedReport(), file, 'path'), file).toEqual({
        found: true,
        kind: 'file',
        path: file,
        via: 'written',
      });
    }
  });

  it('a place in one is not checked without its bytes — never the doer’s miss', () => {
    for (const locator of ['src/change.ts#X', 'src/change.ts:3']) {
      expect(read(DEVELOPER, cannedReport(), locator, 'place'), locator).toEqual({
        found: null,
        why: 'not_read',
        path: 'src/change.ts',
      });
    }
    // Nor is its excerpt: nothing written holds the bytes.
    expect(read(DEVELOPER, cannedReport(), 'src/change.ts', 'excerpt')).toEqual({
      found: null,
      why: 'not_read',
      path: 'src/change.ts',
    });
    // The gate does not check a section of a file whose sections nobody declares.
    expect(gateCodes(DEVELOPER, cannedReport(), 'src/change.ts#X')).toEqual([]);
  });
});
