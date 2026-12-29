import { documentsForRun } from '../../../src/change-requests/core/doer-flows/doer-review-and-do/documents.js';
import { reviewSession } from '../../../src/change-requests/core/doer-flows/doer-review-and-do/session.js';
import { completionContextOf } from '../../../src/change-requests/core/structured-contract/completion/completion-context.js';
import {
  activityCompletionChecks,
  CompletionVerifier,
  contractForRun,
  createEngine,
  createFinalizeHost,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { producerLedgersOf } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { LEVELS_DOCUMENT } from '../../_helpers/doer-reviewer-world.js';
import { specRunTools } from '../../_helpers/run-tools.js';
import { TestPersonAsks } from '../../_helpers/store-asks.js';
import { TestStepComments } from '../../_helpers/store-records.js';
// The detailed design (_plans/mvp-rework/07-design-split.md): `detailed_design@1`'s schema, and
// what the split changed in the architect's stored schema (7.2); its gate, rule by rule, a pass
// and a refusal each, its canned payloads passing it, its document, its output and its revise
// parts (7.3).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  flatLegacyView,
  type SubmitDetailedDesignInput,
  storedSubmitDesignSchema,
  submitDetailedDesignSchema,
} from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/contract.js';
import type {
  DetailedDesignGateContext,
  HighLevelView,
} from '../../../src/change-requests/core/activities/detailed-design/gate.js';
import { detailedDesignGateFindings } from '../../../src/change-requests/core/activities/detailed-design/gate.js';
import { normaliseDetailedDesign } from '../../../src/change-requests/core/activities/detailed-design/normalise.js';
import { nullDetailedDesignPayload } from '../../../src/change-requests/core/activities/detailed-design/null-payload.js';
import { applyDetailedDesignEdits } from '../../../src/change-requests/core/activities/detailed-design/parts.js';
import { renderDetailedDesignDocs } from '../../../src/change-requests/core/activities/detailed-design/renderers.js';
import { detailedDesignProtocol } from '../../../src/change-requests/core/activities/detailed-design/review-protocol.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { designGateFindings } from '../../../src/change-requests/core/activities/solution-design/gate.js';
import { DesignSessionState } from '../../../src/change-requests/core/activities/solution-design/state.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import {
  registerAssurancePinResolver,
  resetAssurancePinResolver,
} from '../../../src/change-requests/core/ports/AssurancePinResolver.port.js';
import {
  getStructuredContract,
  resetStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../../src/governance/core/ports/DocumentCatalog.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAssurancePinResolver } from '../../../src/shared/core/ports/__fakes__/FakeAssurancePinResolver.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeDocumentCatalog } from '../../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CR3_DESIGN = path.join(HERE, '../../fixtures/prior-outputs/cr-3/solution_architect.json');

// A minimal detailed design: one new file and its spec, both serving P1.
function minimalDetail(): Record<string, unknown> {
  return {
    depth: 'minimal',
    summary: ['The summary line is reworded in one file.'],
    narrative: 'The formatter builds the line; only its string changes.',
    files: [
      {
        path: 'src/summary.ts',
        status: 'existing',
        components: ['P1'],
        areas: ['unmapped'],
        change: ['The summary string is reworded.'],
        satisfies: ['R1'],
        citations: [{ path: 'src/summary.ts', justification: 'Builds the summary line.' }],
      },
    ],
    verification: [
      {
        requirementId: 'R1',
        method: 'test',
        shape: 'example',
        strategy: 'A test asserts the wording.',
        specs: ['src/summary.spec.ts'],
        cases: ['words the summary as asked'],
      },
    ],
  };
}

describe('detailed_design@1, the schema', () => {
  it('parses a minimal detail, filling the defaults', () => {
    const parsed: SubmitDetailedDesignInput = submitDetailedDesignSchema.parse(minimalDetail());
    expect(parsed.depth).toBe('minimal');
    expect(parsed.otherArtifacts).toEqual([]);
    expect(parsed.interfaceChanges).toEqual([]);
    expect(parsed.diagrams).toEqual([]);
    expect(parsed.documentConformance).toEqual([]);
    expect(parsed.files[0]?.status).toBe('existing');
  });

  it('demands the analyses at full depth, and only there', () => {
    expect(
      submitDetailedDesignSchema.safeParse({ ...minimalDetail(), depth: 'full' }).success,
    ).toBe(false);
    expect(
      submitDetailedDesignSchema.safeParse({ ...minimalDetail(), depth: 'full', analyses: {} })
        .success,
    ).toBe(true);
  });

  it('takes a removed file, and refuses a status it does not know', () => {
    const removed = minimalDetail();
    const [file] = removed['files'] as Record<string, unknown>[];
    expect(
      submitDetailedDesignSchema.safeParse({ ...removed, files: [{ ...file, status: 'removed' }] })
        .success,
    ).toBe(true);
    expect(
      submitDetailedDesignSchema.safeParse({ ...removed, files: [{ ...file, status: 'moved' }] })
        .success,
    ).toBe(false);
  });

  it('names components by high-level key only, at least one', () => {
    const detail = minimalDetail();
    const [file] = detail['files'] as Record<string, unknown>[];
    for (const components of [[], ['Formatter'], ['K1']]) {
      expect(
        submitDetailedDesignSchema.safeParse({ ...detail, files: [{ ...file, components }] })
          .success,
        JSON.stringify(components),
      ).toBe(false);
    }
  });

  it('never combines `unmapped` with a real area', () => {
    const detail = minimalDetail();
    const [file] = detail['files'] as Record<string, unknown>[];
    expect(
      submitDetailedDesignSchema.safeParse({
        ...detail,
        files: [{ ...file, areas: ['unmapped', 'billing'] }],
      }).success,
    ).toBe(false);
  });

  it('lists at least one file', () => {
    expect(submitDetailedDesignSchema.safeParse({ ...minimalDetail(), files: [] }).success).toBe(
      false,
    );
  });

  it('takes other artifacts by kind and name', () => {
    const parsed = submitDetailedDesignSchema.parse({
      ...minimalDetail(),
      otherArtifacts: [
        {
          kind: 'setting',
          name: 'design.maxNarrativeChars',
          change: ['Raised for the detail.'],
          components: ['P1'],
        },
      ],
    });
    expect(parsed.otherArtifacts[0]).toMatchObject({
      kind: 'setting',
      name: 'design.maxNarrativeChars',
    });
  });

  it('caps the narrative at 60,000 characters', () => {
    expect(
      submitDetailedDesignSchema.safeParse({ ...minimalDetail(), narrative: 'x'.repeat(60_000) })
        .success,
    ).toBe(true);
    expect(
      submitDetailedDesignSchema.safeParse({ ...minimalDetail(), narrative: 'x'.repeat(60_001) })
        .success,
    ).toBe(false);
  });
});

function cr3(): Record<string, unknown> {
  const record = JSON.parse(readFileSync(CR3_DESIGN, 'utf8')) as Record<string, unknown>;
  return record['payload'] as Record<string, unknown>;
}

describe('the stored solution design after the split', () => {
  it('still reads the CR-3 whole design, with no altitude', () => {
    const parsed = storedSubmitDesignSchema.parse(cr3());
    expect(parsed.altitude).toBeUndefined();
    expect(parsed.components.every((component) => component.citations.length > 0)).toBe(true);
  });

  it('reads a high-level design: no citations, no analyses at full, altitude high', () => {
    const payload = cr3();
    const components = (payload['components'] as Record<string, unknown>[]).map((component) =>
      Object.fromEntries(Object.entries(component).filter(([key]) => key !== 'citations')),
    );
    const highLevel = Object.fromEntries(
      Object.entries({ ...payload, components, altitude: 'high' }).filter(
        ([key]) => key !== 'analyses',
      ),
    );
    const parsed = storedSubmitDesignSchema.parse(highLevel);
    expect(parsed.altitude).toBe('high');
    expect(parsed.depth).toBe('full');
    expect(parsed.analyses).toBeUndefined();
    expect(parsed.components.every((component) => component.citations.length === 0)).toBe(true);
  });

  it('knows one altitude only', () => {
    expect(storedSubmitDesignSchema.safeParse({ ...cr3(), altitude: 'low' }).success).toBe(false);
  });
});

// ── the gate (7.3) ───────────────────────────────────────────────────────────

beforeAll(() => {
  resetStructuredContracts();
  registerActivityContracts();
});
afterAll(() => {
  resetStructuredContracts();
});

// What the worktree holds: every hermetic repo has a README; this one has a source file too.
const EXISTING = new Set(['README.md', 'src/index.js']);

const NO_MAP: DetailedDesignGateContext['areaIndex'] = {
  format: 'none',
  areas: [],
  definitions: [],
  hubs: [],
  warnings: [],
  errors: [],
  hierarchyErrors: [],
};

// The canned high-level design's view: two keyed components, RISK-1 and D1 in its registers.
function highLevel(over: Partial<HighLevelView> = {}): HighLevelView {
  return {
    components: [
      {
        key: 'P1',
        name: 'Arithmetic entry point',
        change: 'modified',
        satisfies: ['R1', 'D1'],
        areas: ['unmapped'],
      },
      {
        key: 'P2',
        name: 'Second operation',
        change: 'new',
        satisfies: ['R1'],
        areas: ['unmapped'],
      },
    ],
    proposedAreas: [],
    riskIds: ['RISK-1'],
    derivedIds: ['D1'],
    ...over,
  };
}

function gateContext(over: Partial<DetailedDesignGateContext> = {}): DetailedDesignGateContext {
  return {
    triage: { depth: 'full', requiredAnalyses: ['threat_model', 'failure_modes', 'capacity'] },
    highLevel: highLevel(),
    requirementIds: ['R1', 'R2'],
    listing: listingOf(EXISTING),
    fileExists: (relPath) => EXISTING.has(relPath),
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    areaIndex: NO_MAP,
    ...over,
  };
}

function canned(
  scenario: 'full' | 'minimal' = 'full',
  ctx = gateContext(),
): SubmitDetailedDesignInput {
  return nullDetailedDesignPayload(scenario, ctx);
}

function codes(payload: SubmitDetailedDesignInput, ctx = gateContext()): string[] {
  return detailedDesignGateFindings(payload, ctx).map((finding) => finding.code);
}

type Detail = SubmitDetailedDesignInput;
type DetailFile = Detail['files'][number];

function withFiles(payload: Detail, files: DetailFile[]): Detail {
  return { ...payload, files };
}

// The canned detail with one more existing file, citing `src/index.js` at `line`.
function citingLine(line: number): Detail {
  return withFiles(canned(), [
    ...canned().files,
    {
      ...EXISTING_FILE,
      citations: [{ path: 'src/index.js', line, justification: 'Dispatches.' }],
    },
  ]);
}

// The gate context with `src/index.js` read for the symbol rule, holding `content`.
function readingIndex(content: string): DetailedDesignGateContext {
  return gateContext({ citedContents: new Map([['src/index.js', content]]) });
}

const EXISTING_FILE: DetailFile = {
  path: 'src/index.js',
  status: 'existing',
  components: ['P1'],
  areas: ['unmapped'],
  change: ['Dispatches the second operation.'],
  satisfies: ['R1'],
  citations: [{ path: 'src/index.js', justification: 'The entry point callers use.' }],
};

function revising(basePayload: Detail) {
  return gateContext({
    revise: { baseRecordId: 'dd-1', baseDigest: 'digest', basePayload, failedList: [] },
  });
}

describe('detailed_design@1, the gate', () => {
  it('passes the canned payloads at both depths', () => {
    expect(codes(canned('full'))).toEqual([]);
    expect(
      codes(canned('minimal'), gateContext({ triage: { depth: 'minimal', requiredAnalyses: [] } })),
    ).toEqual([]);
  });

  // The canned developer writes the specs a design names (design-levels-adoption 7.2), so a later
  // change request on the same repository finds them: its canned detail names the next free one.
  it('names the next free spec where a spec it would name is already in the tree', () => {
    const there = new Set([...EXISTING, 'src/P1.spec.ts', 'src/P1.2.spec.ts']);
    const ctx = gateContext({
      listing: listingOf(there),
      fileExists: (relPath) => there.has(relPath),
    });
    const payload = canned('full', ctx);
    expect(payload.files.map((file) => file.path)).toEqual(
      expect.arrayContaining(['src/P1.3.spec.ts', 'src/P2.spec.ts']),
    );
    expect(payload.verification.flatMap((entry) => entry.specs)).not.toContain('src/P1.spec.ts');
    expect(codes(payload, ctx)).toEqual([]);
  });

  it('refuses a depth other than the triage’s', () => {
    expect(codes({ ...canned('minimal') })).toContain('depth_mismatch');
  });

  it('refuses a component the high-level design does not have, and passes its own keys', () => {
    const payload = canned();
    const [first, ...rest] = payload.files;
    if (first === undefined) throw new Error('no file');
    expect(codes(withFiles(payload, [{ ...first, components: ['P1', 'P9'] }, ...rest]))).toEqual([
      'dd_component_unknown',
    ]);
  });

  it('refuses a high-level component no file or artifact serves', () => {
    const payload = canned();
    const p1Only = payload.files.filter((file) => file.components.includes('P1'));
    expect(codes(withFiles(payload, p1Only))).toContain('dd_component_uncovered');
    expect(
      codes({
        ...withFiles(payload, p1Only),
        otherArtifacts: [
          {
            kind: 'setting',
            name: 'ops.second',
            change: ['Added.'],
            components: ['P2'],
            areas: ['unmapped'],
          },
        ],
      }),
    ).not.toContain('dd_component_uncovered');
  });

  it('refuses a file listed twice, however its path is spelled', () => {
    const payload = canned();
    const [first, ...rest] = payload.files;
    if (first === undefined) throw new Error('no file');
    expect(
      codes(withFiles(payload, [first, ...rest, { ...first, path: `./${first.path}` }])),
    ).toEqual(['dd_file_duplicate']);
  });

  it('refuses an artifact listed twice by kind and name, and passes two kinds of one name', () => {
    const artifact = {
      kind: 'env' as const,
      name: 'ROGO_SECOND',
      change: ['Added.'],
      components: ['P2'],
      areas: ['unmapped'],
    };
    expect(codes({ ...canned(), otherArtifacts: [artifact, artifact] })).toEqual([
      'dd_artifact_duplicate',
    ]);
    expect(
      codes({ ...canned(), otherArtifacts: [artifact, { ...artifact, kind: 'setting' }] }),
    ).toEqual([]);
  });

  it('holds a file’s status to the worktree: existing and removed are there, new is not', () => {
    const payload = canned();
    expect(codes(withFiles(payload, [...payload.files, EXISTING_FILE]))).toEqual([]);
    expect(
      codes(withFiles(payload, [...payload.files, { ...EXISTING_FILE, path: 'src/gone.js' }])),
    ).toEqual(['dd_file_status']);
    expect(
      codes(
        withFiles(payload, [...payload.files, { ...EXISTING_FILE, status: 'new', citations: [] }]),
      ),
    ).toEqual(['dd_file_status']);
    // A snapshot that failed checks nothing.
    expect(
      codes(
        withFiles(payload, [...payload.files, { ...EXISTING_FILE, status: 'new', citations: [] }]),
        gateContext({ fileExists: null }),
      ),
    ).toEqual([]);
  });

  it('refuses an existing or removed file with no citation', () => {
    const payload = canned();
    expect(
      codes(withFiles(payload, [...payload.files, { ...EXISTING_FILE, citations: [] }])),
    ).toEqual(['dd_file_uncited']);
    expect(
      codes(
        withFiles(payload, [
          ...payload.files,
          { ...EXISTING_FILE, status: 'removed', citations: [] },
        ]),
      ),
    ).toEqual(['dd_file_uncited']);
  });

  it('places every line in the map when the repository has one', () => {
    const mapped = gateContext({ areaIndex: { ...NO_MAP, format: 'unreadable' } });
    const payload = canned();
    expect(codes(payload, mapped)).toEqual([]);
    const [first, ...rest] = payload.files;
    if (first === undefined) throw new Error('no file');
    const unplaced: DetailFile = { ...first };
    delete unplaced.areas;
    expect(codes(withFiles(payload, [unplaced, ...rest]), mapped)).toEqual(['dd_area_missing']);
    const billing = withFiles(payload, [{ ...first, areas: ['billing'] }, ...rest]);
    expect(codes(billing, mapped)).toEqual(['dd_area_unknown']);
    // An area the high-level design proposed is on the branch once it was approved.
    expect(
      codes(billing, { ...mapped, highLevel: highLevel({ proposedAreas: ['billing'] }) }),
    ).toEqual([]);
    // No map: nothing to place against.
    expect(codes(withFiles(payload, [unplaced, ...rest]))).toEqual([]);
  });

  it('holds a named symbol to its cited file', () => {
    const cited: DetailFile = {
      ...EXISTING_FILE,
      citations: [
        { path: 'src/index.js', symbol: 'dispatchOperation', justification: 'Dispatches.' },
      ],
    };
    const payload = withFiles(canned(), [...canned().files, cited]);
    expect(codes(payload, readingIndex('export function dispatchOperation() {}'))).toEqual([]);
    expect(codes(payload, readingIndex('// dispatchOperation lives elsewhere'))).toEqual([
      'citation_symbol_missing',
    ]);
  });

  // D16 (_plans/one-citation-reader-and-shared-helpers.md): the detail's cited lines are
  // range-checked through the citation reader, as the architect's are.
  it('D16: refuses a cited line past the end of its file; an unread file is not checked', () => {
    const twoLines = readingIndex('export function dispatchOperation() {}\nexport {};\n');
    expect(codes(citingLine(2), twoLines)).toEqual([]);
    expect(codes(citingLine(3), twoLines)).toEqual(['citation_line_past_end']);
    expect(codes(citingLine(3))).toEqual([]);
  });

  it('reads a cited path as the file it names, `./`, `\\` and `//` alike', () => {
    for (const cited of ['./src/index.js', String.raw`src\index.js`, 'src//index.js']) {
      const payload = withFiles(canned(), [
        ...canned().files,
        { ...EXISTING_FILE, citations: [{ path: cited, justification: 'Dispatches.' }] },
      ]);
      expect(codes(payload), cited).toEqual([]);
    }
  });

  it('demands the analyses the triage demanded', () => {
    const payload = canned();
    expect(codes({ ...payload, depth: 'full', analyses: {} })).toEqual(['analysis_missing']);
  });

  it("resolves a red cell against the high-level design's registers", () => {
    const payload = canned();
    if (payload.depth !== 'full') throw new Error('not full');
    const stride = payload.analyses.strideRows ?? [];
    const accepting = (riskId: string): Detail => ({
      ...payload,
      analyses: {
        ...payload.analyses,
        strideRows: stride.map((row) => ({
          ...row,
          resolution: { kind: 'accepted_risk' as const, riskId },
        })),
      },
    });
    expect(codes(accepting('RISK-1'))).toEqual([]);
    expect(codes(accepting('RISK-9'))).toEqual(['resolution_unknown_risk']);
    const deriving = (requirementId: string): Detail => ({
      ...payload,
      analyses: {
        ...payload.analyses,
        strideRows: stride.map((row) => ({
          ...row,
          resolution: { kind: 'derived_requirement' as const, requirementId },
        })),
      },
    });
    expect(codes(deriving('D1'))).toEqual([]);
    expect(codes(deriving('D7'))).toEqual(['resolution_unknown_derived']);
  });

  it('demands a verification entry, or an open question, per id the components satisfy', () => {
    const payload = canned();
    const withoutD1 = {
      ...payload,
      verification: payload.verification.filter((v) => v.requirementId !== 'D1'),
    };
    expect(codes(withoutD1)).toEqual(['verification_missing']);
    expect(
      codes({
        ...withoutD1,
        openQuestions: [
          { question: 'How is D1 shown?', owner: 'design', blocking: false, requirementId: 'D1' },
        ],
      }),
    ).toEqual([]);
  });

  describe('the test list', () => {
    type Entry = Detail['verification'][number];
    const listed = (): Detail => {
      const payload = canned();
      return {
        ...payload,
        verification: payload.verification.map((entry) => ({
          ...entry,
          cases: [`shows ${entry.requirementId} holds`],
        })),
      };
    };
    const withFirst = (change: (entry: Entry) => Record<string, unknown>): Detail => {
      const payload = listed();
      const [first, ...rest] = payload.verification;
      if (first === undefined) throw new Error('the canned detail names no verification');
      return { ...payload, verification: [{ ...first, ...change(first) }, ...rest] };
    };

    const withoutCases = (payload: Detail): Detail => ({
      ...payload,
      verification: payload.verification.map(({ cases: _cases, ...entry }) => entry),
    });

    it('passes a test entry that names its spec and its case', () => {
      expect(codes(listed())).toEqual([]);
    });

    it('refuses a test entry with no spec, with no case, or with a spec outside `files`', () => {
      expect(codes(withFirst(() => ({ specs: [] })))).toEqual(['test_entry_without_spec']);
      expect(codes(withFirst(() => ({ cases: [] })))).toEqual(['test_entry_without_case']);
      expect(codes(withFirst(() => ({ specs: ['src/elsewhere.spec.ts'] })))).toEqual([
        'test_spec_not_in_files',
      ]);
    });

    it('does not hold a revise of a detail delivered before the list named cases', () => {
      const before = withoutCases(listed());
      expect(codes(before, revising(before))).toEqual([]);
      expect(codes(before, revising(listed()))).toEqual(['test_entry_without_case']);
      expect(codes(before)).toEqual(['test_entry_without_case']);
    });

    it('leaves an analysis, inspection or demonstration entry untouched', () => {
      for (const method of ['analysis', 'inspection', 'demonstration'] as const)
        expect(codes(withFirst(() => ({ method, specs: [], cases: [] })))).toEqual([]);
    });
  });
});

function architectContext() {
  return {
    triage: {
      depth: 'full' as const,
      mustCover: [
        { id: 'C1', point: 'How the new operation is exposed' },
        { id: 'C2', point: 'How results are formatted for printing' },
      ],
      requiredAnalyses: ['threat_model' as const, 'failure_modes' as const, 'capacity' as const],
    },
    requirementIds: ['R1', 'R2'],
    draft: new DesignSessionState('solution_design@1'),
    listing: null,
    knownDecisionMemoryIds: [],
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    areaIndex: NO_MAP,
    presentation: {
      revision: null,
      coChange: { partners: [], commitsScanned: 0 },
      adoptedAssumptions: [],
    },
  };
}

describe("the architect's gate on a payload without `altitude`", () => {
  // A whole design is a stored one (design-levels-adoption 5.2): the submit schema no longer
  // carries its analyses; the stored schema reads them.
  it('resolves a red cell against its own registers, as before the split', () => {
    const whole = storedSubmitDesignSchema.parse(
      JSON.parse(
        readFileSync(
          path.join(HERE, '../../fixtures/change-requests/design-split-baseline/whole-design.json'),
          'utf8',
        ),
      ),
    );
    expect(designGateFindings(whole, architectContext())).toEqual([]);
    if (whole.depth !== 'full' || whole.analyses === undefined) throw new Error('not full');
    const failure = whole.analyses.failureMatrix ?? [];
    const unknownRisk = {
      ...whole,
      analyses: {
        ...whole.analyses,
        failureMatrix: failure.map((cell) =>
          cell.resolution.kind === 'accepted_risk'
            ? { ...cell, resolution: { kind: 'accepted_risk' as const, riskId: 'RISK-9' } }
            : cell,
        ),
      },
    };
    expect(designGateFindings(unknownRisk, architectContext()).map((f) => f.code)).toEqual([
      'resolution_unknown_risk',
    ]);
  });
});

// ── the document, the output, the parts ─────────────────────────────────────

const GOLDEN = '../../fixtures/change-requests/detailed-design';

describe('design/detailed-design.md', () => {
  it('renders the canned full detail with an existing file, an artifact and a claim', async () => {
    const payload: Detail = {
      ...withFiles(canned(), [...canned().files, EXISTING_FILE]),
      narrative:
        'Each component lands in a new file; the entry point dispatches today (claim:k1).\n\n### Side effects\n\nNone: nothing is written.',
      claims: [
        {
          id: 'k1',
          kind: 'exists',
          statement: 'The entry point dispatches every operation.',
          subject: { path: 'src/index.js', symbol: 'dispatch' },
          locators: ['src/index.js:1'],
          expected: true,
        },
      ],
      otherArtifacts: [
        {
          kind: 'setting',
          name: 'ops.second',
          change: ['Added, off by default.'],
          components: ['P2'],
          areas: ['billing'],
        },
      ],
    };
    const [doc] = renderDetailedDesignDocs({
      crNumber: 7,
      crSlug: 'second-operation',
      crTitle: 'A second operation',
      payload,
      highLevel: highLevel(),
    });
    expect(doc?.relativePath).toBe(
      '_rogo/change-requests/CR-7-second-operation/design/detailed-design.md',
    );
    await expect(doc?.content).toMatchFileSnapshot(`${GOLDEN}/cr-7.detailed-design.md`);
  });
});

describe('the contract', () => {
  it('is registered under its id and activity type', () => {
    expect(getStructuredContract('detailed_design@1')).toBe(detailedDesignContract);
    expect(detailedDesignContract.activityType).toBe('detailed_design');
  });

  it('builds detail from the architect’s record and enforces design citations before saving a reviewer correction', async () => {
    const store = createInMemoryStore();
    store.changeRequests.set('cr-1', { id: 'cr-1', title: 'CR' } as never);
    // The architect hydrates its draft from the record; with none on it, nothing was submitted yet.
    store.activityRecords.set('record-1', {
      id: 'record-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      activityType: 'solution_architect',
      agentId: null,
      status: 'running',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: null,
      errorMessage: null,
      correlationId: 'corr-1',
      startedAt: new Date(),
      completedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    registerAssurancePinResolver(new FakeAssurancePinResolver(store));
    registerDecisionMemory(new FakeDecisionMemory());
    registerCoChangeIndex(new FakeCoChangeIndex());
    const catalog = new FakeDocumentCatalog();
    registerDocumentCatalog(catalog);
    const persister = new FakeArtifactPersister(store);
    const base = {
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      changeRequestId: 'cr-1',
      activityRecordId: 'record-1',
      persister,
      phaseId: null,
      planPhaseId: null,
      stepParameters: {},
      priorOutputs: {
        request_intake: { submitted: { requirements: [{ id: 'R1' }, { id: 'R2' }], areas: [] } },
      } as Record<string, Record<string, unknown>>,
    };
    const triage = getStructuredContract('design_triage@1');
    const triageCtx = await triage.buildGateContext(base);
    const withTriage = {
      ...base,
      priorOutputs: {
        ...base.priorOutputs,
        design_triage: unwrapPriorOutput(
          triage.toOutput(triage.nullPayload('full', triageCtx), triageCtx),
        ),
      },
    };
    const architect = getStructuredContract('solution_design@1');
    const architectCtx = await architect.buildGateContext(withTriage);
    const withDesign = {
      ...withTriage,
      priorOutputs: {
        ...withTriage.priorOutputs,
        solution_architect: unwrapPriorOutput(
          architect.toOutput(architect.nullPayload('full', architectCtx), architectCtx),
        ),
      },
    };
    const ctx = await detailedDesignContract.buildGateContext(withDesign);
    expect(ctx.highLevel?.components.map((component) => component.key)).toEqual(['P1', 'P2']);
    expect(ctx.highLevel?.riskIds).toEqual(['RISK-1']);
    expect(ctx.highLevel?.derivedIds).toEqual(['D1']);
    // The worktree is not there: the status rule checks nothing, every path is taken as there.
    expect(ctx.fileExists).toBeNull();
    const payload = detailedDesignContract.nullPayload('full', ctx);
    expect(detailedDesignContract.gate(payload, ctx)).toBeNull();

    // As the legacy readers see it: the flat view of the record (doer-reviewer 2.6).
    const output = flatLegacyView(detailedDesignContract.toOutput(payload, ctx));
    expect(output['files']).toEqual(
      payload.files.map((file) => ({ path: file.path, status: 'new', areas: ['unmapped'] })),
    );
    // `unmapped` is no area.
    expect(output['areas']).toEqual([]);
    expect(Object.keys(output['renderedDocuments'] as Record<string, string>)).toEqual([
      'detailed-design.md',
    ]);
    expect((output['renderedDocuments'] as Record<string, string>)['detailed-design.md']).toMatch(
      /^## Summary/,
    );
    const comments = new TestStepComments(store);
    const owner = {
      authorType: 'agent' as const,
      authorId: 'reviewer',
      activityRecordId: base.activityRecordId,
      changeRequestId: base.changeRequestId,
    };
    const reviewer = await contractForRun(
      'detailed_design_review@1',
      'cr-1',
      () => Promise.resolve(null),
      {
        findingProtocol: 2,
      },
    );
    const producer = await contractForRun(
      'detailed_design@1',
      'cr-1',
      () => Promise.resolve(null),
      {
        findingProtocol: 2,
      },
    );
    catalog.set(base.worktreePath, [
      {
        ...LEVELS_DOCUMENT,
        concerns: ['state'],
        evidence: 'cite_file',
        answeredInWork: true,
        body: '## Items\n\n1. Name the owner.',
      },
    ]);
    const source = {
      source: { allPaths: [], read: () => Promise.resolve(null) },
      worktreePath: base.worktreePath,
      areas: null,
      mode: 'pinned' as const,
      profileRelPath: 'design/documents.json',
    };
    const profiles = await documentsForRun(
      { ...source, activityType: 'detailed_design_review_l3' },
      reviewer.id,
      'detailed_design',
    );
    expect(profiles.documents?.entries[0]?.answeredInWork).toBeUndefined();
    expect(profiles.revisionDocuments?.entries[0]?.answeredInWork).toBe(true);
    const correction = (locator: string) => ({
      revision: {
        ...payload,
        summary: ['Fixed omitted dependency'],
        documentConformance: [
          {
            documentId: LEVELS_DOCUMENT.id,
            status: 'holds',
            items: [{ n: 1, status: 'holds', locator }],
          },
        ],
      },
    });
    const combined = reviewSession(reviewer, producer, comments, owner);
    const run = {
      ...withDesign,
      activityType: 'detailed_design_review_l3',
      agentId: 'reviewer',
      crNumber: 1,
      crSlug: 'x',
      crTitle: 'X',
      today: '2026-12-26',
      stepKey: 'detail-review',
      documents: profiles.documents,
      stepParameters: { cycle: 1, revision: 1, assuranceLevel: 3, findingProtocol: 2 },
      priorOutputs: {
        ...withDesign.priorOutputs,
        detailed_design: unwrapPriorOutput(detailedDesignContract.toOutput(payload, ctx)),
      },
      askPerson: { maxPerStep: 3, askedSoFar: 0, priorItems: [], judgeDeadlineMs: 1000 },
    };
    const engine = createEngine({
      ...specRunTools(),
      persister,
      comments,
      audit: new FakeAuditEmitter(),
      personAsks: { store: new TestPersonAsks() },
    });
    const outcome = await engine.runActivity(
      { contract: combined.contract, activityRole: 'reviewer', reviewAndDo: true },
      {
        personAsk: 'end_attempt',
        obtainSubmission: async (input) => {
          await combined.attach(input, profiles.revisionDocuments ?? null);
          const tools = input.session.sessionTools.tools;
          expect(tools.map((tool) => tool.name)).toEqual(
            expect.arrayContaining(['ask_person', 'review_note', reviewer.submitTool]),
          );
          const submit = tools.find((tool) => tool.name === reviewer.submitTool);
          if (!submit) throw new Error('Missing revision tool');
          const invalid = correction('src/support.ts');
          const candidate = correction(
            '_rogo/change-requests/CR-1-x/design/detailed-design.md#Summary',
          );
          const call = {
            callId: 'fix',
            emitEvent: vi.fn(),
            awaitOwnerAnswer: () => Promise.reject(new Error('unexpected question')),
          };
          const check = tools.find((tool) => tool.name === 'check_submission');
          if (!check) throw new Error('Missing preview');
          expect(JSON.stringify(await check.handler({ candidate: invalid }, call))).toContain(
            'answered in your work',
          );
          await expect(submit.handler(invalid, call)).rejects.toThrow('answered in your work');
          await expect(check.handler({ candidate }, call)).resolves.toMatchObject({
            kind: 'accepted',
          });
          expect(input.session.state.submitted()).toBeUndefined();
          await expect(submit.handler({ ...candidate, approval: {} }, call)).rejects.toThrow(
            'exactly one',
          );
          await submit.handler(candidate, call);
          const verifier = new CompletionVerifier({
            role: input.spec.activityRole,
            activity: { checks: activityCompletionChecks(input.spec.contract) },
          });
          expect(
            verifier.firstFinding(
              completionContextOf(input, { trigger: 'end_turn', limits: defaultHeadlessRunCaps() }),
            ),
          ).toBeNull();
          return { payload: input.session.state.submitted(), degraded: false };
        },
      },
      run,
    );
    if (!outcome.delivered) throw new Error(outcome.message);
    expect(outcome.output).toMatchObject({
      reviewAndDo: true,
      payload: { summary: ['Fixed omitted dependency'] },
    });
    const original = store.activityRecords.get('record-1');
    if (!original) throw new Error('missing draft');
    store.activityRecords.set('record-2', {
      ...original,
      id: 'record-2',
      outputData: null,
      activityType: 'detailed_design',
    });
    const published = await engine.runActivity(
      { contract: producer, activityRole: 'designer' },
      createFinalizeHost(outcome.output.payload),
      {
        ...run,
        activityRecordId: 'record-2',
        activityType: 'detailed_design',
        stepKey: 'detail-publish',
        documents: profiles.revisionDocuments ?? null,
      },
    );
    expect(published).toMatchObject({
      delivered: true,
      output: { payload: { summary: ['Fixed omitted dependency'] } },
    });
    store.activityRecords.set('record-3', {
      ...original,
      id: 'record-3',
      outputData: null,
      activityType: run.activityType,
    });
    const next = reviewSession(reviewer, producer, comments, {
      ...owner,
      authorId: 'fresh',
      activityRecordId: 'record-3',
    });
    if (!published.delivered) throw new Error(published.message);
    const priorOutputs = {
      ...run.priorOutputs,
      detailed_design: unwrapPriorOutput(published.output),
    };
    const fresh = await documentsForRun(
      {
        ...source,
        activityType: run.activityType,
        producerLedgers: producerLedgersOf(priorOutputs),
      },
      reviewer.id,
      'detailed_design',
    );
    const accepted = await engine.runActivity(
      { contract: next.contract, activityRole: 'reviewer', reviewAndDo: true },
      {
        obtainSubmission: async (input) => {
          await next.attach(input, fresh.revisionDocuments ?? null);
          const approve = input.session.sessionTools.tools.find(
            (tool) => tool.name === reviewer.submitTool,
          );
          if (!approve) throw new Error('Missing approval tool');
          await approve.handler(
            {
              approval: {
                upstreamConformance: [
                  {
                    activityType: 'detailed_design',
                    documentId: LEVELS_DOCUMENT.id,
                    obligationId: 'check.levels#1',
                    assessment: 'confirmed',
                    reason: 'The summary names the owner.',
                    locator: '_rogo/change-requests/CR-1-x/design/detailed-design.md#Summary',
                  },
                ],
                documentConformance: [],
                mustAnswer: [],
              },
            },
            {
              callId: 'accept',
              emitEvent: vi.fn(),
              awaitOwnerAnswer: () => Promise.reject(new Error('unexpected question')),
            },
          );
          return { payload: input.session.state.submitted(), degraded: false };
        },
      },
      {
        ...run,
        activityRecordId: 'record-3',
        agentId: 'fresh',
        priorOutputs,
        documents: fresh.documents,
      },
    );
    if (!accepted.delivered) throw new Error(accepted.message);
    expect(accepted.output).toMatchObject({ payload: { verdict: 'approve' } });
    resetAssurancePinResolver();
    resetDecisionMemory();
    resetCoChangeIndex();
    resetDocumentCatalog();
  });

  it('normalises a path as the worktree keys it, and a component key’s case', () => {
    expect(
      normaliseDetailedDesign({
        files: [{ path: './src/a.ts/', components: ['p1', 'P2'] }],
        otherArtifacts: [{ kind: 'env', name: 'X', components: [' p3 '] }],
      }),
    ).toEqual({
      files: [{ path: 'src/a.ts', components: ['P1', 'P2'] }],
      otherArtifacts: [{ kind: 'env', name: 'X', components: ['P3'] }],
    });
  });
});

// The parts a section anchor of the detailed design names.
function partsAt(anchor: string): string[] {
  return detailedDesignProtocol.partsAt?.(anchor, canned()) ?? ['no partsAt'];
}

describe('the revise parts', () => {
  it('edits one file by its path and leaves the rest', () => {
    const payload = canned();
    const [first] = payload.files;
    if (first === undefined) throw new Error('no file');
    const applied = applyDetailedDesignEdits(payload, [
      { op: 'replace', part: `file ${first.path}`, value: { ...first, change: ['Changed.'] } },
    ]);
    if (!('payload' in applied)) throw new Error(applied.error);
    const files = applied.payload['files'] as DetailFile[];
    expect(files[0]?.change).toEqual(['Changed.']);
    expect(files.slice(1)).toEqual(payload.files.slice(1));
  });

  it('names what changed between two deliveries by part', () => {
    const payload = canned();
    const [first, ...rest] = payload.files;
    if (first === undefined) throw new Error('no file');
    const next = {
      ...withFiles(payload, [{ ...first, change: ['Changed.'] }, ...rest]),
      summary: ['New.'],
    };
    expect(detailedDesignProtocol.whatChanged(payload, next)).toEqual([
      'summary',
      `file ${first.path}`,
    ]);
  });

  it('maps a section of its document onto its parts', () => {
    expect(partsAt('detailed-design#files')).toEqual(['file *']);
    expect(partsAt('design/detailed-design.md#Side effects')).toEqual(['narrative side-effects']);
    expect(partsAt('design#approach')).toEqual([]);
  });
});

// ── the CR functional area list (15-functional-domain-gates, 15.6) ─────────
// On a CR the list gates, the detail refines the high-level design's list: every line lands in
// an entry, every entry is landed in (or says why not), a new functional area is placed with its
// map files on `files`, a new file is never `unmapped` on a mapped repository, and a new or
// amended functional area the high-level design did not list is the high-level design's to add.

const CENTRAL_MAP: DetailedDesignGateContext['areaIndex'] = {
  format: 'central',
  areas: [],
  definitions: [
    {
      id: 'sample-app',
      name: 'Sample App',
      purpose: 'The app.',
      features: [],
      dirs: [],
      parent: null,
      crossCutting: false,
      formerly: [],
      depth: 0,
      sourceFile: '_rogo/functional-area-list.yaml',
    },
  ],
  hubs: [],
  warnings: [],
  errors: [],
  hierarchyErrors: [],
} as unknown as DetailedDesignGateContext['areaIndex'];

const APP_ENTRY = {
  status: 'existing' as const,
  functionalAreaId: 'sample-app',
  role: 'primary' as const,
  reason: 'the app',
  unusedReason: 'only the parent',
};
const ROUNDING_ENTRY = {
  status: 'new' as const,
  functionalAreaId: 'rounding',
  role: 'touched' as const,
  reason: 'rounding is its own capability',
  name: 'Rounding',
  purpose: 'Rounds a sum.',
  parent: 'sample-app',
  crossCutting: false,
  dir: 'src/rounding',
};

function listedContext(over: Partial<DetailedDesignGateContext> = {}): DetailedDesignGateContext {
  return gateContext({
    areaIndex: CENTRAL_MAP,
    highLevel: highLevel({
      components: highLevel().components.map((c) => ({ ...c, areas: ['rounding'] })),
      proposedAreas: ['rounding'],
      functionalAreas: [APP_ENTRY, ROUNDING_ENTRY],
    }),
    incomingList: { gated: true, entries: [APP_ENTRY, ROUNDING_ENTRY] },
    ...over,
  });
}

describe('detailed_design@1, the functional area list', () => {
  it('the canned detail places the new functional area, its code and its map files, and passes', () => {
    const ctx = listedContext();
    const payload = canned('full', ctx);
    expect(payload.functionalAreas?.find((e) => e.functionalAreaId === 'rounding')).toMatchObject({
      folders: ['src/rounding'],
      files: ['src/rounding/index.ts'],
    });
    expect(payload.files.map((f) => [f.path, f.status])).toEqual(
      expect.arrayContaining([
        ['src/rounding/index.ts', 'new'],
        ['_rogo/functional-area-list.yaml', 'existing'],
        ['src/rounding/_rogo/policy.yaml', 'new'],
      ]),
    );
    const there = gateContext().fileExists;
    expect(
      codes(payload, {
        ...ctx,
        fileExists: (p) => p === '_rogo/functional-area-list.yaml' || (there?.(p) ?? false),
        listing: listingOf([...EXISTING, '_rogo/functional-area-list.yaml']),
      }),
    ).toEqual([]);
  });

  it('file_functional_area_unlisted and functional_area_listed_uncovered', () => {
    const ctx = listedContext();
    const payload = canned('full', ctx);
    const unlisted = {
      ...payload,
      files: payload.files.map((f, i) =>
        i === 0 ? { ...f, areas: ['sample-app', 'styling'] } : f,
      ),
    };
    expect(codes(unlisted, { ...ctx, areaIndex: { ...CENTRAL_MAP, format: 'none' } })).toContain(
      'file_functional_area_unlisted',
    );
    const uncovered = {
      ...payload,
      functionalAreas: [
        { ...APP_ENTRY, unusedReason: undefined },
        ...(payload.functionalAreas ?? []).slice(1),
      ],
    };
    expect(codes(uncovered, ctx)).toContain('functional_area_listed_uncovered');
  });

  // Characterization (functional-area-unused-entry-fixable, 2.3): what an entry is used by before
  // the rule narrowed to planned code files — these hold unchanged after it.
  describe('functional_area_listed_uncovered: what keeps an entry used', () => {
    const UNCOVERED = 'functional_area_listed_uncovered';
    // The canned detail with `sample-app` asking to be used (no `unusedReason`), plus `extra`.
    function appUsedBy(ctx: DetailedDesignGateContext, extra: DetailFile[]): Detail {
      const payload = canned('full', ctx);
      return {
        ...payload,
        files: [...payload.files, ...extra],
        functionalAreas: (payload.functionalAreas ?? []).map((e) =>
          e.functionalAreaId === 'sample-app' ? { ...e, unusedReason: undefined } : e,
        ),
      };
    }
    const codeFile: DetailFile = {
      path: 'src/app/main.ts',
      status: 'new',
      components: ['P1'],
      areas: ['sample-app'],
      change: ['Holds the app change.'],
      satisfies: [],
      citations: [],
    };

    it('a code file naming the entry uses it', () => {
      const ctx = listedContext();
      expect(codes(appUsedBy(ctx, []), ctx)).toContain(UNCOVERED);
      expect(codes(appUsedBy(ctx, [codeFile]), ctx)).not.toContain(UNCOVERED);
      expect(
        codes(appUsedBy(ctx, [{ ...codeFile, path: './src/app/main.ts' }]), ctx),
      ).not.toContain(UNCOVERED);
    });

    it("a `_rogo/policy.yaml` line uses the areas it declares — a folder's or the root's", () => {
      const ctx = listedContext();
      expect(
        codes(appUsedBy(ctx, [{ ...codeFile, path: '_rogo/policy.yaml' }]), ctx),
      ).not.toContain(UNCOVERED);
      expect(
        codes(appUsedBy(ctx, [{ ...codeFile, path: 'src/app/_rogo/policy.yaml' }]), ctx),
      ).not.toContain(UNCOVERED);
      // `rounding`, with its code line gone, is still used by its folder's policy.
      const payload = canned('full', ctx);
      const policyOnly = {
        ...payload,
        files: payload.files.filter((f) => f.path !== 'src/rounding/index.ts'),
      };
      expect(codes(policyOnly, ctx)).not.toContain(UNCOVERED);
    });

    it('a CR the list does not gate is never judged', () => {
      const ctx = listedContext({ incomingList: { gated: false, entries: [] } });
      expect(codes(appUsedBy(listedContext(), []), ctx)).not.toContain(UNCOVERED);
    });

    it('an existing entry is not judged on a repository with no map', () => {
      const ctx = listedContext({ areaIndex: NO_MAP });
      expect(codes(appUsedBy(listedContext(), []), ctx)).not.toContain(UNCOVERED);
    });

    // The new rule (2.1): what does not land code in an area — refused without `unusedReason`,
    // accepted with one.
    function judged(ctx: DetailedDesignGateContext, payload: Detail, id: string) {
      const refused = detailedDesignGateFindings(payload, ctx).find((f) => f.code === UNCOVERED);
      const withReason = {
        ...payload,
        functionalAreas: (payload.functionalAreas ?? []).map((e) =>
          e.functionalAreaId === id ? { ...e, unusedReason: 'no code lands there' } : e,
        ),
      };
      return { refused, accepted: !codes(withReason, ctx).includes(UNCOVERED) };
    }

    it('an entry named only by a Rogo record (`_rogo/decisions/…`) is not used', () => {
      const ctx = listedContext();
      const payload = appUsedBy(ctx, [{ ...codeFile, path: '_rogo/decisions/dm-1-x.md' }]);
      const { refused, accepted } = judged(ctx, payload, 'sample-app');
      expect(refused?.reason).toContain('sample-app');
      expect(refused?.reason).toContain("Rogo's own records");
      expect(accepted).toBe(true);
    });

    it('an entry named only by an `otherArtifacts` line is not used', () => {
      const ctx = listedContext();
      const payload = {
        ...appUsedBy(ctx, []),
        otherArtifacts: [
          {
            kind: 'migration',
            name: 'add_app_table',
            change: ['Adds the table.'],
            components: ['P1'],
            areas: ['sample-app'],
          },
        ],
      } as Detail;
      const { refused, accepted } = judged(ctx, payload, 'sample-app');
      expect(refused?.reason).toContain('non-file artifacts');
      expect(accepted).toBe(true);
    });

    it('an amend-only entry — the central list names it, no code lands — is not used', () => {
      const AMEND = {
        status: 'amend' as const,
        functionalAreaId: 'sample-app',
        role: 'primary' as const,
        reason: 'renames the app',
        changes: { purpose: 'The renamed app.' },
      };
      const ctx = listedContext({
        highLevel: highLevel({
          components: highLevel().components.map((c) => ({ ...c, areas: ['rounding'] })),
          proposedAreas: ['rounding'],
          functionalAreas: [AMEND, ROUNDING_ENTRY],
        }),
        incomingList: { gated: true, entries: [AMEND, ROUNDING_ENTRY] },
      });
      const payload = canned('full', ctx);
      const amendOnly = {
        ...payload,
        functionalAreas: (payload.functionalAreas ?? []).map((e) =>
          e.functionalAreaId === 'sample-app' ? AMEND : e,
        ),
        files: [
          ...payload.files.filter((f) => f.path !== '_rogo/functional-area-list.yaml'),
          {
            ...codeFile,
            path: '_rogo/functional-area-list.yaml',
            status: 'existing' as const,
            areas: ['sample-app', 'rounding'],
            citations: [{ path: '_rogo/functional-area-list.yaml', justification: 'The list.' }],
          },
        ],
      } as Detail;
      const { refused, accepted } = judged(ctx, amendOnly, 'sample-app');
      expect(refused?.reason).toContain('An amendment alone');
      expect(accepted).toBe(true);
    });
  });

  it('new_functional_area_unplaced and new_functional_area_map_files_missing', () => {
    const ctx = listedContext();
    const payload = canned('full', ctx);
    const unplaced = {
      ...payload,
      functionalAreas: (payload.functionalAreas ?? []).map((e) =>
        e.status === 'new' ? { ...e, dir: undefined } : e,
      ),
    };
    expect(codes(unplaced, ctx)).toContain('new_functional_area_unplaced');
    const noMapFiles = {
      ...payload,
      files: payload.files.filter((f) => !f.path.includes('_rogo/')),
    };
    const findings = detailedDesignGateFindings(noMapFiles, ctx);
    expect(findings.map((f) => f.code)).toContain('new_functional_area_map_files_missing');
    expect(
      findings.find((f) => f.code === 'new_functional_area_map_files_missing')?.reason,
    ).toContain('rounding: _rogo/functional-area-list.yaml, src/rounding/_rogo/policy.yaml');
  });

  it('new_file_unmapped: a new code file in unmapped on a mapped repository; _rogo/ exempt', () => {
    const ctx = listedContext({
      incomingList: { gated: true, entries: [{ ...APP_ENTRY, functionalAreaId: 'unmapped' }] },
      highLevel: highLevel({ functionalAreas: [] }),
    });
    const payload = {
      ...canned('full', gateContext()),
      functionalAreas: [{ ...APP_ENTRY, functionalAreaId: 'unmapped', unusedReason: undefined }],
    };
    expect(codes(payload, ctx)).toContain('new_file_unmapped');
    const rogoOnly = {
      ...payload,
      files: payload.files.map((f) => ({ ...f, path: `_rogo/notes/${f.path}` })),
    };
    expect(codes(rogoOnly, ctx)).not.toContain('new_file_unmapped');
    // Every one of Rogo's own records is exempt (`isRogoRecord`, 7.4 of
    // _plans/one-citation-reader-and-shared-helpers.md): a folder's own `_rogo/`, and the legacy
    // root `_adf/` — which, before, was refused as an unmapped code file.
    for (const at of ['src/rounding/_rogo', '_adf']) {
      const records = {
        ...payload,
        files: payload.files.map((f) => ({ ...f, path: `${at}/${f.path}` })),
      };
      expect(codes(records, ctx)).not.toContain('new_file_unmapped');
    }
    // A look-alike is code: a nested `_adf/` and `_rogoX/` are refused.
    for (const at of ['src/_adf', '_rogoX']) {
      const code = {
        ...payload,
        files: payload.files.map((f) => ({ ...f, path: `${at}/${f.path}` })),
      };
      expect(codes(code, ctx)).toContain('new_file_unmapped');
    }
  });

  it('functional_area_added_late: a new entry the high-level design did not list', () => {
    const ctx = listedContext();
    const payload = canned('full', ctx);
    const late = {
      ...payload,
      functionalAreas: [
        ...(payload.functionalAreas ?? []),
        {
          ...ROUNDING_ENTRY,
          functionalAreaId: 'rounding-modes',
          dir: 'src/modes',
          unusedReason: 'x',
        },
      ],
    };
    expect(codes(late, ctx)).toContain('functional_area_added_late');
  });

  it('functional_area_dropped_silently; and nothing new is asked of a CR the list does not gate', () => {
    const ctx = listedContext();
    const payload = canned('full', ctx);
    const silent = {
      ...payload,
      functionalAreas: (payload.functionalAreas ?? []).filter(
        (e) => e.functionalAreaId !== 'sample-app',
      ),
    };
    expect(codes(silent, ctx)).toContain('functional_area_dropped_silently');
    const notGated = { ...ctx, incomingList: { gated: false, entries: [] } };
    expect(
      codes(silent, notGated).filter((c) => c.includes('functional_area') || c.startsWith('new_')),
    ).toEqual([]);
  });

  it('hands the engine its list, and renders it in place of "beyond"', () => {
    const ctx = listedContext();
    const payload = canned('full', ctx);
    expect(detailedDesignContract.functionalAreaListOf?.(payload, ctx)?.entries).toEqual(
      payload.functionalAreas,
    );
    expect(detailedDesignContract.functionalAreaListOf?.(canned(), gateContext())).toBeNull();
    const doc =
      renderDetailedDesignDocs({
        crNumber: 4,
        crSlug: 'rounding',
        crTitle: 'Rounding',
        payload,
        highLevel: ctx.highLevel,
      })[0]?.content ?? '';
    expect(doc).toContain('## Functional areas');
    expect(doc).not.toContain('## Areas beyond the high-level design');
    expect(doc).toContain('- `rounding` — new, touched: rounding is its own capability');
  });
});
